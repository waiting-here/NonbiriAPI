package charityrouting

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"sort"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/charityaccess"
	"github.com/waiting-here/NonbiriAPI/internal/charityreserve"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/credits"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/donationstate"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/smartbackoff"
)

const (
	MaxAvailableModels   = 1000
	MaxRuntimeCandidates = 100
)

// Preflight performs only candidate-free logical, policy, content, caller,
// and credit admission. In particular it does not materialize donation
// expiry, inspect a binding, health state, or three-dimensional key capacity.
func (s *Service) Preflight(ctx context.Context, userID int64, fullName string, request *openai.ChatRequest, decisionNow int64) (RuntimePreflight, error) {
	if s == nil || s.db == nil || ctx == nil || userID <= 0 || request == nil ||
		fullName == "" || fullName != request.Model || decisionNow < 0 || decisionNow > maxUnixSecond {
		return RuntimePreflight{}, ErrInvalidRequest
	}
	actual, err := request.CharityTextRuneCount()
	if err != nil {
		var validation *openai.ValidationError
		if errors.As(err, &validation) {
			requestattempt.Detail(ctx, validation.Detail)
			return RuntimePreflight{}, errors.Join(ErrInvalidRequest, err)
		}
		return RuntimePreflight{}, ErrInvalidRequest
	}
	return s.preflight(ctx, userID, fullName, &actual, decisionNow)
}

// PreflightEmbedding retains all logical and credit admission while omitting
// only the chat content-length policy. Token arrays are never treated as text.
func (s *Service) PreflightEmbedding(ctx context.Context, userID int64, fullName string, request *openai.EmbeddingRequest, decisionNow int64) (RuntimePreflight, error) {
	if request == nil || request.Model != fullName || request.InputCount < 1 {
		return RuntimePreflight{}, ErrInvalidRequest
	}
	return s.preflight(ctx, userID, fullName, nil, decisionNow)
}

func (s *Service) PreflightImage(ctx context.Context, userID int64, fullName string, request *openai.ImageRequest, decisionNow int64) (RuntimePreflight, error) {
	if request == nil || request.Model != fullName || request.Count < 1 {
		return RuntimePreflight{}, ErrInvalidRequest
	}
	return s.preflight(ctx, userID, fullName, nil, decisionNow)
}

func (s *Service) PreflightDecision(ctx context.Context, userID int64, fullName string, request *openai.DecisionRequest, decisionNow int64) (RuntimePreflight, error) {
	if request == nil || request.Model != fullName {
		return RuntimePreflight{}, ErrInvalidRequest
	}
	return s.preflight(ctx, userID, fullName, nil, decisionNow)
}

func parseChatMinimum(raw string) (int, bool) {
	n, err := strconv.Atoi(raw)
	return n, err == nil && n >= 0 && int64(n) <= openai.MaxRequestBodyBytes
}

func (s *Service) preflight(ctx context.Context, userID int64, fullName string, textRunes *int, decisionNow int64) (RuntimePreflight, error) {
	if s == nil || s.readDB == nil || ctx == nil || userID <= 0 || fullName == "" || decisionNow < 0 || decisionNow > maxUnixSecond {
		return RuntimePreflight{}, ErrInvalidRequest
	}
	tx, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return RuntimePreflight{}, fmt.Errorf("charity routing: begin preflight: %w", err)
	}
	defer tx.Rollback()
	var admin, banned int
	var bannedUntil, suspendedUntil sql.NullInt64
	var gate, minimumText string
	err = tx.QueryRowContext(ctx, `SELECT u.is_admin,u.is_banned,u.banned_until,u.charity_suspended_until,
c.value,m.value
FROM users u
JOIN site_config c ON c.key='charity_enabled'
JOIN site_config m ON m.key='charity_min_chars'
WHERE u.id=?`, userID).Scan(&admin, &banned, &bannedUntil, &suspendedUntil, &gate, &minimumText)
	if errors.Is(err, sql.ErrNoRows) {
		return RuntimePreflight{}, ErrUnauthorized
	}
	if err != nil {
		return RuntimePreflight{}, fmt.Errorf("charity routing: read preflight caller: %w", err)
	}
	if admin != 0 || banned != 0 && (!bannedUntil.Valid || bannedUntil.Int64 > decisionNow) {
		return RuntimePreflight{}, ErrUnauthorized
	}
	if gate != "0" && gate != "1" {
		return RuntimePreflight{}, ErrInvariant
	}
	if gate == "0" {
		return RuntimePreflight{}, ErrFeatureDisabled
	}
	if suspendedUntil.Valid && suspendedUntil.Int64 > decisionNow {
		return RuntimePreflight{}, ErrCharitySuspended
	}
	minimum, valid := parseChatMinimum(minimumText)
	if !valid {
		return RuntimePreflight{}, ErrInvariant
	}
	if textRunes != nil && *textRunes < minimum {
		return RuntimePreflight{}, &ContentTooShortError{Actual: *textRunes, Minimum: minimum}
	}

	var preflight RuntimePreflight
	var encodedPolicy string
	var enabled, discount, discountEnabled int
	var pricingMode, recurring string
	var requestPrice int64
	var discountStart, discountEnd sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT id,provider,model,full_name,enabled,flatten_tool_calls,
