package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"math/big"
)

// ValidateAssetLedger audits retained monetary facts and balance baselines.
// It streams entries and independently conserves every supported asset.
func ValidateAssetLedger(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `
SELECT e.operation_id,e.asset_type,e.delta_sign,e.delta_mag,a.asset_type
FROM credit_entries e JOIN credit_operations o ON o.id=e.operation_id
LEFT JOIN credit_accounts a ON a.id=e.account_id
ORDER BY o.ledger_seq,e.line_no`)
	if err != nil {
		return err
	}
	operation := ""
	totals := map[string]*big.Int{"general": new(big.Int), "game": new(big.Int), "sketch_paper": new(big.Int), "sketch_brush": new(big.Int)}
	balanced := func() bool {
		for _, total := range totals {
			if total.Sign() != 0 {
				return false
			}
		}
		return true
	}
	for rows.Next() {
		var id, asset string
		var accountAsset sql.NullString
		var sign int
		var raw []byte
		if err := rows.Scan(&id, &asset, &sign, &raw, &accountAsset); err != nil {
			rows.Close()
			return err
		}
		if id != operation {
			if !balanced() {
				rows.Close()
				return errors.New("ledger asset conservation mismatch")
			}
			for _, total := range totals {
				total.SetInt64(0)
			}
			operation = id
		}
		delta, err := NewSM128(sign, raw)
		total, valid := totals[asset]
		if err != nil || !valid || accountAsset.Valid && asset != accountAsset.String {
			rows.Close()
			return errors.New("invalid ledger entry asset")
		}
		if (asset == "sketch_paper" || asset == "sketch_brush") && new(big.Int).Mod(delta.Big(), big.NewInt(1000)).Sign() != 0 {
			rows.Close()
			return errors.New("fractional activity ledger entry")
		}
		total.Add(total, delta.Big())
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if !balanced() {
		return errors.New("ledger asset conservation mismatch")
	}
	return validateAssetBalances(ctx, tx, true)
}

// ValidateAssetBalances replays each surviving account from its retained opening
// balance in the current schema, including signed user debt, without collecting the ledger in RAM.
func ValidateAssetBalances(ctx context.Context, tx *sql.Tx) error {
	return validateAssetBalances(ctx, tx, false)
}

func validateAssetBalances(ctx context.Context, tx *sql.Tx, historical bool) error {
	readState := LedgerCompactionState
	if historical {
		readState = historicalLedgerCompactionState
	}
	through, _, compacted, err := readState(ctx, tx)
	if err != nil {
		return err
	}
	opening, join := "0,zeroblob(16)", ""
	entries := "LEFT JOIN credit_entries e ON e.account_id=a.id"
	if compacted {
		opening = "COALESCE(b.balance_sign,0),COALESCE(b.balance_mag,zeroblob(16))"
		join = "LEFT JOIN credit_opening_balances b ON b.account_id=a.id"
		entries += " AND EXISTS(SELECT 1 FROM credit_operations recent WHERE recent.id=e.operation_id AND recent.ledger_seq>" + fmt.Sprint(through) + ")"
	}
	rows, err := tx.QueryContext(ctx, `
SELECT a.id,(a.kind='pool' OR (a.kind='platform' AND a.code<>'platform')),a.asset_type,a.balance_sign,a.balance_mag,`+opening+`,
 e.delta_sign,e.delta_mag,e.balance_after_sign,e.balance_after_mag
FROM credit_accounts a `+join+` `+entries+`
LEFT JOIN credit_operations o ON o.id=e.operation_id
ORDER BY a.id,o.ledger_seq,e.line_no`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var previous int64
	running, expected := new(big.Int), new(big.Int)
	for rows.Next() {
		var id int64
		var nonnegative bool
		var asset string
		var sign, openingSign int
		var raw, openingRaw, deltaRaw, afterRaw []byte
		var deltaSign, afterSign sql.NullInt64
		if err := rows.Scan(&id, &nonnegative, &asset, &sign, &raw, &openingSign, &openingRaw, &deltaSign, &deltaRaw, &afterSign, &afterRaw); err != nil {
			return err
		}
		if id != previous {
			if running.Cmp(expected) != 0 {
				return errors.New("ledger account replay mismatch")
			}
			balance, err := NewSM128(sign, raw)
			if err != nil {
				return err
			}
			expected.Set(balance.Big())
			if (asset == "sketch_paper" || asset == "sketch_brush") && new(big.Int).Mod(expected, big.NewInt(1000)).Sign() != 0 {
				return errors.New("fractional activity balance")
			}
			opening, err := NewSM128(openingSign, openingRaw)
			if err != nil {
				return err
			}
			running.Set(opening.Big())
			if nonnegative && running.Sign() < 0 {
				return errors.New("negative opening reserve during ledger replay")
			}
			previous = id
		}
		if !deltaSign.Valid {
			continue
		}
		delta, err := NewSM128(int(deltaSign.Int64), deltaRaw)
		if err != nil {
			return err
		}
		running.Add(running, delta.Big())
		if _, err := SM128FromBig(running); err != nil {
			return err
		}
		if nonnegative && running.Sign() < 0 {
			return errors.New("negative reserve during ledger replay")
		}
		if afterSign.Valid {
			after, err := NewSM128(int(afterSign.Int64), afterRaw)
			if err != nil || after.Big().Cmp(running) != 0 {
				return errors.New("ledger balance snapshot mismatch")
			}
			if (asset == "sketch_paper" || asset == "sketch_brush") && new(big.Int).Mod(after.Big(), big.NewInt(1000)).Sign() != 0 {
				return errors.New("fractional activity balance snapshot")
			}
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if running.Cmp(expected) != 0 {
		return errors.New("ledger account replay mismatch")
	}
	return nil
}

func validateAssetCapacity(ctx context.Context, tx *sql.Tx) error {
	var last, count, maximum int64
	var reservedRaw []byte
	if err := tx.QueryRowContext(ctx, `SELECT last_ledger_seq,reserved_future_rows FROM credit_capacity WHERE id=1`).Scan(&last, &reservedRaw); err != nil {
		return err
	}
	through, _, _, err := historicalLedgerCompactionState(ctx, tx)
	if err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(MAX(ledger_seq),?) FROM credit_operations WHERE ledger_seq>?`, through, through).Scan(&count, &maximum); err != nil {
		return err
	}
	reserved, err := DecodeU128(reservedRaw)
	if err != nil || last-through != count || last != maximum || through > last {
		return errors.New("ledger sequence/capacity mismatch")
	}
	total := new(big.Int)
	tables := []string{"logical_requests", "game_fishing_batches", "thursday_periods", "thursday_participants", "game_rps_queue", "game_rps_sessions", "game_onboarding_holds", "game_duel_queue", "game_duel_sessions", "game_blackjack_payments", "image_activity_tasks"}
	for _, table := range tables {
		rows, err := tx.QueryContext(ctx, `SELECT ledger_rows_remaining FROM `+quoteSQLiteIdentifier(table))
		if err != nil {
			return err
		}
		for rows.Next() {
			var raw []byte
			if err := rows.Scan(&raw); err != nil {
				rows.Close()
				return err
			}
			value, err := DecodeU128(raw)
			if err != nil {
				rows.Close()
				return err
			}
			total.Add(total, value.Big())
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
	}
	if total.Cmp(reserved.Big()) != 0 || new(big.Int).Add(total, big.NewInt(last)).Cmp(big.NewInt(math.MaxInt64)) > 0 {
		return errors.New("ledger future capacity mismatch")
	}
	return nil
}
