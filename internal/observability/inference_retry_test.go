package observability

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

func TestInferenceRetryCountsStayWithTheCompletedRequest(t *testing.T) {
	for path, field := range map[string]string{
		chatPath: "chat", embeddingsPath: "embeddings", imageGenerationsPath: "image_generations",
	} {
		t.Run(field, func(t *testing.T) {
			p := NewPerformance()
			for _, tc := range []struct {
				attempts, status, recorded int
				canceled                   bool
			}{
				{0, 401, 0, false}, {1, 400, 0, false}, {1, 200, 503, false},
				{2, 0, 0, true}, {2, 200, 0, false}, {3, 200, 502, true},
				{4, 429, 429, false}, {2, 503, 503, false}, {8, 202, 0, false},
			} {
				ctx, cancel := context.WithCancel(t.Context())
				h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					for range tc.attempts {
						MarkInferenceAttempt(r.Context())
					}
					if tc.status != 0 {
						w.WriteHeader(tc.status)
					}
					if tc.recorded != 0 {
						MarkInferenceFailure(r.Context(), tc.recorded)
						MarkInferenceFailure(r.Context(), 500)
					}
					if tc.canceled {
						cancel()
					}
				}))
				h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodPost, path+"?model=private-marker", nil))
				cancel()
			}
			rows := p.Drain()
			if len(rows) != 1 || rows[0].Completed != 9 || rows[0].Canceled != 2 {
				t.Fatal(rows)
			}
			raw, err := json.Marshal(rows[0])
			if err != nil || strings.Contains(string(raw), "private-marker") {
				t.Fatalf("unexpected row: %s, %v", raw, err)
			}
			var object map[string]json.RawMessage
			if err := json.Unmarshal(raw, &object); err != nil {
				t.Fatal(err)
			}
			var result struct {
				Attempted int            `json:"attempted_requests"`
				Entries   int            `json:"connector_attempts"`
				Retried   map[string]int `json:"retries"`
			}
			if err := json.Unmarshal(object[field], &result); err != nil {
				t.Fatal(err)
			}
			want := map[string]int{
				"total": 6, "three_or_more": 3, "status_200": 2, "status_4xx": 1,
				"status_5xx": 1, "other_status": 1, "no_status": 1, "recorded_after_200": 1, "canceled": 2,
			}
			if result.Attempted != 8 || result.Entries != 23 || !maps.Equal(result.Retried, want) {
				t.Fatalf("unexpected request or retry totals: %+v", result)
			}
		})
	}
}

func TestInferenceRetriesDoNotAppearBeforeCompletionOrInLaterWindows(t *testing.T) {
	p := NewPerformance()
	post := func(attempts int, inFlight bool) {
		h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for range attempts {
				MarkInferenceAttempt(r.Context())
			}
			if inFlight {
				rows := p.Drain()
				if len(rows) != 1 || rows[0].Completed != 0 || rows[0].Chat != nil {
					t.Fatal(rows)
				}
			}
			w.WriteHeader(http.StatusOK)
		}))
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, chatPath, nil))
	}
	post(2, true)
	first := p.Drain()
	post(1, false)
	second := p.Drain()
	for i, rows := range [][]PerformanceRow{first, second} {
		raw, err := json.Marshal(rows)
		if err != nil || len(rows) != 1 || rows[0].Completed != 1 {
			t.Fatalf("unexpected window: %s, %v", raw, err)
		}
		if i == 1 && strings.Contains(string(raw), `"retries"`) {
			t.Fatalf("unexpected carryover: %s", raw)
		}
		if i == 0 && !strings.Contains(string(raw), `"retries":{`) {
			t.Fatalf("missing retry: %s", raw)
		}
	}
}

func TestRetriedUpstream503FollowsOneRequestAcrossAttempts(t *testing.T) {
	for path, field := range map[string]string{
		chatPath: "chat", embeddingsPath: "embeddings", imageGenerationsPath: "image_generations",
	} {
		t.Run(field, func(t *testing.T) {
			p := NewPerformance()
			// Swap the two upstream responses. The status and retry totals
			// alone are identical, though only one retried request returned 503.
			for _, pair := range [][2]int{{503, 502}, {502, 503}} {
				send := func(attempts, status int, mode string) {
					h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						MarkInferenceIdentity(r.Context())
						for range attempts {
							MarkInferenceAttempt(r.Context())
						}
						switch mode {
						case "rewritten":
							w = refusedRejectionWriter{w}
						case "late":
							w.WriteHeader(200)
							MarkInferenceFailure(r.Context(), 503)
						case "unclassified":
							w.WriteHeader(status)
							return
						}
						httperr.WriteUpstreamError(w, httperr.New(httperr.CodeUpstream, "stub"), status)
					}))
					h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, path, nil))
				}
				send(3, pair[0], "")
				send(1, pair[1], "")
				send(2, 503, "rewritten")
				send(2, 503, "late")
				send(2, 503, "unclassified")

				rows := p.Drain()
				if len(rows) != 1 || rows[0].Completed != 5 {
					t.Fatal(rows)
				}
				raw, err := json.Marshal(rows[0])
				if err != nil {
					t.Fatal(err)
				}
				var fields map[string]json.RawMessage
				if err := json.Unmarshal(raw, &fields); err != nil {
					t.Fatal(err)
				}
				var got struct {
					Retries   map[string]int             `json:"retries"`
					Responses map[int]InferenceResponses `json:"responses"`
				}
				if err := json.Unmarshal(fields[field], &got); err != nil {
					t.Fatal(err)
				}
				want := map[string]int{
					"total": 4, "three_or_more": 1, "status_200": 1, "status_5xx": 3, "recorded_after_200": 1,
				}
				if pair[0] == 503 {
					want["upstream_503"] = 1
				}
				sources := InferenceResponses{Total: 3, Upstream: 1, AfterAttempt: 1, Unclassified: 1}
				if got.Responses[503] != sources || !maps.Equal(got.Retries, want) {
					t.Fatalf("retried response %d: %+v, want %v", pair[0], got, want)
				}
			}
		})
	}
}