pricing_mode,request_user_price,discount_percent,discount_enabled,discount_start_at,discount_end_at,role_policy,revision,transport_rule,model_types,recurring_discount,cloudflare_proxy_enabled
FROM charity_models WHERE full_name=?`, fullName).Scan(&preflight.ModelID, &preflight.Provider, &preflight.Model,
		&preflight.FullName, &enabled, &preflight.FlattenToolCalls, &pricingMode, &requestPrice,
		&discount, &discountEnabled, &discountStart, &discountEnd, &encodedPolicy, &preflight.Revision, &preflight.TransportRule, &preflight.ModelTypes, &recurring, &preflight.CloudflareProxyEnabled)
	if errors.Is(err, sql.ErrNoRows) {
		return RuntimePreflight{}, ErrNotFound
	}
	if err != nil {
		return RuntimePreflight{}, fmt.Errorf("charity routing: read preflight model: %w", err)
	}
	if !preflight.TransportRule.Valid() {
		return RuntimePreflight{}, ErrInvariant
	}
	preflight.RolePolicy, err = rolepolicy.Decode(encodedPolicy)
	if err != nil {
		return RuntimePreflight{}, ErrInvariant
	}
	if enabled != 1 {
		return RuntimePreflight{}, ErrNotFound
	}
	if err := charityaccess.Require(ctx, tx, userID, preflight.ModelID); err != nil {
		if errors.Is(err, charityaccess.ErrForbidden) {
			return RuntimePreflight{}, ErrForbidden
		}
		if errors.Is(err, charityaccess.ErrUnavailable) {
			return RuntimePreflight{}, ErrNotFound
		}
		return RuntimePreflight{}, err
	}
	activeDiscount, err := activeDiscountAt(discount, discountEnabled, discountStart, discountEnd, recurring, decisionNow)
	if err != nil {
		return RuntimePreflight{}, err
	}
	if pricingMode == "per_request" {
		preflight.ReservedMilli, err = credits.ApplyDiscountBasisPoints(requestPrice, activeDiscount)
		if err != nil {
			return RuntimePreflight{}, ErrInvariant
		}
	} else if pricingMode == "per_token" || pricingMode == "per_search_unit" {
		preflight.ReservedMilli, err = charityreserve.Resolve(ctx, tx, preflight.ModelID)
		if errors.Is(err, charityreserve.ErrNotConfigured) {
			return RuntimePreflight{}, ErrNotFound
		}
		if err != nil {
			return RuntimePreflight{}, ErrInvariant
		}
	} else {
		return RuntimePreflight{}, ErrInvariant
	}
	var balanceSign int
	var balanceMagnitude []byte
	if err := tx.QueryRowContext(ctx, `SELECT balance_sign,balance_mag FROM credit_accounts
WHERE kind='user' AND user_id=? AND asset_type='general'`, userID).Scan(&balanceSign, &balanceMagnitude); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return RuntimePreflight{}, ErrInvariant
		}
		return RuntimePreflight{}, fmt.Errorf("charity routing: read preflight balance: %w", err)
	}
	magnitude, err := db.DecodeU128(balanceMagnitude)
	if err != nil || balanceSign < -1 || balanceSign > 1 || balanceSign == 0 && magnitude.Big().Sign() != 0 || balanceSign != 0 && magnitude.Big().Sign() == 0 {
		return RuntimePreflight{}, ErrInvariant
	}
	if preflight.ReservedMilli > 0 && (balanceSign <= 0 || magnitude.Big().Cmp(big.NewInt(preflight.ReservedMilli)) < 0) {
		return RuntimePreflight{}, ErrInsufficientCredits
	}
	if err := tx.Commit(); err != nil {
		return RuntimePreflight{}, fmt.Errorf("charity routing: commit preflight: %w", err)
	}
	return preflight, nil
}

// ListAvailableModels returns the bounded safe model projection used by the
// public OpenAI list. Availability uses the same runtime eligibility checks,
// but neither ordering entropy, donation/key identities, nor candidate counts
// leave this method.
func (s *Service) ListAvailableModels(ctx context.Context, userID, decisionNow int64, limit int) (result []AvailableModel, resultErr error) {
	if s == nil || s.readDB == nil || ctx == nil || userID <= 0 || decisionNow < 0 || decisionNow > maxUnixSecond || limit < 1 || limit > MaxAvailableModels {
		return nil, ErrInvalidRequest
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "charity_models")
	if err != nil {
		return nil, fmt.Errorf("charity routing: begin available model list: %w", err)
	}
	defer func() { finish(resultErr) }()
	level, err := charityaccess.CurrentLevel(ctx, tx, userID)
	if err != nil {
		if errors.Is(err, charityaccess.ErrUnavailable) {
			return nil, ErrUnauthorized
		}
		return nil, err
	}
	gate, err := capabilityGateTx(ctx, tx, "charity_enabled")
	if err != nil {
		return nil, err
	}
	if gate == "0" {
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("charity routing: commit disabled model list: %w", err)
		}
		return []AvailableModel{}, nil
	}
	rows, err := tx.QueryContext(ctx, db.MaterializePage(`SELECT cm.id,cm.provider,cm.full_name,cm.created_at FROM charity_models cm
