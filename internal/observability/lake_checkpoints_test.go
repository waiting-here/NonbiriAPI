package observability

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestCheckpointClockLeadPartitionsOnlyCompletedClockConflicts(t *testing.T) {
	p := NewPerformance()
	record := func(ticks uint64, status int) {
		t.Helper()
		h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkLakeClockLead(r.Context(), ticks)
			w.WriteHeader(status)
		}))
		req := httptest.NewRequest(http.MethodPost, "/api/games/lake-notes/casts/opaque/checkpoint", nil)
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	for _, ticks := range []uint64{1, 6, 7, 60, 61, 120, ^uint64(0)} {
		record(ticks, http.StatusConflict)
	}
	record(0, http.StatusConflict)
	record(1, http.StatusServiceUnavailable)
	record(7, http.StatusOK)
	first := p.Drain()
	if len(first) != 1 || first[0].LakeCheckpoints == nil {
		t.Fatal(first)
	}
	got := first[0].LakeCheckpoints
	want := map[string]int64{"one_to_six": 2, "seven_to_sixty": 2, "over_sixty": 3}
	if got.Completed != 10 || got.Conflicts != 8 || got.Reasons["clock"] != 7 ||
		got.Reasons["other"] != 1 || !reflect.DeepEqual(got.ClockLeadTicks, want) {
		t.Fatalf("unexpected counts: %+v", got)
	}
	record(61, http.StatusServiceUnavailable)
	second := p.Drain()
	if len(second) != 1 || second[0].LakeCheckpoints == nil || second[0].LakeCheckpoints.ClockLeadTicks != nil {
		t.Fatal(second)
	}
}

func TestCheckpointCompletionWindowAndFallback(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkLakeClockLead(r.Context(), 6)
		MarkLakeDecision(r.Context(), LakeDecision(255))
		first := p.Drain()
		if len(first) != 1 || first[0].Active != 1 || first[0].LakeCheckpoints != nil {
			t.Fatal(first)
		}
		w.WriteHeader(http.StatusConflict)
		w.WriteHeader(http.StatusOK)
	}))
	const cast = "/api/games/lake-notes/casts/opaque/"
	for _, path := range []string{cast + "checkpoint", cast + "pause", cast + "extra/checkpoint", cast + "checkpoint/unrelated"} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path, nil))
		last := p.Drain()
		if len(last) != 1 || last[0].Completed != 1 {
			t.Fatal(last)
		}
		got := last[0].LakeCheckpoints
		if path == cast+"checkpoint" {
			if got == nil || got.Completed != 1 || got.Conflicts != 1 || len(got.Reasons) != 1 || got.Reasons["other"] != 1 || got.ClockLeadTicks != nil {
				t.Fatal(got)
			}
		} else if got != nil {
			t.Fatal("unrelated route classified", got)
		}
	}
}
