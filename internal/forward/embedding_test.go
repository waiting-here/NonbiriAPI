package forward

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/debug"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/lifecyclegate"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

func callDebugModelForTest(t *testing.T, f *serviceFixture, w http.ResponseWriter, embedding, charity bool) {
	t.Helper()
	model := "provider/model"
	if charity {
		model = "[公益]care/model"
	}
	if embedding {
		body := `{"model":"` + model + `","input":[[1],[2,3]],"encoding_format":"base64"}`
		request, err := openai.DecodeEmbeddingRequest(strings.NewReader(body), 0)
		if err != nil {
			t.Fatal(err)
		}
		defer request.Clear()
		f.service.Embeddings(context.Background(), w, 1, request, []byte(body), "application/json", "en")
		return
	}
	body := `{"model":"` + model + `","messages":[{"role":"user","content":"hello"}],"stream":false}`
	request := decodeChatForTest(t, body)
	defer request.Clear()
	f.service.Chat(context.Background(), w, 1, request, []byte(body), "application/json", "en")
}

func TestEmbeddingIngressStrictnessAndDryAdmission(t *testing.T) {
	for _, charity := range []bool{false, true} {
		model := "provider/model"
		if charity {
			model = "[公益]care/model"
		}
		for _, tc := range []struct {
			name, method, path, body, media, encoding string
			status                                    int
			unauthenticated                           bool
		}{
			{name: "dry text", body: `" "`, status: 422},
			{name: "dry token IDs", body: `[1,2]`, status: 422},
			{name: "dry text batch", body: `["a","b"]`, status: 422},
			{name: "dry token batch", body: `[[1],[2,3]]`, status: 422},
			{name: "unauthenticated", body: `"a"`, status: 401, unauthenticated: true},
			{name: "method", method: "GET", status: 405},
			{name: "trailing slash", path: "/v1/embeddings/", status: 404},
			{name: "encoded path", path: "/v1/%65mbeddings", status: 404},
			{name: "query", path: "/v1/embeddings?x=1", status: 400},
			{name: "empty query", path: "/v1/embeddings?", status: 400},
			{name: "mixed input", body: `["a",1]`, status: 400},
			{name: "chat body", body: `null`, status: 400},
			{name: "bad media", body: `"a"`, media: "text/plain", status: 400},
			{name: "compressed", body: `"a"`, encoding: "gzip", status: 400},
			{name: "oversized", body: `"` + strings.Repeat("x", int(openai.MaxRequestBodyBytes)) + `"`, status: 413},
		} {
			t.Run(fmt.Sprintf("charity=%t/%s", charity, tc.name), func(t *testing.T) {
				capture := &fakeDebugCapture{decision: debug.CaptureDecision{Active: true, Mode: debug.ModeDry, Language: "en"}}
				f := newServiceFixture(t, capture)
				method, path := tc.method, tc.path
				if method == "" {
					method = "POST"
				}
				if path == "" {
					path = "/v1/embeddings"
				}
				r := httptest.NewRequest(method, path, strings.NewReader(`{"model":"`+model+`","input":`+tc.body+`}`))
				if !tc.unauthenticated {
					r = withCallerIdentity(r, resources.CallerIdentity{UserID: 1, Generation: 1})
				}
				if tc.media != "" {
					r.Header.Set("Content-Type", tc.media)
				}
				if tc.encoding != "" {
					r.Header.Set("Content-Encoding", tc.encoding)
				}
				w := httptest.NewRecorder()
				NewHandler(f.service).ServeHTTP(w, r)
				if w.Code != tc.status {
					t.Fatalf("status=%d want=%d body=%s", w.Code, tc.status, w.Body.String())
				}
				if len(f.claims.events) != 0 || f.personal.snapCalls != 0 || f.charity.snapCalls != 0 || f.openAI.calls != 0 || f.charges.calls != 0 {
					t.Fatal("rejected/dry request reached execution")
				}
				if tc.status == 422 && !strings.Contains(w.Body.String(), httperr.CodeDebugDryRunIntercepted) {
					t.Fatal("not a dry interception")
				}
			})
		}
	}
}