JOIN charity_model_access a ON a.model_id=cm.id WHERE cm.enabled=1 AND (a.allowed_level_mask & ?)<>0 ORDER BY cm.full_name,cm.id LIMIT ?`, `ORDER BY full_name,id`), 1<<(level-1), limit+1)
	if err != nil {
		return nil, fmt.Errorf("charity routing: read available model list: %w", err)
	}
	models := make([]AvailableModel, 0, limit)
	for rows.Next() {
		var model AvailableModel
		if err := rows.Scan(&model.ModelID, &model.Provider, &model.FullName, &model.CreatedAt); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("charity routing: scan available model list: %w", err)
		}
		models = append(models, model)
		if len(models) > limit {
			_ = rows.Close()
			return nil, ErrResourceLimit
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, fmt.Errorf("charity routing: iterate available model list: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("charity routing: close available model list: %w", err)
	}
	ids := make([]int64, len(models))
	for i, model := range models {
		ids[i] = model.ModelID
	}
	availability, err := callerAvailabilityTx(ctx, tx, userID, level, decisionNow, ids)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("charity routing: commit available model list: %w", err)
	}
	finish(nil)
	available := make([]AvailableModel, 0, len(models))
	for _, model := range models {
		if availability[model.ModelID] {
			available = append(available, model)
		}
	}
	sort.Slice(available, func(i, j int) bool {
		if available[i].FullName == available[j].FullName {
			return available[i].ModelID < available[j].ModelID
		}
		return available[i].FullName < available[j].FullName
	})
	return available, nil
}

// Snapshot returns the current credential-free candidate set. Every candidate
// passes the same physical, membership, expiry, suspension, catalog, binding,
// switch, and three-dimensional admission checks that claim repeats.
func (s *Service) Snapshot(ctx context.Context, modelID int64, decisionNow int64, connectorTypes []connectorcontract.Type) (RuntimeSnapshot, error) {
	connectorSet, err := runtimeConnectorSet(connectorTypes)
	if err != nil {
		return RuntimeSnapshot{}, err
	}
	return s.snapshot(ctx, modelID, decisionNow, true, connectorSet, "")
}

// SnapshotForCaller applies donor ownership before ordering or counting
// physical candidates. The final dispatch transaction repeats this decision.
func (s *Service) SnapshotForCaller(ctx context.Context, userID, modelID, decisionNow int64, connectorTypes []connectorcontract.Type, operations ...connectorcontract.Operation) (RuntimeSnapshot, error) {
	if userID <= 0 || len(operations) > 1 {
		return RuntimeSnapshot{}, ErrInvalidRequest
	}
	connectorSet, err := runtimeConnectorSet(connectorTypes)
	if err != nil {
		return RuntimeSnapshot{}, err
	}
	var operation connectorcontract.Operation
	if len(operations) == 1 {
		operation = operations[0]
	}
	return s.snapshot(ctx, modelID, decisionNow, true, connectorSet, operation, userID)
}

// Most snapshots only read. Check due work in the same WAL snapshot as routing.
// When expiry is due, release the reader and make all routing and access
// decisions inside the writer transaction that owns expiry materialization.
func (s *Service) beginRoutingSnapshot(ctx context.Context, now int64) (*sql.Tx, func(error), bool, error) {
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "charity_snapshot")
	if err != nil {
		return nil, nil, false, err
	}
	var due bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 `+donationstate.DueExpiryFrom+`)`, now).Scan(&due)
	if err == nil && !due {
		return tx, finish, false, nil
	}
	finish(err)
	if err != nil {
		return nil, nil, false, err
	}
	tx, finish, err = observability.BeginMeasuredTx(ctx, s.db, nil, "charity_snapshot_expiry")
	return tx, finish, true, err
}

func (s *Service) snapshot(ctx context.Context, modelID int64, decisionNow int64, freezeOrder bool, connectorSet map[connectorcontract.Type]struct{}, operation connectorcontract.Operation, callers ...int64) (_ RuntimeSnapshot, resultErr error) {
	if s == nil || s.readDB == nil || s.db == nil || ctx == nil || modelID <= 0 || decisionNow < 0 || decisionNow > maxUnixSecond {
		return RuntimeSnapshot{}, ErrInvalidRequest
	}
	tx, finish, expiryDue, err := s.beginRoutingSnapshot(ctx, decisionNow)
	if err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: begin runtime snapshot: %w", err)
	}
	defer func() { finish(resultErr) }()
	callerID := int64(0)
	if len(callers) > 1 || len(callers) == 1 && callers[0] <= 0 {
		return RuntimeSnapshot{}, ErrInvalidRequest
	}
	if len(callers) == 1 {
		callerID = callers[0]
		if err := charityaccess.Require(ctx, tx, callerID, modelID); err != nil {
			if errors.Is(err, charityaccess.ErrForbidden) {
				return RuntimeSnapshot{}, ErrForbidden
			}
			return RuntimeSnapshot{}, ErrNotFound
		}
	}
	read := observability.DatabasePhase(ctx, "charity_snapshot", "read")
	snapshot, admissionErr := s.readSnapshotTx(ctx, tx, modelID, decisionNow, freezeOrder, connectorSet, callerID, operation)
	read(admissionErr)
	if admissionErr != nil && !errors.Is(admissionErr, ErrUnavailable) {
		return RuntimeSnapshot{}, admissionErr
	}
	if expiryDue {
		if err := s.donationState.MaterializeDueExpiriesTx(ctx, tx, decisionNow, 100); err != nil {
			return RuntimeSnapshot{}, fmt.Errorf("charity routing: materialize runtime expiry: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: commit runtime snapshot: %w", err)
	}
	return snapshot, admissionErr
}

