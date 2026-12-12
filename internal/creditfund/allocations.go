package creditfund

import (
	"context"
	"database/sql"
	"errors"
	"math/big"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func magnitude(n *big.Int) ([]byte, error) {
	v, err := db.U128FromBig(n)
	if err != nil {
		return nil, err
	}
	return db.EncodeU128(v), nil
}

// ActiveReservations is shared by the balance and its drill-down. Bind
// the same snapshot time to count only unexpired, positive allocations.
const ActiveReservations = ` FROM credit_fund_allocations
WHERE remaining_milli>x'00000000000000000000000000000000'
  AND (ends_at IS NULL OR ends_at>?)`

func committedTx(ctx context.Context, tx *sql.Tx, at int64) (*big.Int, int64, error) {
	var raw []byte
	var next int64
	if err := tx.QueryRowContext(ctx, "SELECT nbi_u128_sum(remaining_milli),COALESCE(min(ends_at),0)"+ActiveReservations, at).Scan(&raw, &next); err != nil {
		return nil, 0, err
	}
	return new(big.Int).SetBytes(raw), next, nil
}

const due = ` FROM credit_fund_allocations INDEXED BY credit_fund_by_end
WHERE remaining_milli>x'00000000000000000000000000000000' AND ends_at<=?`

// The quiet-site worker probes without taking a write lock. An administrator
// may transfer money before that worker ticks, including right after startup.
func HasExpired(ctx context.Context, reader *sql.DB, at int64) (bool, error) {
	var found bool
	err := reader.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1"+due+")", at).Scan(&found)
	return found, err
}

func ReleaseExpiredTx(ctx context.Context, tx *sql.Tx, at int64, limit int) error {
	if limit <= 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, `UPDATE credit_fund_allocations SET remaining_milli=zeroblob(16),updated_at=?
WHERE campaign_id IN (SELECT campaign_id`+due+" ORDER BY ends_at,campaign_id LIMIT ?)", at, at, limit)
	return err
}

// Keep the persisted total fully backed even if many codes expired while
// offline. Clear those rows in the same write as a newly funded commitment.
func clearExpiredTx(ctx context.Context, tx *sql.Tx, at int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE credit_fund_allocations SET remaining_milli=zeroblob(16),updated_at=?
WHERE remaining_milli>x'00000000000000000000000000000000' AND ends_at<=?`, at, at)
	return err
}

func allocationTx(ctx context.Context, tx *sql.Tx, id string) (*big.Int, bool, error) {
	var raw []byte
	err := tx.QueryRowContext(ctx, "SELECT remaining_milli FROM credit_fund_allocations WHERE campaign_id=?", id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return new(big.Int), false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return new(big.Int).SetBytes(raw), true, nil
}

// ReserveTx sets the target outstanding amount, not an increment. Call
// after saving the campaign so an unchanged quota also updates the deadline.
func ReserveTx(ctx context.Context, tx *sql.Tx, id string, target ledger.Amount, at int64) error {
	if target.Sign() < 0 {
		return ErrInvalid
	}
	if target.Sign() > 0 {
		if err := clearExpiredTx(ctx, tx, at); err != nil {
			return err
		}
	}
	old, _, err := allocationTx(ctx, tx, id)
	if err != nil {
		return err
	}
	if target.Big().Cmp(old) > 0 {
		held, _, err := committedTx(ctx, tx, at)
		if err != nil {
			return err
		}
		var balance []byte
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(a.balance_mag,zeroblob(16)) FROM credit_fund f
LEFT JOIN credit_accounts a ON a.id=f.account_id WHERE f.id=1`).Scan(&balance); err != nil {
			return err
		}
		if held.Sub(held, old).Add(held, target.Big()).Cmp(new(big.Int).SetBytes(balance)) > 0 {
			return ErrInsufficient
		}
	}
	raw, err := magnitude(target.Big())
	if err != nil {
		return err
	}
	return changed(tx.ExecContext(ctx, `INSERT INTO credit_fund_allocations(campaign_id,remaining_milli,ends_at,updated_at)
SELECT id,?,ends_at,? FROM reward_campaigns WHERE id=? AND (kind='broadcast' OR quota IS NOT NULL)
ON CONFLICT(campaign_id) DO UPDATE SET remaining_milli=excluded.remaining_milli,ends_at=excluded.ends_at,updated_at=excluded.updated_at`, raw, at, id))
}

