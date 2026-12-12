package migration

import (
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

func TestOfflineDiscordRoleConversion(t *testing.T) {
	store, err := db.Open(bootstrapTestPath(t, "discord.sqlite"), bootstrapTestVault(t))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dbtest.RestoreSchema63Fixture(t, store.DB())
	for _, role := range []string{"456", ""} {
		tx, err := store.DB().BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec("UPDATE site_config SET value=CASE key WHEN 'discord_guild_id' THEN '123' ELSE ? END, updated_at=17 WHERE key IN ('discord_guild_id','discord_role_id')", role); err != nil {
			t.Fatal(err)
		}
		if err = upgradeDiscord(t.Context(), tx); err != nil {
			t.Fatal(err)
		}
		var raw string
		var updated, old int
		if err = tx.QueryRow(`SELECT value,updated_at,(SELECT count(*) FROM site_config WHERE key IN ('discord_guild_id','discord_role_id')) FROM site_config WHERE key='discord_access_rules'`).Scan(&raw, &updated, &old); err != nil || updated != 17 || old != 0 {
			t.Fatal(updated, old, err)
		}
		if role == "" {
			if raw != "" {
				t.Fatal("incomplete source configuration granted access")
			}
		} else {
			p, err := discordgate.Parse(raw)
			if err != nil || len(p.Guilds) != 1 || p.Guilds[0].Mode != "login" || p.Evaluate(map[string]discordgate.Member{"123": {Present: true, Roles: []string{"456"}}}) != discordgate.Allow || p.Evaluate(map[string]discordgate.Member{"123": {Present: true}}) != discordgate.Deny {
				t.Fatal(raw, err)
			}
		}
		if err = tx.Rollback(); err != nil {
			t.Fatal(err)
		}
	}
}
