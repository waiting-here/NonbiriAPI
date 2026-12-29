package flowcontrol

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
)

func newTestMiddleware(t *testing.T, config ratelimit.RPMConfig, resolver UserLimitResolver, clock *fakeClock) (*Middleware, *Controller) {
	t.Helper()
	controller := newTestController(t, config, resolver, clock)
	middleware, err := NewMiddleware(controller, func(_ *http.Request) (int64, error) {
		return 7, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return middleware, controller
}

func call(handler http.Handler, method, path string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, "https://gateway.example"+path, nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func TestMiddlewareMetersOnlyChatCompletions(t *testing.T) {
	var calls atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		writer.WriteHeader(http.StatusOK)
	})
	middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)
	handler := middleware.Wrap(next)

	// Metered: POST /v1/chat/completions consumes one reservation (committed
	// after the empty-body handler below; no body bytes are written so the
	// reservation is released, which is exactly what the no-output handler
	// deserves).
	recorder := call(handler, http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusOK || calls.Load() != 1 {
		t.Fatalf("metered request status=%d calls=%d", recorder.Code, calls.Load())
	}
	if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 0 || decision.UserCount != 0 {
		t.Fatalf("no-output request must not consume budget: %#v %v", decision, err)
	}

	// Unmetered passthroughs: model listing, method-not-allowed on the chat
	// path, and non-forward paths never touch the limiter. Each passthrough
	// adds exactly one downstream call and no RPM event.
	for index, request := range []struct{ method, path string }{
		{http.MethodGet, "/v1/chat/completions"},
		{http.MethodPost, "/v1/models"},
		{http.MethodGet, "/v1/models"},
		{http.MethodPost, "/healthz"},
	} {
		recorder := call(handler, request.method, request.path)
		want := int64(index + 2) // one metered call plus the passthroughs so far
		if recorder.Code != http.StatusOK || calls.Load() != want {
			t.Fatalf("%s %s must pass through unmetered: status=%d calls=%d want=%d", request.method, request.path, recorder.Code, calls.Load(), want)
		}
	}
	if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 0 {
		t.Fatalf("passthrough requests must not consume budget: %#v %v", decision, err)
	}
}

func TestMiddlewareRateLimitedResponseIsStableAndBounded(t *testing.T) {
	config := testRPMConfig()
	config.GlobalLimit = 1
	config.PerUserLimit = 1
	var downstreamCalls atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		downstreamCalls.Add(1)
		_, _ = writer.Write([]byte("ok"))
	})
	middleware, _ := newTestMiddleware(t, config, nil, nil)
	handler := middleware.Wrap(next)

	recorder := call(handler, http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusOK {
		t.Fatalf("first request status=%d", recorder.Code)
	}
	recorder = call(handler, http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("denied status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	retryAfter := recorder.Header().Get("Retry-After")
	if retryAfter == "" {
		t.Fatal("Retry-After header is required")
	}
	seconds := 0
	if parsed, err := strconv.Atoi(retryAfter); err != nil {
		t.Fatalf("Retry-After must be an integer: %q err=%v", retryAfter, err)
	} else {
		seconds = parsed
	}
	if seconds < 1 || seconds > 3600 {
		t.Fatalf("Retry-After out of bounds: %q", retryAfter)
	}
	var envelope httperr.Envelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode envelope: %v body=%s", err, recorder.Body.String())
	}
	if envelope.Error.Code != httperr.CodeRateLimited || envelope.Error.Diag != "" {
		t.Fatalf("unexpected envelope: %#v", envelope.Error)
	}
	body := recorder.Body.String()
	for _, forbidden := range []string{"GlobalCount", "UserCount", "global", "user", "\"7\"", "diag", "request_id"} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("429 body leaks internal state %q: %s", forbidden, body)
		}
	}
	if downstreamCalls.Load() != 1 {
		t.Fatal("denied request must never reach the downstream handler")
	}
}

type countingBody struct {
	reads atomic.Int64
}

func (b *countingBody) Read([]byte) (int, error) {
	b.reads.Add(1)
	return 0, io.EOF
}

func (b *countingBody) Close() error { return nil }

