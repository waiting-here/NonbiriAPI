package observability

import (
	"context"
	"net/http"
	"sync/atomic"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

// ChatPerformance lives on the existing POST /v1/chat/completions row.
// Its denominator is that row's completed requests, not connector attempts.
// All attempts of a request are attributed to the window in which it finishes.
type ChatPerformance struct {
	Attempts          int64                        `json:"connector_attempts"`
	AttemptedRequests int64                        `json:"attempted_requests"`
	NoStatus          int64                        `json:"no_status,omitempty"`
	Responses         map[int]*ChatResponses       `json:"responses,omitempty"`
	RecordedFailures  map[int]*ChatFailureDelivery `json:"recorded_failures,omitempty"`
	Other5xxResponses *ChatResponses               `json:"other_5xx_responses,omitempty"`
	Other5xxFailures  *ChatFailureDelivery         `json:"other_5xx_recorded_failures,omitempty"`
}

// The five origin buckets partition Total, including errors without a trusted
// origin. No caller or target identity is part of this measurement.
type ChatResponses struct {
	Total          int64 `json:"total"`
	BeforeIdentity int64 `json:"platform_before_identity,omitempty"`
	BeforeAttempt  int64 `json:"platform_before_attempt,omitempty"`
	AfterAttempt   int64 `json:"platform_after_attempt,omitempty"`
	Upstream       int64 `json:"upstream_after_attempt,omitempty"`
	Unclassified   int64 `json:"unclassified,omitempty"`
}

// ChatFailureDelivery partitions confirmed failures by the first HTTP status
// observed on this site. An HTTP 200 can precede a terminal stream error.
type ChatFailureDelivery struct {
	Total       int64 `json:"total"`
	SameStatus  int64 `json:"same_status,omitempty"`
	AfterOK     int64 `json:"after_200,omitempty"`
	NoStatus    int64 `json:"no_status,omitempty"`
	OtherStatus int64 `json:"other_status,omitempty"`
}

type chatKey struct{}
type chatSample struct {
	authenticated atomic.Bool
	attempts      atomic.Int64
	pending       atomic.Pointer[chatOrigin]
	recorded      atomic.Int32
}
type chatOrigin struct {
	status   int
	upstream bool
}

func MarkChatIdentity(ctx context.Context) {
	if sample, ok := ctx.Value(chatKey{}).(*chatSample); ok {
		sample.authenticated.Store(true)
	}
}

// Count entry into the connector. This does not assert delivery, acceptance,
// billing, or a separate HTTP request for every internal protocol round trip.
func MarkChatAttempt(ctx context.Context) {
	if sample, ok := ctx.Value(chatKey{}).(*chatSample); ok {
		sample.attempts.Add(1)
	}
}

func individualChatStatus(status int) bool {
	return status == http.StatusUnauthorized || status == http.StatusTooManyRequests ||
		status == http.StatusInternalServerError || status == http.StatusBadGateway ||
		status == http.StatusServiceUnavailable
}

func trackedChatStatus(status int) bool {
	return individualChatStatus(status) || status >= 500 && status < 600
}

// Bound both sets of counters even if a provider supplies many different 5xx
// statuses. Keep the actual integers until after comparing the two statuses.
func chatBucket[T any](status int, individual *map[int]*T, other **T) *T {
	if !individualChatStatus(status) {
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

// MarkChatFailure runs only after successful completion of a logical request.
// An intermediate attempt or a pending recovery has no confirmed final status.
func MarkChatFailure(ctx context.Context, status int) {
	if sample, ok := ctx.Value(chatKey{}).(*chatSample); ok && trackedChatStatus(status) {
		sample.recorded.CompareAndSwap(0, int32(status))
	}
}

func (window *ChatPerformance) addFailure(recorded, sent int) {
	counts := chatBucket(recorded, &window.RecordedFailures, &window.Other5xxFailures)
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
func (w *performanceWriter) ObserveErrorSource(status int, source string) {
	if w.chat == nil || !trackedChatStatus(status) || (source != httperr.SourcePlatform && source != httperr.SourceUpstream) {
		return
	}
	w.chat.pending.Store(&chatOrigin{status: status, upstream: source == httperr.SourceUpstream})
}

func (s *performanceSeries) addChat(result performanceResult) {
	if s.chat == nil {
		s.chat = &ChatPerformance{}
	}
	window := s.chat
	attempts := result.chat.attempts.Load()
	window.Attempts += attempts
	if attempts > 0 {
		window.AttemptedRequests++
	}
	if result.status == 0 {
		window.NoStatus++
	}
	if recorded := result.chat.recorded.Load(); recorded != 0 {
		window.addFailure(int(recorded), result.status)
	}
	if !trackedChatStatus(result.status) {
		return
	}
	counts := chatBucket(result.status, &window.Responses, &window.Other5xxResponses)
	counts.Total++
	authenticated := result.chat.authenticated.Load()
	switch origin := result.origin; {
	case origin == nil || origin.status != result.status:
		counts.Unclassified++
	case origin.upstream && attempts > 0:
		counts.Upstream++
	case origin.upstream || !authenticated && attempts > 0:
		counts.Unclassified++
	case !authenticated:
		counts.BeforeIdentity++
	case attempts == 0:
		counts.BeforeAttempt++
	default:
		counts.AfterAttempt++
	}
}
