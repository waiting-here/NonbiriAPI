package bluewhale

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func (f *fixture) unlockBadge(badge string) {
	f.t.Helper()
	tx, err := f.db.BeginTx(f.ctx, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	defer tx.Rollback()
	if ok, err := continuity.ClaimEligibilityTx(f.ctx, tx, f.user, continuity.GameOnboarding, badgePrefix+badge, "v1", 100, nil); err != nil || !ok {
		f.t.Fatal(ok, err)
	}
	if err := tx.Commit(); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) checkBadgeBalance(n int) {
	f.t.Helper()
	var raw []byte
	var ops, postings int
	if err := f.db.QueryRow(`SELECT donation_credit_mag,
	(SELECT count(*) FROM credit_operations WHERE kind='bluewhale_badge_reward' AND donation_credit_user_id=users.id),
	(SELECT count(*) FROM credit_entries e JOIN credit_operations o ON o.id=e.operation_id WHERE o.kind='bluewhale_badge_reward')
	FROM users WHERE id=?`, f.user).Scan(&raw, &ops, &postings); err != nil {
		f.t.Fatal(err)
	}
	amount, err := db.DecodeU128(raw)
	if err != nil || amount.Big().Int64() != 10000*int64(n) || ops != n || postings != 0 {
		f.t.Fatal("donation-only award", n, amount.Decimal(), ops, postings, err)
	}
}

func (f *fixture) redeemHonors(badges, claimed []string) {
	f.t.Helper()
	if len(claimed) != 0 {
		f.t.Fatal("an honor auto-claimed", claimed)
	}
	f.checkBadgeBalance(0)
	general, game := f.balances()
	for i, id := range badges {
		key := fmt.Sprintf("manual-bluewhale-badge-%d", i)
		first, err := f.s.ClaimBadge(f.ctx, f.user, id, key)
		if err != nil || first.Badge != id || first.DonationCredit != "10" {
			f.t.Fatal("first claim", first, err)
		}
		if replay, err := f.s.ClaimBadge(f.ctx, f.user, id, key); err != nil || replay != first {
			f.t.Fatal("same-key recovery", replay, err)
		}
		if prior, err := f.s.ClaimBadge(f.ctx, f.user, id, "other-"+key); err != nil || prior.Badge != id || prior.DonationCredit != "0" {
			f.t.Fatal("already claimed", prior, err)
		}
		f.checkBadgeBalance(i + 1)
	}
	if a, b := f.balances(); a != general || b != game {
		f.t.Fatal("badge changed wallet", a, b)
	}
	state, err := f.s.State(f.ctx, Identity{UserID: f.user})
	if err != nil || !slices.Equal(state.Progress.ClaimedBadges, badges) {
		f.t.Fatal("claimed", state.Progress, err)
	}
	tx, err := f.db.Begin()
	if err != nil {
		f.t.Fatal(err)
	}
	defer tx.Rollback()
	exported, err := f.s.export(f.ctx, tx, f.user, f.now.Load()/1000, 200)
	if err != nil || !slices.Equal(exported.Progress.ClaimedBadges, badges) {
		f.t.Fatal("export", exported.Progress, err)
	}
}

func TestBadgeClaimUsesOldUnlockAndSurvivesConcurrentRequests(t *testing.T) {
	f := newFixture(t)
	const badge = "express_a10"
	const key = "same-bluewhale-badge-request"
	f.unlockBadge(badge)
	f.exec("UPDATE site_config SET value='10000' WHERE key='level_threshold_2_milli'")
	other := addTestPlayer(t, f, "other-badge", "other")
	if _, err := f.s.ClaimBadge(f.ctx, other, badge, key); !errors.Is(err, ErrConflict) {
		t.Fatal("other account", err)
	}
	if _, err := f.s.ClaimBadge(f.ctx, f.user, "unknown", key); !errors.Is(err, ErrInvalid) {
		t.Fatal("unknown", err)
	}
	if _, err := f.s.ClaimBadge(f.ctx, f.user, badge, "bad"); !errors.Is(err, ErrInvalid) {
		t.Fatal("key", err)
	}
	f.exec("UPDATE maintenance_state SET enabled=1 WHERE id=1")
	if _, err := f.s.ClaimBadge(f.ctx, f.user, badge, key); !errors.Is(err, resources.ErrMaintenance) {
		t.Fatal("maintenance", err)
	}
	f.exec("UPDATE maintenance_state SET enabled=0 WHERE id=1")
	f.exec("UPDATE site_config SET value='0' WHERE key='game_bluewhale_enabled'")
	if _, err := f.s.ClaimBadge(f.ctx, f.user, badge, key); !errors.Is(err, ErrDisabled) {
		t.Fatal("disabled", err)
	}
	f.exec("UPDATE site_config SET value='1' WHERE key='game_bluewhale_enabled'")
	grant := f.s.badgeReward
	f.s.badgeReward = func(ctx context.Context, tx *sql.Tx, user, now int64) error {
		if err := grant(ctx, tx, user, now); err != nil {
			return err
		}
		return ErrUnavailable
	}
	if _, err := f.s.ClaimBadge(f.ctx, f.user, badge, key); !errors.Is(err, ErrUnavailable) {
		t.Fatal("rollback", err)
	}
	f.s.badgeReward = grant
	f.checkBadgeBalance(0)
	if st, err := f.s.State(f.ctx, Identity{UserID: f.user}); err != nil || len(st.Progress.ClaimedBadges) != 0 || !slices.Equal(st.Progress.Badges, []string{badge}) {
		t.Fatal("rollback left a claim", st.Progress, err)
	}
	var wg sync.WaitGroup
	out := make(chan BadgeReceipt, 6)
	for i := range 6 {
		wg.Go(func() {
			result, err := f.s.ClaimBadge(f.ctx, f.user, badge, fmt.Sprintf("%s-%d", key, i))
			if err != nil {
				t.Error(err)
				return
			}
			out <- result
		})
	}
	wg.Wait()
	close(out)
	paid, others := 0, 0
	for result := range out {
		switch result.DonationCredit {
		case "10":
			paid++
		case "0":
			others++
		default:
			t.Fatal(result)
		}
	}
	if paid != 1 || others != 5 {
		t.Fatal(paid, others)
	}
	f.checkBadgeBalance(1)
	var level int
	if err := f.db.QueryRow("SELECT auto_level FROM users WHERE id=?", f.user).Scan(&level); err != nil || level != 2 {
		t.Fatal("automatic membership", level, err)
	}
	f.checkRows(0)
}

func TestBadgeClaimCannotReuseAnIntentOrPayAgainAfterReceiptExpiry(t *testing.T) {
	f := newFixture(t)
	f.unlockBadge("express_a20")
	f.unlockBadge("voyage_a20")
	const key = "bluewhale-idempotent-claim"
	if _, err := f.s.ClaimBadge(f.ctx, f.user, "express_a20", key); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.ClaimBadge(f.ctx, f.user, "voyage_a20", key); !errors.Is(err, idempotency.ErrConflict) {
		t.Fatal("intent conflict", err)
	}
	f.exec("UPDATE users SET is_banned=1 WHERE id=?", f.user)
	if _, err := f.s.ClaimBadge(f.ctx, f.user, "express_a20", key); !errors.Is(err, resources.ErrUnauthorized) {
		t.Fatal("unauthorized replay", err)
	}
	f.exec("UPDATE users SET is_banned=0 WHERE id=?", f.user)
	f.now.Add(31 * 86400 * 1000)
	result, err := f.s.ClaimBadge(f.ctx, f.user, "express_a20", key)
	if err != nil || result.DonationCredit != "0" {
		t.Fatal("expired receipt", result, err)
	}
	f.checkBadgeBalance(1)
}