func TestMiddlewareConcurrencyDenialHasZeroDownstreamAndRPMSideEffects(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	finished := make(chan struct{})
	var downstream atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		downstream.Add(1)
		if downstream.Load() == 1 {
			close(started)
			<-release
		}
		writer.WriteHeader(http.StatusNoContent)
	})
	middleware, controller := newTestMiddleware(t, generousRPMConfig(), fixedUserLimits(1), nil)
	handler := middleware.Wrap(next)

	go func() {
		defer close(finished)
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", nil))
	}()
	<-started
	decisionBefore, err := controller.limiter.Check("7")
	if err != nil || decisionBefore.GlobalCount != 1 || decisionBefore.UserCount != 1 {
		t.Fatalf("first reservation snapshot=%#v err=%v", decisionBefore, err)
	}

	body := &countingBody{}
	request := httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", body)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusTooManyRequests || recorder.Header().Get("Retry-After") != "" {
		t.Fatalf("status=%d retry=%q body=%s", recorder.Code, recorder.Header().Get("Retry-After"), recorder.Body.String())
	}
	if downstream.Load() != 1 || body.reads.Load() != 0 {
		t.Fatalf("denial downstream=%d body_reads=%d", downstream.Load(), body.reads.Load())
	}
	decisionAfter, err := controller.limiter.Check("7")
	if err != nil || decisionAfter.GlobalCount != decisionBefore.GlobalCount || decisionAfter.UserCount != decisionBefore.UserCount {
		t.Fatalf("concurrency denial touched RPM: before=%#v after=%#v err=%v", decisionBefore, decisionAfter, err)
	}

	close(release)
	<-finished
	if recorder := call(handler, http.MethodPost, "/v1/chat/completions"); recorder.Code != http.StatusNoContent {
		t.Fatalf("admission after release status=%d body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestMiddlewareRPMCapacityOmitsRetryAfter(t *testing.T) {
	config := generousRPMConfig()
	config.MaxUserKeys = 1
	controller := newTestController(t, config, fixedUserLimits(5), nil)
	middleware, err := NewMiddleware(controller, func(request *http.Request) (int64, error) {
		return strconv.ParseInt(request.Header.Get("X-Test-User"), 10, 64)
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := middleware.Wrap(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte("ok"))
	}))
	request := httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", nil)
	request.Header.Set("X-Test-User", "1")
	first := httptest.NewRecorder()
	handler.ServeHTTP(first, request)
	if first.Code != http.StatusOK {
		t.Fatalf("first status=%d body=%s", first.Code, first.Body.String())
	}
	request = httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", nil)
	request.Header.Set("X-Test-User", "2")
	second := httptest.NewRecorder()
	handler.ServeHTTP(second, request)
	if second.Code != http.StatusTooManyRequests || second.Header().Get("Retry-After") != "" {
		t.Fatalf("capacity status=%d retry=%q body=%s", second.Code, second.Header().Get("Retry-After"), second.Body.String())
	}
}

func TestAdmissionCountersUseTheWinningLimit(t *testing.T) {
	for _, want := range []string{"user_concurrency", "global_rpm", "user_rpm", "charity_user_rpm", "rpm_capacity"} {
		t.Run(want, func(t *testing.T) {
			cfg := testRPMConfig()
			cfg.PerUserLimit = 1
			charity := want == "charity_user_rpm"
			if charity {
				// Exhaust both user caps. The charity check takes precedence.
				cfg.CharityPerUserLimit = 1
			}
			first := int64(7)
			switch want {
			case "global_rpm":
				cfg.GlobalLimit = 1
				first = 8
			case "rpm_capacity":
				cfg.MaxUserKeys = 1
				first = 8
			}
			middleware, controller := newTestMiddleware(t, cfg, fixedUserLimits(1), newFakeClock())
			reservation, _, err := controller.AdmitModel(t.Context(), first, charity)
			if err != nil {
				t.Fatal(err)
			}
			if want == "user_concurrency" {
				defer reservation.Release()
			} else {
				reservation.Commit()
			}
			next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("denial reached handler") })
			gate := middleware.WrapClassified(next, func(r *http.Request) (*http.Request, bool, func(), error) {
				return r, charity, nil, nil
			})
			perf := observability.NewPerformance()
			result := call(perf.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				observability.MarkInferenceIdentity(r.Context())
				gate.ServeHTTP(w, r)
			})), http.MethodPost, "/v1/chat/completions")
			got := perf.Drain()[0].Chat
			if result.Code != 429 || strings.Contains(result.Body.String(), want) || got == nil ||
				got.Attempts != 0 || len(got.BeforeAttempt429) != 1 || got.BeforeAttempt429[want] != 1 {
				t.Fatalf("status=%d, counters=%+v", result.Code, got)
			}
		})
	}
}

