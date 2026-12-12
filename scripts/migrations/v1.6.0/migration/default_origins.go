package migration

import (
	"context"
	"database/sql"
)

// These are the complete sqlite_schema.sql digests in all five released,
// fully initialized source manifests. Only the current settings change.
var defaultOriginTables = [...]struct {
	table, column, oldDigest string
}{
	{"endpoints", "capability_origin", "78fc6a5e2cd61ae109ac86ed5de38b04b1562fdfe5e3694e397d35126387e055"},
	{"model_binding_targets", "selection_origin", "171b8f88ed88f3139448938713ba370845db10da697403470c5b63af40bb6283"},
	{"charity_binding_targets", "selection_origin", "226b18a7eded52ed1e73a2267b3dfb4ba0876307ec8f4f196ac8ee1dac167956"},
}

func migrateDefaultOrigins(ctx context.Context, tx *sql.Tx) error {
	var changes [len(defaultOriginTables)]releasedTableChecks
	for i, target := range defaultOriginTables {
		changes[i] = releasedTableChecks{target.table, target.oldDigest, [][2]string{{"'legacy'", "'default'"}}}
	}
	if err := replaceReleasedChecks(ctx, tx, changes[:]...); err != nil {
		return err
	}
	for _, target := range defaultOriginTables {
		_, err := tx.ExecContext(ctx, "UPDATE "+target.table+" SET "+target.column+"='default' WHERE "+target.column+"='legacy'")
		if err != nil {
			return err
		}
	}
	return nil
}
