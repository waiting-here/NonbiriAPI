package dbfixture

import (
	"database/sql"
	"testing"
)

// FreezeDiscord simulates a confirmed loss of access while work is queued.
func FreezeDiscord(t testing.TB, database *sql.DB, users ...int64) {
	t.Helper()
	const rules = `{"guilds":[{"id":"123","mode":"query"}],"rule":{"op":"member","guild_id":"123"},"enforcement":"enforce"}`
	if _, err := database.Exec("UPDATE site_config SET value=? WHERE key='discord_access_rules'", rules); err != nil {
		t.Fatal(err)
	}
	for _, id := range users {
		if _, err := database.Exec(`INSERT INTO discord_access_checks(user_id,status,facts,checked_at,next_check) VALUES(?,'frozen','{}',0,0)`, id); err != nil {
			t.Fatal(err)
		}
	}
}
