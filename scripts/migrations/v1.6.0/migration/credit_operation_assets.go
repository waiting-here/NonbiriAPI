package migration

import (
	"context"
	"database/sql"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

// The released projection already has one row per retained asset. Read it
// once in operation-ID order, checking the old covering index before the
// wallet-history step retires it. A missing or mismatched header must hit
// the NOT NULL constraint, never silently drop or reassign a row.
//
// Release the old indexes first. Sort the narrow output by its new key so
// both the inserts and their foreign-key checks walk the ledger in order.
func rekeyCreditOperationAssets(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `
DROP TRIGGER credit_operation_assets_insert;
DROP TRIGGER credit_operation_assets_delete;
DROP INDEX idx_credit_operation_assets_seq;
DROP INDEX idx_credit_operation_assets_time;
DROP INDEX idx_credit_operation_assets_kind_time;
ALTER TABLE credit_operation_assets RENAME TO released_credit_operation_assets;
`+db.CreditOperationAssetsTable+`
INSERT INTO credit_operation_assets(ledger_seq,asset_type,created_at,kind)
SELECT o.ledger_seq,p.asset_type,p.created_at,p.kind
FROM released_credit_operation_assets p
LEFT JOIN credit_operations o INDEXED BY idx_credit_operations_history
 ON o.id=p.operation_id AND o.ledger_seq=p.ledger_seq AND o.created_at=p.created_at AND o.kind=p.kind
ORDER BY o.ledger_seq,p.asset_type;
DROP TABLE released_credit_operation_assets;
`+db.CreditOperationAssetsSearch)
	return err
}
