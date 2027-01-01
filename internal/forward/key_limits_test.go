package forward

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/flowcontrol"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func TestSharedKeyLimitResponsesDoNotNotifyIngressRPMPolicy(t *testing.T) {
	f := newServiceFixture(t, nil)
	f.claims.claimErrors = map[int]error{0: claim.ErrKeyRateLimited, 1: claim.ErrKeyRateLimited, 2: claim.ErrKeyRateLimited}
	denials := 0
	flow, err := flowcontrol.New(flowcontrol.Config{
		RPM:      ratelimit.RPMConfig{GlobalLimit: 100, PerUserLimit: 100},
		OnDenied: func(context.Context, int64, ratelimit.RPMReason) error { denials++; return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer flow.Close()
	middleware, err := flowcontrol.NewMiddleware(flow, CallerIdentity)
	if err != nil {
		t.Fatal(err)
	}
	handler := middleware.WrapClassified(NewHandler(f.service), RPMClassifier())
	for i := 0; i < 3; i++ {
		request := withCallerIdentity(httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"[公益]care/model","messages":[]}`)), resources.CallerIdentity{UserID: 1, Generation: 1})
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusTooManyRequests {
			t.Fatalf("request %d status=%d", i, recorder.Code)
		}
	}
	if denials != 0 || f.openAI.calls != 0 || len(f.claims.requestResults) != 3 {
		t.Fatal("shared key rejection entered ingress RPM policy or upstream")
	}
	for _, result := range f.claims.requestResults {
		if result.Disposition != claim.AccountingRelease || result.ActualChargeMilli != 0 {
			t.Fatal("undispatched key rejection consumed credit")
		}
	}
}

func TestKeyLimitSkipsWithoutRequiringSilentRetry(t *testing.T) {
	for _, charity := range []bool{false, true} {
		for _, allLimited := range []bool{false, true} {
			name := "personal"
			model := "provider/model"
			if charity {
				name = "charity"
				model = "[公益]care/model"
			}
			if allLimited {
				name += "/all-limited"
			}
			t.Run(name, func(t *testing.T) {
				f := newServiceFixture(t, nil)
				candidate := f.personal.snapshot.Candidates[0]
				if charity {
					candidate = f.charity.snapshot.Candidates[0]
				}
				next := candidate
				next.EndpointID = 41
				next.EndpointKeyID = 42
				if charity {
					f.charity.snapshot.Candidates = append(f.charity.snapshot.Candidates, next)
				} else {
					f.personal.snapshot.Candidates = append(f.personal.snapshot.Candidates, next)
				}
				f.claims.claimErrors = map[int]error{0: claim.ErrKeyRateLimited}
				if allLimited {
					f.claims.claimErrors[1] = claim.ErrKeyRateLimited
				} else {
					f.addDispatch(next)
					f.openAI.results = []connectorcontract.AttemptResult{{Success: true, Committed: true, Failure: connectorcontract.FailureNone, UpstreamStatus: 200, ClientStatus: 200}}
				}
				request := decodeChatForTest(t, `{"model":"`+model+`","messages":[]}`)
				recorder := httptest.NewRecorder()
				f.service.Chat(context.Background(), recorder, 1, request, []byte(`{}`), "application/json", "en")
				if len(f.claims.claims) != 2 || len(f.claims.requestResults) != 1 {
					t.Fatalf("claims=%d completions=%d", len(f.claims.claims), len(f.claims.requestResults))
				}
				terminal := f.claims.requestResults[0]
				if allLimited {
					if recorder.Code != http.StatusTooManyRequests || !strings.Contains(recorder.Body.String(), httperr.CodeRateLimited) || f.openAI.calls != 0 || len(f.claims.outcomes) != 0 || terminal.Disposition != claim.AccountingRelease || terminal.ActualChargeMilli != 0 {
						t.Fatalf("limited response=%d terminal=%+v attempts=%d", recorder.Code, terminal, f.openAI.calls)
					}
				} else {
					if recorder.Code != 200 || f.openAI.calls != 1 || terminal.Disposition != claim.AccountingCommit || len(f.openAI.targets) != 1 || f.openAI.targets[0].BaseURL() != next.CanonicalBaseURL {
						t.Fatalf("fallback response=%d terminal=%+v calls=%d", recorder.Code, terminal, f.openAI.calls)
					}
				}
			})
		}
	}
}

func TestRetryDelayFollowsConnectorFailuresNotCandidatePositions(t *testing.T) {
	for _, tc := range []struct {
		name                      string
		charity, embedding, skips bool
	}{
		{"personal chat", false, false, false},
		{"personal chat with skips", false, false, true},
		{"charity embeddings", true, true, false},
		{"charity embeddings with skips", true, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f := newServiceFixture(t, nil)
				f.service.backoff = BackoffConfig{Base: 200 * time.Millisecond, Max: 2 * time.Second}
				f.personal.preflight.SilentRetry = true
				f.personal.snapshot.SilentRetry = true
				pool := &f.personal.snapshot.Candidates
				if tc.charity {
					pool = &f.charity.snapshot.Candidates
				}
				base := (*pool)[0]
				*pool = nil
				want := []int{0, 1, 2}
				if tc.skips {
					// Two denied claims, a grant released before dispatch and a later
					// skipped key consume positions but never reach the connector.
					f.claims.claimErrors = map[int]error{0: claim.ErrNotFound, 1: claim.ErrKeyRateLimited, 4: claim.ErrKeyRateLimited}
					f.claims.takeErrors = map[int]error{0: claim.ErrKeyRateLimited}
					f.claims.dispatches = append(f.claims.dispatches, nil)
					want = []int{3, 5, 6}
				}
				for i := 0; i <= want[2]; i++ {
					c := base
					c.EndpointKeyID += int64(i)
					if tc.charity {
						c.DonationKeyID += int64(i)
					}
					*pool = append(*pool, c)
					if i == want[0] || i == want[1] || i == want[2] {
						f.addDispatch(c)
					}
				}
				start := time.Now()
				var at []time.Duration
				var indices []int
				f.openAI.attempt = func(_ context.Context, in connector.AttemptInput) connectorcontract.AttemptResult {
					at = append(at, time.Since(start))
					indices = append(indices, in.AttemptIndex)
					return connectorcontract.AttemptResult{Failure: connectorcontract.FailureUpstream, UpstreamStatus: http.StatusServiceUnavailable}
				}
				w := httptest.NewRecorder()
				callDebugModelForTest(t, f, w, tc.embedding, tc.charity)
				if w.Code != 503 || !slices.Equal(indices, want) || len(f.claims.outcomes) != 3 {
					t.Fatalf("status=%d indices=%v outcomes=%d", w.Code, indices, len(f.claims.outcomes))
				}
				if !slices.Equal(at, []time.Duration{0, 200 * time.Millisecond, 600 * time.Millisecond}) || time.Since(start) != at[2] {
					t.Fatalf("connector starts=%v elapsed=%v", at, time.Since(start))
				}
			})
		})
	}
}

func TestLaterKeyLimitKeepsDispatchedFailureAndSettlement(t *testing.T) {
	f := newServiceFixture(t, nil)
	f.personal.preflight.SilentRetry = true
	f.personal.snapshot.PersonalPreflight.SilentRetry = true
	first := f.personal.snapshot.Candidates[0]
	second := first
	second.EndpointKeyID = 42
	f.personal.snapshot.Candidates = append(f.personal.snapshot.Candidates, second)
	f.addDispatch(first)
	f.claims.claimErrors = map[int]error{1: claim.ErrKeyRateLimited}
	f.openAI.results = []connectorcontract.AttemptResult{{Failure: connectorcontract.FailureUpstream, UpstreamStatus: 503, ErrorDetail: reportedErrorForTest()}}
	request := decodeChatForTest(t, `{"model":"provider/model","messages":[]}`)
	recorder := httptest.NewRecorder()
	f.service.Chat(context.Background(), recorder, 1, request, []byte(`{}`), "application/json", "en")
	if recorder.Code != 503 || len(f.claims.claims) != 2 || len(f.claims.outcomes) != 1 || f.claims.requestResults[0].Disposition != claim.AccountingCommit {
		t.Fatalf("response=%d claims=%d terminal=%+v", recorder.Code, len(f.claims.claims), f.claims.requestResults)
	}
	if !strings.Contains(recorder.Body.String(), "Capacity exhausted; retry later.") || !strings.Contains(recorder.Body.String(), `"upstream_code":"overloaded"`) || f.claims.outcomes[0].UpstreamCode != "overloaded" {
		t.Fatal("later unsent key limit replaced the reported error")
	}
}
