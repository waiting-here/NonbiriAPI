package observability

import (
	"context"

	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
)

// The admission decision is only a hint. A canceled request, a failed
// rejection write or an eventual upstream response can have another outcome.
// Only the validated error sink can attribute a platform 429 to this decision.
func markInferenceLimit(ctx context.Context, reason string) {
	if ctx == nil {
		return
	}
	if sample, ok := ctx.Value(inferenceKey{}).(*inferenceSample); ok {
		sample.limit.Store(&reason)
	}
}

// MarkInferenceRPMDenial uses the winning limit selected by the RPM window.
func MarkInferenceRPMDenial(ctx context.Context, reason ratelimit.RPMReason) {
	switch reason {
	case ratelimit.RPMUserLimit:
		markInferenceLimit(ctx, "user_rpm")
	case ratelimit.RPMCharityUserLimit:
		markInferenceLimit(ctx, "charity_user_rpm")
	case ratelimit.RPMGlobalLimit:
		markInferenceLimit(ctx, "global_rpm")
	case ratelimit.RPMCapacity:
		markInferenceLimit(ctx, "rpm_capacity")
	default:
		markInferenceLimit(ctx, "other")
	}
}

// MarkInferenceConcurrencyDenial is the account gate, before model selection.
func MarkInferenceConcurrencyDenial(ctx context.Context) {
	markInferenceLimit(ctx, "user_concurrency")
}

// MarkInferenceModelDenial records the preflight decision or the combined
// outcome of all eligible bindings. Never retain text or candidate data.
func MarkInferenceModelDenial(ctx context.Context, cause requestattempt.AdmissionCause) {
	switch cause {
	case requestattempt.AdmissionRPM, requestattempt.AdmissionConcurrency, requestattempt.AdmissionBoth,
		requestattempt.AdmissionQueueFull, requestattempt.AdmissionBudget, requestattempt.AdmissionCooldown,
		requestattempt.AdmissionMixed, requestattempt.AdmissionUnavailable, requestattempt.AdmissionUnspecifiedLimit:
		markInferenceLimit(ctx, cause.RouteReason())
	default:
		markInferenceLimit(ctx, "other")
	}
}