func TestEmbeddingSelectsOperationAndSkipsChatPolicies(t *testing.T) {
	for _, charity := range []bool{false, true} {
		for _, unsupported := range []bool{false, true} {
			t.Run(fmt.Sprintf("charity=%t/unsupported=%t", charity, unsupported), func(t *testing.T) {
				f := newServiceFixture(t, nil)
				f.personal.preflight.TransportRule = transportpolicy.ForceStream
				f.personal.snapshot.TransportRule = transportpolicy.ForceStream
				f.charity.preflight.TransportRule = transportpolicy.ForceStream
				f.charity.snapshot.TransportRule = transportpolicy.ForceStream
				f.personal.preflight.FlattenToolCalls = true
				f.personal.snapshot.FlattenToolCalls = true
				f.charity.preflight.FlattenToolCalls = true
				f.charity.snapshot.FlattenToolCalls = true
				model := "provider/model"
				candidate := f.personal.snapshot.Candidates[0]
				if charity {
					model = "[公益]care/model"
					candidate = f.charity.snapshot.Candidates[0]
				}
				candidate.Policy = contract.AttemptPolicy{FlattenToolCalls: true, ForceStoreFalse: true}
				other := candidate
				other.ConnectorType = contract.TypeAnthropicCompatible
				other.EndpointID++
				other.EndpointKeyID++
				candidates := []RouteCandidate{other}
				if !unsupported {
					candidates = append(candidates, candidate)
				}
				if charity {
					f.charity.snapshot.Candidates = candidates
				} else {
					f.personal.snapshot.Candidates = candidates
				}
				f.addDispatch(candidate)
				var captured *openai.EmbeddingRequest
				f.openAI.attempt = func(_ context.Context, in connector.AttemptInput) contract.AttemptResult {
					if in.Operation != contract.OperationEmbeddings || in.Ingress != nil || in.Embedding == nil || in.Policy.FlattenToolCalls || in.Policy.ForceStoreFalse {
						t.Fatal("wrong operation or chat policy")
					}
					captured = in.Embedding
					if value, ok := in.Embedding.RawField("store"); !ok || string(value) != "true" {
						t.Fatal("caller extension changed")
					}
					_, _ = in.Sink.Write([]byte(`{"object":"list"}`))
					return contract.AttemptResult{Success: true, Committed: true, Failure: contract.FailureNone, UpstreamStatus: 200, ClientStatus: 200, Usage: contract.Usage{Present: true, UncachedInputTokens: 1}}
				}
				r, err := openai.DecodeEmbeddingRequest(strings.NewReader(`{"model":"`+model+`","input":[[1],[2]],"store":true}`), 0)
				if err != nil {
					t.Fatal(err)
				}
				defer r.Clear()
				w := httptest.NewRecorder()
				f.service.Embeddings(context.Background(), w, 1, r, nil, "application/json", "en")
				if unsupported {
					if w.Code != 400 || len(f.claims.accepts) != 0 {
						t.Fatalf("unsupported: %d %+v", w.Code, f.claims.accepts)
					}
					return
				}
				if w.Code != 200 || f.openAI.calls != 1 || f.anthropic.calls != 0 || len(f.claims.accepts) != 1 || !f.claims.outcomes[0].ResponseStarted {
					t.Fatalf("execution %d events=%v", w.Code, f.claims.events)
				}
				want := claim.RouteOpenAIEmbeddings
				if charity {
					want = claim.RouteCharityEmbeddings
				}
				if f.claims.accepts[0].Route != want || captured.Model != "" || r.Model != model {
					t.Fatal("route or snapshot ownership changed")
				}
			})
		}
	}
}

