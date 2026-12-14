package bluewhale

import (
	"context"
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

type badgeRequest struct {
	Badge string `json:"badge"`
}

type BadgeReceipt struct {
	Badge          string `json:"badge"`
	DonationCredit string `json:"donation_credit"`
}

func validBadge(badge string) bool {
	for _, goal := range badgeGoals {
		if goal.id == badge {
			return true
		}
	}
	return false
}

// ClaimBadge redeems a verified honor separately from a voyage or its first
// clear. The permanent claim outlives sessions, account deletion and retries.
func (s *Service) ClaimBadge(ctx context.Context, user int64, badge, key string) (BadgeReceipt, error) {
	if !validBadge(badge) {
		return BadgeReceipt{}, ErrInvalid
	}
	if _, err := idempotency.KeyHash(key); err != nil {
		return BadgeReceipt{}, ErrInvalid
	}
	tx, ms, err := s.begin(ctx)
	if err != nil {
		return BadgeReceipt{}, err
	}
	defer tx.Rollback()
	now := ms / 1000
	if err := s.authorizer.AuthorizeUserMutation(ctx, tx, user); err != nil {
		return BadgeReceipt{}, err
	}
	actor := startActor(user)
	digest, err := idempotency.RequestDigest(idempotency.DigestInput{
		ActorScopeHash: actor, Method: "POST", Route: config.BadgeClaimsRoute, Body: game.ConfigJSON(badgeRequest{Badge: badge}),
	})
	if err != nil {
		return BadgeReceipt{}, err
	}
	decision, err := idempotency.Begin(ctx, tx, idempotency.BeginInput{Scope: idempotency.ScopeControlMutation, ActorHash: actor, Key: key, RequestHash: digest, DecisionNow: now})
	if err != nil {
		return BadgeReceipt{}, err
	}
	if decision.Kind == idempotency.Replay {
		var prior BadgeReceipt
		if json.Unmarshal(decision.ResponseBody, &prior) != nil || prior.Badge != badge {
			return BadgeReceipt{}, ErrUnavailable
		}
		return prior, nil
	}
	var maintenance bool
	if err = tx.QueryRowContext(ctx, `SELECT enabled FROM maintenance_state WHERE id=1`).Scan(&maintenance); err != nil {
		return BadgeReceipt{}, err
	}
	if maintenance {
		return BadgeReceipt{}, resources.ErrMaintenance
	}
	cfg, err := s.settings(ctx, tx)
	if err != nil {
		return BadgeReceipt{}, err
	}
	if !cfg.Enabled {
		return BadgeReceipt{}, ErrDisabled
	}
	earned, err := continuity.HasEligibilityTx(ctx, tx, user, continuity.GameOnboarding, badgePrefix+badge, "v1", now)
	if err != nil {
		return BadgeReceipt{}, err
	}
	if !earned {
		return BadgeReceipt{}, ErrConflict
	}
	fresh, err := continuity.ClaimEligibilityTx(ctx, tx, user, continuity.GameOnboarding, badgeClaimPrefix+badge, "v1", now, nil)
	if err != nil {
		return BadgeReceipt{}, err
	}
	if !fresh {
		// A different device or a retry after the short receipt expired.
		// No new ledger or idempotency row is needed to report this state.
		return BadgeReceipt{Badge: badge, DonationCredit: "0"}, nil
	}
	if err := s.badgeReward(ctx, tx, user, now); err != nil {
		return BadgeReceipt{}, err
	}
	if err := useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: user, At: now, Kind: useractivity.BlueWhale, Fresh: true}); err != nil {
		return BadgeReceipt{}, err
	}
	result := BadgeReceipt{Badge: badge, DonationCredit: game.FormatAmount(ledger.BlueWhaleBadgeMilli)}
	if err := idempotency.Complete(ctx, tx, decision, 200, game.ConfigJSON(result)); err != nil {
		return BadgeReceipt{}, err
	}
	if err := tx.Commit(); err != nil {
		return BadgeReceipt{}, err
	}
	return result, nil
}
