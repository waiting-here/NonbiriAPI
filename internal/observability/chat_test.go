package observability

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

const chatEndpoint = "/v1/chat/completions"

func inferenceWithAttempts(n int64) *inferenceSample {
	sample := &inferenceSample{}
	for range n {
		sample.markAttempt(0)
	}
	return sample
}

func TestChatFinalErrorsPartitionBySourceAndStage(t *testing.T) {
	for status, code := range map[int]string{
		401: httperr.CodeUnauthorized,
		404: httperr.CodeNotFound,
		429: httperr.CodeRateLimited,
		500: httperr.CodeInternal,
		502: httperr.CodeUpstream,
		503: httperr.CodeServiceUnavailable,
	} {
		p := NewPerformance()
		for _, which := range []string{"anonymous", "verified", "local-after", "provider", "opaque", "retry-success"} {
			handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w = httperr.WithLanguage(w, "en")
				if which != "anonymous" {
					MarkInferenceIdentity(r.Context())
				}
				if which == "local-after" || which == "provider" || which == "retry-success" {
					MarkInferenceAttempt(r.Context(), 0)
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
					MarkInferenceAttempt(r.Context(), 0)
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
		want := InferenceResponses{Total: 5, BeforeIdentity: 1, BeforeAttempt: 1, AfterAttempt: 1, Upstream: 1, Unclassified: 1}
		if status == http.StatusBadGateway {
			// CodeUpstream always carries an upstream origin. Without a
			// connector attempt it cannot be attributed to a provider.
			want = InferenceResponses{Total: 5, Upstream: 2, Unclassified: 3}
		}
		if got.Other5xxResponses != nil || got.Other5xxFailures != nil || got.Attempts != 4 || got.AttemptedRequests != 3 || len(got.Responses) != 1 || got.Responses[status] == nil || *got.Responses[status] != want {
			t.Fatalf("status %d: %+v, buckets %+v", status, got, got.Responses[status])
		}
		if status == 503 {
			if !maps.Equal(got.BeforeAttempt503, map[string]int64{"service_unavailable": 1}) {
				t.Fatal(got.BeforeAttempt503)
			}
		} else if got.BeforeAttempt503 != nil {
			t.Fatalf("unexpected 503 codes for status %d: %v", status, got.BeforeAttempt503)
		}
	}
}

func TestSlowEmbeddingRequestsCountOnceAtCompletion(t *testing.T) {
	p := NewPerformance()
	key := performanceKey{embeddingsPath, http.MethodPost}
	finish := p.beginSample(key)
	if row := p.Drain()[0]; row.Embeddings != nil || row.Completed != 0 {
		t.Fatalf("reported an active request: %+v", row)
	}
	sample := inferenceWithAttempts(3)
	finish(20*time.Second, 20*time.Second, performanceResult{inference: sample, status: 200})
	for _, tc := range []struct {
		elapsed, first   time.Duration
		status           int
		attempts         int64
		failed, canceled bool
	}{
		{20*time.Second - 1, 0, 0, 0, true, true},
		{30*time.Second - 1, 20*time.Second - 1, 503, 0, true, true},
		{30 * time.Second, 30 * time.Second, 0, 2, false, true},
		{time.Minute - 1, 49 * time.Second, 400, 0, false, false},
		{time.Minute, time.Second, 500, 1, true, false},
		{2*time.Minute - 1, 20 * time.Second, 200, 1, false, true},
		{2 * time.Minute, 2 * time.Minute, 0, 0, true, true},
		{24 * time.Hour, 0, 200, 1, false, false},
	} {
		inference := inferenceWithAttempts(tc.attempts)
		p.beginSample(key)(tc.elapsed, tc.first, performanceResult{inference: inference, status: tc.status, failed: tc.failed, canceled: tc.canceled})
	}
	row := p.Drain()[0]
	if row.Completed != 9 || row.ServerErrors != 4 || row.Canceled != 5 || row.CanceledServerErrors == nil || *row.CanceledServerErrors != 3 || row.Embeddings == nil || row.Embeddings.Attempts != 8 || row.Embeddings.NoStatus != 3 {
		t.Fatalf("changed existing totals: %+v, %+v", row, row.Embeddings)
	}
	raw, err := json.Marshal(row.Embeddings)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Buckets map[string]map[string]int64 `json:"slow_by_elapsed"`
	}
	if err = json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]map[string]int64{
		"20s-30s": {
			"total": 2, "connector_attempts": 3, "retried_requests": 1,
			"status_200": 1, "status_5xx": 1, "before_attempt": 1, "first_response_ge_20s": 1,
			"canceled":      1,
			"server_errors": 1, "canceled_server_errors": 1,
		},
		"30s-60s": {
			"total": 2, "connector_attempts": 2, "retried_requests": 1,
			"status_4xx": 1, "before_attempt": 1,
			"no_status": 1, "first_response_ge_20s": 1,
			"canceled": 1, "canceled_server_errors": 0,
		},
		"60s-120s": {
			"total": 2, "connector_attempts": 2,
			"status_200": 1, "status_5xx": 1, "first_response_ge_20s": 1,
			"server_errors": 1,
			"canceled":      1, "canceled_server_errors": 0,
		},
		"120s+": {
			"total": 2, "connector_attempts": 1,
			"status_200": 1, "before_attempt": 1,
			"no_status":     1,
			"canceled":      1,
			"server_errors": 1, "canceled_server_errors": 1,
		},
	}
	if !maps.EqualFunc(got.Buckets, want, maps.Equal) {
		t.Fatalf("slow embedding buckets: %s", raw)
	}

	p.beginSample(key)(time.Second, time.Second, performanceResult{inference: &inferenceSample{}, status: 200})
	p.beginSample(performanceKey{chatPath, http.MethodPost})(time.Hour, time.Hour, performanceResult{inference: &inferenceSample{}, status: 503, failed: true})
	p.beginSample(performanceKey{embeddingsPath, http.MethodGet})(time.Hour, time.Hour, performanceResult{status: 405})
	raw, err = json.Marshal(p.Drain())
	if err != nil || strings.Contains(string(raw), "slow_by_elapsed") {
		t.Fatalf("wrong route or window: %s, %v", raw, err)
	}
}

