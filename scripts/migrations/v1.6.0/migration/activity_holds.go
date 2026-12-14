package migration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

// The old governance invariant paused these four activities until an operator
// resumed the worker. Preserve that scope when they become independent jobs.
func expandActivityHolds(ctx context.Context, tx *sql.Tx) error {
	var cursor string
	err := tx.QueryRowContext(ctx, "SELECT cursor_text FROM worker_checkpoints WHERE worker_key=?", worker.RetentionKey).Scan(&cursor)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || cursor == "" {
		return err
	}
	checkpoint := worker.Checkpoint{WorkerKey: worker.RetentionKey, Cursor: cursor}
	failures, err := checkpoint.RetentionFailures()
	if err != nil {
		// The worker already refuses an unreadable cursor. Leave it intact.
		return nil
	}
	for i, f := range failures {
		if f.Domain == "governance" && f.Code == string(worker.ErrorInvariant) {
			changed := make([]worker.RetentionFailure, 0, len(failures)+3)
			changed = append(changed, failures[:i]...)
			for _, name := range []string{"inactivity", "image_activity", "lake_notes", "gacha"} {
				changed = append(changed, worker.RetentionFailure{Domain: name, Code: f.Code})
			}
			changed = append(changed, failures[i+1:]...)
			data, err := json.Marshal(changed)
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, "UPDATE worker_checkpoints SET cursor_text=? WHERE worker_key=?", string(data), worker.RetentionKey)
			return err
		}
	}
	return nil
}
