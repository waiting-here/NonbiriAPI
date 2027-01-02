package observability

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestLongChatCountsOnlyCompletedChatPosts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		run := func(method, path string, wait time.Duration) []PerformanceRow {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				MarkInferenceAttempt(r.Context(), 0)
				time.Sleep(wait / 2)
				MarkInferenceAttempt(r.Context(), 0)
				for _, row := range p.Drain() {
					if row.Completed != 0 || row.Chat != nil {
						t.Fatalf("in flight: %+v", row)
					}
				}
				time.Sleep(wait - wait/2)
				w.WriteHeader(http.StatusOK)
				MarkInferenceSuccess(r.Context())
				cancel() // A late disconnect must not erase the committed result.
			})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, method, path, nil))
			return p.Drain()
		}

		rows := run(http.MethodPost, chatPath, 20*time.Minute)
		want := LongChatCounts{
			Total: 1, InferenceStatuses: InferenceStatuses{Status200: 1},
			RecordedSuccess: 1, Canceled: 1,
		}
		if len(rows) != 1 || rows[0].Chat == nil {
			t.Fatal(rows)
		}
		chat := rows[0].Chat
		if chat.LongChats == nil || *chat.LongChats != want || chat.Attempts != 2 ||
			chat.Retries == nil || chat.Retries.Total != 1 || chat.Retries.RecordedAfterOK != 0 {
			t.Fatalf("long chat: %+v, attempts: %d, retries: %+v", chat.LongChats, chat.Attempts, chat.Retries)
		}

		for _, other := range [][]PerformanceRow{
			run(http.MethodPost, chatPath, 20*time.Minute-1),
			run(http.MethodGet, chatPath, 20*time.Minute),
			run(http.MethodPost, embeddingsPath, 21*time.Minute),
			run(http.MethodPost, imageGenerationsPath, 21*time.Minute),
		} {
			raw, err := json.Marshal(other)
			if err != nil || len(other) != 1 || other[0].Completed != 1 || strings.Contains(string(raw), `"elapsed_ge_20m"`) {
				t.Fatalf("unexpected route or window: %s, %v", raw, err)
			}
		}
	})
}
