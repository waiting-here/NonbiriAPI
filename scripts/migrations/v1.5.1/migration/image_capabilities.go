package migration

import (
	"context"
	"database/sql"

	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/ddl"
)

// The revision-policy table is the sole child of the capability table. Keep
// foreign keys enabled and restore capture triggers after copying both tables.
func migrateImageCapabilities(ctx context.Context, tx *sql.Tx) error {
	var policyTable string
	if err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE type='table' AND name='image_model_revision_policies'").Scan(&policyTable); err != nil {
		return err
	}
	var definitions string
	if err := tx.QueryRowContext(ctx, `SELECT group_concat(sql,';' ORDER BY type,name) FROM sqlite_schema
WHERE tbl_name IN ('image_model_capability_revisions','image_model_revision_policies')
AND type IN ('index','trigger') AND sql IS NOT NULL`).Scan(&definitions); err != nil {
		return err
	}
	for _, statement := range []string{
		ddl.ImageCapabilityStorageSQL,
		policyTable,
		"INSERT INTO image_model_revision_policies SELECT * FROM saved_image_policies; DROP TABLE saved_image_policies",
		definitions,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}
