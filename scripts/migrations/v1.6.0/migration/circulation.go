package migration

import (
	"context"
	"database/sql"
	"math/big"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

// No balances or ledger entries are changed. Recover only the part of each
// old audit bucket that reached the permanent platform account. A pair of
// NULLs means part of a mixed settlement has already been compacted.
func backfillPlatformFlows(ctx context.Context, tx *sql.Tx) error {
	var seq int64
	var offset sql.NullInt64
	if err := tx.QueryRowContext(ctx, "SELECT last_ledger_seq,offset_minutes FROM economy_audit_checkpoint WHERE id=1").Scan(&seq, &offset); err != nil {
		return err
	}
	if seq == 0 {
		return nil
	}

	mixed, err := retainedSplits(ctx, tx, seq, offset.Int64*60)
	if err != nil {
		return err
	}
	known := map[ledger.Kind]bool{}
	for _, k := range ledger.RegisteredKinds() {
		known[k] = true
	}

	rows, err := tx.QueryContext(ctx, `SELECT asset_type,kind,source_type,channel,bucket,bucket_start,issued,user_income,internal_transfer,
operation_count,first_ledger_seq,last_ledger_seq FROM economy_audit_buckets WHERE offset_minutes=?`, offset.Int64)
	if err != nil {
		return err
	}
	defer rows.Close()
	// The anonymous buckets are small next to the ledger. Close their cursor
	// before changing any row, including the size of a WITHOUT ROWID leaf.
	type change struct {
		platformPeriod
		asset           ledger.Asset
		source, in, out string
	}
	var fixes []change
	for rows.Next() {
		var c change
		var issued, income, transfer string
		var count, first, last int64
		if err := rows.Scan(&c.asset, &c.kind, &c.source, &c.channel, &c.unit, &c.start, &issued, &income, &transfer, &count, &first, &last); err != nil {
			return err
		}
		if !known[c.kind] {
			continue
		}
		c.in, c.out = "0", "0"
		switch c.kind {
		case ledger.KindCharitySettle, ledger.KindForwardSettle, ledger.KindAITerminal,
			ledger.KindLinkLinkEntry, ledger.KindCatchTicket, ledger.KindBlueWhaleTicket,
			ledger.KindFatFishUnlock, ledger.KindFatFishTicket, ledger.KindWhaleFeedPurchase:
			// All non-external credits = issuance + internal transfer.
			// The only other positive leg here is the user's refund/reward.
			n, ok := platformProceeds(issued, transfer, income)
			if !ok {
				continue
			}
			c.in = n
		case ledger.KindLinkLinkRefund, ledger.KindCatchRefund, ledger.KindBlueWhaleRefund, ledger.KindFatFishRefund:
			c.out = income
		case ledger.KindThursdayFinalize, ledger.KindRPSRoundCut, ledger.KindDuelTerminal,
			ledger.KindFishingSettle, ledger.KindBlackjackSettle, ledger.KindWhaleExchange:
			if c.asset == ledger.General {
				v := mixed[c.platformPeriod]
				if v == nil || v.count != count || v.first != first || v.last != last {
					continue
				}
				c.in = v.amount.String()
			} else if c.asset == ledger.Game && (c.kind == ledger.KindFishingSettle || c.kind == ledger.KindBlackjackSettle) {
				// Game stakes have no pool split. Winnings are general credits.
				c.in = transfer
			}
		}
		fixes = append(fixes, c)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	stmt, err := tx.PrepareContext(ctx, `UPDATE economy_audit_buckets SET platform_in=?,platform_out=?
WHERE asset_type=? AND kind=? AND source_type=? AND channel=? AND bucket=? AND bucket_start=? AND offset_minutes=?`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, c := range fixes {
		if _, err := stmt.ExecContext(ctx, c.in, c.out, c.asset, c.kind, c.source, c.channel, c.unit, c.start, offset.Int64); err != nil {
			return err
		}
	}
	return nil
}

func platformProceeds(issued, transfer, income string) (string, bool) {
	var n, part big.Int
	if _, ok := n.SetString(issued, 10); !ok {
		return "", false
	}
	if _, ok := part.SetString(transfer, 10); !ok {
		return "", false
	}
	n.Add(&n, &part)
	if _, ok := part.SetString(income, 10); !ok {
		return "", false
	}
	n.Sub(&n, &part)
	return n.String(), n.Sign() >= 0
}

type platformPeriod struct {
	kind          ledger.Kind
	channel, unit string
	start         int64
}

type splitTotal struct {
	first, last, count int64
	amount             big.Int
}

// Only six kinds in the source formats can credit both a general pool and the
// permanent platform account. The asset/kind index excludes ordinary calls,
// logins, holds and rewards. Count operations with no platform fee as well.
const splitQuery = `SELECT p.kind,p.created_at,p.ledger_seq,
CASE WHEN p.kind='duel_terminal' THEN (SELECT source_id FROM credit_operations WHERE id=p.operation_id) ELSE '' END,
e.delta_sign,e.delta_mag
FROM credit_operation_assets p
LEFT JOIN credit_entries e ON e.operation_id=p.operation_id AND e.asset_type=p.asset_type AND e.account_id=(
 SELECT id FROM credit_accounts WHERE kind='platform' AND code='platform' AND asset_type='general')
WHERE p.asset_type='general' AND p.kind IN ('thursday_finalize','rps_round_cut','duel_terminal','fishing_settle','blackjack_settle','whale_haven_exchange')
AND p.ledger_seq<=?`

func retainedSplits(ctx context.Context, tx *sql.Tx, seq, shift int64) (map[platformPeriod]*splitTotal, error) {
	rows, err := tx.QueryContext(ctx, splitQuery, seq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byPeriod := map[platformPeriod]*splitTotal{}
	for rows.Next() {
		var kind ledger.Kind
		var at, no int64
		var src string
		var sign sql.NullInt64
		var raw []byte
		if err := rows.Scan(&kind, &at, &no, &src, &sign, &raw); err != nil {
			return nil, err
		}
		var fee big.Int
		if sign.Valid {
			value, err := db.NewSM128(int(sign.Int64), raw)
			if err != nil {
				return nil, err
			}
			if sign.Int64 < 0 {
				continue
			}
			fee.SetBytes(value.Mag[:])
		}
		channel := ledger.ClassifyForAudit(kind, src).Channel
		for _, span := range []struct {
			unit string
			secs int64
		}{{"day", 86400}, {"hour", 3600}} {
			// Floor even if the first local day began before Unix epoch.
			start := at - ((at+shift)%span.secs+span.secs)%span.secs
			key := platformPeriod{kind, channel, span.unit, start}
			v := byPeriod[key]
			if v == nil {
				v = &splitTotal{first: no, last: no}
				byPeriod[key] = v
			}
			v.first = min(v.first, no)
			v.last = max(v.last, no)
			v.count++
			v.amount.Add(&v.amount, &fee)
		}
	}
	return byPeriod, rows.Err()
}
