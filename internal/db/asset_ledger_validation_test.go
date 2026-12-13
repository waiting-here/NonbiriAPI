package db

import (
	"strings"
	"testing"
)

func TestAssetReplayAcrossCompaction(t *testing.T) {
	database := openGenerationTwoDDLForTest(t)
	hostileMustExec(t, database, "DROP INDEX IF EXISTS idx_credit_operations_history")
	user := hostileInsertUser(t, database, "asset-replay", 0, 0)
	platform := hostileInsertAccount(t, database, "platform", nil, "platform", -1, hostileBlob16(2), 0)
	reserve := hostileInsertAccount(t, database, "platform", nil, "forward_reserve", 0, hostileBlob16(0), 0)
	wallet := hostileInsertAccount(t, database, "user", user, nil, -1, hostileBlob16(3), 0)
	external := hostileInsertAccount(t, database, "external", nil, "external", 1, hostileBlob16(3), 0)
	empty := hostileInsertAccount(t, database, "platform", nil, "charity_reserve", 0, hostileBlob16(0), 0)

	// The first operation survives under protection. Its two accounts have no
	// more entries, but both still need their stored balances checked.
	held := hostileOID("op_")
	reserved := hostileOIDVariant("op_", 'Z', 'Q')
	settled := hostileOIDVariant("op_", 'B', 'Q')
	for i, id := range []string{held, reserved, settled} {
		hostileInsertOperation(t, database, id, int64(i+1), "admin_user_adjustment", "operation", id)
	}
	const insert = `INSERT INTO credit_entries(operation_id,line_no,account_id,account_kind_snapshot,
 delta_sign,delta_mag,balance_after_sign,balance_after_mag) VALUES(?,?,?,?,?,?,?,?)`
	hostileMustExec(t, database, insert, held, 0, wallet, "user", -1, hostileBlob16(3), nil, nil)
	hostileMustExec(t, database, insert, held, 1, external, "external", 1, hostileBlob16(3), 1, hostileBlob16(3))
	hostileMustExec(t, database, `UPDATE credit_compaction SET through_seq=1 WHERE id=1;
INSERT INTO credit_opening_balances SELECT id,balance_sign,balance_mag FROM credit_accounts WHERE kind IN ('user','external')`)

	// IDs sort settlement before reservation. Replaying in ID order, grouping
	// same-account lines or skipping an anonymous counterpart gives a wrong result.
	hostileMustExec(t, database, insert, reserved, 0, reserve, "platform", 1, hostileBlob16(5), 1, hostileBlob16(5))
	hostileMustExec(t, database, insert, reserved, 1, reserve, "platform", -1, hostileBlob16(1), 1, hostileBlob16(4))
	hostileMustExec(t, database, insert, reserved, 2, platform, "platform", -1, hostileBlob16(4), -1, hostileBlob16(4))
	hostileMustExec(t, database, insert, settled, 0, reserve, "platform", -1, hostileBlob16(4), 0, hostileBlob16(0))
	hostileMustExec(t, database, insert, settled, 1, platform, "platform", 1, hostileBlob16(2), -1, hostileBlob16(2))
	hostileMustExec(t, database, insert, settled, 2, nil, "user", 1, hostileBlob16(2), nil, nil)

	const wrongBalance = "ledger account replay mismatch"
	for _, tc := range []struct {
		name, change        string
		args                []any
		replayErr, auditErr string
	}{
		{"current", "", nil, "", ""},
		{"before compaction existed", "DROP TABLE credit_compaction; DROP TABLE credit_opening_balances", nil, "no such table", ""},
		{"held only", "UPDATE credit_accounts SET balance_mag=? WHERE id=?", []any{hostileBlob16(4), wallet}, wrongBalance, wrongBalance},
		{"empty account", "UPDATE credit_accounts SET balance_sign=1,balance_mag=? WHERE id=?", []any{hostileBlob16(1), empty}, wrongBalance, wrongBalance},
		{"negative reserve", "INSERT INTO credit_opening_balances VALUES(?,-1,?)", []any{reserve, hostileBlob16(1)}, "negative opening reserve during ledger replay", "negative opening reserve during ledger replay"},
		{"overflow", "INSERT INTO credit_opening_balances VALUES(?,1,?)", []any{reserve, hostileMaxSM128()}, ErrInvalidWideScalar.Error(), ErrInvalidWideScalar.Error()},
		// Model a malformed restored balance, independently of the live write guard.
		{"fractional activity balance", `DROP TRIGGER activity_account_integer_insert;
INSERT INTO credit_accounts(kind,code,asset_type,balance_sign,balance_mag,created_at,updated_at)
 VALUES('external','external','sketch_paper',1,x'00000000000000000000000000000001',0,0)`, nil, "fractional activity balance", "fractional activity balance"},
		{"negative running reserve", insert, []any{settled, 3, reserve, "platform", -1, hostileBlob16(1), -1, hostileBlob16(1)}, "negative reserve during ledger replay", "ledger asset conservation mismatch"},
		{"invalid held operation", insert, []any{held, 2, wallet, "user", 1, hostileBlob16(1), nil, nil}, "", "ledger asset conservation mismatch"},
		{"snapshot mismatch", insert, []any{settled, 3, platform, "platform", 0, hostileBlob16(0), -1, hostileBlob16(3)}, "ledger balance snapshot mismatch", "ledger balance snapshot mismatch"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tx, err := database.BeginTx(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			if tc.change != "" {
				if _, err := tx.Exec(tc.change, tc.args...); err != nil {
					t.Fatal(err)
				}
			}
			check := func(name string, err error, want string) {
				t.Helper()
				if (err == nil) != (want == "") || err != nil && !strings.Contains(err.Error(), want) {
					t.Fatalf("%s = %v, want %q", name, err, want)
				}
			}
			check("current replay", ValidateAssetBalances(t.Context(), tx), tc.replayErr)
			check("source audit", ValidateAssetLedger(t.Context(), tx), tc.auditErr)
		})
	}
}
