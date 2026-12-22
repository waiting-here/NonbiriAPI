package claim

import (
	"database/sql"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
)

func TestIgnoredSamplingRequiresActualAttemptAndUnionsRetries(t *testing.T) {
	f := newClaimFixture(t)
	user := f.seedUser("omission-owner", false)
	key := f.seedKey(user, "omission")
	ctx, id, err := requestattempt.New(t.Context(), user, "POST", "/v1/chat/completions")
	if err != nil {
		t.Fatal(err)
	}
	requestattempt.SamplingPolicy(ctx, true)
	requestattempt.SamplingPolicy(ctx, false)
	request, err := f.service.Accept(ctx, AcceptInput{UserID: user, Route: RouteOpenAIChat, ModelSnapshot: "public/model", AttemptLimit: 5, ReservedMilli: 100})
	if err != nil || request.ID != id {
		t.Fatalf("accept %v %v", request, err)
	}
	check := func(want int) {
		t.Helper()
		var got int
		if err := f.db.QueryRow("SELECT ignored_sampling FROM request_logs WHERE logical_request_id=?", id).Scan(&got); err != nil || got != want {
			t.Fatalf("request mask %d expected %d: %v", got, want, err)
		}
	}
	start := func(seq int, mask contract.SamplingMask) Handle {
		t.Helper()
		c := key.candidate
		c.IgnoredSampling = mask
		h, err := f.service.Claim(ctx, ClaimInput{RequestID: id, ActorUserID: user, AttemptSeq: seq, Purpose: PurposeSelf, PersonalModelID: key.modelID, Candidate: c})
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	check(0)
	h := start(1, contract.SamplingTemperature)
	check(0)
	if _, err := f.service.ReleaseUndispatched(ctx, h); err != nil {
		t.Fatal(err)
	}
	check(0)
	for i, tc := range []struct {
		mask      contract.SamplingMask
		outcome   AttemptOutcome
		union     int
		confirmed bool
	}{
		{contract.SamplingTopK, AttemptOutcome{Kind: ResultSynthetic, UpstreamStatus: 502, Diagnostic: "unsent"}, 0, false},
		{contract.SamplingPenalties, AttemptOutcome{Kind: ResultResponse, UpstreamStatus: 429, Diagnostic: "limited"}, 3, true},
		{contract.SamplingPresencePenalty | contract.SamplingSeed, AttemptOutcome{Kind: ResultSynthetic, RequestWritten: true, Diagnostic: "response timeout"}, 35, true},
	} {
		h := start(i+2, tc.mask)
		d, err := f.service.TakeForDispatch(ctx, h)
		if err != nil {
			t.Fatal(err)
		}
		d.Clear()
		for n := 0; n < 2; n++ {
			if _, err := f.service.CompleteAttempt(ctx, h, tc.outcome); err != nil {
				t.Fatalf("complete %d/%d: %v", i, n, err)
			}
			check(tc.union)
		}
		var v sql.NullInt64
		if err := f.db.QueryRow("SELECT ignored_sampling FROM request_attempt_service_facts WHERE claim_id=?", h.ClaimID()).Scan(&v); err != nil || v.Valid != tc.confirmed || v.Valid && v.Int64 != int64(tc.mask) {
			t.Fatalf("attempt %d: %v %v", i, v, err)
		}
	}
	last := start(5, contract.SamplingTopP)
	d, err := f.service.TakeForDispatch(ctx, last)
	if err != nil {
		t.Fatal(err)
	}
	d.Clear()
	if _, err := f.service.RecoverNonterminal(ctx, 10); err != nil {
		t.Fatal(err)
	}
	check(35)
	var recovered sql.NullInt64
	if err := f.db.QueryRow("SELECT ignored_sampling FROM request_attempt_service_facts WHERE claim_id=?", last.ClaimID()).Scan(&recovered); err != nil || recovered.Valid {
		t.Fatalf("invented write on restart: %v %v", recovered, err)
	}
}

func TestIgnoredSamplingRejectionsOnlyRecordPolicy(t *testing.T) {
	f := newClaimFixture(t)
	user := f.seedUser("rejected-omission", false)
	for _, enabled := range []bool{false, true} {
		ctx, id, err := requestattempt.New(t.Context(), user, "POST", "/v1/responses")
		if err != nil {
			t.Fatal(err)
		}
		requestattempt.SamplingPolicy(ctx, enabled)
		fact := requestattempt.Snapshot(ctx, id, "public/model", "preflight", "invalid_request", 400, "invalid_request")
		if err := f.service.RecordRejection(ctx, user, fact); err != nil {
			t.Fatal(err)
		}
		want := -1
		if enabled {
			want = 0
		}
		var got int
		if err := f.db.QueryRow("SELECT ignored_sampling FROM request_logs WHERE logical_request_id=?", id).Scan(&got); err != nil || got != want {
			t.Fatalf("recorded %d expected %d: %v", got, want, err)
		}
	}
}