func TestSlowEmbeddingDeliverySurvivesAnErrorAfterHeaders(t *testing.T) {
	p := NewPerformance()
	key := performanceKey{embeddingsPath, http.MethodPost}
	for _, status := range []int{200, 202, 302, 399, 400, 499, 500, 599, 600, 0} {
		sample := inferenceWithAttempts(1)
		p.beginSample(key)(2*time.Minute, time.Second, performanceResult{inference: sample, status: status, failed: status == 200 || status >= 500})
	}
	slow := p.Drain()[0].Embeddings.SlowByElapsed["120s+"]
	if slow.Total != 10 || slow.Status200 != 1 ||
		slow.Status4xx != 2 || slow.Status5xx != 2 || slow.OtherStatus != 4 || slow.NoStatus != 1 ||
		slow.ServerErrors != 4 || slow.Attempts != 10 || slow.Retried != 0 {
		t.Fatalf("unexpected delivery partition: %+v", slow)
	}
}

func TestInferenceCancellationSecondsUseCompletedRequests(t *testing.T) {
	p := NewPerformance()
	key := performanceKey{embeddingsPath, http.MethodPost}
	finish := p.beginSample(key)
	inFlight := inferenceWithAttempts(2)
	if row := p.Drain()[0]; row.Completed != 0 || row.Canceled != 0 || row.Embeddings != nil {
		t.Fatal("reported cancellation before completion")
	}
	finish(19999*time.Millisecond, 0, performanceResult{inference: inFlight, canceled: true})

	for _, tc := range []struct {
		elapsed  time.Duration
		attempts int64
		canceled bool
	}{
		{0, 0, true}, {999 * time.Millisecond, 1, true}, {time.Second, 0, true},
		{9*time.Second - time.Nanosecond, 1, true}, {9 * time.Second, 0, true},
		{9999 * time.Millisecond, 2, true}, {10 * time.Second, 1, true},
		{19 * time.Second, 0, true}, {19 * time.Second, 2, true},
		{29999 * time.Millisecond, 1, true}, {30 * time.Second, 0, true}, {24 * time.Hour, 3, true},
		{19 * time.Second, 1, false},
	} {
		sample := inferenceWithAttempts(tc.attempts)
		p.beginSample(key)(tc.elapsed, 0, performanceResult{inference: sample, canceled: tc.canceled})
	}
	row := p.Drain()[0]
	if row.Completed != 14 || row.Canceled != 13 || row.Embeddings == nil || row.Embeddings.AttemptedRequests != 9 || row.Embeddings.Attempts != 14 {
		t.Fatalf("changed existing totals: %+v, %+v", row, row.Embeddings)
	}
	raw, err := json.Marshal(row.Embeddings)
	if err != nil {
		t.Fatal(err)
	}
	type counts struct {
		Before int64 `json:"before_attempt"`
		After  int64 `json:"after_attempt"`
	}
	var got struct {
		Buckets map[string]counts `json:"canceled_by_elapsed"`
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	expected := map[string]counts{
		"0s": {1, 1}, "1s": {1, 0}, "8s": {0, 1}, "9s": {1, 1}, "10s": {0, 1},
		"19s": {1, 2}, "29s": {0, 1}, "30s+": {1, 1},
	}
	if !maps.Equal(got.Buckets, expected) {
		t.Fatalf("cancellation partition: %s", raw)
	}
	p.beginSample(key)(time.Second, 0, performanceResult{inference: &inferenceSample{}})
	raw, err = json.Marshal(p.Drain())
	if err != nil || strings.Contains(string(raw), "canceled_by_elapsed") {
		t.Fatalf("carried data into a clean window: %s, %v", raw, err)
	}
}

func TestInferenceCancellationWrapUsesOuterContext(t *testing.T) {
	p := NewPerformance()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	expired, stop := context.WithDeadline(t.Context(), time.Unix(1, 0))
	defer stop()
	for _, path := range []string{chatPath, embeddingsPath} {
		r := httptest.NewRequestWithContext(expired, http.MethodPost, path+"?secret=private", nil)
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkInferenceAttempt(r.Context(), 0)
			MarkInferenceAttempt(r.Context(), 0)
			w.WriteHeader(http.StatusBadGateway)
		})).ServeHTTP(httptest.NewRecorder(), r)
	}
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cancel()
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodPost, embeddingsPath, nil))
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, stop := context.WithCancel(r.Context())
		stop()
		w.WriteHeader(499)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, chatPath, nil))
	rows := p.Drain()
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	for _, row := range rows {
		raw, err := json.Marshal(row)
		if err != nil || strings.Contains(string(raw), "private") {
			t.Fatalf("bad aggregate: %s, %v", raw, err)
		}
		if row.Completed != 2 || row.ServerErrors != 1 || row.Deadlines != 1 || row.CanceledServerErrors == nil || *row.CanceledServerErrors != 1 {
			t.Fatal(row)
		}
		inference, want := row.Chat, int64(1)
		if row.Route == embeddingsPath {
			inference, want = row.Embeddings, 2
		}
		if inference == nil {
			t.Fatal(row)
		}
		var totals InferenceCancellations
		for _, bucket := range inference.CanceledByElapsed {
			totals.BeforeAttempt += bucket.BeforeAttempt
			totals.AfterAttempt += bucket.AfterAttempt
		}
		if row.Canceled != want || totals.BeforeAttempt != want-1 || totals.AfterAttempt != 1 {
			t.Fatalf("wrong route or stage: %s", raw)
		}
	}
}

