package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func seedDiscordCheck(t *testing.T, db *sql.DB, id int64, facts string) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO discord_access_checks(user_id,status,checked_at,next_check,facts)
 VALUES(?,'frozen',1780000123,1780000999,?)`, id, facts); err != nil {
		t.Fatal(err)
	}
}

func TestDiscordAccessExportUsesOnlyOwnPublicFacts(t *testing.T) {
	const now = 1780000150
	f := newLifecycleTestFixture(t, now)
	db := f.store.DB()
	other := seedLifecycleUser(t, db, "other-discord-user", false, now)
	seedDiscordCheck(t, db, other, `{"private-server":{"present":true,"roles":["other-role"],"at":1780000123000000001}}`)
	coordinator := mustNewLifecycleCoordinator(t, f.config)
	export := func() *DiscordAccessExport {
		t.Helper()
		body, err := coordinator.Export(t.Context(), 7, now)
		if err != nil {
			t.Fatal(err)
		}
		var document ExportDocument
		if err = json.Unmarshal(body, &document); err != nil {
			t.Fatal(err)
		}
		for _, s := range []string{"private-server", "other-role", "secret-digest", "next_check", "1780000999", "internal-only"} {
			if strings.Contains(string(body), s) {
				t.Fatalf("account export includes %q", s)
			}
		}
		return document.User.DiscordAccess
	}
	if export() != nil {
		t.Fatal("unexpected membership details for an unchecked account")
	}
	seedDiscordCheck(t, db, 7, `{
 "222":{"present":false,"at":1780000123000000001,"scope":"secret-digest"},
 "111":{"present":true,"roles":["333"],"at":1780000122999999999,"scope":"secret-digest","extra":"internal-only"}
 }`)
	want := &DiscordAccessExport{Status: "frozen", CheckedAt: 1780000123, Guilds: []DiscordMembershipExport{
		{GuildID: "111", Present: true, Roles: []string{"333"}, ObservedAtUnixNS: "1780000122999999999"},
		{GuildID: "222", Roles: []string{}, ObservedAtUnixNS: "1780000123000000001"},
	}}
	if got := export(); !reflect.DeepEqual(got, want) {
		t.Fatalf("Discord export = %+v, want %+v", got, want)
	}
}

type allowSystemDeletion struct{}

func (allowSystemDeletion) AuthorizeSystemDeletion(context.Context, *sql.Tx, int64) error { return nil }

func TestDiscordAccessChecksFollowAccountDeletion(t *testing.T) {
	for _, source := range []DeleteSource{DeleteSelf, DeleteAdmin, DeleteSystem} {
		t.Run(string(source), func(t *testing.T) {
			f := newLifecycleTestFixture(t, 100)
			db := f.store.DB()
			target := seedLifecycleUser(t, db, "discord-check", false, 100)
			seedDiscordCheck(t, db, target, "{}")
			seedDiscordCheck(t, db, 7, "{}")
			f.config.Ledger = &testLedgerDelete{deleteUser: true}
			f.config.SystemAuth = allowSystemDeletion{}
			coordinator := mustNewLifecycleCoordinator(t, f.config)
			var err error
			switch source {
			case DeleteAdmin:
				admin := seedLifecycleUser(t, db, "discord-admin", true, 100)
				err = coordinator.DeleteAccountByAdmin(t.Context(), AdminAccountDeletion{
					AdminID: admin, UserID: target, ExpectedRevision: "0", IdempotencyKey: strings.Repeat("D", 22), DecisionNow: 100,
				})
			case DeleteSystem:
				err = coordinator.DeleteAccountBySystem(t.Context(), target, 100)
			default:
				if _, err = db.Exec(`CREATE TRIGGER fail_after_cascade AFTER DELETE ON users BEGIN SELECT RAISE(ABORT,'injected failure'); END`); err != nil {
					t.Fatal(err)
				}
				if err = coordinator.DeleteAccount(t.Context(), target, 100); err == nil {
					t.Fatal("account deletion ignored failure")
				}
				var count int
				if err = db.QueryRow("SELECT count(*) FROM discord_access_checks WHERE user_id=?", target).Scan(&count); err != nil || count != 1 {
					t.Fatalf("rollback retained %d checks, err=%v", count, err)
				}
				if _, err = db.Exec("DROP TRIGGER fail_after_cascade"); err != nil {
					t.Fatal(err)
				}
				err = coordinator.DeleteAccount(t.Context(), target, 100)
			}
			if err != nil {
				t.Fatal(err)
			}
			var count, remaining int64
			if err = db.QueryRow("SELECT count(*),coalesce(min(user_id),0) FROM discord_access_checks").Scan(&count, &remaining); err != nil || count != 1 || remaining != 7 {
				t.Fatalf("after deletion: %d checks, remaining user=%d, err=%v", count, remaining, err)
			}
		})
	}
}
