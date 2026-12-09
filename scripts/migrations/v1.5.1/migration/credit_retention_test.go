package migration

import (
	"database/sql"
	"fmt"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/ddl"
)

func TestCreditRetentionSeedsOnlyReleasedCandidates(t *testing.T) {
	s, err := db.Open(bootstrapTestPath(t, "ledger.db"), bootstrapTestVault(t))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	dbtest.RestoreSchema62Fixture(t, s.DB())
	checkReleasedRetentionStep(t, s.DB())
}

func checkReleasedRetentionStep(t *testing.T, d *sql.DB) {
	t.Helper()
	ctx := t.Context()
	fingerprint, err := db.SchemaManifestHash(ctx, d)
	if err != nil || fingerprint != ddl.Schema62ManifestHash {
		t.Fatal("source manifest", fingerprint, err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users(id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(987,'release fixture',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),100,100)`)
	for i := 1; i <= 4; i++ {
		id := fmt.Sprintf("op_%021dA", i)
		exec(`INSERT INTO credit_operations(id,ledger_seq,kind,source_type,source_id,source_seq,donation_credit_delta_sign,donation_credit_delta_mag,created_at,compacted) VALUES(?,?,'checkin_award','operation',?,zeroblob(16),0,zeroblob(16),100,?)`, id, i, id, i <= 2)
		if i == 1 || i == 4 {
			exec(`INSERT INTO checkins(user_id,site_day,award_milli,operation_id,created_at) VALUES(987,date('2010-01-01',?||' days'),1000,?,100)`, i, id)
		}
	}
	exec("UPDATE credit_compaction SET through_seq=3,details_before=101,sweep_at=100,sweep_after_seq=2 WHERE id=1")
	for cycle := range 2 {
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := migrateCreditRetention(ctx, tx); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		var through, before, columns int
		if err := tx.QueryRowContext(ctx, `SELECT through_seq,details_before,(SELECT count(*) FROM pragma_table_info('credit_compaction')) FROM credit_compaction WHERE id=1`).Scan(&through, &before, &columns); err != nil || through != 3 || before != 101 || columns != 3 {
			tx.Rollback()
			t.Fatal("compaction checkpoint", through, before, columns, err)
		}
		var candidates string
		if err := tx.QueryRowContext(ctx, "SELECT group_concat(ledger_seq,',' ORDER BY ledger_seq) FROM credit_retention_work").Scan(&candidates); err != nil || candidates != "2,3" {
			tx.Rollback()
			t.Fatal(candidates, err)
		}
		if cycle == 0 {
			if err := tx.Rollback(); err != nil {
				t.Fatal(err)
			}
			var clock, position int
			if err := d.QueryRowContext(ctx, "SELECT sweep_at,sweep_after_seq FROM credit_compaction WHERE id=1").Scan(&clock, &position); err != nil || clock != 100 || position != 2 {
				t.Fatal("released sweep state after rollback", clock, position, err)
			}
			fingerprint, err = db.SchemaManifestHash(ctx, d)
			if err != nil || fingerprint != ddl.Schema62ManifestHash {
				t.Fatal("rollback changed released schema", fingerprint, err)
			}
		} else if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	exec("DELETE FROM checkins WHERE user_id=987")
	var remaining string
	if err := d.QueryRowContext(ctx, "SELECT group_concat(ledger_seq,',' ORDER BY ledger_seq) FROM credit_retention_work").Scan(&remaining); err != nil || remaining != "1,2,3" {
		t.Fatal("release after migration", remaining, err)
	}
}