func TestEmbeddingAuthorizationStages(t *testing.T) {
	user := resources.CallerIdentity{UserID: 1}
	for _, tc := range []struct {
		name       string
		present    bool
		identities []resources.CallerIdentity
		want       observability.InferenceResponses
		rejections int
		attempts   int
	}{
		{name: "missing", want: observability.InferenceResponses{Total: 1, BeforeIdentity: 1}},
		{name: "unrecognized", present: true, want: observability.InferenceResponses{Total: 1, BeforeIdentity: 1}},
		{
			name: "changed before admission", present: true,
			identities: []resources.CallerIdentity{user, {UserID: 1, Generation: 1}},
			want:       observability.InferenceResponses{Total: 1, BeforeAttempt: 1}, rejections: 1,
		},
		{
			name: "provider", present: true,
			identities: []resources.CallerIdentity{user, user},
			want:       observability.InferenceResponses{Total: 1, Upstream: 1}, attempts: 1,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gate, err := lifecyclegate.New(lifecyclegate.Config{MaxUsers: 1})
			if err != nil {
				t.Fatal(err)
			}
			resolver := &sequenceCallerKeyResolver{identities: tc.identities}
			var rejections int
			middleware, err := NewCallerKeyMiddleware(resolver, gate, func(_ context.Context, id int64, fact requestattempt.Fact) error {
				if id != user.UserID || fact.Path != "/v1/embeddings" || fact.Status != http.StatusUnauthorized {
					t.Error("invalid authenticated rejection")
				}
				rejections++
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			f := newServiceFixture(t, nil)
			f.addDispatch(f.personal.snapshot.Candidates[0])
			f.openAI.results = []contract.AttemptResult{{Failure: contract.FailureUpstream, UpstreamStatus: http.StatusUnauthorized, ErrorDetail: reportedErrorForTest()}}
			perf := observability.NewPerformance()
			w := httptest.NewRecorder()
			r := httptest.NewRequest(http.MethodPost, "/v1/embeddings", strings.NewReader(`{"model":"provider/model","input":"sample"}`))
			if tc.present {
				r.Header.Set("Authorization", "Bearer test-key")
			}
			perf.Wrap(middleware.Wrap(NewHandler(f.service))).ServeHTTP(w, r)
			if w.Code != http.StatusUnauthorized || rejections != tc.rejections || f.openAI.calls != tc.attempts || len(f.claims.requestResults) != tc.attempts {
				t.Fatalf("status=%d rejections=%d attempts=%d results=%d", w.Code, rejections, f.openAI.calls, len(f.claims.requestResults))
			}
			rows := perf.Drain()
			if len(rows) != 1 || rows[0].Completed != 1 || rows[0].Embeddings == nil || rows[0].Chat != nil {
				t.Fatal(rows)
			}
			got := rows[0].Embeddings
			counts := got.Responses[http.StatusUnauthorized]
			if got.Attempts != int64(tc.attempts) || counts == nil || *counts != tc.want {
				t.Fatalf("attempts=%d unauthorized=%+v want=%+v", got.Attempts, counts, tc.want)
			}
		})
	}
}

func TestEmbeddingGatewayFailureAroundKeepalive(t *testing.T) {
	const interval = 120 * time.Second
	const late = interval + 5460*time.Millisecond
	for _, tc := range []struct {
		name             string
		delay, keepalive time.Duration
		wire             int
		bucket           string
	}{
		{"before", interval - time.Second, interval, 524, "60s-120s"},
		{"after", late, interval, 200, "120s+"},
		{"disabled", late, 0, 524, "120s+"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f := newServiceFixture(t, nil)
				f.service.timeout = DefaultForwardTimeout
				f.service.jsonKeepalive = func() time.Duration { return tc.keepalive }
				f.charges.charge = 0
				b := &delayedStreamBackend{do: func(*http.Request) (*http.Response, error) {
					time.Sleep(tc.delay)
					response := streamResponse(524, `{"error":{"message":"gateway timeout"}}`)
					response.Header.Set("Content-Type", "application/json")
					return response, nil
				}}
				useRealStreamConnector(t, f, contract.TypeOpenAICompatible, b, 0, false)
				const body = `{"model":"[公益]care/model","input":"sample"}`
				request, err := openai.DecodeEmbeddingRequest(strings.NewReader(body), 0)
				if err != nil {
					t.Fatal(err)
				}
				defer request.Clear()
				p := observability.NewPerformance()
				w := httptest.NewRecorder()
				p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					observability.MarkInferenceIdentity(r.Context())
					f.service.Embeddings(r.Context(), w, 1, request, []byte(body), "application/json", "en")
				})).ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/v1/embeddings", nil))

				var result struct{ Error *struct{} }
				keptAlive := tc.wire == 200
				if w.Code != tc.wire || strings.HasPrefix(w.Body.String(), "\n") != keptAlive ||
					json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Error == nil {
					t.Fatalf("wire response: %d %q", w.Code, w.Body.String())
				}
				if len(f.claims.requestResults) != 1 || f.claims.requestResults[0].Caller.Status != 524 {
					t.Fatalf("recorded results: %+v", f.claims.requestResults)
				}
				var got *observability.InferencePerformance
				for _, row := range p.Drain() {
					if row.Embeddings != nil {
						got = row.Embeddings
					}
				}
				if got == nil || got.Attempts != 1 || got.AttemptedRequests != 1 || got.Retries != nil {
					t.Fatalf("attempts: %+v", got)
				}
				want := observability.InferenceFailureDelivery{Total: 1, SameStatus: 1}
				slow := observability.SlowEmbeddingCounts{Total: 1, Attempts: 1, FirstResponseAtLeast20s: 1}
				if keptAlive {
					want.SameStatus, want.AfterOK = 0, 1
					slow.Status200 = 1
					if got.Other5xxResponses != nil {
						t.Fatalf("counted 524 as a wire response: %+v", got.Other5xxResponses)
					}
				} else {
					slow.Status5xx, slow.ServerErrors = 1, 1
					if r := got.Other5xxResponses; r == nil || r.Total != 1 || r.Upstream != 1 {
						t.Fatalf("expected one upstream response: %+v", r)
					}
				}
				if fail := got.Other5xxFailures; fail == nil || *fail != want || len(got.RecordedFailures) != 0 {
					t.Fatalf("recorded 5xx: %+v, want %+v", fail, want)
				}
				if len(got.SlowByElapsed) != 1 || got.SlowByElapsed[tc.bucket] != slow {
					t.Fatalf("slow requests: %+v, want %s %+v", got.SlowByElapsed, tc.bucket, slow)
				}
			})
		})
	}
}

