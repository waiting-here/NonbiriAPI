// Package creditretention describes the domain rows that retain old ledger evidence.
package creditretention

import (
	"fmt"
	"slices"
	"strings"
)

type Source struct {
	Kind, Table, Condition string
	Columns                []string
}

func (s Source) Active(prefix string) string { return strings.ReplaceAll(s.Condition, "@", prefix) }

var Sources = []Source{
	{"logical_request", "logical_requests", "@state IN ('accepted','running') OR @ledger_rows_remaining<>zeroblob(16)", []string{"state", "ledger_rows_remaining"}},
	{"dispatch_claim", "dispatch_claims", "@state IN ('claimed','dispatched') OR @donor_reward_state='pending'", []string{"state", "donor_reward_state"}},
	{"period", "thursday_periods", "@state IN ('configured','open','settling','configuration_error')", []string{"state"}},
	{"fishing_batch", "game_fishing_batches", "@state='reserved'", []string{"state"}},
	{"linklink_session", "game_linklink_sessions", "@state='active'", []string{"state"}},
	{"rps_queue", "game_rps_queue", "1", nil}, {"rps_session", "game_rps_sessions", "1", nil},
	{"duel_queue", "game_duel_queue", "1", nil}, {"duel_session", "game_duel_sessions", "@state='active'", []string{"state"}},
	{"catch_session", "game_catch_sessions", "@status IN ('playing','paused')", []string{"status"}},
	{"bluewhale_session", "game_bluewhale_sessions", "@status IN ('playing','sealed')", []string{"status"}},
	{"blackjack_payment", "game_blackjack_payments", "@state='reserved'", []string{"state"}},
	{"image_task", "image_activity_tasks", "@finance_state='reserved'", []string{"finance_state"}},
}

// Some released receipt columns intentionally have no SQL foreign key.
var References = [][2]string{
	{"checkins", "operation_id"}, {"welfare_claims", "operation_id"}, {"game_checkins", "operation_id"},
	{"game_onboarding_completions", "operation_id"}, {"activity_loans", "operation_id"},
	{"game_fishing_batches", "operation_id"}, {"game_linklink_sessions", "operation_id"},
	{"game_rps_queue", "reservation_operation_id"}, {"game_rps_sessions", "terminal_operation_id"},
	{"game_duel_queue", "reservation_operation_id"}, {"game_duel_sessions", "terminal_operation_id"},
	{"game_blackjack_payments", "reserve_operation_id"}, {"game_blackjack_payments", "terminal_operation_id"},
	{"abuse_actions", "operation_id"}, {"image_activity_tasks", "reserve_operation_id"}, {"image_activity_tasks", "terminal_operation_id"},
	{"activity_exchange_receipts", "operation_id"}, {"inactivity_runs", "ledger_operation_id"},
	{"fatfish_challenges", "ticket_operation_id"}, {"fatfish_challenges", "refund_operation_id"},
	{"fatfish_progress", "unlock_operation_id"}, {"fatfish_reward_claims", "operation_id"}, {"fatfish_financial_receipts", "operation_id"},
	{"gacha_operations", "credit_operation_id"}, {"lake_notes_entitlements", "ledger_operation_id"}, {"lake_notes_exchange_receipts", "ledger_operation_id"},
}

const tableSQL = `CREATE TABLE credit_retention_work (
 ledger_seq INTEGER PRIMARY KEY REFERENCES credit_operations(ledger_seq) ON DELETE CASCADE,
 hold_id TEXT,
 log_id INTEGER,
 claim_id TEXT,
 donation_key_id INTEGER
) STRICT;
CREATE INDEX idx_credit_retention_ready ON credit_retention_work(ledger_seq) WHERE hold_id IS NULL;
CREATE INDEX idx_credit_retention_hold ON credit_retention_work(hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX idx_credit_retention_log ON credit_retention_work(log_id) WHERE log_id IS NOT NULL;
CREATE INDEX idx_credit_retention_claim ON credit_retention_work(claim_id) WHERE claim_id IS NOT NULL;
CREATE INDEX idx_credit_retention_key ON credit_retention_work(donation_key_id) WHERE donation_key_id IS NOT NULL;
`
const queueOp = `INSERT INTO credit_retention_work(ledger_seq) SELECT ledger_seq FROM credit_operations
 WHERE ledger_seq<=(SELECT through_seq FROM credit_compaction WHERE id=1) AND `
