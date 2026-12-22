package observability

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCheckpointCompletionWindowAndFallback(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkLakeDecision(r.Context(), LakeAheadOfClock)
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
			if got == nil || got.Completed != 1 || got.Conflicts != 1 || len(got.Reasons) != 1 || got.Reasons["other"] != 1 {
				t.Fatal(got)
			}
		} else if got != nil {
			t.Fatal("unrelated route classified", got)
		}
	}
}