// Start with the selected model's bindings. Otherwise SQLite can walk all
// enabled donation keys and check their targets before testing the model ID.
var runtimeCandidatesSQL = `SELECT b.id,t.id,t.revision,t.ord,b.ord,t.native_service_mask,t.donation_key_id,e.id,k.id,e.connector_type,e.base_url,t.upstream_model_id,
k.force_store_false,dk.token_reserve,dk.expires_at,
dk.price_limit_mag,dk.call_limit_mag,dk.token_limit_mag,
dk.price_used_mag,dk.price_reserved_mag,dk.calls_used,dk.calls_reserved,dk.tokens_used,dk.tokens_reserved,
` + smartbackoff.EffectiveUntilSQL("dk.id") + `,
EXISTS(SELECT 1 FROM donation_quota_rules qr WHERE qr.donation_key_id=dk.id AND qr.upstream_model_id='' AND qr.current_epoch IS NOT NULL),
(EXISTS(SELECT 1 FROM donation_model_quotas mq WHERE mq.donation_key_id=dk.id AND mq.upstream_model_id=t.upstream_model_id
 AND (mq.price_limit_mag IS NOT NULL OR mq.call_limit_mag IS NOT NULL OR mq.token_limit_mag IS NOT NULL OR mq.input_token_limit_mag IS NOT NULL OR mq.output_token_limit_mag IS NOT NULL))
 OR EXISTS(SELECT 1 FROM donation_quota_rules qr WHERE qr.donation_key_id=dk.id AND qr.upstream_model_id=t.upstream_model_id AND qr.current_epoch IS NOT NULL))
FROM charity_model_bindings b
CROSS JOIN charity_binding_targets t ON t.binding_id=b.id
CROSS JOIN donation_keys dk ON dk.id=t.donation_key_id
JOIN donations d ON d.id=dk.donation_id
JOIN donation_key_memberships m ON m.donation_key_id=dk.id AND m.endpoint_key_id=dk.endpoint_key_id
JOIN endpoint_keys k ON k.id=m.endpoint_key_id
JOIN endpoints e ON e.id=k.endpoint_id

WHERE b.charity_model_id=? AND EXISTS(SELECT 1 FROM charity_use_availability a WHERE a.donation_key_id=dk.id AND (a.native_service_bit&t.native_service_mask)<>0)
AND d.status IN ('pending','approved') AND d.terminal_at IS NULL
AND d.user_id IS NOT NULL AND dk.ended_at IS NULL AND dk.enabled=1 AND dk.failure_disabled=0
AND k.enabled=1 AND e.enabled=1
AND NOT EXISTS(SELECT 1 FROM endpoint_key_suspensions x WHERE x.endpoint_key_id=k.id)
AND (?=0 OR d.user_id<>? OR EXISTS(SELECT 1 FROM users caller WHERE caller.id=? AND caller.is_admin=0 AND COALESCE(caller.level,caller.auto_level) IN (5,6)))
AND ` + donorAvailableSQL("?") + `
ORDER BY b.ord,b.id,t.ord,t.id LIMIT ?`

