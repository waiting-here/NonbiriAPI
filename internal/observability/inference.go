package observability

import (
	"context"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

// InferencePerformance belongs to one route and method. Only embeddings
// report SlowByElapsed. Each route uses its own denominator.
// Its denominator is that row's completed requests, not connector attempts.
// All attempts of a request are attributed to the window in which it finishes.
type InferencePerformance struct {
	Attempts            int64                             `json:"connector_attempts"`
	AttemptedRequests   int64                             `json:"attempted_requests"`
	EgressWait          *InferenceEgressWait              `json:"egress_wait,omitempty"`
	LongChats           *LongChatCounts                   `json:"elapsed_ge_20m,omitempty"`
	Retries             *InferenceRetries                 `json:"retries,omitempty"`
	RetryPreviousStatus map[string]int64                  `json:"retry_previous_status,omitempty"`
	NoStatus            int64                             `json:"no_status,omitempty"`
	Responses           map[int]*InferenceResponses       `json:"responses,omitempty"`
	BeforeAttempt429    map[string]int64                  `json:"before_attempt_429,omitempty"`
	BeforeAttempt503    map[string]int64                  `json:"before_attempt_503,omitempty"`
	CanceledByElapsed   map[string]InferenceCancellations `json:"canceled_by_elapsed,omitempty"`
	SlowByElapsed       map[string]SlowEmbeddingCounts    `json:"slow_by_elapsed,omitempty"`
	RecordedFailures    map[int]*InferenceFailureDelivery `json:"recorded_failures,omitempty"`
	Other5xxResponses   *InferenceResponses               `json:"other_5xx_responses,omitempty"`
	Other5xxFailures    *InferenceFailureDelivery         `json:"other_5xx_recorded_failures,omitempty"`
}

// InferenceCancellations partitions the outer request's canceled count by
// elapsed time at handler exit and whether any connector was attempted.
type InferenceCancellations struct {
	BeforeAttempt int64 `json:"before_attempt,omitempty"`
	AfterAttempt  int64 `json:"after_attempt,omitempty"`
}

func (window *InferencePerformance) addCancellation(elapsed time.Duration, attempted bool) {
	// Floor whole seconds, with one overflow bucket to keep the key set bounded.
	bucket := "30s+"
	if elapsed < 30*time.Second {
		bucket = strconv.Itoa(max(0, int(elapsed/time.Second))) + "s"
	}
	if window.CanceledByElapsed == nil {
		window.CanceledByElapsed = make(map[string]InferenceCancellations)
	}
	counts := window.CanceledByElapsed[bucket]
	if attempted {
		counts.AfterAttempt++
	} else {
		counts.BeforeAttempt++
	}
	window.CanceledByElapsed[bucket] = counts
}

// InferenceStatuses partitions requests by the first non-informational HTTP
// status, even when the handler fails or the caller disconnects later.
type InferenceStatuses struct {
	Status200   int64 `json:"status_200,omitempty"`
	Status4xx   int64 `json:"status_4xx,omitempty"`
	Status5xx   int64 `json:"status_5xx,omitempty"`
	OtherStatus int64 `json:"other_status,omitempty"`
	NoStatus    int64 `json:"no_status,omitempty"`
}

func (counts *InferenceStatuses) add(status int) {
	switch {
	case status == 0:
		counts.NoStatus++
	case status == http.StatusOK:
		counts.Status200++
	case status >= 400 && status < 500:
		counts.Status4xx++
	case status >= 500 && status < 600:
		counts.Status5xx++
	default:
		counts.OtherStatus++
	}
}

// InferenceRetries counts completed requests with at least two connector
// entries. The first status, recorded failure and cancellation may overlap.
type InferenceRetries struct {
	Total       int64 `json:"total"`
	ThreeOrMore int64 `json:"three_or_more,omitempty"`
	FourOrMore  int64 `json:"four_or_more,omitempty"`
	InferenceStatuses
	Upstream429     int64 `json:"upstream_429,omitempty"`
	Upstream503     int64 `json:"upstream_503,omitempty"`
	RecordedAfterOK int64 `json:"recorded_after_200,omitempty"`
	Canceled        int64 `json:"canceled,omitempty"`
}

func (window *InferencePerformance) addRetry(result performanceResult, attempts int64, recorded int) {
	if window.Retries == nil {
		window.Retries = &InferenceRetries{}
	}
	counts := window.Retries
	counts.Total++
	if attempts >= 3 {
		counts.ThreeOrMore++
	}
	if attempts >= 4 {
		counts.FourOrMore++
	}
	counts.InferenceStatuses.add(result.status)
	if recorded != 0 && result.status == http.StatusOK {
		counts.RecordedAfterOK++
	}
	if result.canceled {
		counts.Canceled++
	}
}

// LongChatCounts describes chat POSTs whose handler ran at least 20 minutes.
// The first HTTP status, execution deadline, committed logical result and
// outer cancellation are sampled at different times and can overlap.
type LongChatCounts struct {
	Total int64 `json:"total"`
	InferenceStatuses
	RecordedSuccess int64 `json:"recorded_success,omitempty"`
	RecordedAfterOK int64 `json:"recorded_after_200,omitempty"`
	Canceled        int64 `json:"canceled,omitempty"`
	AttemptDeadline int64 `json:"attempt_deadline,omitempty"`
	DeadlineWithOK  int64 `json:"deadline_with_200,omitempty"`
}

func (window *InferencePerformance) addLongChat(result performanceResult, recorded int) {
	if window.LongChats == nil {
		window.LongChats = &LongChatCounts{}
	}
	counts := window.LongChats
	counts.Total++
	counts.InferenceStatuses.add(result.status)
	if result.inference.succeeded.Load() {
		counts.RecordedSuccess++
	}
	if recorded != 0 && result.status == http.StatusOK {
		counts.RecordedAfterOK++
	}
	if result.canceled {
		counts.Canceled++
	}
	if result.inference.attemptDeadline.Load() {
		counts.AttemptDeadline++
		if result.status == http.StatusOK {
			counts.DeadlineWithOK++
		}
	}
}

// InferenceEgressWait counts only requests blocked by an outbound concurrency
// limit. A request may have several waits, including during retries.
type InferenceEgressWait struct {
	Requests     int64 `json:"requests"`
	Waits        int64 `json:"waits"`
	GlobalOnly   int64 `json:"global_only"`
	EndpointOnly int64 `json:"endpoint_only"`
	Both         int64 `json:"both"`
	Interrupted  int64 `json:"interrupted"`
	TotalMS      int64 `json:"total_ms"`
	MaxRequestMS int64 `json:"max_request_ms"`
	AtLeast20s   int64 `json:"requests_ge_20s"`
}

func (window *InferencePerformance) addEgressWait(waits egress.GateWaits) {
	n := waits.Count()
	if n == 0 {
		return
	}
	if window.EgressWait == nil {
		window.EgressWait = &InferenceEgressWait{}
	}
	counts := window.EgressWait
	counts.Requests++
	counts.Waits += n
	counts.GlobalOnly += waits.GlobalOnly
	counts.EndpointOnly += waits.EndpointOnly
	counts.Both += waits.Both
	counts.Interrupted += waits.Interrupted
	ms := waits.Elapsed.Milliseconds()
	counts.TotalMS += ms
	counts.MaxRequestMS = max(counts.MaxRequestMS, ms)
	if waits.Elapsed >= 20*time.Second {
		counts.AtLeast20s++
	}
}

// SlowEmbeddingCounts describes completed POSTs in one elapsed-time range.
// Each request belongs to one range, but its individual flags can overlap.
// FirstResponseAtLeast20s uses the site's first final status, including
// locally generated responses. A request without a status has no such sample.
type SlowEmbeddingCounts struct {
	Total    int64 `json:"total"`
	Attempts int64 `json:"connector_attempts"`
	Retried  int64 `json:"retried_requests,omitempty"`
	InferenceStatuses
	BeforeAttempt           int64 `json:"before_attempt,omitempty"`
	EgressWaitRequests      int64 `json:"egress_wait_requests,omitempty"`
	EgressWaitMS            int64 `json:"egress_wait_ms,omitempty"`
	FirstResponseAtLeast20s int64 `json:"first_response_ge_20s,omitempty"`
	ServerErrors            int64 `json:"server_errors,omitempty"`
	Canceled                int64 `json:"canceled,omitempty"`
	CanceledServerErrors    int64 `json:"canceled_server_errors"`
}

func (window *InferencePerformance) addSlowEmbedding(result performanceResult, elapsed, first time.Duration, attempts int64, waits egress.GateWaits) {
	// Inclusive lower bounds. Keep even extremely long requests in the last bucket.
	var bucket string
	switch {
	case elapsed < 20*time.Second:
		return
	case elapsed < 30*time.Second:
		bucket = "20s-30s"
	case elapsed < time.Minute:
		bucket = "30s-60s"
	case elapsed < 2*time.Minute:
		bucket = "60s-120s"
	default:
		bucket = "120s+"
	}
	if window.SlowByElapsed == nil {
		window.SlowByElapsed = make(map[string]SlowEmbeddingCounts)
	}
	counts := window.SlowByElapsed[bucket]
	counts.Total++
	if waits.Count() > 0 {
		counts.EgressWaitRequests++
		counts.EgressWaitMS += waits.Elapsed.Milliseconds()
	}
	counts.Attempts += attempts
	if attempts == 0 {
		counts.BeforeAttempt++
	} else if attempts > 1 {
		counts.Retried++
	}
	counts.InferenceStatuses.add(result.status)
	if result.status != 0 && first >= 20*time.Second {
		counts.FirstResponseAtLeast20s++
	}
	if result.failed {
		counts.ServerErrors++
		if result.canceled {
			counts.CanceledServerErrors++
		}
	}
	if result.canceled {
		counts.Canceled++
	}
	window.SlowByElapsed[bucket] = counts
}

// The five origin buckets partition Total, including errors without a trusted
// origin. No caller or target identity is part of this measurement.
type InferenceResponses struct {
	Total          int64 `json:"total"`
	BeforeIdentity int64 `json:"platform_before_identity,omitempty"`
	BeforeAttempt  int64 `json:"platform_before_attempt,omitempty"`
	AfterAttempt   int64 `json:"platform_after_attempt,omitempty"`
	Upstream       int64 `json:"upstream_after_attempt,omitempty"`
	Unclassified   int64 `json:"unclassified,omitempty"`
}

// InferenceFailureDelivery partitions confirmed failures by the first HTTP status
// observed on this site. An HTTP 200 can precede a terminal stream error.
type InferenceFailureDelivery struct {
	Total       int64 `json:"total"`
	SameStatus  int64 `json:"same_status,omitempty"`
	AfterOK     int64 `json:"after_200,omitempty"`
	NoStatus    int64 `json:"no_status,omitempty"`
	OtherStatus int64 `json:"other_status,omitempty"`
}

type inferenceKey struct{}
type inferenceSample struct {
	gateWaits       egress.GateWaitRecorder
	authenticated   atomic.Bool
	succeeded       atomic.Bool
	attemptDeadline atomic.Bool
	attempted       atomic.Bool
	retryEntries    atomic.Pointer[retryEntries]
	limit           atomic.Pointer[string]
	pending         atomic.Pointer[inferenceOrigin]
	recorded        atomic.Int32
}
type inferenceOrigin struct {
	status   int
	upstream bool
	reason   string
}

func MarkInferenceIdentity(ctx context.Context) {
	if sample, ok := ctx.Value(inferenceKey{}).(*inferenceSample); ok {
		sample.authenticated.Store(true)
	}
}

// MarkInferenceAttempt counts a connector entry. The first entry ignores
// previousStatus. Later entries use the preceding result's upstream status,
// or zero if it had none. Entry alone does not imply receipt or billing.
func MarkInferenceAttempt(ctx context.Context, previousStatus int) {
	if sample, ok := ctx.Value(inferenceKey{}).(*inferenceSample); ok {
		sample.markAttempt(previousStatus)
	}
}

// MarkInferenceAttemptDeadline samples an unsuccessful connector return
// before detached settlement. It does not attribute the failure to a provider.
func MarkInferenceAttemptDeadline(ctx context.Context) {
	if sample, ok := ctx.Value(inferenceKey{}).(*inferenceSample); ok {
		sample.attemptDeadline.Store(true)
	}
}

// MarkInferenceSuccess runs only after a successful logical completion.
func MarkInferenceSuccess(ctx context.Context) {
	if sample, ok := ctx.Value(inferenceKey{}).(*inferenceSample); ok {
		sample.succeeded.Store(true)
	}
}

func individualInferenceStatus(status int) bool {
	switch status {
	case http.StatusUnauthorized, http.StatusNotFound, http.StatusTooManyRequests,
		http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable:
		return true
	}
	return false
}

func trackedInferenceStatus(status int) bool {
	return individualInferenceStatus(status) || status >= 500 && status < 600
}

// Bound both sets of counters even if a provider supplies many different 5xx
// statuses. Keep the actual integers until after comparing the two statuses.
func inferenceBucket[T any](status int, individual *map[int]*T, other **T) *T {
	if !individualInferenceStatus(status) {
		if *other == nil {
			*other = new(T)
		}
		return *other
	}
	if *individual == nil {
		*individual = make(map[int]*T)
	}
	if (*individual)[status] == nil {
		(*individual)[status] = new(T)
	}
	return (*individual)[status]
}

// MarkInferenceFailure runs only after successful completion of a logical request.
// An intermediate attempt or a pending recovery has no confirmed final status.
func MarkInferenceFailure(ctx context.Context, status int) {
	if sample, ok := ctx.Value(inferenceKey{}).(*inferenceSample); ok && trackedInferenceStatus(status) {
		sample.recorded.CompareAndSwap(0, int32(status))
	}
}

func (window *InferencePerformance) addFailure(recorded, sent int) {
	counts := inferenceBucket(recorded, &window.RecordedFailures, &window.Other5xxFailures)
	counts.Total++
	switch sent {
	case recorded:
		counts.SameStatus++
	case http.StatusOK:
		counts.AfterOK++
	case 0:
		counts.NoStatus++
	default:
		counts.OtherStatus++
	}
}

// ObserveErrorSource is called by the validated error sink. Never infer this
// from headers, message text or the last provider status. The first final
// WriteHeader freezes it, so a late SSE error cannot relabel HTTP 200.
func (w *performanceWriter) ObserveErrorSource(status int, source, code string) {
	if w.inference == nil || !trackedInferenceStatus(status) || (source != httperr.SourcePlatform && source != httperr.SourceUpstream) {
		return
	}
	origin := &inferenceOrigin{status: status, upstream: source == httperr.SourceUpstream}
	if status == http.StatusTooManyRequests && !origin.upstream && code == httperr.CodeRateLimited {
		if limit := w.inference.limit.Load(); limit != nil {
			origin.reason = *limit
		}
	}
	if status == http.StatusServiceUnavailable && !origin.upstream {
		// Keep the set bounded even if a later release adds new wire codes.
		switch code {
		case httperr.CodeUnboundModel, httperr.CodeServiceUnavailable, httperr.CodeMaintenance, httperr.CodeDiscordAccessUnavailable:
			origin.reason = code
		}
	}
	w.inference.pending.Store(origin)
}

func (s *performanceSeries) addInference(key performanceKey, result performanceResult, elapsed, first time.Duration) {
	if s.inference == nil {
		s.inference = &InferencePerformance{}
	}
	window := s.inference
	attempts := window.addAttempts(result.inference)
	window.Attempts += attempts
	waits := result.inference.gateWaits.Snapshot()
	window.addEgressWait(waits)
	if key.route == embeddingsPath && key.method == http.MethodPost {
		window.addSlowEmbedding(result, elapsed, first, attempts, waits)
	}
	if result.canceled {
		window.addCancellation(elapsed, attempts > 0)
	}
	if attempts > 0 {
		window.AttemptedRequests++
	}
	if result.status == 0 {
		window.NoStatus++
	}
	recorded := int(result.inference.recorded.Load())
	if key.route == chatPath && key.method == http.MethodPost && elapsed >= 20*time.Minute {
		window.addLongChat(result, recorded)
	}
	if recorded != 0 {
		window.addFailure(recorded, result.status)
	}
	if attempts > 1 {
		window.addRetry(result, attempts, recorded)
	}
	if !trackedInferenceStatus(result.status) {
		return
	}
	counts := inferenceBucket(result.status, &window.Responses, &window.Other5xxResponses)
	counts.Total++
	authenticated := result.inference.authenticated.Load()
	switch origin := result.origin; {
	case origin == nil || origin.status != result.status:
		counts.Unclassified++
	case origin.upstream && attempts > 0:
		counts.Upstream++
		if attempts > 1 {
			switch result.status {
			case http.StatusTooManyRequests:
				window.Retries.Upstream429++
			case http.StatusServiceUnavailable:
				window.Retries.Upstream503++
			}
		}
	case origin.upstream || !authenticated && attempts > 0:
		counts.Unclassified++
	case !authenticated:
		counts.BeforeIdentity++
	case attempts == 0:
		counts.BeforeAttempt++
		switch result.status {
		case http.StatusTooManyRequests:
			addBeforeAttempt(&window.BeforeAttempt429, origin.reason)
		case http.StatusServiceUnavailable:
			addBeforeAttempt(&window.BeforeAttempt503, origin.reason)
		}
	default:
		counts.AfterAttempt++
	}
}

func addBeforeAttempt(counts *map[string]int64, reason string) {
	if *counts == nil {
		*counts = make(map[string]int64)
	}
	if reason == "" {
		reason = "other"
	}
	(*counts)[reason]++
}
