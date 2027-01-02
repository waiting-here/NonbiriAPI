package observability

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/egress"
)

func TestInferenceEgressWaitFollowsTheCompletedRequest(t *testing.T) {
	for path, field := range map[string]string{chatPath: "chat", embeddingsPath: "embeddings", imageGenerationsPath: "image_generations"} {
		t.Run(field, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				const endpoint = "https://private-marker.example/api"
				p := NewPerformance()
				g, err := egress.NewGate(egress.ConcurrencyLimits{Global: 2, PerEndpoint: 1})
				if err != nil {
					t.Fatal(err)
				}
				hold := func(ctx context.Context, target string) *egress.Permit {
					slot, err := g.Acquire(ctx, target)
					if err != nil {
						t.Fatal(err)
					}
					return slot
				}
				request := func(fn func(context.Context)) {
					h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						fn(r.Context())
						w.WriteHeader(http.StatusOK)
					}))
					h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(t.Context(), http.MethodPost, path+"?model=private-marker", nil))
				}
				request(func(ctx context.Context) {
					// The first wait times out on a child context. The second succeeds.
					first := hold(t.Context(), endpoint)
					MarkInferenceAttempt(ctx, 0)
					timeout, cancel := context.WithTimeout(ctx, 8*time.Second)
					defer cancel()
					if _, err := g.Acquire(timeout, endpoint); err != context.DeadlineExceeded {
						t.Fatal(err)
					}
					rows := p.Drain()
					if len(rows) != 1 || rows[0].Completed != 0 || rows[0].Active != 1 || rows[0].Embeddings != nil || rows[0].Chat != nil || rows[0].ImageGenerations != nil {
						t.Fatalf("unexpected in-flight counts: %+v", rows)
					}

					second := hold(t.Context(), "https://elsewhere.example")
					MarkInferenceAttempt(ctx, 0)
					go func() {
						time.Sleep(12 * time.Second)
						first.Release()
					}()
					hold(ctx, endpoint).Release()
					second.Release()
					time.Sleep(time.Second)
				})
				request(func(ctx context.Context) {
					// A global wait shorter than a millisecond still counts.
					first := hold(t.Context(), "https://one.example")
					second := hold(t.Context(), "https://two.example")
					MarkInferenceAttempt(ctx, 0)
					go func() {
						time.Sleep(900 * time.Microsecond)
						first.Release()
					}()
					hold(ctx, endpoint).Release()
					second.Release()
				})
				request(func(ctx context.Context) {
					// Equally slow but entirely outside the gate.
					MarkInferenceAttempt(ctx, 0)
					slot := hold(ctx, endpoint)
					time.Sleep(21 * time.Second)
					slot.Release()
				})
				rows := p.Drain()
				if len(rows) != 1 || rows[0].Completed != 3 || rows[0].Canceled != 0 || rows[0].Deadlines != 0 || rows[0].ServerErrors != 0 {
					t.Fatal(rows)
				}
				raw, err := json.Marshal(rows[0])
				if err != nil || strings.Contains(string(raw), "private-marker") || strings.Contains(string(raw), ".example") {
					t.Fatalf("unexpected row: %s, %v", raw, err)
				}
				var row map[string]json.RawMessage
				if err := json.Unmarshal(raw, &row); err != nil {
					t.Fatal(err)
				}
				var result struct {
					Entries int64                       `json:"connector_attempts"`
					Wait    map[string]int64            `json:"egress_wait"`
					Slow    map[string]map[string]int64 `json:"slow_by_elapsed"`
				}
				if err := json.Unmarshal(row[field], &result); err != nil {
					t.Fatal(err)
				}
				want := map[string]int64{"requests": 2, "waits": 3, "global_only": 1, "endpoint_only": 1, "both": 1, "interrupted": 1, "total_ms": 20000, "max_request_ms": 20000, "requests_ge_20s": 1}
				if result.Entries != 4 || !maps.Equal(result.Wait, want) {
					t.Fatalf("unexpected inference totals: %+v", result)
				}
				if path == embeddingsPath {
					bucket := result.Slow["20s-30s"]
					if len(result.Slow) != 1 || bucket["total"] != 2 || bucket["egress_wait_requests"] != 1 || bucket["egress_wait_ms"] != 20000 || bucket["connector_attempts"] != 3 || bucket["first_response_ge_20s"] != 2 {
						t.Fatalf("unexpected slow bucket: %v", result.Slow)
					}
				} else if result.Slow != nil {
					t.Fatal(result.Slow)
				}
				request(func(ctx context.Context) { hold(ctx, endpoint).Release() })
				next, err := json.Marshal(p.Drain())
				if err != nil || strings.Contains(string(next), "egress_wait") {
					t.Fatalf("wait carried over: %s, %v", next, err)
				}
			})
		})
	}
}