// readSnapshotTx shares eligibility with read-only catalogs without opening a
// second transaction or materializing expiry inside a browse request.
func (s *Service) readSnapshotTx(ctx context.Context, tx *sql.Tx, modelID, decisionNow int64, freezeOrder bool, connectorSet map[connectorcontract.Type]struct{}, callerID int64, operations ...connectorcontract.Operation) (RuntimeSnapshot, error) {
	var snapshot RuntimeSnapshot
	var encodedPolicy string
	var enabled int
	var pricingMode, recurring string
	var requestPrice int64
	var discount, discountEnabled int
	var discountStart, discountEnd sql.NullInt64
	var gate string
	if err := tx.QueryRowContext(ctx, `SELECT value FROM site_config WHERE key='charity_enabled'`).Scan(&gate); err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: read runtime feature gate: %w", err)
	}
	if gate != "0" && gate != "1" {
		return RuntimeSnapshot{}, ErrInvariant
	}
	if gate == "0" {
		return RuntimeSnapshot{}, ErrNotFound
	}
	err := tx.QueryRowContext(ctx, `SELECT id,provider,model,full_name,enabled,flatten_tool_calls,
pricing_mode,request_user_price,discount_percent,discount_enabled,discount_start_at,discount_end_at,role_policy,revision,transport_rule,model_types,recurring_discount,cloudflare_proxy_enabled
FROM charity_models WHERE id=?`, modelID).Scan(&snapshot.ModelID, &snapshot.Provider, &snapshot.Model,
		&snapshot.FullName, &enabled, &snapshot.FlattenToolCalls, &pricingMode, &requestPrice,
		&discount, &discountEnabled, &discountStart, &discountEnd, &encodedPolicy, &snapshot.Revision, &snapshot.TransportRule, &snapshot.ModelTypes, &recurring, &snapshot.CloudflareProxyEnabled)
	if errors.Is(err, sql.ErrNoRows) {
		return RuntimeSnapshot{}, ErrNotFound
	}
	if err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: read runtime model: %w", err)
	}
	if !snapshot.TransportRule.Valid() {
		return RuntimeSnapshot{}, ErrInvariant
	}
	snapshot.RolePolicy, err = rolepolicy.Decode(encodedPolicy)
	if err != nil {
		return RuntimeSnapshot{}, ErrInvariant
	}
	if enabled != 1 {
		return RuntimeSnapshot{}, ErrNotFound
	}
	activeDiscount, err := activeDiscountAt(discount, discountEnabled, discountStart, discountEnd, recurring, decisionNow)
	if err != nil {
		return RuntimeSnapshot{}, err
	}
	if pricingMode == "per_request" {
		snapshot.ReservedMilli, err = credits.ApplyDiscountBasisPoints(requestPrice, activeDiscount)
		if err != nil {
			return RuntimeSnapshot{}, ErrInvariant
		}
	} else if pricingMode == "per_token" || pricingMode == "per_search_unit" {
		snapshot.ReservedMilli, err = charityreserve.Resolve(ctx, tx, modelID)
		if err != nil {
			return RuntimeSnapshot{}, ErrInvariant
		}
	} else {
		return RuntimeSnapshot{}, ErrInvariant
	}

	rows, err := tx.QueryContext(ctx, runtimeCandidatesSQL, modelID, callerID, callerID, callerID, decisionNow, maxBindingBatch+1)
	if err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: read runtime candidates: %w", err)
	}
	defer rows.Close()
	weighted := make([]weightedRuntimeCandidate, 0, MaxRuntimeCandidates)
	type keyQuota struct {
		reservation        donationquota.TokenVector
		amounts            donationquota.Amounts
		budgetAvailable    bool
		recurringChecked   bool
		recurringAvailable bool
	}
	// Price, decision time and quota amounts are fixed for each key in this
	// snapshot. Reuse only after reaching the same eligibility stage.
	quotas := make(map[int64]keyQuota)
	type modelQuotaKey struct {
		key   int64
		model string
	}
	modelQuotas := make(map[modelQuotaKey]bool)
	sawRecurringLimit := false
	var skipped requestattempt.AdmissionCause
	var listed []int64
	if requestattempt.CurrentID(ctx) != "" && len(operations) == 1 && operations[0] != "" {
		listed = []int64{}
	}
	for rows.Next() {
		var candidate RuntimeCandidate
		var connector string
		var forceStore int
		var nativeMask int64
		var hasCurrentQuotaRules, hasModelQuotaLimits bool
		var tokenReserve int64
		var expiresAt, rateLimitedUntil sql.NullInt64
		var priceLimit, callLimit, tokenLimit []byte
		var priceUsed, priceInflight, callsUsed, callsInflight, tokensUsed, tokensInflight []byte
		if err := rows.Scan(&candidate.BindingID, &candidate.Authorization.TargetID, &candidate.Authorization.TargetRevision, &candidate.TargetOrder, &candidate.Order, &nativeMask, &candidate.DonationKeyID, &candidate.EndpointID, &candidate.EndpointKeyID,
			&connector, &candidate.CanonicalBaseURL, &candidate.UpstreamModelID, &forceStore, &tokenReserve, &expiresAt,
			&priceLimit, &callLimit, &tokenLimit, &priceUsed, &priceInflight, &callsUsed, &callsInflight,
			&tokensUsed, &tokensInflight, &rateLimitedUntil, &hasCurrentQuotaRules, &hasModelQuotaLimits); err != nil {
			return RuntimeSnapshot{}, fmt.Errorf("charity routing: scan runtime candidate: %w", err)
		}
		if listed != nil {
			listed = append(listed, candidate.Authorization.TargetID)
		}
		candidate.ConnectorType = connectorcontract.Type(connector)
		if !candidate.ConnectorType.Valid() {
			return RuntimeSnapshot{}, ErrInvariant
		}
		candidate.NativeServices, err = connectorcontract.NativeServicesFromMask(nativeMask)
		if err != nil || candidate.NativeServices.Empty() {
			return RuntimeSnapshot{}, ErrInvariant
		}
		denominator, eligible, err := runtimeCandidateDenominator(decisionNow, expiresAt)
		if err != nil {
			return RuntimeSnapshot{}, err
		}
		if !eligible {
			skipped = skipped.Combine(requestattempt.AdmissionUnavailable)
			observeBinding(ctx, candidate.BindingID, candidate.NativeServices, "expired")
			continue
		}
		if rateLimitedUntil.Valid && rateLimitedUntil.Int64 > decisionNow {
			skipped = skipped.Combine(requestattempt.AdmissionCooldown)
			observeBinding(ctx, candidate.BindingID, candidate.NativeServices, "cooldown")
			sawRecurringLimit = true
			continue
		}
		priceReserve := snapshot.ReservedMilli
		if pricingMode == "per_request" {
			priceReserve = requestPrice
		}
		quota, seen := quotas[candidate.DonationKeyID]
		if !seen {
			budget, err := donationquota.ReadTokenBudget(ctx, tx, candidate.DonationKeyID)
			if err != nil {
				return RuntimeSnapshot{}, err
			}
			quota.budgetAvailable, err = budget.Available()
			if err != nil {
				return RuntimeSnapshot{}, err
			}
			quota.reservation = budget.Reservation
			quotas[candidate.DonationKeyID] = quota
		}
		if !quota.budgetAvailable {
			skipped = skipped.Combine(requestattempt.AdmissionBudget)
			observeBinding(ctx, candidate.BindingID, candidate.NativeServices, "capacity")
			continue
		}
		tokenReserve = quota.reservation.Total
		eligible, err = capacityAllows(priceLimit, priceUsed, priceInflight, big.NewInt(priceReserve))
		if err == nil && eligible {
			eligible, err = capacityAllows(callLimit, callsUsed, callsInflight, big.NewInt(1))
		}
		if err == nil && eligible {
			eligible, err = capacityAllows(tokenLimit, tokensUsed, tokensInflight, big.NewInt(tokenReserve))
		}
		if err != nil {
			return RuntimeSnapshot{}, err
		}
		if !eligible {
			skipped = skipped.Combine(requestattempt.AdmissionBudget)
			observeBinding(ctx, candidate.BindingID, candidate.NativeServices, "capacity")
			continue
		}
		candidate.Policy.ForceStoreFalse = forceStore == 1
		if !quota.recurringChecked {
			quota.amounts = quota.reservation.Amounts()
			quota.amounts.Calls, _ = db.U128FromBig(big.NewInt(1))
			quota.amounts.Credits, err = db.U128FromBig(big.NewInt(priceReserve))
			if err != nil {
				return RuntimeSnapshot{}, ErrInvariant
			}
			// The joined key and rule-presence check use this transaction's
			// snapshot. Empty current rules need no separate epoch read;
			// token-vector and cumulative budgets were still checked above.
			quota.recurringAvailable = true
			if hasCurrentQuotaRules {
				quota.recurringAvailable, err = donationquota.Available(ctx, tx, candidate.DonationKeyID, decisionNow, quota.amounts)
				if err != nil {
					return RuntimeSnapshot{}, err
				}
			}
			quota.recurringChecked = true
			quotas[candidate.DonationKeyID] = quota
		}
		if !quota.recurringAvailable {
			skipped = skipped.Combine(requestattempt.AdmissionBudget)
			observeBinding(ctx, candidate.BindingID, candidate.NativeServices, "quota")
			sawRecurringLimit = true
			continue
		}
		modelKey := modelQuotaKey{candidate.DonationKeyID, candidate.UpstreamModelID}
		modelAvailable, checked := modelQuotas[modelKey]
		if !checked {
			modelAvailable = true
			if hasModelQuotaLimits {
				modelAvailable, err = donationquota.ModelAvailable(ctx, tx, candidate.DonationKeyID, decisionNow, candidate.UpstreamModelID, quota.amounts)
				if err != nil {
					return RuntimeSnapshot{}, err
				}
			}
			modelQuotas[modelKey] = modelAvailable
		}
		if !modelAvailable {
			skipped = skipped.Combine(requestattempt.AdmissionBudget)
			observeBinding(ctx, candidate.BindingID, candidate.NativeServices, "quota")
			sawRecurringLimit = true
			continue
		}
		candidate.Policy.FlattenToolCalls = snapshot.FlattenToolCalls
		candidate.WeightDenominator = denominator
		weighted = append(weighted, weightedRuntimeCandidate{candidate: candidate, denominator: denominator})
		if len(weighted) > maxBindingBatch {
			return RuntimeSnapshot{}, ErrResourceLimit
		}
	}
	if err := rows.Err(); err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: iterate runtime candidates: %w", err)
	}
	if err := rows.Close(); err != nil {
		return RuntimeSnapshot{}, fmt.Errorf("charity routing: close runtime candidates: %w", err)
	}
	if len(weighted) == 0 {
		if listed != nil {
			observeUnlistedTargets(ctx, tx, modelID, listed)
		}
		if sawRecurringLimit {
			return RuntimeSnapshot{}, skipped.Wrap(donationquota.ErrLimited)
		}
		return RuntimeSnapshot{}, skipped.Wrap(ErrUnavailable)
	}
	var operation connectorcontract.Operation
	if len(operations) > 1 {
		return RuntimeSnapshot{}, ErrInvalidRequest
	}
	if len(operations) == 1 {
		operation = operations[0]
	}
	snapshot.candidates, err = authorizedServiceTargetsTx(ctx, tx, weighted, connectorSet, operation, decisionNow)
	if listed != nil && !slices.ContainsFunc(snapshot.candidates, func(c RuntimeCandidate) bool {
		return c.Authorization.NativeService == connectorcontract.NativeService(operation)
	}) {
		observeUnlistedTargets(ctx, tx, modelID, listed)
	}
	if err != nil {
		if cause := requestattempt.AdmissionCauseOf(err); cause != "" {
			err = skipped.Combine(cause).Wrap(err)
		}
		return RuntimeSnapshot{}, err
	}
	if len(snapshot.candidates) == 0 {
		return RuntimeSnapshot{}, ErrUnavailable
	}
	if freezeOrder {
		strategy, strategyErr := readRoutingStrategy(ctx, tx, modelID)
		if strategyErr != nil {
			return RuntimeSnapshot{}, strategyErr
		}
		snapshot.RouteStrategy = strategy
	}
	return snapshot, nil
}