func TestEmbeddingFailureCountersFollowConfirmedOutcome(t *testing.T) {
	for _, tc := range []struct {
		name                     string
		charity, recovery, retry bool
		status                   int
	}{
		{name: "personal", status: 500},
		{name: "public", charity: true, status: 503},
		{name: "personal retry succeeds", retry: true, status: 200},
		{name: "completion awaits recovery", charity: true, recovery: true, status: 500},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newServiceFixture(t, nil)
			model := "provider/model"
			candidate := f.personal.snapshot.Candidates[0]
			if tc.charity {
				model = "[公益]care/model"
				candidate = f.charity.snapshot.Candidates[0]
			}
			f.addDispatch(candidate)
			f.openAI.results = []contract.AttemptResult{{Failure: contract.FailureUpstream, UpstreamStatus: tc.status, ErrorDetail: reportedErrorForTest()}}
			wantAttempts := 1
			if tc.retry {
				wantAttempts = 2
				f.personal.preflight.SilentRetry = true
				f.personal.snapshot.SilentRetry = true
				candidate.EndpointKeyID++
				f.personal.snapshot.Candidates = append(f.personal.snapshot.Candidates, candidate)
				f.addDispatch(candidate)
				f.openAI.results = []contract.AttemptResult{
					{Failure: contract.FailureUpstream, UpstreamStatus: 503, ErrorDetail: reportedErrorForTest()},
					{Success: true, Committed: true, Failure: contract.FailureNone, UpstreamStatus: 200, ClientStatus: 200},
				}
				f.openAI.bodies = [][]byte{nil, []byte(`{"object":"list","data":[]}`)}
			}
			if tc.recovery {
				f.claims.completeError = errors.New("unconfirmed completion")
			}
			body := fmt.Sprintf(`{"model":%q,"input":"sample"}`, model)
			request, err := openai.DecodeEmbeddingRequest(strings.NewReader(body), 0)
			if err != nil {
				t.Fatal(err)
			}
			defer request.Clear()
			perf := observability.NewPerformance()
			rec := httptest.NewRecorder()
			perf.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				observability.MarkInferenceIdentity(r.Context())
				f.service.Embeddings(r.Context(), w, 1, request, []byte(body), "application/json", "en")
			})).ServeHTTP(rec, httptest.NewRequest("POST", "/v1/embeddings", nil))
			var got *observability.InferencePerformance
			for _, row := range perf.Drain() {
				if row.Chat != nil {
					t.Fatal("embedding request counted as chat")
				}
				if row.Embeddings != nil {
					if row.Completed != 1 || row.Route != "/v1/embeddings" || row.Method != "POST" {
						t.Fatal(row)
					}
					got = row.Embeddings
				}
			}
			if got == nil || got.Attempts != int64(wantAttempts) || got.AttemptedRequests != 1 || f.openAI.calls != wantAttempts || len(f.claims.requestResults) != 1 || f.claims.requestResults[0].Caller.Status != tc.status {
				t.Fatalf("requests=%+v counters=%+v", f.claims.requestResults, got)
			}
			if (got.RetryPreviousStatus != nil) != tc.retry || (tc.retry && (len(got.RetryPreviousStatus) != 1 || got.RetryPreviousStatus["status_503"] != 1)) {
				t.Fatalf("unexpected retry source: %v", got.RetryPreviousStatus)
			}
			if (got.Retries != nil) != tc.retry {
				t.Fatalf("unexpected retry counts: %+v", got.Retries)
			}
			if tc.recovery {
				if len(got.RecordedFailures) != 0 {
					t.Fatal("unconfirmed request counted as final failure")
				}
				return
			}
			if tc.retry {
				if got.Retries.Total != 1 || got.Retries.Status200 != 1 || got.Retries.RecordedAfterOK != 0 {
					t.Fatalf("retry result: %+v", got.Retries)
				}
				if rec.Code != 200 || len(got.Responses) != 0 || len(got.RecordedFailures) != 0 {
					t.Fatalf("intermediate failure affected final counters: status=%d counters=%+v", rec.Code, got)
				}
				return
			}
			if rec.Code != tc.status || len(got.Responses) != 1 || got.Responses[tc.status] == nil || got.Responses[tc.status].Upstream != 1 ||
				len(got.RecordedFailures) != 1 || got.RecordedFailures[tc.status] == nil || got.RecordedFailures[tc.status].SameStatus != 1 {
				t.Fatalf("status=%d responses=%+v recorded=%+v", rec.Code, got.Responses[tc.status], got.RecordedFailures[tc.status])
			}
		})
	}
}