const wake = ` ON CONFLICT(ledger_seq) DO UPDATE SET hold_id=NULL,log_id=NULL,claim_id=NULL,donation_key_id=NULL WHERE hold_id IS NOT NULL;`

type change struct {
	table, condition, statement string
	columns                     []string
}

func changes() []change {
	var list []change
	for _, r := range References {
		c := r[1]
		list = append(list, change{r[0], "OLD." + c + " IS NOT NEW." + c, queueOp + "id=OLD." + c + wake, []string{c}})
	}
	for _, s := range Sources {
		cond := "OLD.id IS NOT NEW.id"
		if len(s.Columns) > 0 {
			cond += " OR ((" + s.Active("OLD.") + ") AND NOT (" + s.Active("NEW.") + "))"
		}
		list = append(list, change{s.Table, cond, queueOp + "source_type='" + s.Kind + "' AND source_id=OLD.id" + wake, append([]string{"id"}, s.Columns...)})
	}
	list = append(list, change{"fatfish_challenges", "OLD.terminal_at_ms IS NULL AND NEW.terminal_at_ms IS NOT NULL", queueOp + "id=OLD.ticket_operation_id" + wake, []string{"terminal_at_ms"}})
	for _, edge := range []struct {
		table, key string
		cols       []string
	}{
		{"legal_holds", "hold_id", []string{"id", "state", "object_kind", "object_ref"}},
		{"request_logs", "log_id", []string{"id", "logical_request_id"}},
		{"dispatch_claims", "claim_id", []string{"id", "logical_request_id", "donation_key_id"}},
		{"donation_keys", "donation_key_id", []string{"id", "donation_id"}},
	} {
		var diff []string
		for _, c := range edge.cols {
			diff = append(diff, "OLD."+c+" IS NOT NEW."+c)
		}
		list = append(list, change{edge.table, strings.Join(diff, " OR "), "UPDATE credit_retention_work SET hold_id=NULL,log_id=NULL,claim_id=NULL,donation_key_id=NULL WHERE " + edge.key + "=OLD.id;", edge.cols})
	}
	return list
}

// Each statement names its old owner. Update triggers fire only on a changed
// reference or settled source. An insertion cannot remove a retention reason.
func Schema() string {
	var b strings.Builder
	b.WriteString(tableSQL)
	groups := map[string][]string{}
	var tables []string
	for _, c := range changes() {
		name := "credit_retention_update_" + c.table + "_" + strings.Join(c.columns, "_")
		fmt.Fprintf(&b, "CREATE TRIGGER %s AFTER UPDATE OF %s ON %s WHEN %s BEGIN\n %s\nEND;\n", name, strings.Join(c.columns, ","), c.table, c.condition, c.statement)
		if _, ok := groups[c.table]; !ok {
			tables = append(tables, c.table)
		}
		if !slices.Contains(groups[c.table], c.statement) {
			groups[c.table] = append(groups[c.table], c.statement)
		}
	}
	for _, table := range tables {
		fmt.Fprintf(&b, "CREATE TRIGGER credit_retention_delete_%s AFTER DELETE ON %s BEGIN\n %s\nEND;\n", table, table, strings.Join(groups[table], "\n "))
	}
	return b.String()
}

// ReceiptReference tests all domain receipts that retain a compacted header.
func ReceiptReference(id string) string {
	parts := make([]string, 0, len(References))
	for _, ref := range References {
		parts = append(parts, fmt.Sprintf("SELECT 1 FROM %s WHERE %s=%s", ref[0], ref[1], id))
	}
	return "EXISTS(" + strings.Join(parts, " UNION ALL ") + ")"
}