func TestChatOtherServerErrorsCompareExactStatusBeforeGrouping(t *testing.T) {
	p := NewPerformance()
	for _, pair := range [][2]int{{522, 522}, {522, 524}, {200, 522}, {0, 504}, {501, 501}, {599, 599}, {499, 499}, {600, 600}} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkInferenceIdentity(r.Context())
			MarkInferenceAttempt(r.Context(), 0)
			sent, recorded := pair[0], pair[1]
			if sent == 522 {
				httperr.WriteUpstreamError(w, httperr.New(httperr.CodeUpstream, "stub"), sent)
			} else if sent != 0 {
				w.WriteHeader(sent)
			}
			MarkInferenceFailure(r.Context(), recorded)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint, nil))
	}
	rows := p.Drain()
	if len(rows) != 1 || rows[0].Completed != 8 || rows[0].Chat == nil {
		t.Fatal(rows)
	}
	got := rows[0].Chat
	wantSent := InferenceResponses{Total: 4, Upstream: 2, Unclassified: 2}
	wantRecorded := InferenceFailureDelivery{Total: 6, SameStatus: 3, OtherStatus: 1, AfterOK: 1, NoStatus: 1}
	if len(got.Responses) != 0 || got.Other5xxResponses == nil || *got.Other5xxResponses != wantSent ||
		len(got.RecordedFailures) != 0 || got.Other5xxFailures == nil || *got.Other5xxFailures != wantRecorded {
		t.Fatalf("sent=%+v recorded=%+v individual=%+v", got.Other5xxResponses, got.Other5xxFailures, got)
	}
}

