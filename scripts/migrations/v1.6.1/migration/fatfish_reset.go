package migration

import (
	"context"
	"database/sql"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

// FatFishReset is included on source audits and successful conversions only.
// It contains counts, never level contents, user identities or balances.
type FatFishReset struct {
	Levels        int64 `json:"levels"`
	Versions      int64 `json:"versions"`
	Periods       int64 `json:"periods"`
	Nodes         int64 `json:"nodes"`
	Playtests     int64 `json:"playtests"`
	Challenges    int64 `json:"challenges"`
	Progress      int64 `json:"progress_rows"`
	RefundTickets int   `json:"refund_tickets"`
}

type openTicket struct {
	id     string
	userID int64
	price  []byte
}

func inspectFatFish(ctx context.Context, q queryer) (*FatFishReset, []openTicket, error) {
	info := new(FatFishReset)
	var active, summaries, live int64
	if err := q.QueryRowContext(ctx, `SELECT
 (SELECT count(*) FROM fatfish_levels), (SELECT count(*) FROM fatfish_level_versions),
 (SELECT count(*) FROM fatfish_periods), (SELECT count(*) FROM fatfish_nodes),
 (SELECT count(*) FROM fatfish_playtests), (SELECT count(*) FROM fatfish_challenges),
 (SELECT count(*) FROM fatfish_progress), active_challenges, summary_rows,
 (SELECT count(*) FROM fatfish_challenges WHERE state IN ('prepared','active','verifying'))
 FROM fatfish_capacity WHERE id=1`).Scan(&info.Levels, &info.Versions, &info.Periods,
		&info.Nodes, &info.Playtests, &info.Challenges, &info.Progress, &active, &summaries, &live); err != nil {
		return nil, nil, err
	}
	if live != active || summaries != info.Challenges {
		return nil, nil, operatorMessage("Fat Fish challenge counts disagree with the activity counters")
	}

	// The stopped service can no longer settle these challenges. Match the
	// frozen price to the original charge and its payer before issuing money.
	// Prepared challenges, free tickets, playtests and terminal rows never pay.
	rows, err := q.QueryContext(ctx, `SELECT c.id,c.user_id,c.ticket_price_mag,
 EXISTS(SELECT 1 FROM fatfish_financial_receipts r
   JOIN credit_operations o ON o.id=r.operation_id
   JOIN credit_entries e ON e.operation_id=o.id
   JOIN credit_accounts a ON a.id=e.account_id
   WHERE r.receipt_key='ticket:'||c.id AND r.kind='ticket' AND r.operation_id=c.ticket_operation_id
   AND r.amount_mag=c.ticket_price_mag AND o.kind=? AND o.actor_user_id=c.user_id
   AND a.user_id=c.user_id AND a.kind='user' AND a.asset_type='general'
   AND e.delta_sign=-1 AND e.delta_mag=c.ticket_price_mag)
 AND NOT EXISTS(SELECT 1 FROM fatfish_financial_receipts WHERE receipt_key='refund:'||c.id)
 FROM fatfish_challenges c
 WHERE c.state IN ('active','verifying') AND c.playtest=0 AND c.ticket_price_mag<>zeroblob(16)
 ORDER BY c.id`, ledger.KindFatFishTicket)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var tickets []openTicket
	for rows.Next() {
		var ticket openTicket
		var paid bool
		if err := rows.Scan(&ticket.id, &ticket.userID, &ticket.price, &paid); err != nil {
			return nil, nil, err
		}
		if !paid {
			return nil, nil, operatorMessage("an open Fat Fish ticket does not match its payment receipts")
		}
		tickets = append(tickets, ticket)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	info.RefundTickets = len(tickets)
	return info, tickets, nil
}

func refundOpenTicket(ctx context.Context, tx *sql.Tx, ticket openTicket, now int64) error {
	mag, err := db.DecodeU128(ticket.price)
	if err != nil {
		return err
	}
	price, err := ledger.AmountFromBig(mag.Big())
	if err != nil {
		return err
	}
	payer, err := ledger.UserAccount(ctx, tx, ticket.userID)
	if err != nil {
		return err
	}
	platform, err := ledger.CodedAccount(ctx, tx, "platform")
	if err != nil {
		return err
	}
	id, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return err
	}
	plan, err := ledger.NewFatFishRefund(ledger.Meta{OperationID: id, CreatedAt: now}, platform.ID, payer.ID, price)
	if err != nil {
		return err
	}
	if _, err = ledger.Apply(ctx, tx, plan); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO fatfish_financial_receipts(receipt_key,kind,operation_id,amount_mag,created_at)
 VALUES(?, 'refund', ?, ?, ?)`, "refund:"+ticket.id, id, ticket.price, now)
	return err
}

// Only the explicit offline conversion calls this, inside its exclusive
// transaction. Completed ledger operations, payment receipts, paid reward
// receipts, audit history and the other activities are outside the reset.
func resetFatFish(ctx context.Context, tx *sql.Tx, report *Result) error {
	info, tickets, err := inspectFatFish(ctx, tx)
	if err != nil {
		return err
	}
	now := time.Now().Unix()
	for _, ticket := range tickets {
		if err := refundOpenTicket(ctx, tx, ticket, now); err != nil {
			return err
		}
	}
	// The node-to-current-revision edge is deferred until commit.
	if _, err = tx.ExecContext(ctx, `
DELETE FROM fatfish_playtests;
DELETE FROM fatfish_progress;
DELETE FROM fatfish_period_progress;
DELETE FROM fatfish_challenges;
DELETE FROM fatfish_reward_claims WHERE operation_id IS NULL;
DELETE FROM fatfish_graph_layouts;
DELETE FROM fatfish_node_revisions;
DELETE FROM fatfish_nodes;
DELETE FROM fatfish_periods;
DELETE FROM fatfish_deleted_levels;
DELETE FROM fatfish_level_versions;
DELETE FROM fatfish_levels;`); err != nil {
		return err
	}
	var empty int
	if err = tx.QueryRowContext(ctx, `SELECT 1 FROM fatfish_capacity
 WHERE id=1 AND active_challenges=0 AND summary_rows=0`).Scan(&empty); err != nil {
		return err
	}
	// Preserve immutable configuration history. Only append a revision if
	// the old activity actually had a schedule or a non-default setting.
	changed, err := tx.ExecContext(ctx, `UPDATE limited_activity_configs SET visible=0,
 starts_at=NULL,ends_at=NULL,paused=0,module_config='{}',revision=revision+1,updated_at=?
 WHERE activity_key='fat-fish' AND (visible<>0 OR starts_at IS NOT NULL OR ends_at IS NOT NULL
 OR paused<>0 OR module_config<>'{}')`, now)
	if err != nil {
		return err
	}
	if n, err := changed.RowsAffected(); err != nil {
		return err
	} else if n == 1 {
		if _, err := tx.ExecContext(ctx, `INSERT INTO limited_activity_revisions
 (activity_key,revision,visible,starts_at,ends_at,paused,module_config,actor_user_id,created_at)
 SELECT activity_key,revision,visible,starts_at,ends_at,paused,module_config,NULL,updated_at
 FROM limited_activity_configs WHERE activity_key='fat-fish'`); err != nil {
			return err
		}
	}
	if err := replaceReleasedChecks(ctx, tx, releasedTableChecks{
		"fatfish_level_versions", "7521897431150aea278942154a1bc9e6c4bfbb0fe52dbd4b3233788322c46c5a",
		[][2]string{{"engine_version IN (1,2,3)", "engine_version IN (1,2,3,4)"}},
	}); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE schema_state SET version=65,release='v1.6.1' WHERE id=1"); err != nil {
		return err
	}
	report.FatFishReset = info
	return nil
}
