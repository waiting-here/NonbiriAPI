package migration

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// The registered sources have the same catalog table, no child foreign keys
// and two views SQLite rewrites when the table is renamed.
func migrateDiscoveredProviders(ctx context.Context, tx *sql.Tx) error {
	var table, objects, views string
	if err := tx.QueryRowContext(ctx, `SELECT
 (SELECT sql FROM sqlite_schema WHERE type='table' AND name='model_catalog_entries'),
 (SELECT group_concat(sql,';' ORDER BY type,name) FROM sqlite_schema WHERE tbl_name='model_catalog_entries' AND type IN ('index','trigger') AND sql IS NOT NULL),
 (SELECT group_concat(sql,';' ORDER BY name) FROM sqlite_schema WHERE type='view' AND name IN ('endpoint_key_catalog_entries','charity_model_catalog'))`).Scan(&table, &objects, &views); err != nil {
		return err
	}
	const source = "CHECK(typeof(provider)='text' AND length(provider) BETWEEN 0 AND 128)"
	const target = "CHECK(typeof(provider)='text' AND CASE source_type WHEN 'automatic' THEN length(CAST(provider AS BLOB))<=1048576 ELSE length(provider)<=128 END)"
	if strings.Count(table, source) != 1 {
		return errors.New("unexpected source model catalog provider constraint")
	}
	for _, statement := range []string{
		"ALTER TABLE model_catalog_entries RENAME TO old_model_catalog_entries",
		strings.Replace(table, source, target, 1),
		"INSERT INTO model_catalog_entries SELECT * FROM old_model_catalog_entries",
		// Preserve the original AUTOINCREMENT high-water mark even after deletions.
		`DELETE FROM sqlite_sequence WHERE name='model_catalog_entries';
UPDATE sqlite_sequence SET name='model_catalog_entries' WHERE name='old_model_catalog_entries';
DROP VIEW charity_model_catalog;
DROP VIEW endpoint_key_catalog_entries;
DROP TABLE old_model_catalog_entries`,
		views,
		objects,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}