// ReleaseTx is idempotent and retains the funding choice for reactivation.
func ReleaseTx(ctx context.Context, tx *sql.Tx, id string, at int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE credit_fund_allocations SET remaining_milli=zeroblob(16),updated_at=?
WHERE campaign_id=? AND remaining_milli>zeroblob(16)`, at, id)
	return err
}

// ReduceTx releases one skipped or deleted recipient's unspent reservation.
// For an ordinary campaign there is nothing to release.
func ReduceTx(ctx context.Context, tx *sql.Tx, id string, amount ledger.Amount, at int64) error {
	if amount.Sign() < 0 {
		return ErrInvalid
	}
	if amount.IsZero() {
		return nil
	}
	_, exists, err := allocationTx(ctx, tx, id)
	if err != nil || !exists {
		return err
	}
	return spendTx(ctx, tx, id, amount, at)
}

func spendTx(ctx context.Context, tx *sql.Tx, id string, amount ledger.Amount, at int64) error {
	raw, err := magnitude(amount.Big())
	if err != nil {
		return err
	}
	// The predicate prevents a clamp to zero from concealing an underfunded grant.
	return changed(tx.ExecContext(ctx, `UPDATE credit_fund_allocations
SET remaining_milli=nbi_u128_remaining(remaining_milli,?,zeroblob(16),zeroblob(16)), updated_at=?
WHERE campaign_id=? AND remaining_milli>=?`, raw, at, id, raw))
}

// GrantTx honors an existing campaign's funding source. A mixed bundle draws
// only its general credits from an allocation. Other assets keep their rules.
func GrantTx(ctx context.Context, tx *sql.Tx, meta ledger.Meta, walletID int64, asset ledger.Asset, amount ledger.Amount, title, source, sourceID string) error {
	var kind ledger.Kind
	var campaign string
	switch source {
	case "site_reward":
		kind = ledger.KindSiteReward
		campaign = "broadcast"
	case "redemption_code":
		kind = ledger.KindRedemptionCode
		campaign = "code"
	case "attendance_tier":
		kind = ledger.KindAttendanceTier
	default:
		return ErrInvalid
	}
	var payer int64
	var mutate func() error
	if campaign != "" && asset == ledger.General {
		var funded bool
		var account sql.NullInt64
		err := tx.QueryRowContext(ctx, `SELECT a.campaign_id IS NOT NULL, f.account_id
FROM reward_campaigns c JOIN credit_fund f ON f.id=1
LEFT JOIN credit_fund_allocations a ON a.campaign_id=c.id
WHERE c.id=? AND c.kind=?`, sourceID, campaign).Scan(&funded, &account)
		if err != nil {
			return err
		}
		if funded {
			if !account.Valid {
				return ErrInvariant
			}
			payer = account.Int64
			if kind == ledger.KindSiteReward {
				kind = ledger.KindFundedSiteReward
			} else {
				kind = ledger.KindFundedRedemptionCode
			}
			mutate = func() error { return spendTx(ctx, tx, sourceID, amount, meta.CreatedAt) }
		}
	}
	if mutate == nil {
		external, err := ledger.CodedAssetAccount(ctx, tx, "external", asset)
		if err != nil {
			return err
		}
		payer = external.ID
	}
	plan, err := ledger.NewCampaignGrant(meta, kind, walletID, payer, asset, amount, title)
	if err != nil {
		return err
	}
	_, err = ledger.ApplyWithMutation(ctx, tx, plan, mutate)
	return err
}