func TestMiddlewareCommitOnBodyBytesReleaseWithout(t *testing.T) {
	middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)

	wroteBody := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte("answer"))
	})
	handler := middleware.Wrap(wroteBody)
	if recorder := call(handler, http.MethodPost, "/v1/chat/completions"); recorder.Code != http.StatusOK {
		t.Fatalf("status=%d", recorder.Code)
	}
	if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 1 || decision.UserCount != 1 {
		t.Fatalf("body write must commit the reservation: %#v %v", decision, err)
	}

	noBody := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(http.StatusNoContent)
	})
	middleware2, controller2 := newTestMiddleware(t, testRPMConfig(), nil, nil)
	handler2 := middleware2.Wrap(noBody)
	if recorder := call(handler2, http.MethodPost, "/v1/chat/completions"); recorder.Code != http.StatusNoContent {
		t.Fatalf("status=%d", recorder.Code)
	}
	if decision, err := controller2.limiter.Check("7"); err != nil || decision.GlobalCount != 0 || decision.UserCount != 0 {
		t.Fatalf("no-output request must release the reservation: %#v %v", decision, err)
	}
}

func TestMiddlewareClientCancelReleasesBeforeAnyByte(t *testing.T) {
	var downstreamStarted atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		downstreamStarted.Add(1)
		<-request.Context().Done()
		// No byte was ever written: the reservation must be released.
	})
	middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)
	handler := middleware.Wrap(next)

	ctx, cancel := context.WithCancel(context.Background())
	request := httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", nil)
	request = request.WithContext(ctx)
	recorder := httptest.NewRecorder()
	go func() {
		for downstreamStarted.Load() == 0 {
			time.Sleep(time.Millisecond)
		}
		cancel()
	}()
	handler.ServeHTTP(recorder, request)
	if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 0 {
		t.Fatalf("cancel before bytes must release: %#v %v", decision, err)
	}
}

func TestMiddlewareHoldsPermitAfterFirstFlushedByteUntilTerminal(t *testing.T) {
	for _, terminal := range []string{"handler return", "client cancel"} {
		t.Run(terminal, func(t *testing.T) {
			started := make(chan struct{})
			releaseHandler := make(chan struct{})
			firstDone := make(chan struct{})
			var downstream atomicCount
			next := http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				callNumber := downstream.Load() + 1
				downstream.Add(1)
				_, _ = writer.Write([]byte("data: first\n\n"))
				writer.(http.Flusher).Flush()
				if callNumber != 1 {
					return
				}
				close(started)
				if terminal == "client cancel" {
					<-request.Context().Done()
					return
				}
				<-releaseHandler
			})
			middleware, controller := newTestMiddleware(t, generousRPMConfig(), fixedUserLimits(1), nil)
			handler := middleware.Wrap(next)

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			request := httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", nil).WithContext(ctx)
			go func() {
				handler.ServeHTTP(httptest.NewRecorder(), request)
				close(firstDone)
			}()
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("first flushed frame was not observed")
			}

			// A flushed response frame commits RPM accounting, but the single
			// concurrency permit remains occupied until the logical handler exits.
			second := call(handler, http.MethodPost, "/v1/chat/completions")
			if second.Code != http.StatusTooManyRequests || second.Header().Get("Retry-After") != "" || downstream.Load() != 1 {
				t.Fatalf("parallel status=%d retry=%q downstream=%d body=%s", second.Code,
					second.Header().Get("Retry-After"), downstream.Load(), second.Body.String())
			}
			if terminal == "client cancel" {
				cancel()
			} else {
				close(releaseHandler)
			}
			select {
			case <-firstDone:
			case <-time.After(2 * time.Second):
				t.Fatal("first logical request did not terminate")
			}

			third := call(handler, http.MethodPost, "/v1/chat/completions")
			if third.Code != http.StatusOK || downstream.Load() != 2 {
				t.Fatalf("post-terminal status=%d downstream=%d body=%s", third.Code, downstream.Load(), third.Body.String())
			}
			controller.userConcurrency.mu.Lock()
			activeUsers := len(controller.userConcurrency.users)
			controller.userConcurrency.mu.Unlock()
			if activeUsers != 0 {
				t.Fatalf("terminal path leaked %d active concurrency users", activeUsers)
			}
		})
	}
}

func TestMiddlewareCanceledContextBeforeAdmitWritesNothing(t *testing.T) {
	var downstreamCalls atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		downstreamCalls.Add(1)
		_, _ = writer.Write([]byte("ok"))
	})
	middleware, _ := newTestMiddleware(t, testRPMConfig(), nil, nil)
	handler := middleware.Wrap(next)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	request := httptest.NewRequest(http.MethodPost, "https://gateway.example/v1/chat/completions", nil)
	request = request.WithContext(ctx)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Body.Len() != 0 || recorder.Header().Get("Cache-Control") != "" || downstreamCalls.Load() != 0 {
		t.Fatalf("canceled request must abort silently: body=%q cache=%q calls=%d", recorder.Body.String(), recorder.Header().Get("Cache-Control"), downstreamCalls.Load())
	}
}

