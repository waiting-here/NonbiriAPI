package db

import (
	"context"
	"database/sql"
	"errors"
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

	// Keep account baselines separate from the sorted entries. Every surviving
	// account must be checked, even if it has only protected entries already
	// included in the opening balance. Both cursors use the same transaction.
	opening, join := "0,zeroblob(16)", ""
	if compacted {
		opening = "COALESCE(b.balance_sign,0),COALESCE(b.balance_mag,zeroblob(16))"
		join = "LEFT JOIN credit_opening_balances b ON b.account_id=a.id"
	}
	accounts, err := tx.QueryContext(ctx, `
SELECT a.id,(a.kind='pool' OR (a.kind='platform' AND a.code<>'platform')),a.asset_type,a.balance_sign,a.balance_mag,`+opening+`
FROM credit_accounts a `+join+` ORDER BY a.id`)
	if err != nil {
		return err
	}
	defer accounts.Close()

	// Read by account so only one account's lines need sorting. The same
	// operation lookup supplies the cutoff and the replay order. Sources from
	// before compaction have no cutoff and must replay all surviving entries.
	entries, err := tx.QueryContext(ctx, `
SELECT a.id,e.asset_type,e.delta_sign,e.delta_mag,e.balance_after_sign,e.balance_after_mag
FROM credit_accounts a CROSS JOIN credit_entries e ON e.account_id=a.id
LEFT JOIN credit_operations o ON o.id=e.operation_id
WHERE ?1 IS NULL OR o.ledger_seq>?1
ORDER BY a.id,o.ledger_seq,e.line_no`, sql.NullInt64{Int64: through, Valid: compacted})
	if err != nil {
		return err
	}
	defer entries.Close()
	var entryAccount int64
	var entryAsset string
	var deltaSign int
	var afterSign sql.NullInt64
	var deltaRaw, afterRaw []byte
	var hasEntry bool
	advance := func() error {
		hasEntry = entries.Next()
		if !hasEntry {
			return entries.Err()
		}
		return entries.Scan(&entryAccount, &entryAsset, &deltaSign, &deltaRaw, &afterSign, &afterRaw)
	}
	if err := advance(); err != nil {
		return err
	}
	running, expected := new(big.Int), new(big.Int)
	for accounts.Next() {
		var id int64
		var nonnegative bool
		var asset string
		var sign, openingSign int
		var raw, openingRaw []byte
		if err := accounts.Scan(&id, &nonnegative, &asset, &sign, &raw, &openingSign, &openingRaw); err != nil {
			return err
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
		for hasEntry && entryAccount == id {
			if entryAsset != asset {
				return errors.New("ledger account asset mismatch")
			}
			delta, err := NewSM128(deltaSign, deltaRaw)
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
			if err := advance(); err != nil {
				return err
			}
		}
		if running.Cmp(expected) != 0 {
			return errors.New("ledger account replay mismatch")
		}
	}
	return accounts.Err()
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
