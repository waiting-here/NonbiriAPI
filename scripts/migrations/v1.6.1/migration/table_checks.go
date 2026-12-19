package migration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// Table checks that do not change the row format can be widened in place.
// Before enabling writes to the catalog, match each entire released definition
// and require every substitution to apply to exactly one clause.
type releasedTableChecks struct {
	table, oldDigest string
	replacements     [][2]string
}

func replaceReleasedChecks(ctx context.Context, tx *sql.Tx, edits ...releasedTableChecks) (err error) {
	originals := make([]string, len(edits))
	changed := make([]string, len(edits))
	for i, target := range edits {
		if err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", target.table).Scan(&originals[i]); err != nil {
			return err
		}
		if fmt.Sprintf("%x", sha256.Sum256([]byte(originals[i]))) != target.oldDigest {
			return fmt.Errorf("unexpected released definition for %s", target.table)
		}
		changed[i] = originals[i]
		for _, replacement := range target.replacements {
			if strings.Count(changed[i], replacement[0]) != 1 {
				return fmt.Errorf("unexpected released check for %s", target.table)
			}
			changed[i] = strings.Replace(changed[i], replacement[0], replacement[1], 1)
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
	for i, target := range edits {
		result, err := tx.ExecContext(ctx, "UPDATE sqlite_schema SET sql=? WHERE type='table' AND name=? AND sql=?", changed[i], target.table, originals[i])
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
	return nil
}