func TestChatRecordedFailuresPartitionByFirstHTTPStatus(t *testing.T) {
	p := NewPerformance()
	for _, sent := range []int{502, 200, 503, 0} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkInferenceIdentity(r.Context())
			MarkInferenceAttempt(r.Context(), 0)
			if sent != 0 {
				w.WriteHeader(sent)
			}
			MarkInferenceFailure(r.Context(), http.StatusBadGateway)
			MarkInferenceFailure(r.Context(), http.StatusServiceUnavailable)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint, nil))
	}
	rows := p.Drain()
	if len(rows) != 1 || rows[0].Completed != 4 || rows[0].Chat == nil {
		t.Fatal(rows)
	}
	got := rows[0].Chat
	want := InferenceFailureDelivery{Total: 4, SameStatus: 1, AfterOK: 1, NoStatus: 1, OtherStatus: 1}
	if len(got.RecordedFailures) != 1 || got.RecordedFailures[502] == nil || *got.RecordedFailures[502] != want {
		t.Fatalf("recorded failures: %+v", got.RecordedFailures)
	}
	if len(got.Responses) != 2 || got.Responses[502] == nil || *got.Responses[502] != (InferenceResponses{Total: 1, Unclassified: 1}) ||
		got.Responses[503] == nil || got.Responses[503].Total != 1 || got.NoStatus != 1 {
		t.Fatalf("wire statuses: %+v", got)
	}
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkInferenceFailure(r.Context(), 418)
		MarkInferenceFailure(r.Context(), 200)
		w.WriteHeader(200)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint, nil))
	if len(got.RecordedFailures) != 1 || *got.RecordedFailures[502] != want || p.Drain()[0].Chat.RecordedFailures != nil {
		t.Fatal("unexpected status or a previous window leaked into a new sample")
	}
}

func TestNotFoundDeliveryStaysWithItsInferenceRoute(t *testing.T) {
	p := NewPerformance()
	for _, tc := range []struct {
		path string
		sent int
	}{
		{chatEndpoint, http.StatusOK},
		{embeddingsPath, 0},
		{imageGenerationsPath, http.StatusConflict},
	} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkInferenceIdentity(r.Context())
			MarkInferenceAttempt(r.Context(), 0)
			if tc.sent != 0 {
				w.WriteHeader(tc.sent)
			}
			MarkInferenceFailure(r.Context(), http.StatusNotFound)
			MarkInferenceFailure(r.Context(), http.StatusBadGateway)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", tc.path, nil))
	}
	rows := p.Drain()
	if len(rows) != 3 {
		t.Fatal(rows)
	}
	for _, row := range rows {
		var got *InferencePerformance
		want := InferenceFailureDelivery{Total: 1}
		switch row.Route {
		case chatEndpoint:
			got, want.AfterOK = row.Chat, 1
		case embeddingsPath:
			got, want.NoStatus = row.Embeddings, 1
		case imageGenerationsPath:
			got, want.OtherStatus = row.ImageGenerations, 1
		default:
			t.Fatalf("unexpected route: %s", row.Route)
		}
		if got == nil || row.Completed != 1 || len(got.Responses) != 0 || got.Other5xxResponses != nil ||
			len(got.RecordedFailures) != 1 || got.RecordedFailures[404] == nil || *got.RecordedFailures[404] != want ||
			got.Other5xxFailures != nil || got.NoStatus != want.NoStatus {
			t.Fatalf("%s: %+v, want only recorded 404 %+v", row.Route, got, want)
		}
	}
}

type refusedRejectionWriter struct{ http.ResponseWriter }

func (w refusedRejectionWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w refusedRejectionWriter) BeforeHTTPError(int, string) error {
	return errors.New("rejection unavailable")
}

