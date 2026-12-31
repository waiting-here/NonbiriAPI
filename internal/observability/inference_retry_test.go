package observability

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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
						MarkInferenceAttempt(r.Context(), 0)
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
				Previous  map[string]int `json:"retry_previous_status"`
			}
			if err := json.Unmarshal(object[field], &result); err != nil {
				t.Fatal(err)
			}
			want := map[string]int{
				"total": 6, "three_or_more": 3, "four_or_more": 2, "status_200": 2, "status_4xx": 1,
				"status_5xx": 1, "other_status": 1, "no_status": 1, "recorded_after_200": 1, "canceled": 2,
			}
			if result.Attempted != 8 || result.Entries != 23 || !maps.Equal(result.Retried, want) ||
				!maps.Equal(result.Previous, map[string]int{"no_status": 15}) {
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
				MarkInferenceAttempt(r.Context(), 0)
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
		if i == 1 && (strings.Contains(string(raw), `"retries"`) || strings.Contains(string(raw), `"retry_previous_status"`)) {
			t.Fatalf("unexpected carryover: %s", raw)
		}
		if i == 0 && (!strings.Contains(string(raw), `"retries":{`) || !strings.Contains(string(raw), `"retry_previous_status":{"no_status":1}`)) {
			t.Fatalf("missing retry: %s", raw)
		}
	}
}

func TestRetriedUpstream503FollowsOneRequestAcrossAttempts(t *testing.T) {
	checkRetriedUpstreamStatus(t, 503, 502, "status_5xx", "upstream_503")
}

func TestRetriedUpstream429FollowsOneRequestAcrossAttempts(t *testing.T) {
	checkRetriedUpstreamStatus(t, 429, 401, "status_4xx", "upstream_429")
}

func checkRetriedUpstreamStatus(t *testing.T, target, other int, group, key string) {
	t.Helper()
	for path, field := range map[string]string{
		chatPath: "chat", embeddingsPath: "embeddings", imageGenerationsPath: "image_generations",
	} {
		t.Run(field, func(t *testing.T) {
			p := NewPerformance()
			// Swap the two upstream responses. The status and retry totals
			// alone cannot identify which request received the chosen status.
			for _, pair := range [][2]int{{target, other}, {other, target}} {
				send := func(attempts, status int, mode string) {
					h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						MarkInferenceIdentity(r.Context())
						for range attempts {
							// Identical preceding statuses in both runs.
							MarkInferenceAttempt(r.Context(), target)
						}
						switch mode {
						case "platform":
							if status == 429 {
								httperr.WriteError(w, httperr.New(httperr.CodeRateLimited, "stub"))
								return
							}
							w = refusedRejectionWriter{w}
						case "late":
							w.WriteHeader(200)
							MarkInferenceFailure(r.Context(), status)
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
				send(2, target, "platform")
				send(2, target, "late")
				send(2, target, "unclassified")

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
					"total": 4, "three_or_more": 1, "status_200": 1, group: 3, "recorded_after_200": 1,
				}
				if pair[0] == target {
					want[key] = 1
				}
				sources := InferenceResponses{Total: 3, Upstream: 1, AfterAttempt: 1, Unclassified: 1}
				if got.Responses[target] != sources || !maps.Equal(got.Retries, want) {
					t.Fatalf("retried response %d: %+v, want %v", pair[0], got, want)
				}
			}
		})
	}
}

func TestRetryEntriesGroupOnlyPriorUpstreamStatuses(t *testing.T) {
	p := NewPerformance()
	for _, previous := range [][]int{
		{429}, // First entry: even an unexpected nonzero value must be ignored.
		{0, 0, 200, 401, 403, 404, 429, 500, 502, 503, 503},
		{0, 100, 201, 399, 400, 499, 501, 599, -1, 600},
	} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for i, status := range previous {
				MarkInferenceAttempt(r.Context(), status)
				if i == 0 && r.Context().Value(inferenceKey{}).(*inferenceSample).retryEntries.Load() != nil {
					t.Fatal("allocated retry counters on first entry")
				}
			}
			w.WriteHeader(200)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatPath, nil))
	}
	got := p.Drain()[0].Chat
	want := map[string]int64{
		"no_status": 3, "status_200": 1, "status_401": 1, "status_403": 1, "status_404": 1,
		"status_429": 1, "status_500": 1, "status_502": 1, "status_503": 2,
		"other_4xx": 2, "other_5xx": 2, "other_status": 3,
	}
	if got.Attempts != 22 || got.AttemptedRequests != 3 || !maps.Equal(got.RetryPreviousStatus, want) ||
		got.Retries == nil || got.Retries.FourOrMore != 2 || got.Retries.Status200 != 2 ||
		got.Retries.Upstream429 != 0 || got.Retries.Upstream503 != 0 {
		t.Fatalf("unexpected results: %+v, retries: %+v", got, got.Retries)
	}
}

func TestConcurrentRetryMarkersStayWithOneSample(t *testing.T) {
	p := NewPerformance()
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkInferenceAttempt(r.Context(), 0)
		var group sync.WaitGroup
		for range 32 {
			group.Go(func() { MarkInferenceAttempt(r.Context(), 429) })
			group.Go(func() { MarkInferenceAttempt(r.Context(), 503) })
		}
		group.Wait()
		w.WriteHeader(200)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatPath, nil))
	got := p.Drain()[0].Chat
	if got.Attempts != 65 || got.AttemptedRequests != 1 ||
		!maps.Equal(got.RetryPreviousStatus, map[string]int64{"status_429": 32, "status_503": 32}) {
		t.Fatalf("concurrent markers: %+v", got)
	}
}
