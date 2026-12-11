package migration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"strings"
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

func migrateDefaultOrigins(ctx context.Context, tx *sql.Tx) (err error) {
	var originals [len(defaultOriginTables)]string
	for i, target := range defaultOriginTables {
		if err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", target.table).Scan(&originals[i]); err != nil {
			return err
		}
		if fmt.Sprintf("%x", sha256.Sum256([]byte(originals[i]))) != target.oldDigest || strings.Count(originals[i], "'legacy'") != 1 {
			return fmt.Errorf("unexpected released definition for %s", target.table)
		}
	}
	var version int32
	if err := tx.QueryRowContext(ctx, "PRAGMA schema_version").Scan(&version); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "PRAGMA writable_schema=ON"); err != nil {
		return err
	}
	// The upgrader owns this exclusive connection until synchronous rollback
	// or commit, then closes the entire one-connection pool.
	editing := true
	defer func() {
		if editing {
			_, resetErr := tx.ExecContext(context.WithoutCancel(ctx), "PRAGMA writable_schema=RESET")
			err = errors.Join(err, resetErr)
		}
	}()
	for i, target := range defaultOriginTables {
		newSQL := strings.Replace(originals[i], "'legacy'", "'default'", 1)
		result, err := tx.ExecContext(ctx, "UPDATE sqlite_schema SET sql=? WHERE type='table' AND name=? AND sql=?", newSQL, target.table, originals[i])
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return fmt.Errorf("could not replace definition for %s", target.table)
		}
	}
	if _, err = tx.ExecContext(ctx, fmt.Sprintf("PRAGMA schema_version=%d", version+1)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "PRAGMA writable_schema=RESET"); err != nil {
		return err
	}
	editing = false
	for _, target := range defaultOriginTables {
		_, err := tx.ExecContext(ctx, "UPDATE "+target.table+" SET "+target.column+"='default' WHERE "+target.column+"='legacy'")
		if err != nil {
			return err
		}
	}
	return nil
}
