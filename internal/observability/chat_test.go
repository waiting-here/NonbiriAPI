package observability

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

const chatEndpoint = "/v1/chat/completions"

func TestChatFinalErrorsPartitionBySourceAndStage(t *testing.T) {
	for status, code := range map[int]string{401: httperr.CodeUnauthorized, 429: httperr.CodeRateLimited, 503: httperr.CodeServiceUnavailable} {
		p := NewPerformance()
		for _, which := range []string{"anonymous", "verified", "local-after", "provider", "opaque", "retry-success"} {
			handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w = httperr.WithLanguage(w, "en")
				if which != "anonymous" {
					MarkChatIdentity(r.Context())
				}
				if which == "local-after" || which == "provider" || which == "retry-success" {
					MarkChatAttempt(r.Context())
				}
				switch which {
				case "provider":
					httperr.WriteUpstreamError(w, httperr.New(httperr.CodeUpstream, "stub"), status)
				case "opaque":
					w.Header().Set("X-Error-Source", "upstream")
					w.WriteHeader(status)
					// A later error of the same status cannot change the first header.
					httperr.WriteError(w, httperr.New(code, "later"))
				case "retry-success":
					MarkChatAttempt(r.Context())
					w.WriteHeader(200)
				default:
					httperr.WriteError(w, httperr.New(code, "stub").WithSource(httperr.SourceUpstream))
				}
			}))
			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint+"?key=secret", nil))
		}
		rows, all := p.drain()
		if len(rows) != 1 || all.Completed != 6 || rows[0].Completed != 6 || rows[0].Chat == nil {
			t.Fatal(rows)
		}
		got := rows[0].Chat
		want := ChatResponses{Total: 5, BeforeIdentity: 1, BeforeAttempt: 1, AfterAttempt: 1, Upstream: 1, Unclassified: 1}
		if got.Attempts != 4 || got.AttemptedRequests != 3 || len(got.Responses) != 1 || got.Responses[status] == nil || *got.Responses[status] != want {
			t.Fatalf("status %d: %+v, buckets %+v", status, got, got.Responses[status])
		}
	}
}

type refusedRejectionWriter struct{ http.ResponseWriter }

func (w refusedRejectionWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w refusedRejectionWriter) BeforeHTTPError(int, string) error {
	return errors.New("rejection unavailable")
}

func TestChatSourceFollowsRewrittenStatusAndCompletionWindow(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkChatIdentity(r.Context())
		MarkChatAttempt(r.Context())
		first := p.Drain()
		if len(first) != 1 || first[0].Chat != nil || first[0].Active != 1 {
			t.Fatal(first)
		}
		httperr.WriteUpstreamError(refusedRejectionWriter{w}, httperr.New(httperr.CodeUpstream, "stub"), 429)
	}))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest("POST", chatEndpoint, nil))
	got := p.Drain()[0].Chat
	if rec.Code != 503 || got == nil || got.Attempts != 1 || len(got.Responses) != 1 || got.Responses[503] == nil || got.Responses[503].AfterAttempt != 1 {
		t.Fatal(rec.Code, got)
	}
	handler = p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkChatIdentity(r.Context())
		MarkChatAttempt(r.Context())
	}))
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, pair := range [][2]string{{"POST", chatEndpoint}, {"GET", chatEndpoint}, {"POST", "/v1/embeddings"}} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, pair[0], pair[1], nil))
		row := p.Drain()[0]
		if row.Canceled != 1 || row.Completed != 1 {
			t.Fatal(row)
		}
		if pair[0] == "POST" && pair[1] == chatEndpoint {
			if row.Chat == nil || row.Chat.NoStatus != 1 || row.Chat.Attempts != 1 || len(row.Chat.Responses) != 0 {
				t.Fatal(row.Chat)
			}
		} else if row.Chat != nil {
			t.Fatal(row)
		}
	}
}
