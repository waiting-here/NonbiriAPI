package db

import "testing"

func TestWalletHistoryFollowsRetainedPersonalLines(t *testing.T) {
	database := openGenerationTwoDDLForTest(t)
	user := hostileInsertUser(t, database, "history", 0, 0)
	other := hostileInsertUser(t, database, "other-history", 0, 0)
	account := hostileInsertAccount(t, database, "user", user, nil, 0, hostileBlob16(0), 0)
	otherAccount := hostileInsertAccount(t, database, "user", other, nil, 0, hostileBlob16(0), 0)
	operation := hostileOID("op_")
	hostileInsertOperation(t, database, operation, 1, "admin_user_adjustment", "operation", operation)
	const entry = `INSERT INTO credit_entries(operation_id,line_no,account_id,account_kind_snapshot,delta_sign,delta_mag)
 VALUES(?,?,?,'user',?,?)`
	hostileMustExec(t, database, entry, operation, 0, account, 1, hostileBlob16(1))
	hostileMustExec(t, database, entry, operation, 1, account, -1, hostileBlob16(1))
	hostileMustExec(t, database, entry, operation, 2, account, 0, hostileBlob16(0))
	hostileMustExec(t, database, entry, operation, 3, nil, 1, hostileBlob16(1))
	hostileMustExec(t, database, entry, operation, 4, otherAccount, 1, hostileBlob16(1))

	external := hostileInsertAccount(t, database, "external", nil, "external", 0, hostileBlob16(0), 0)
	hostileMustExec(t, database, `INSERT INTO credit_entries(operation_id,line_no,account_id,account_kind_snapshot,delta_sign,delta_mag,balance_after_sign,balance_after_mag)
 VALUES(?,6,?,'external',-1,?,-1,?)`, operation, external, hostileBlob16(1), hostileBlob16(1))

	assertLines := func(want string) {
		t.Helper()
		var got string
		if err := database.QueryRow(`SELECT coalesce(group_concat(line_no || '/' || delta_sign,',' ORDER BY line_no),'') FROM credit_wallet_history`).Scan(&got); err != nil || got != want {
			t.Fatalf("wallet lines %q, want %q: %v", got, want, err)
		}
	}
	assertLines("0/1,1/-1,4/1")
	hostileMustExec(t, database, "SAVEPOINT new_line")
	hostileMustExec(t, database, entry, operation, 5, account, 1, hostileBlob16(1))
	assertLines("0/1,1/-1,4/1,5/1")
	hostileMustExec(t, database, "ROLLBACK TO new_line; RELEASE new_line")
	assertLines("0/1,1/-1,4/1")

	// A projection failure must also undo the originating ledger insert.
	hostileMustExec(t, database, `CREATE TEMP TRIGGER fail_wallet_line BEFORE INSERT ON main.credit_wallet_history
 BEGIN SELECT RAISE(ABORT,'failed wallet insert'); END`)
	hostileMustFail(t, database, entry, operation, 5, account, 1, hostileBlob16(1))
	hostileMustExec(t, database, "DROP TRIGGER temp.fail_wallet_line")
	var count int
	if err := database.QueryRow("SELECT count(*) FROM credit_entries WHERE operation_id=? AND line_no=5", operation).Scan(&count); err != nil || count != 0 {
		t.Fatal("ledger line survived failed projection", count, err)
	}
	assertLines("0/1,1/-1,4/1")

	hostileMustExec(t, database, "DELETE FROM users WHERE id=?", other)
	assertLines("0/1,1/-1")
	if err := database.QueryRow("SELECT count(*) FROM credit_entries WHERE operation_id=? AND line_no=4 AND account_id IS NULL", operation).Scan(&count); err != nil || count != 1 {
		t.Fatal("retained anonymous line", count, err)
	}
	hostileMustFail(t, database, entry, operation, 5, otherAccount, 1, hostileBlob16(1))
	hostileMustExec(t, database, "UPDATE credit_compaction SET through_seq=1 WHERE id=1")
	hostileMustExec(t, database, "UPDATE credit_operations SET compacted=1 WHERE id=?", operation)
	// Parent-first deletion is rejected by the retained-entry compaction guard.
	hostileMustFail(t, database, "DELETE FROM credit_operations WHERE id=?", operation)
	assertLines("0/1,1/-1")
	hostileMustExec(t, database, "DELETE FROM credit_entries WHERE operation_id=? AND line_no=0", operation)
	assertLines("1/-1")
	hostileMustExec(t, database, "DELETE FROM credit_entries WHERE operation_id=?", operation)
	assertLines("")
	hostileMustExec(t, database, "DELETE FROM credit_operations WHERE id=?", operation)
}