func capacityAllows(limitBlob, usedBlob, reservedBlob []byte, increment *big.Int) (bool, error) {
	if limitBlob == nil {
		return true, nil
	}
	limit, err := db.DecodeU128(limitBlob)
	if err != nil {
		return false, ErrInvariant
	}
	used, err := db.DecodeU128(usedBlob)
	if err != nil {
		return false, ErrInvariant
	}
	reserved, err := db.DecodeU128(reservedBlob)
	if err != nil {
		return false, ErrInvariant
	}
	current := new(big.Int).Add(used.Big(), reserved.Big())
	if current.Cmp(limit.Big()) >= 0 {
		return false, nil
	}
	return new(big.Int).Add(current, increment).Cmp(limit.Big()) <= 0, nil
}

type capabilityAccess struct {
	level   int
	enabled bool
	intake  string
}

func capabilityAccessTx(ctx context.Context, tx *sql.Tx, userID int64) (capabilityAccess, error) {
	level, err := charityaccess.CurrentLevel(ctx, tx, userID)
	if errors.Is(err, charityaccess.ErrUnavailable) {
		return capabilityAccess{}, ErrUnauthorized
	}
	if err != nil {
		return capabilityAccess{}, err
	}
	var charity, donation string
	err = tx.QueryRowContext(ctx, `SELECT c.value,d.value FROM site_config c JOIN site_config d
    ON d.key='donation_accept_enabled' WHERE c.key='charity_enabled'`).Scan(&charity, &donation)
	if errors.Is(err, sql.ErrNoRows) {
		return capabilityAccess{}, ErrInvariant
	}
	if err != nil {
		return capabilityAccess{}, fmt.Errorf("charity routing: read directory settings: %w", err)
	}
	if charity != "0" && charity != "1" || donation != "0" && donation != "1" {
		return capabilityAccess{}, ErrInvariant
	}
	if charity == "0" && donation == "1" {
		return capabilityAccess{}, ErrInvariant
	}
	intake := "closed"
	if donation == "1" {
		intake = "open"
	}
	return capabilityAccess{level: level, enabled: charity == "1", intake: intake}, nil
}