func TestMiddlewarePanicReleasesOrCommitsByBytes(t *testing.T) {
	t.Run("panic without bytes releases", func(t *testing.T) {
		middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)
		next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			panic("boom")
		})
		handler := middleware.Wrap(next)
		func() {
			defer func() { _ = recover() }()
			call(handler, http.MethodPost, "/v1/chat/completions")
		}()
		if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 0 {
			t.Fatalf("panic without output must release: %#v %v", decision, err)
		}
		// The budget is usable again.
		if _, _, err := controller.Admit(context.Background(), 7); err != nil {
			t.Fatalf("admit after panic release: %v", err)
		}
	})

	t.Run("panic after bytes commits", func(t *testing.T) {
		middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)
		next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
			_, _ = writer.Write([]byte("partial"))
			panic("boom-after-write")
		})
		handler := middleware.Wrap(next)
		func() {
			defer func() { _ = recover() }()
			call(handler, http.MethodPost, "/v1/chat/completions")
		}()
		if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 1 {
			t.Fatalf("panic after bytes must commit: %#v %v", decision, err)
		}
	})
}

func TestMiddlewareClosedControllerFailsClosed(t *testing.T) {
	var downstreamCalls atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		downstreamCalls.Add(1)
		_, _ = writer.Write([]byte("ok"))
	})
	middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)
	handler := middleware.Wrap(next)
	if err := controller.Close(); err != nil {
		t.Fatal(err)
	}
	recorder := call(handler, http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusServiceUnavailable || downstreamCalls.Load() != 0 {
		t.Fatalf("closed controller must fail closed: status=%d calls=%d body=%s", recorder.Code, downstreamCalls.Load(), recorder.Body.String())
	}
	var envelope httperr.Envelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil || envelope.Error.Code != httperr.CodeServiceUnavailable {
		t.Fatalf("unexpected envelope: %#v err=%v", envelope, err)
	}
}

func TestMiddlewareWithoutIdentityFailsClosed(t *testing.T) {
	var downstreamCalls atomicCount
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		downstreamCalls.Add(1)
		httperr.WriteError(writer, httperr.New(httperr.CodeUnauthorized, "authentication required"))
	})
	controller := newTestController(t, testRPMConfig(), nil, nil)
	middleware, err := NewMiddleware(controller, func(_ *http.Request) (int64, error) {
		return 0, http.ErrNoCookie
	})
	if err != nil {
		t.Fatal(err)
	}
	recorder := call(middleware.Wrap(next), http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusServiceUnavailable || downstreamCalls.Load() != 0 {
		t.Fatalf("identity failure must fail closed: status=%d calls=%d", recorder.Code, downstreamCalls.Load())
	}
	if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 0 {
		t.Fatalf("identity failure must not consume budget: %#v %v", decision, err)
	}
}

func TestMiddlewareNilWiring(t *testing.T) {
	if _, err := NewMiddleware(nil, func(*http.Request) (int64, error) { return 1, nil }); err == nil {
		t.Fatal("nil controller must be rejected")
	}
	controller := newTestController(t, testRPMConfig(), nil, nil)
	if _, err := NewMiddleware(controller, nil); err == nil {
		t.Fatal("nil identity resolver must be rejected")
	}
	middleware, err := NewMiddleware(controller, func(*http.Request) (int64, error) { return 1, nil })
	if err != nil {
		t.Fatal(err)
	}
	recorder := call(middleware.Wrap(nil), http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("nil next must fail closed: status=%d", recorder.Code)
	}
}

func TestMiddlewareTrackerPreservesFlusherAndResponseController(t *testing.T) {
	middleware, controller := newTestMiddleware(t, testRPMConfig(), nil, nil)
	next := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		// The streaming connector asserts http.Flusher directly...
		flusher, ok := writer.(http.Flusher)
		if !ok {
			t.Error("tracker must satisfy the direct http.Flusher assertion")
			return
		}
		// ...and the shared code path uses ResponseController for flush.
		controller := http.NewResponseController(writer)
		if err := controller.Flush(); err != nil {
			t.Errorf("ResponseController flush: %v", err)
		}
		flusher.Flush()
		_, _ = writer.Write([]byte("frame"))
	})
	recorder := call(middleware.Wrap(next), http.MethodPost, "/v1/chat/completions")
	if recorder.Code != http.StatusOK || recorder.Body.String() != "frame" {
		t.Fatalf("status=%d body=%q", recorder.Code, recorder.Body.String())
	}
	if decision, err := controller.limiter.Check("7"); err != nil || decision.GlobalCount != 1 {
		t.Fatalf("bytes via tracked writer must commit: %#v %v", decision, err)
	}
}

type atomicCount struct{ value atomic.Int64 }

func (c *atomicCount) Add(delta int64) { c.value.Add(delta) }
func (c *atomicCount) Load() int64     { return c.value.Load() }
