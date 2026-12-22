package migration

import (
	"database/sql"
	"strings"
	"testing"
)

// Keep this fixture independent of the live classifiers. Every retained
// operation has a positive API charge, mixed fee, explicit zero or no fee at
// all. Old bucket amounts are decimal strings and can exceed a SQLite int.
func TestRecoverPlatformSplitsFromAggregatesAndRetainedGameEntries(t *testing.T) {
	d, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	tx, err := d.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	must := func(q string, args ...any) {
		t.Helper()
		if _, e := tx.Exec(q, args...); e != nil {
			t.Fatal(e)
		}
	}
	must(`
CREATE TABLE economy_audit_checkpoint(id INTEGER PRIMARY KEY,last_ledger_seq INTEGER,offset_minutes INTEGER);
INSERT INTO economy_audit_checkpoint VALUES (1,50,30);
CREATE TABLE credit_operations(id TEXT PRIMARY KEY,source_id TEXT);
CREATE TABLE credit_accounts(id INTEGER PRIMARY KEY,kind TEXT,code TEXT,asset_type TEXT);
INSERT INTO credit_accounts VALUES(1,'platform','platform','general'),(2,'platform','platform','game'),(3,'platform','charity_reserve','general');
CREATE TABLE credit_operation_assets(operation_id TEXT,asset_type TEXT,ledger_seq INTEGER,created_at INTEGER,kind TEXT,PRIMARY KEY(operation_id,asset_type)) WITHOUT ROWID;
CREATE INDEX idx_credit_operation_assets_kind_time ON credit_operation_assets(asset_type,kind,created_at,ledger_seq);
CREATE TABLE credit_entries(operation_id TEXT,account_id INTEGER,asset_type TEXT,delta_sign INTEGER,delta_mag BLOB, PRIMARY KEY(operation_id,account_id)) WITHOUT ROWID;
CREATE TABLE economy_audit_buckets(asset_type TEXT,kind TEXT,source_type TEXT,channel TEXT,bucket TEXT,bucket_start INTEGER,offset_minutes INTEGER,issued TEXT,user_income TEXT,internal_transfer TEXT,operation_count INTEGER,first_ledger_seq INTEGER,last_ledger_seq INTEGER,platform_in TEXT,platform_out TEXT);
INSERT INTO credit_operation_assets VALUES
 ('paid','general',3,84600,'fishing_settle'),('paid','game',3,84600,'fishing_settle'),
 ('zero','general',4,84631,'fishing_settle'),('pending','general',51,84635,'fishing_settle'),
 ('late','general',27,84590,'fishing_settle'),('duelA','general',28,84598,'duel_terminal'),
 ('duelB','general',29,84599,'duel_terminal'),('whale','general',37,84611,'whale_haven_exchange');
INSERT INTO credit_operations VALUES('duelA','gwt_id'),('duelB','lik_id');
INSERT INTO credit_entries VALUES
 ('paid',1,'general',1,X'00000000000000000000000000000017'),('paid',2,'game',1,X'00000000000000000000000000000019'),
 ('paid',3,'general',1,X'00000000000000000000000000000022'),('pending',1,'general',1,X'00000000000000000000000000000010'),
 ('late',1,'general',1,X'00000000000000000000000000000080'),('duelA',1,'general',1,X'00000000000000000000000000000007'),
 ('duelB',1,'general',1,X'0000000000000000000000000000000B'),('whale',1,'general',1,X'00000000000000010000000000000000');`)
	type sample struct {
		asset, kind, channel, unit               string
		start, first, last, n                    int
		issue, income, transfer, wantIn, wantOut string
	}
	checks := []sample{
		{"general", "charity_settle", "charity", "day", 84600, 1, 2, 2, "0", "20", "100", "80", "0"},
		{"general", "charity_reserve", "charity", "day", 84600, 1, 2, 2, "0", "0", "100", "0", "0"},
		{"game", "ai_terminal", "bidding", "day", 84600, 1, 1, 1, "180", "180", "25", "25", "0"},
		{"game", "fishing_settle", "fishing", "day", 84600, 3, 3, 1, "0", "0", "25", "25", "0"},
		{"general", "fishing_settle", "fishing", "day", 84600, 3, 4, 2, "200", "187", "15", "23", "0"},
		{"general", "fishing_settle", "fishing", "hour", 84600, 3, 4, 2, "200", "187", "15", "23", "0"},
		{"general", "fishing_settle", "fishing", "day", -1800, 5, 27, 2, "501", "225", "15", "", ""},
		{"general", "fishing_settle", "fishing", "hour", 81000, 27, 27, 1, "501", "225", "15", "128", "0"},
		{"general", "duel_terminal", "gwent", "hour", 81000, 28, 28, 1, "0", "110", "140", "7", "0"},
		{"general", "duel_terminal", "likes", "hour", 81000, 29, 29, 1, "0", "110", "140", "11", "0"},
		{"general", "bluewhale_refund", "bluewhale", "day", 84600, 6, 6, 1, "0", "75", "75", "0", "75"},
		{"general", "linklink_entry", "linklink", "day", 84600, 7, 7, 1, "0", "0", "18446744073709551616", "18446744073709551616", "0"},
		{"general", "whale_haven_exchange", "whale_haven", "day", 84600, 37, 37, 1, "18446744073709551616", "0", "0", "18446744073709551616", "0"},
		{"general", "thursday_finalize", "thursday", "day", 84600, 38, 38, 1, "0", "0", "900", "", ""},
		{"general", "future_kind", "unclassified", "day", 84600, 45, 45, 1, "0", "0", "16", "", ""},
	}
	for _, c := range checks {
		must("INSERT INTO economy_audit_buckets VALUES(?,?,'operation',?,?,?,30,?,?,?,?,?,?,NULL,NULL)", c.asset, c.kind, c.channel, c.unit, c.start, c.issue, c.income, c.transfer, c.n, c.first, c.last)
	}
	if err := backfillPlatformFlows(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	for _, c := range checks {
		var in, out sql.NullString
		err := tx.QueryRow("SELECT platform_in,platform_out FROM economy_audit_buckets WHERE asset_type=? AND kind=? AND channel=? AND bucket=? AND bucket_start=?", c.asset, c.kind, c.channel, c.unit, c.start).Scan(&in, &out)
		if err != nil || in.String != c.wantIn || out.String != c.wantOut || in.Valid != (c.wantIn != "") || out.Valid != (c.wantOut != "") {
			t.Errorf("got %v / %v (%v) for %+v", in, out, err, c)
		}
	}
	rows, err := tx.Query("EXPLAIN QUERY PLAN "+splitQuery, 50)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan strings.Builder
	for rows.Next() {
		var id, parent, aux int
		var line string
		if err := rows.Scan(&id, &parent, &aux, &line); err != nil {
			t.Fatal(err)
		}
		plan.WriteString(line + "\n")
	}
	if rows.Err() != nil || !strings.Contains(plan.String(), "idx_credit_operation_assets_kind_time") || strings.Contains(plan.String(), "SCAN e ") {
		t.Fatal(rows.Err(), plan.String())
	}
}