func (s *Service) DonationIntake(ctx context.Context, userID int64) (_ string, resultErr error) {
	if s == nil || s.readDB == nil || ctx == nil || userID <= 0 {
		return "", ErrInvalidRequest
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "charity_capability")
	if err != nil {
		return "", err
	}
	defer func() { finish(resultErr) }()
	access, err := capabilityAccessTx(ctx, tx, userID)
	if err != nil {
		return "", err
	}
	return access.intake, tx.Commit()
}

func (s *Service) Capability(ctx context.Context, userID, decisionNow int64) (result Capability, resultErr error) {
	if s == nil || s.readDB == nil || ctx == nil || userID <= 0 || decisionNow < 0 || decisionNow > maxUnixSecond {
		return Capability{}, ErrInvalidRequest
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "charity_capability")
	if err != nil {
		return Capability{}, fmt.Errorf("charity routing: begin capability snapshot: %w", err)
	}
	defer func() { finish(resultErr) }()
	access, err := capabilityAccessTx(ctx, tx, userID)
	if err != nil {
		return Capability{}, err
	}
	if !access.enabled {
		if err := tx.Commit(); err != nil {
			return Capability{}, err
		}
		return Capability{State: "feature_disabled", Models: []CapabilityModel{}, DonationIntake: access.intake, ServerNow: decisionNow}, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,provider,model,full_name,pricing_mode,
request_user_price,uncached_user_price,cache_write_user_price,cache_read_user_price,output_user_price,
discount_enabled,discount_percent,discount_start_at,discount_end_at,
(SELECT allowed_level_mask FROM charity_model_access WHERE model_id=charity_models.id),model_types,context_pricing,recurring_discount,auto_ignore_unsupported_parameters FROM charity_models
WHERE enabled=1 ORDER BY id`)
	if err != nil {
		return Capability{}, fmt.Errorf("charity routing: read capability models: %w", err)
	}
	models := make([]CapabilityModel, 0)
	modelIDs := make([]int64, 0)
	allowed := make([]bool, 0)
	for rows.Next() {
		var model CapabilityModel
		var id int64
		var mode, contextPricing, recurring string
		var requestPrice int64
		var tokenPrices [4]int64
		var discountEnabled int
		var mask int
		var discountStart, discountEnd sql.NullInt64
		if err := rows.Scan(&id, &model.Provider, &model.Model, &model.FullName, &mode,
			&requestPrice, &tokenPrices[0], &tokenPrices[1], &tokenPrices[2], &tokenPrices[3],
			&discountEnabled, &model.Discount.Percent, &discountStart, &discountEnd, &mask, &model.ModelTypes, &contextPricing, &recurring, &model.AutoIgnoreUnsupportedParameters); err != nil {
			_ = rows.Close()
			return Capability{}, fmt.Errorf("charity routing: scan capability model: %w", err)
		}
		model.ID = strconv.FormatInt(id, 10)
		model.Discount.Enabled = discountEnabled == 1
		if discountStart.Valid {
			value := discountStart.Int64
			model.Discount.StartAt = &value
		}
		if discountEnd.Valid {
			value := discountEnd.Int64
			model.Discount.EndAt = &value
		}
		if err := projectCapabilityDiscount(&model, recurring, decisionNow); err != nil {
			_ = rows.Close()
			return Capability{}, err
		}
		model.Pricing, err = capabilityPricing(mode, requestPrice, tokenPrices, model.Discount.Percent, model.EffectiveDiscount.Percent.BasisPoints())
		if err != nil {
			_ = rows.Close()
			return Capability{}, err
		}
		if err := capabilityContextPricing(&model.Pricing, contextPricing, model.Discount.Percent, model.EffectiveDiscount.Percent.BasisPoints()); err != nil {
			_ = rows.Close()
			return Capability{}, err
		}
		models = append(models, model)
		modelIDs = append(modelIDs, id)
		allowed = append(allowed, charityaccess.Allows(mask, access.level))
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return Capability{}, fmt.Errorf("charity routing: iterate capability models: %w", err)
	}
	if err := rows.Close(); err != nil {
		return Capability{}, fmt.Errorf("charity routing: close capability models: %w", err)
	}
	allowedIDs := make([]int64, 0, len(modelIDs))
	for index, id := range modelIDs {
		if allowed[index] {
			allowedIDs = append(allowedIDs, id)
		}
	}
	availability, err := callerAvailabilityTx(ctx, tx, userID, access.level, decisionNow, allowedIDs)
	if err != nil {
		return Capability{}, err
	}
	availableIDs := make([]int64, 0, len(allowedIDs))
	for _, id := range allowedIDs {
		if availability[id] {
			availableIDs = append(availableIDs, id)
		}
	}
	rates, err := observability.RecentSuccessBatchTx(ctx, tx, availableIDs, decisionNow)
	if err != nil {
		return Capability{}, err
	}
	if err := tx.Commit(); err != nil {
		return Capability{}, fmt.Errorf("charity routing: commit capability snapshot: %w", err)
	}
	finish(nil)
	if len(models) == 0 {
		return Capability{State: "no_models", Models: []CapabilityModel{}, DonationIntake: access.intake, ServerNow: decisionNow}, nil
	}
	available := make([]CapabilityModel, 0, len(models))
	for index, id := range modelIDs {
		if !allowed[index] {
			continue
		}
		if availability[id] {
			models[index].RecentSuccess = rates[id]
			available = append(available, models[index])
		}
	}
	if len(available) == 0 {
		return Capability{State: "no_candidates", Models: []CapabilityModel{}, DonationIntake: access.intake, ServerNow: decisionNow}, nil
	}
	return Capability{State: "available", Models: available, DonationIntake: access.intake, ServerNow: decisionNow}, nil
}

func capabilityPricing(mode string, requestPrice int64, tokenPrices [4]int64, discountPercent, currentBasisPoints int) (CapabilityPricing, error) {
	pricing := CapabilityPricing{Mode: mode}
	if mode == "per_request" || mode == "per_search_unit" {
		discounted, err := credits.ApplyDiscountPercent(requestPrice, discountPercent)
		if err != nil {
			return CapabilityPricing{}, ErrInvariant
		}
		baseText, discountedText := strconv.FormatInt(requestPrice, 10), strconv.FormatInt(discounted, 10)
		pricing.UserPriceMilli = &baseText
		pricing.DiscountedUserPriceMilli = &discountedText
		current, err := credits.ApplyDiscountBasisPoints(requestPrice, currentBasisPoints)
		if err != nil {
			return CapabilityPricing{}, ErrInvariant
		}
		pricing.CurrentUserPriceMilli = new(strconv.FormatInt(current, 10))
		return pricing, nil
	}
	if mode != "per_token" {
		return CapabilityPricing{}, ErrInvariant
	}
	discounted := [4]int64{}
	current := [4]int64{}
	for index, value := range tokenPrices {
		projected, err := credits.ApplyDiscountPercent(value, discountPercent)
		if err != nil {
			return CapabilityPricing{}, ErrInvariant
		}
		discounted[index] = projected
		current[index], err = credits.ApplyDiscountBasisPoints(value, currentBasisPoints)
		if err != nil {
			return CapabilityPricing{}, ErrInvariant
		}
	}
	pricing.UserPricesMilli = capabilityTokenPrices(tokenPrices)
	pricing.DiscountedUserPricesMilli = capabilityTokenPrices(discounted)
	pricing.CurrentUserPricesMilli = capabilityTokenPrices(current)
	return pricing, nil
}

func capabilityTokenPrices(values [4]int64) *CapabilityTokenPrices {
	return &CapabilityTokenPrices{
		UncachedInput:   strconv.FormatInt(values[0], 10),
		CacheWriteInput: strconv.FormatInt(values[1], 10),
		CacheReadInput:  strconv.FormatInt(values[2], 10),
		Output:          strconv.FormatInt(values[3], 10),
	}
}

func runtimeConnectorSet(connectorTypes []connectorcontract.Type) (map[connectorcontract.Type]struct{}, error) {
	if len(connectorTypes) < 1 {
		return nil, ErrInvalidRequest
	}
	connectorSet := make(map[connectorcontract.Type]struct{}, len(connectorTypes))
	for _, connectorType := range connectorTypes {
		if !connectorType.Valid() {
			return nil, ErrInvalidRequest
		}
		if _, duplicate := connectorSet[connectorType]; duplicate {
			return nil, ErrInvalidRequest
		}
		connectorSet[connectorType] = struct{}{}
	}
	return connectorSet, nil
}

func capabilityGateTx(ctx context.Context, tx *sql.Tx, key string) (string, error) {
	var value string
	if err := tx.QueryRowContext(ctx, `SELECT value FROM site_config WHERE key=?`, key).Scan(&value); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrInvariant
		}
		return "", fmt.Errorf("charity routing: read capability gate: %w", err)
	}
	if value != "0" && value != "1" {
		return "", ErrInvariant
	}
	return value, nil
}
