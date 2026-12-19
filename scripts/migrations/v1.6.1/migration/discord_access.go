package migration

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
	blueconfig "github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

// Transform a copy during read-only validation. Only the explicit offline
// conversion below may replace the actual settings in the database.
func validateSourceControls(ctx context.Context, q queryer, codec *secret.Vault, source int) error {
	if source == 64 {
		return db.ValidateOfflineStorageControls(ctx, q, codec, nil)
	}
	return db.ValidateOfflineStorageControls(ctx, q, codec, func(values map[string]string) error {
		raw, err := previousDiscordRule(values)
		if err != nil {
			return err
		}
		delete(values, "discord_guild_id")
		delete(values, "discord_role_id")
		values[discordgate.ConfigKey] = raw
		if source >= 63 {
			return projectAdvancedVoyageRewards(values)
		}
		// Released v62 had only the original Blue Whale prices.
		absent := (blueconfig.Codec{}).Keys()
		if source == 62 {
			absent = nil
			for key := range blueconfig.DefaultAmounts() {
				switch key {
				case blueconfig.PriceKey, blueconfig.ExpressKey, blueconfig.VoyageKey:
				default:
					absent = append(absent, key)
				}
			}
		}
		return db.FillMissingOfflineDefaults(values, absent)
	})
}

func previousDiscordRule(values map[string]string) (string, error) {
	if _, exists := values[discordgate.ConfigKey]; exists {
		return "", errors.New("unexpected Discord rule in source")
	}
	for _, key := range []string{"discord_guild_id", "discord_role_id"} {
		raw, ok := values[key]
		if !ok || len(raw) > 128 || !utf8.ValidString(raw) || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
			return "", errors.New("missing or invalid Discord access setting")
		}
	}
	return discordgate.Single(values["discord_guild_id"], values["discord_role_id"]), nil
}

func upgradeDiscord(ctx context.Context, tx *sql.Tx) error {
	var guild, role string
	var updated int64
	err := tx.QueryRowContext(ctx, `SELECT g.value,r.value,max(g.updated_at,r.updated_at)
 FROM site_config g CROSS JOIN site_config r
 WHERE g.key='discord_guild_id' AND r.key='discord_role_id'`).Scan(&guild, &role, &updated)
	if err != nil {
		return err
	}
	raw, err := previousDiscordRule(map[string]string{"discord_guild_id": guild, "discord_role_id": role})
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, db.DiscordAccessSchema); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO site_config(key,value,updated_at) VALUES(?,?,?)`, discordgate.ConfigKey, raw, updated); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM site_config WHERE key IN ('discord_guild_id','discord_role_id')`)
	return err
}
