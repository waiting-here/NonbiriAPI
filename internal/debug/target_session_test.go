package debug

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func TestDebugControlTargetsTheDisplayedSession(t *testing.T) {
	clock := newDebugTestClock(150_000)
	verifier := &debugTestVerifier{state: IdentityActive}
	hub, _ := newDebugTestHub(t, clock, verifier)
	mutations, err := newMutationRepository(newDebugMutationDB(t), clock.Now, debugFinalAuthority{verifier})
	if err != nil {
		t.Fatal(err)
	}
	api, err := NewHTTPAPI(hub, mutations)
	if err != nil {
		t.Fatal(err)
	}
	principal := UserPrincipal{UserID: 150, SessionBinding: "binding-150"}
	send := func(action, body string, key byte, want int) string {
		t.Helper()
		method := "POST"
		handler := api.stopSession
		switch action {
		case "replace":
			handler = api.replaceSession
		case "mode":
			method, handler = "PUT", api.changeMode
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/debug/session/"+action, strings.NewReader(body))
		req.Header.Set("Idempotency-Key", debugMutationKey(key))
		handler(rec, req, principal)
		if rec.Code != want {
			t.Fatalf("%s got %d want %d", action, rec.Code, want)
		}
		return rec.Body.String()
	}
	first, created, err := hub.Start(principal.UserID, principal.SessionBinding)
	if err != nil || !created {
		t.Fatal("could not start first session")
	}
	stop := func(id string) string {
		return fmt.Sprintf(`{"expected_session_id":%q,"expected_revision":"1","confirm_inflight":false}`, id)
	}
	mode := func(id string) string {
		return fmt.Sprintf(`{"mode":"live","expected_revision":"1","expected_session_id":%q,"live_confirmation":true}`, id)
	}

	replacement := send("replace", stop(first.ID), 'A', 201)
	next, err := hub.Metadata(principal.UserID)
	if err != nil || next.ID == first.ID || next.Revision != first.Revision {
		t.Fatal("the replacement must have its own identity and the same initial revision")
	}
	if send("replace", stop(first.ID), 'A', 201) != replacement {
		t.Fatal("lost the original replacement receipt")
	}
	send("replace", stop(next.ID), 'A', 409)
	send("mode", mode(first.ID), 'B', 409)
	send("stop", stop(first.ID), 'C', 409)
	send("replace", stop(first.ID), 'D', 409)
	for i, input := range []string{`null`, `""`, `"dbs_short"`, `true`, `123`} {
		send("stop", fmt.Sprintf(`{"expected_session_id":%s,"expected_revision":"1","confirm_inflight":true}`, input), byte('E'+i), 400)
	}
	current, err := hub.Metadata(principal.UserID)
	if err != nil || !current.Active || current.ID != next.ID || current.Revision != "1" || current.Mode != ModeDry {
		t.Fatal("a stale control or replay disturbed the replacement")
	}
	send("mode", mode(next.ID), 'K', 200)
	send("stop", stop(next.ID), 'L', 409)
	send("stop", strings.Replace(stop(next.ID), `"1"`, `"2"`, 1), 'M', 204)
}

func TestUnboundDebugReceiptsKeepTheirCanonicalBody(t *testing.T) {
	for _, tc := range []struct {
		request any
		wire    string
	}{
		{modeMutation{Mode: ModeDry, ExpectedRevision: "8"}, `{"mode":"dry","expected_revision":"8","live_confirmation":false}`},
		{stopMutation{ExpectedRevision: "8"}, `{"expected_revision":"8","confirm_inflight":false}`},
	} {
		body, err := idempotency.CanonicalJSON(tc.request)
		if err != nil || string(body) != tc.wire {
			t.Fatalf("legacy control fingerprint changed: %s, %v", body, err)
		}
	}
}
