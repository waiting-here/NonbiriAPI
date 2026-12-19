package migration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/whalehaven/config"
)

// Materialize defaults that earlier versions supplied when reading an epoch.
// Keep its revision, effective time and all configured values.
func migrateWhaleSettings(ctx context.Context, tx *sql.Tx, apply bool) error {
	var revision int64
	for {
		var document []byte
		err := tx.QueryRowContext(ctx, "SELECT revision,document FROM whale_haven_settings WHERE revision>? ORDER BY revision LIMIT 1", revision).Scan(&revision, &document)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var saved config.Settings
		if err := json.Unmarshal(document, &saved); err != nil {
			return err
		}
		if saved.Validate() == nil {
			continue
		}
		complete := config.Defaults()
		if err := json.Unmarshal(document, &complete); err != nil {
			return err
		}
		if err := complete.Validate(); err != nil {
			return err
		}
		if apply {
			values, err := json.Marshal(complete.Values)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE whale_haven_settings SET document=json_set(document, '$.values', json(?)) WHERE revision=?", string(values), revision); err != nil {
				return err
			}
		}
	}
}
