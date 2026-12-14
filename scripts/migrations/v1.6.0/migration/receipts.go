package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// Each converter returns nil to leave an unrelated or already current reply
// byte-for-byte intact. Only live, completed replies are candidates.
func processStoredReceipts(ctx context.Context, tx *sql.Tx, scope string, asOf int64, apply bool, project func([]byte) ([]byte, error)) (result error) {
	var guard string
	defer func() {
		if guard != "" {
			_, err := tx.ExecContext(context.WithoutCancel(ctx), guard)
			result = errors.Join(result, err)
		}
	}()

	// Lake Notes rewrites most rows on busy sites. Visit adjacent pages
	// together instead of seeking in hash order for each large response.
	// Rare donation and control receipts keep their scoped index scan.
	byRow := scope == string(idempotency.ScopeLakeNotes)
	nextID := int64(math.MinInt64)
	afterActor, afterKey := []byte{}, []byte{}
	type change struct {
		id   int64
		body []byte
	}
	for {
		var rows *sql.Rows
		var err error
		if byRow {
			rows, err = tx.QueryContext(ctx, `SELECT rowid,actor_scope_hash,key_hash,response_body,expires_at FROM idempotency_records NOT INDEXED
   WHERE rowid>=? AND scope=? AND state='completed' AND expires_at>?
   ORDER BY rowid LIMIT 64`, nextID, scope, asOf)
		} else {
			rows, err = tx.QueryContext(ctx, `SELECT rowid,actor_scope_hash,key_hash,response_body,expires_at FROM idempotency_records
   WHERE scope=? AND state='completed' AND expires_at>? AND (actor_scope_hash,key_hash)>(?,?)
   ORDER BY actor_scope_hash,key_hash LIMIT 64`, scope, asOf, afterActor, afterKey)
		}
		if err != nil {
			return err
		}
		var changes []change
		var rowID int64
		count := 0
		for rows.Next() {
			var raw sql.RawBytes
			var expiresAt int64
			if err = rows.Scan(&rowID, &afterActor, &afterKey, &raw, &expiresAt); err != nil {
				break
			}
			var projected []byte
			if projected, err = project(raw); err != nil {
				break
			}
			if len(projected) > idempotency.MaxResponseBytes {
				err = operatorMessage(fmt.Sprintf("offline upgrade: %s reply exceeds %d bytes after conversion; preserve the source and retry after its original expiry (Unix %d)", scope, idempotency.MaxResponseBytes, expiresAt))
				break
			}
			if apply && projected != nil {
				changes = append(changes, change{rowID, projected})
			}
			count++
		}
		if err = errors.Join(err, rows.Close(), rows.Err()); err != nil {
			return err
		}
		if len(changes) > 0 && guard == "" {
			// The exclusive source transaction and its verified manifest fix this
			// definition. Suspend only the terminal-reply guard, until the last page.
			var definition string
			if err := tx.QueryRowContext(ctx, `SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='idempotency_records' AND name='idempotency_identity_update_guard'`).Scan(&definition); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DROP TRIGGER idempotency_identity_update_guard"); err != nil {
				return err
			}
			guard = definition
		}
		for _, c := range changes {
			if _, err := tx.ExecContext(ctx, `UPDATE idempotency_records SET response_body=? WHERE rowid=? AND scope=?`, c.body, c.id, scope); err != nil {
				return err
			}
		}
		if count < 64 || byRow && rowID == math.MaxInt64 {
			return nil
		}
		if byRow {
			nextID = rowID + 1
		}
	}
}