type embeddingMarkRail struct {
	*fakeClaimRail
	mark func() error
}

func (r embeddingMarkRail) MarkResponseStarted(context.Context, claim.Handle, ...int) error {
	return r.mark()
}

func TestEmbeddingCheckpointPreservesUsageAndStopsRetries(t *testing.T) {
	for _, state := range []string{"cancel-after-mark", "write-failure", "mark-failure"} {
		t.Run(state, func(t *testing.T) {
			f := newServiceFixture(t, nil)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			candidate := f.charity.snapshot.Candidates[0]
			f.charity.snapshot.Candidates = append(f.charity.snapshot.Candidates, candidate)
			f.addDispatch(candidate)
			f.addDispatch(candidate)
			marks := 0
			f.service.claims = embeddingMarkRail{f.claims, func() error {
				marks++
				if state == "mark-failure" {
					return errors.New("mark unavailable")
				}
				if state == "cancel-after-mark" {
					cancel()
				}
				return nil
			}}
			a, err := openai.NewAdapter(openai.AdapterConfig{Backend: billingBackend{status: 200, contentType: "application/json", body: `{"object":"list","model":"private","data":[{"object":"embedding","index":0,"embedding":[1]}],"usage":{"prompt_tokens":7,"total_tokens":7}}`}})
			if err != nil {
				t.Fatal(err)
			}
			f.openAI.attempt = func(ctx context.Context, in connector.AttemptInput) contract.AttemptResult {
				return a.AttemptEmbedding(ctx, in.Sink, openai.NewTarget("https://billing.example/v1", "private", openai.NewCredential([]byte("test-key"), []byte("test-cipher"))), in.Embedding, in.Policy)
			}
			r, err := openai.DecodeEmbeddingRequest(strings.NewReader(`{"model":"[公益]care/model","input":"a"}`), 0)
			if err != nil {
				t.Fatal(err)
			}
			defer r.Clear()
			w := httptest.NewRecorder()
			var sink http.ResponseWriter = w
			if state == "write-failure" {
				sink = &failedBillingSink{header: make(http.Header)}
			}
			f.service.Embeddings(ctx, sink, 1, r, nil, "application/json", "en")
			if marks != 1 || f.openAI.calls != 1 || len(f.claims.outcomes) != 1 || w.Body.Len() != 0 {
				t.Fatalf("marks=%d calls=%d outcomes=%d output=%s", marks, f.openAI.calls, len(f.claims.outcomes), w.Body.String())
			}
			out := f.claims.outcomes[0]
			if out.ResponseStarted != (state != "mark-failure") || !out.Usage.Present || out.Usage.UncachedInputTokens != 7 {
				t.Fatalf("lost accounting facts: %+v", out)
			}
		})
	}
}
