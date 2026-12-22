package charityrouting

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"

	"github.com/waiting-here/NonbiriAPI/internal/charityaccess"
	"github.com/waiting-here/NonbiriAPI/internal/charityreserve"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/credits"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

type CharityModelPreflight struct {
	AutoIgnoreUnsupportedParameters bool
	Found                           bool
	FeatureEnabled                  bool
	CharitySuspended                bool
	ModelEnabled                    bool
	UserLevel                       int
	AllowedLevels                   []int
	LevelAllowed                    bool
	PricingMode                     string
	RequiredMilli                   int64
	BalanceSufficient               bool
	CurrentlyAvailable              bool
	Availability                    string
	ModelTypes                      modeltype.Set
	UsableTypes                     modeltype.Set
	ChatMinimumChars                *int
}

// ModelPreflightTx evaluates zero-cost read-only admission and resource facts
// for one charity model in the caller's existing read transaction. It never
// reserves credits, writes receipts, or exposes donor or key identities.
func (s *Service) ModelPreflightTx(ctx context.Context, tx *sql.Tx, userID int64, fullName string, decisionNow int64) (CharityModelPreflight, error) {
	if s == nil || ctx == nil || tx == nil || userID <= 0 || fullName == "" || decisionNow < 0 || decisionNow > maxUnixSecond {
		return CharityModelPreflight{}, ErrInvalidRequest
	}
	level, err := charityaccess.CurrentLevel(ctx, tx, userID)
	if err != nil {
		if errors.Is(err, charityaccess.ErrUnavailable) {
			return CharityModelPreflight{}, ErrUnauthorized
		}
		return CharityModelPreflight{}, err
	}
	var gate string
	var minimum sql.NullString
	var suspendedUntil sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT c.value,u.charity_suspended_until,m.value
FROM users u
JOIN site_config c ON c.key='charity_enabled'
LEFT JOIN site_config m ON m.key='charity_min_chars'
WHERE u.id=?`, userID).Scan(&gate, &suspendedUntil, &minimum); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return CharityModelPreflight{}, ErrUnauthorized
		}
		return CharityModelPreflight{}, fmt.Errorf("charity routing: read model preflight caller: %w", err)
	}
	if gate != "0" && gate != "1" {
		return CharityModelPreflight{}, ErrInvariant
	}
	out := CharityModelPreflight{
		FeatureEnabled:    gate == "1",
		CharitySuspended:  suspendedUntil.Valid && suspendedUntil.Int64 > decisionNow,
		UserLevel:         level,
		AllowedLevels:     []int{},
		LevelAllowed:      true,
		BalanceSufficient: true,
		Availability:      "not_found",
	}

	var modelID, requestPrice int64
	var enabled, discount, discountEnabled, mask int
	var pricingMode, recurring, encodedPolicy string
	var discountStart, discountEnd sql.NullInt64
	var transport transportpolicy.Rule
	var types modeltype.Set
	err = tx.QueryRowContext(ctx, `SELECT cm.id,cm.enabled,cm.pricing_mode,cm.request_user_price,
cm.discount_percent,cm.discount_enabled,cm.discount_start_at,cm.discount_end_at,
cm.role_policy,cm.transport_rule,cm.model_types,cm.recurring_discount,a.allowed_level_mask,cm.auto_ignore_unsupported_parameters
FROM charity_models cm
JOIN charity_model_access a ON a.model_id=cm.id
WHERE cm.full_name=?`, fullName).Scan(
		&modelID, &enabled, &pricingMode, &requestPrice,
		&discount, &discountEnabled, &discountStart, &discountEnd,
		&encodedPolicy, &transport, &types, &recurring, &mask, &out.AutoIgnoreUnsupportedParameters,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return CharityModelPreflight{}, fmt.Errorf("charity routing: read model preflight row: %w", err)
	}
	if !transport.Valid() {
		return CharityModelPreflight{}, ErrInvariant
	}
	if _, err := rolepolicy.Decode(encodedPolicy); err != nil {
		return CharityModelPreflight{}, ErrInvariant
	}
	levels, err := charityaccess.Levels(mask)
	if err != nil {
		return CharityModelPreflight{}, ErrInvariant
	}
	out.Found = true
	out.ModelEnabled = enabled == 1
	out.AllowedLevels = levels
	out.LevelAllowed = charityaccess.Allows(mask, level)
	out.PricingMode = pricingMode
	out.ModelTypes = types.Clone()
	// The same threshold is visible in a short-content warning. Missing or
	// invalid guidance must neither mean "off" nor suppress other checks.
	if out.FeatureEnabled && !out.CharitySuspended && types.Supports(connectorcontract.OperationChatCompletions) && minimum.Valid {
		if n, ok := parseChatMinimum(minimum.String); ok {
			out.ChatMinimumChars = &n
		}
	}

	activeDiscount, err := activeDiscountAt(discount, discountEnabled, discountStart, discountEnd, recurring, decisionNow)
	if err != nil {
		return CharityModelPreflight{}, err
	}
	reserveConfigured := true
	switch pricingMode {
	case "per_request":
		out.RequiredMilli, err = credits.ApplyDiscountBasisPoints(requestPrice, activeDiscount)
		if err != nil {
			return CharityModelPreflight{}, ErrInvariant
		}
	case "per_token", "per_search_unit":
		out.RequiredMilli, err = charityreserve.Resolve(ctx, tx, modelID)
		if errors.Is(err, charityreserve.ErrNotConfigured) {
			out.RequiredMilli = 0
			reserveConfigured = false
		} else if err != nil {
			return CharityModelPreflight{}, ErrInvariant
		}
	default:
		return CharityModelPreflight{}, ErrInvariant
	}

	var balanceSign int
	var balanceMagnitude []byte
	if err := tx.QueryRowContext(ctx, `SELECT balance_sign,balance_mag FROM credit_accounts
WHERE kind='user' AND user_id=? AND asset_type='general'`, userID).Scan(&balanceSign, &balanceMagnitude); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return CharityModelPreflight{}, ErrInvariant
		}
		return CharityModelPreflight{}, fmt.Errorf("charity routing: read model preflight balance: %w", err)
	}
	magnitude, err := db.DecodeU128(balanceMagnitude)
	if err != nil || balanceSign < -1 || balanceSign > 1 || balanceSign == 0 && magnitude.Big().Sign() != 0 || balanceSign != 0 && magnitude.Big().Sign() == 0 {
		return CharityModelPreflight{}, ErrInvariant
	}
	out.BalanceSufficient = reserveConfigured && (out.RequiredMilli <= 0 || (balanceSign > 0 && magnitude.Big().Cmp(big.NewInt(out.RequiredMilli)) >= 0))

	switch {
	case !out.FeatureEnabled:
		out.Availability = "feature_disabled"
	case out.CharitySuspended:
		out.Availability = "charity_suspended"
	case !out.ModelEnabled:
		out.Availability = "model_disabled"
	case !out.LevelAllowed:
		out.Availability = "level_denied"
	case !reserveConfigured:
		out.Availability = "reserve_unconfigured"
	default:
		avail, err := availableOperationsTx(ctx, tx, []int64{modelID}, decisionNow, userID, level)
		if err != nil {
			return CharityModelPreflight{}, err
		}
		out.UsableTypes = avail[modelID].Clone()
		out.CurrentlyAvailable = len(out.UsableTypes) > 0
		out.Availability = "no_usable_key"
		if out.CurrentlyAvailable {
			out.Availability = "available"
		}
	}
	return out, nil
}
