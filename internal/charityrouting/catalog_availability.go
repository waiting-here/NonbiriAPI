package charityrouting

import (
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/charityscope"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/smartbackoff"
)

// Catalog availability describes the model's current resources independently
// of the reader's level. The three filters can therefore be combined without
// making the resource filter implicitly repeat the personal-access filter.
// Count only through the runtime candidate ceiling: an oversized candidate set
// cannot be dispatched, even when it contains individually eligible keys.
// Only repository-owned SQL expressions are interpolated here.
var catalogAvailabilitySQL = catalogAvailableBindingSQL("")

// bindingID is an internal SQL expression, never request input. An empty
// expression retains the public catalog's bounded model availability check.
func catalogAvailableBindingSQL(bindingID string, memberID ...string) string {
	return `(` + availableCandidateThresholdSQL(bindingID, false, memberID...) + ` BETWEEN 1 AND ` + strconv.Itoa(MaxRuntimeCandidates) + `)`
}

// Return a value in the same admission range as the exact count: zero,
// one through MaxRuntimeCandidates, or over the limit.
// Caller-scoped lists and the global catalog share every resource and quota
// predicate. Only caller lists exclude the reader's own donations (except
// levels five and six, whose non-administrator identity is checked by CurrentLevel).
func availableCandidateThresholdSQL(bindingID string, callerScoped bool, memberID ...string) string {
	scope := ""
	if len(memberID) > 0 && memberID[0] != "" {
		scope += " AND dk.id=" + memberID[0]
	}
	if len(memberID) > 1 && memberID[1] != "" {
		scope += " AND target.id=" + memberID[1]
	}
	if callerScoped {
		scope += " AND (d.user_id<>cx.caller_id OR cx.caller_level IN (5,6))"
	}
	price := `(CASE cm.pricing_mode WHEN 'per_request' THEN cm.request_user_price ELSE COALESCE((SELECT amount_milli FROM charity_model_token_reserves WHERE model_id=cm.id),CAST(cx.token_reserve AS INTEGER)) END)`
	// The joined key has no extra quota predicate when neither independent
	// token dimension nor current rules restrict it. CASE keeps the original
	// calculation lazy for that common case.
	quota := `(CASE WHEN dk.input_token_limit_mag IS NULL AND dk.output_token_limit_mag IS NULL
 AND NOT EXISTS(SELECT 1 FROM donation_quota_rules qr WHERE qr.donation_key_id=dk.id AND qr.current_epoch IS NOT NULL AND qr.upstream_model_id='')
 THEN 1 ELSE ` + donationquota.AvailabilityPredicate("dk.id", "cx.decision_now", price, "dk.token_reserve") + ` END)`
	// Count each binding once and stop at its first eligible target. A binding
	// can hold many equivalent keys/models; testing every target before DISTINCT
	// repeats the authorization and quota work without changing availability.
	// NULL lifetime limits are unlimited. A finite balance must remain positive
	// even for a free request or a zero token reservation.
	bindings := "FROM charity_model_bindings b WHERE b.charity_model_id=cm.id"
	if bindingID != "" {
		bindings += " AND b.id=" + bindingID
	}
	eligible := "SELECT b.id " + bindings + ` AND EXISTS(
 SELECT 1 FROM charity_binding_targets target
 CROSS JOIN donation_keys dk ON dk.id=target.donation_key_id
 JOIN donations d ON d.id=dk.donation_id
 JOIN donation_key_memberships m ON m.donation_key_id=dk.id AND m.endpoint_key_id=dk.endpoint_key_id
 JOIN endpoint_keys k ON k.id=m.endpoint_key_id
 JOIN endpoints e ON e.id=k.endpoint_id

 WHERE target.binding_id=b.id AND d.status IN ('pending','approved') AND d.terminal_at IS NULL AND d.user_id IS NOT NULL
 AND ` + donorAvailableSQL("cx.decision_now") + `
 AND dk.ended_at IS NULL AND dk.enabled=1 AND dk.failure_disabled=0
 AND ` + smartbackoff.EffectiveUntilSQL("dk.id") + `<=cx.decision_now
 AND k.enabled=1 AND e.enabled=1 AND ` + charityscope.AvailableUseSQL("dk.id", "target.native_service_mask", "cm.model_types", "target.upstream_model_id", "cx.decision_now") + `
 AND NOT EXISTS(SELECT 1 FROM endpoint_key_suspensions x WHERE x.endpoint_key_id=k.id)
 AND (dk.expires_at IS NULL OR dk.expires_at>cx.decision_now)
 AND (dk.price_limit_mag IS NULL OR nbi_u128_remaining(dk.price_limit_mag,dk.price_used_mag,dk.price_reserved_mag,nbi_u128(0))>=nbi_u128(MAX(1,` + price + `)))
 AND (dk.call_limit_mag IS NULL OR nbi_u128_remaining(dk.call_limit_mag,dk.calls_used,dk.calls_reserved,nbi_u128(0))>=nbi_u128(1))
 AND (dk.token_limit_mag IS NULL OR nbi_u128_remaining(dk.token_limit_mag,dk.tokens_used,dk.tokens_reserved,nbi_u128(0))>=nbi_u128(MAX(1,COALESCE(dk.input_token_reserve+dk.output_token_reserve,dk.token_reserve))))
 AND ` + quota + `
 AND ` + donationquota.ModelAvailabilityPredicate("dk.id", "target.upstream_model_id", "cx.decision_now", price, "dk.token_reserve") + `
	` + scope + `)`
	// With at most one hundred bindings, one eligible binding proves that the
	// model is routable. Only larger pools need individual checks up to the cap.
	supply := "EXISTS(" + eligible + ")"
	if bindingID == "" {
		supply = `(WITH eligible AS NOT MATERIALIZED (` + eligible + `)
 SELECT CASE WHEN EXISTS(SELECT 1 ` + bindings + ` LIMIT 1 OFFSET ` + strconv.Itoa(MaxRuntimeCandidates) + `)
 THEN (SELECT COUNT(*) FROM (SELECT id FROM eligible LIMIT ` + strconv.Itoa(MaxRuntimeCandidates+1) + `))
 ELSE EXISTS(SELECT 1 FROM eligible) END)`
	}
	return `(CASE WHEN cx.charity_enabled=1 AND cm.enabled=1 AND (cm.pricing_mode='per_request' OR ` + price + `>0) THEN ` + supply + ` ELSE 0 END)`
}