func TestBeforeAttempt503UsesOnlyTheFinalValidatedCode(t *testing.T) {
	p := NewPerformance()
	for _, mode := range []string{"unbound", "rewritten", "maintenance", "discord", "unknown", "late", "attempted", "anonymous", "untrusted"} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if mode != "anonymous" {
				MarkInferenceIdentity(r.Context())
			}
			code := httperr.CodeUnboundModel
			switch mode {
			case "rewritten":
				// Both the original response and its replacement are HTTP 503.
				w = refusedRejectionWriter{w}
			case "maintenance":
				code = httperr.CodeMaintenance
			case "discord":
				code = httperr.CodeDiscordAccessUnavailable
			case "unknown":
				httperr.ReportErrorSource(w, 503, httperr.SourcePlatform, "private-future-code")
				w.WriteHeader(503)
				return
			case "untrusted":
				w.Header().Set("X-Error-Code", code)
				w.WriteHeader(503)
				return
			case "late":
				w.WriteHeader(200)
			case "attempted":
				MarkInferenceAttempt(r.Context(), 0)
			}
			httperr.WriteError(httperr.WithLanguage(w, "zh"), httperr.New(code, "private-message"))
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint+"?private-input", nil))
	}
	got := p.Drain()[0].Chat
	want := map[string]int64{"unbound_model": 1, "service_unavailable": 1, "maintenance": 1, "discord_access_unavailable": 1, "other": 1}
	buckets := InferenceResponses{Total: 8, BeforeAttempt: 5, BeforeIdentity: 1, AfterAttempt: 1, Unclassified: 1}
	if got == nil || !maps.Equal(got.BeforeAttempt503, want) || got.Responses[503] == nil || *got.Responses[503] != buckets {
		t.Fatalf("before-attempt codes or partition: %+v", got)
	}
	data, err := json.Marshal(got)
	if err != nil || strings.Contains(string(data), "private-") {
		t.Fatalf("unexpected data in performance counters: %s, %v", data, err)
	}
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", chatEndpoint, nil))
	if p.Drain()[0].Chat.BeforeAttempt503 != nil {
		t.Fatal("previous window leaked into the next sample")
	}
}

func TestChatSourceFollowsRewrittenStatusAndCompletionWindow(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkInferenceIdentity(r.Context())
		MarkInferenceAttempt(r.Context(), 0)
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
		MarkInferenceIdentity(r.Context())
		MarkInferenceAttempt(r.Context(), 0)
	}))
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, pair := range [][2]string{{"POST", chatEndpoint}, {"GET", chatEndpoint}, {"POST", "/v1/embeddings"}, {"GET", "/v1/embeddings"}} {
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
		if pair[0] == "POST" && pair[1] == "/v1/embeddings" {
			if row.Embeddings == nil || row.Embeddings.NoStatus != 1 || row.Embeddings.Attempts != 1 || len(row.Embeddings.Responses) != 0 {
				t.Fatal(row.Embeddings)
			}
		} else if row.Embeddings != nil {
			t.Fatal(row)
		}
	}
}

func TestImageGenerationPerformanceSeparatesAttemptsFromRequests(t *testing.T) {
	const path = "/v1/images/generations"
	p := NewPerformance()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkInferenceIdentity(r.Context())
		switch r.URL.Query().Get("case") {
		case "blocked":
			httperr.WriteError(w, httperr.New(httperr.CodeUnboundModel, "private"))
		case "upstream":
			MarkInferenceAttempt(r.Context(), 0)
			MarkInferenceAttempt(r.Context(), 0)
			MarkInferenceFailure(r.Context(), 503)
			httperr.WriteUpstreamError(w, httperr.New(httperr.CodeUpstream, "private"), 503)
			cancel()
		default:
			w.WriteHeader(503)
		}
	}))
	for _, target := range []string{path + "?case=blocked", path + "?case=private", path + "/other", chatEndpoint, embeddingsPath} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", target, nil))
	}
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, "POST", path+"?case=upstream", nil))
	rows, all := p.drain()
	if all.Completed != 7 {
		t.Fatal(all)
	}
	var got *InferencePerformance
	for _, row := range rows {
		raw, err := json.Marshal(row)
		if err != nil || strings.Contains(string(raw), "private") {
			t.Fatalf("unexpected performance row: %s, %v", raw, err)
		}
		var fields struct {
			Images *InferencePerformance `json:"image_generations"`
		}
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		if row.Route == path && row.Method == "POST" {
			if row.Completed != 3 || row.ServerErrors != 3 || row.Canceled != 1 || row.Chat != nil || row.Embeddings != nil {
				t.Fatal(row)
			}
			got = fields.Images
		} else if fields.Images != nil {
			t.Fatalf("image counts on %s %s", row.Method, row.Route)
		}
	}
	want := InferenceResponses{Total: 3, BeforeAttempt: 1, Upstream: 1, Unclassified: 1}
	if got == nil || got.Attempts != 2 || got.AttemptedRequests != 1 || got.Responses[503] == nil || *got.Responses[503] != want ||
		!maps.Equal(got.BeforeAttempt503, map[string]int64{"unbound_model": 1}) || len(got.SlowByElapsed) != 0 {
		t.Fatalf("image generation responses: %+v", got)
	}
	if failure := got.RecordedFailures[503]; failure == nil || *failure != (InferenceFailureDelivery{Total: 1, SameStatus: 1}) {
		t.Fatal(failure)
	}
	var counts InferenceCancellations
	for _, bucket := range got.CanceledByElapsed {
		counts.BeforeAttempt += bucket.BeforeAttempt
		counts.AfterAttempt += bucket.AfterAttempt
	}
	if counts != (InferenceCancellations{AfterAttempt: 1}) {
		t.Fatal(counts)
	}
}

