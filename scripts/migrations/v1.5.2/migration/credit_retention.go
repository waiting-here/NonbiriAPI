package migration

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db/creditretention"
)

// The old sweep could have stopped anywhere. Preserve all business data and
// schedule only old detail rows and headers without a known surviving reference.
func migrateCreditRetention(ctx context.Context, tx *sql.Tx) error {
	// Both retired cursors belong to the CHECK(id=1) checkpoint.
	if _, err := tx.ExecContext(ctx, `ALTER TABLE credit_compaction DROP COLUMN sweep_at;
ALTER TABLE credit_compaction DROP COLUMN sweep_after_seq;`+creditretention.Schema()); err != nil {
		return err
	}
	var q strings.Builder
	q.WriteString(`INSERT INTO credit_retention_work(ledger_seq) SELECT ledger_seq FROM credit_operations o
 WHERE ledger_seq<=(SELECT through_seq FROM credit_compaction WHERE id=1)
 AND (compacted=0 OR NOT CASE source_type WHEN 'operation' THEN `)
	q.WriteString(creditretention.ReceiptReference("o.id"))
	for _, s := range creditretention.Sources {
		fmt.Fprintf(&q, " WHEN '%s' THEN EXISTS(SELECT 1 FROM %s WHERE id=o.source_id)", s.Kind, s.Table)
	}
	q.WriteString(" ELSE 0 END)")
	_, err := tx.ExecContext(ctx, q.String())
	return err
}
