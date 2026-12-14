package migration

import (
	"context"
	"database/sql"
)

// discardFatFishDrafts removes unpublished edits. Published versions, activity
// references and soft-deletion records retain their original identities.
func discardFatFishDrafts(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM fatfish_levels AS l
 WHERE NOT EXISTS (SELECT 1 FROM fatfish_level_versions WHERE level_id=l.id)
 AND NOT EXISTS (SELECT 1 FROM fatfish_deleted_levels WHERE level_id=l.id)`); err != nil {
		return err
	}
	// Only deleted library entries can remain without an immutable version.
	// The level draft column requires an object even on these inaccessible rows.
	_, err := tx.ExecContext(ctx, `UPDATE fatfish_levels AS l SET
 draft_json=COALESCE((SELECT content_json FROM fatfish_level_versions WHERE level_id=l.id ORDER BY version_number DESC LIMIT 1),'{}'),
 revision=revision+1
 WHERE draft_json<>COALESCE((SELECT content_json FROM fatfish_level_versions WHERE level_id=l.id ORDER BY version_number DESC LIMIT 1),'{}')`)
	return err
}