func TestEmbeddingsAndChatReportSeparateAttemptsAndDelivery(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkInferenceIdentity(r.Context())
		if r.URL.Path == chatEndpoint {
			httperr.WriteError(w, httperr.New(httperr.CodeServiceUnavailable, "stub"))
			return
		}
		if r.URL.Query().Get("case") == "blocked" {
			httperr.WriteError(w, httperr.New(httperr.CodeUnboundModel, "stub"))
			return
		}
		MarkInferenceAttempt(r.Context(), 0)
		MarkInferenceAttempt(r.Context(), 0)
		MarkInferenceFailure(r.Context(), 500)
		MarkInferenceFailure(r.Context(), 502)
		httperr.WriteUpstreamError(w, httperr.New(httperr.CodeUpstream, "stub"), 500)
	}))
	for _, path := range []string{chatEndpoint, "/v1/embeddings?case=blocked", "/v1/embeddings?secret=never-counted", "/v1/embeddings/extra", "/v1/responses"} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path, nil))
	}
	rows, totals := p.drain()
	var chat, vectors *InferencePerformance
	if totals.Completed != 5 {
		t.Fatal(totals)
	}
	for _, row := range rows {
		if row.Route == chatEndpoint {
			chat = row.Chat
		} else if row.Chat != nil {
			t.Fatalf("chat counted on %s", row.Route)
		}
		if row.Route == "/v1/embeddings" {
			vectors = row.Embeddings
			if row.Completed != 2 || row.ServerErrors != 2 {
				t.Fatal(row)
			}
		} else if row.Embeddings != nil {
			t.Fatalf("embeddings counted on %s", row.Route)
		}
	}
	pre := InferenceResponses{Total: 1, BeforeAttempt: 1}
	up := InferenceResponses{Total: 1, Upstream: 1}
	failure := InferenceFailureDelivery{Total: 1, SameStatus: 1}
	if chat == nil || chat.Attempts != 0 || len(chat.Responses) != 1 || chat.Responses[503] == nil || *chat.Responses[503] != pre || len(chat.RecordedFailures) != 0 {
		t.Fatalf("chat: %+v", chat)
	}
	if vectors == nil || vectors.Attempts != 2 || vectors.AttemptedRequests != 1 || len(vectors.Responses) != 2 ||
		vectors.Responses[503] == nil || *vectors.Responses[503] != pre ||
		vectors.Responses[500] == nil || *vectors.Responses[500] != up ||
		len(vectors.RecordedFailures) != 1 || vectors.RecordedFailures[500] == nil || *vectors.RecordedFailures[500] != failure {
		t.Fatalf("embeddings: %+v", vectors)
	}
	if !maps.Equal(chat.BeforeAttempt503, map[string]int64{"service_unavailable": 1}) ||
		!maps.Equal(vectors.BeforeAttempt503, map[string]int64{"unbound_model": 1}) {
		t.Fatalf("503 codes crossed routes: %v, %v", chat.BeforeAttempt503, vectors.BeforeAttempt503)
	}
	if again := p.Drain(); len(again) != 0 {
		t.Fatal(again)
	}
}
