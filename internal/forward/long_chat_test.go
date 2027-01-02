package forward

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

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

func TestLongChatExecutionDeadlineAfterHeartbeat(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newServiceFixture(t, nil)
		f.service.timeout = DefaultForwardTimeout
		f.service.jsonKeepalive = func() time.Duration { return time.Minute }
		b := &delayedStreamBackend{do: func(r *http.Request) (*http.Response, error) {
			<-r.Context().Done()
			return nil, r.Context().Err()
		}}
		useRealStreamConnector(t, f, contract.TypeOpenAICompatible, b, 0, false)
		chat := decodeChatForTest(t, `{"model":"[公益]care/model","messages":[]}`)
		p := observability.NewPerformance()
		w := httptest.NewRecorder()
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			f.service.Chat(r.Context(), w, 1, chat, nil, "application/json", "en")
		})).ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil))
		if w.Code != http.StatusOK || !json.Valid(w.Body.Bytes()) || !strings.Contains(w.Body.String(), `"error"`) ||
			len(f.claims.requestResults) != 1 || f.claims.requestResults[0].Caller.Status != http.StatusGatewayTimeout {
			t.Fatalf("unexpected wire or recorded result: %d, %q, %+v", w.Code, w.Body.String(), f.claims.requestResults)
		}
		checkLongChats(t, p, map[string]int{
			"total": 1, "status_200": 1, "recorded_after_200": 1, "attempt_deadline": 1, "deadline_with_200": 1,
		})
	})
}

func TestLongChatSettlementAndCallerCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := observability.NewPerformance()
		for _, tc := range []struct {
			cancel, reject, pending bool
			settlement              time.Duration
		}{
			{settlement: time.Second - 1}, // One nanosecond below the threshold.
			{settlement: time.Second},
			{settlement: time.Second, pending: true},
			{settlement: time.Second, reject: true},
			{settlement: time.Second, cancel: true},
		} {
			f := newServiceFixture(t, nil)
			f.service.timeout = DefaultForwardTimeout
			f.service.settlement = 5 * time.Second
			f.addDispatch(f.personal.snapshot.Candidates[0])
			ctx, cancel := context.WithCancel(t.Context())
			f.openAI.attempt = func(_ context.Context, in connector.AttemptInput) contract.AttemptResult {
				time.Sleep(DefaultForwardTimeout - time.Second)
				if tc.cancel {
					cancel()
					return contract.AttemptResult{Failure: contract.FailureCanceled}
				}
				if tc.reject {
					return contract.AttemptResult{Failure: contract.FailureUpstream, UpstreamStatus: 504, ClientStatus: 504}
				}
				_, _ = in.Sink.Write([]byte(`{"id":"synthetic"}`))
				return contract.AttemptResult{Success: true, Committed: true, UpstreamStatus: 200, ClientStatus: 200}
			}
			f.claims.attemptHook = func(context.Context, int) { time.Sleep(tc.settlement) }
			if tc.pending {
				f.claims.completeError = claim.ErrDependencyUnavailable
			}
			chat := decodeChatForTest(t, `{"model":"provider/model","messages":[]}`)
			p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				f.service.Chat(r.Context(), w, 1, chat, nil, "application/json", "en")
			})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/chat/completions", nil))
			cancel()
		}
		checkLongChats(t, p, map[string]int{
			"total": 4, "status_200": 2, "recorded_success": 1, "status_5xx": 1, "no_status": 1, "canceled": 1,
		})
	})
}

func checkLongChats(t *testing.T, p *observability.Performance, want map[string]int) {
	t.Helper()
	for _, r := range p.Drain() {
		if r.Chat == nil {
			continue
		}
		raw, err := json.Marshal(r.Chat)
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Long map[string]int `json:"elapsed_ge_20m"`
		}
		if err := json.Unmarshal(raw, &got); err != nil || !maps.Equal(got.Long, want) {
			t.Fatalf("long chats: %s, %v, want %v", raw, err, want)
		}
		return
	}
	t.Fatal("missing chat sample")
}
