package migration

import (
	"database/sql"
	"testing"

	fixtureddl "github.com/waiting-here/NonbiriAPI/internal/dbtest/ddl"
)

func TestRekeyCreditOperationAssets(t *testing.T) {
	d, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	d.SetMaxOpenConns(1)
	// A repeated asset, every supported asset, a gap and a header with no
	// surviving entries. The two populated headers have equal time and kind.
	mustExec(t, d, `PRAGMA foreign_keys=ON;
CREATE TABLE credit_operations(id TEXT PRIMARY KEY,ledger_seq INTEGER NOT NULL UNIQUE,created_at INTEGER NOT NULL,kind TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX idx_credit_operations_history ON credit_operations(id,ledger_seq,created_at,kind);
CREATE TABLE credit_entries(operation_id TEXT NOT NULL,line_no INTEGER NOT NULL,asset_type TEXT NOT NULL,PRIMARY KEY(operation_id,line_no)) WITHOUT ROWID;
INSERT INTO credit_operations VALUES('second',103,17,'activity_exchange'),('compacted',1,12,'duel_terminal'),('first',3,17,'activity_exchange');
INSERT INTO credit_entries VALUES('first',0,'general'),('first',1,'general'),('first',2,'sketch_paper'),
 ('second',0,'game'),('second',1,'sketch_brush');`+fixtureddl.CreditOperationAssetsSQL)
	ctx := t.Context()
	// Released foreign keys only checked the operation ID. A stale sequence
	// can point at a different, valid operation of the same kind and time.
	for _, change := range []string{"ledger_seq=103", "kind='duel_terminal'", "created_at=19"} {
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = tx.ExecContext(ctx, "UPDATE credit_operation_assets SET "+change+" WHERE operation_id='first' AND asset_type='general'"); err != nil {
			t.Fatal(err)
		}
		if err = rekeyCreditOperationAssets(ctx, tx); err == nil {
			t.Fatalf("accepted inconsistent projection: %s", change)
		}
		if err = tx.Rollback(); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = rekeyCreditOperationAssets(ctx, tx); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}

	check := func(want string) {
		t.Helper()
		var got string
		if err := d.QueryRowContext(ctx, `SELECT group_concat(o.id||'/'||p.ledger_seq||'/'||p.created_at||'/'||p.kind||'/'||p.asset_type,',' ORDER BY p.ledger_seq,p.asset_type)
 FROM credit_operation_assets p JOIN credit_operations o ON o.ledger_seq=p.ledger_seq`).Scan(&got); err != nil || got != want {
			t.Fatalf("retained assets=%q, want %q, err=%v", got, want, err)
		}
	}
	const first = "first/3/17/activity_exchange/general,first/3/17/activity_exchange/sketch_paper"
	const second = "second/103/17/activity_exchange/game,second/103/17/activity_exchange/sketch_brush"
	check(first + "," + second)
	mustExec(t, d, "DELETE FROM credit_entries WHERE operation_id='first' AND line_no=0")
	check(first + "," + second)
	mustExec(t, d, "DELETE FROM credit_entries WHERE operation_id='first' AND line_no=1")
	check("first/3/17/activity_exchange/sketch_paper," + second)
	mustExec(t, d, "INSERT INTO credit_entries VALUES('first',3,'general')")
	check(first + "," + second)
}
