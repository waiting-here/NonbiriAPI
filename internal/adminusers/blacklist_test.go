package adminusers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func TestBlacklistNewestFirstAcrossPageAndCursorModes(t *testing.T) {
	f := newAdminUsersFixture(t)
	want := []string{"123456789012345602", "123456789012345601", "123456789012345699"}
	for i, id := range want {
		created := adminUsersTestNow - 10
		if i == 2 {
			created--
		}
		if _, err := f.store.DB().Exec(`INSERT INTO discord_blacklist(discord_id,reason,created_at) VALUES(?,'ordering fixture',?)`, id, created); err != nil {
			t.Fatal(err)
		}
	}
	page, err := f.service.listBlacklistFiltered(context.Background(), f.adminID, roleAdmin,
		BlacklistQuery{Q: "ordering fixture", Page: &pagination.Request{Page: 1, Size: 20}})
	if err != nil || len(page.Data) != len(want) {
		t.Fatalf("page = %+v, %v", page, err)
	}
	for i, id := range want {
		if page.Data[i].DiscordID != id {
			t.Fatalf("position %d = %s, want %s", i, page.Data[i].DiscordID, id)
		}
	}
	cursor := ""
	for i, id := range want {
		page, err = f.service.listBlacklistFiltered(context.Background(), f.adminID, roleAdmin,
			BlacklistQuery{Q: "ordering fixture", Limit: 1, Cursor: cursor})
		if err != nil || len(page.Data) != 1 || page.Data[0].DiscordID != id {
			t.Fatalf("cursor page %d = %+v, %v", i, page, err)
		}
		if i == len(want)-1 {
			if page.NextCursor != nil {
				t.Fatal("unexpected final cursor")
			}
			break
		}
		if page.NextCursor == nil {
			t.Fatal("missing next cursor")
		}
		cursor = *page.NextCursor
		if _, err := f.service.listBlacklistFiltered(context.Background(), f.adminID, roleAdmin,
			BlacklistQuery{Q: "another filter", Limit: 1, Cursor: cursor}); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("cursor escaped its filter: %v", err)
		}
	}
}

func blacklistRequest(f *adminUsersFixture, add bool, id, reason, key string) *httptest.ResponseRecorder {
	route := routeBlacklist
	body := fmt.Sprintf(`{"discord_id":%q,"reason":%q}`, id, reason)
	target := route
	if !add {
		route = routeBlacklistRemove
		body = ""
		target = strings.ReplaceAll(route, "{discordID}", id)
	}
	req := httptest.NewRequest("POST", target, strings.NewReader(body))
	req.SetPathValue("discordID", id)
	req.Header.Set("Idempotency-Key", key)
	w := httptest.NewRecorder()
	f.registrar.handler("POST", route)(w, req, AdminPrincipal{UserID: f.adminID})
	return w
}
func TestBlacklistExistingAccountRevocationReplayAndRemoval(t *testing.T) {
	f := newAdminUsersFixture(t)
	user := f.seedUser("blacklist", false)
	const id = "123456789012345678"
	if _, err := f.store.DB().Exec("UPDATE users SET discord_id=? WHERE id=?", id, user); err != nil {
		t.Fatal(err)
	}
	f.addSession(user, "blacklist-session")
	canceled, finalized := 0, 0
	f.service.cancelUserDuelsTx = func(_ context.Context, _ *sql.Tx, target int64, _ string, _ int64) (func(bool), error) {
		if target != user {
			t.Fatal("wrong target")
		}
		canceled++
		return func(committed bool) {
			if committed {
				finalized++
			}
		}, nil
	}
	for range 2 {
		result := blacklistRequest(f, true, id, "policy violation", "AAAAAAAAAAAAAAAAAAAAAA")
		if result.Code != http.StatusNoContent {
			t.Fatalf("add=%d %s", result.Code, result.Body.String())
		}
	}
	var banned, sessions, keys, entries int
	var until sql.NullInt64
	if err := f.store.DB().QueryRow("SELECT is_banned,banned_until FROM users WHERE id=?", user).Scan(&banned, &until); err != nil {
		t.Fatal(err)
	}
	if err := f.store.DB().QueryRow("SELECT count(*) FROM sessions WHERE user_id=?", user).Scan(&sessions); err != nil {
		t.Fatal(err)
	}
	if err := f.store.DB().QueryRow("SELECT count(*) FROM caller_keys WHERE user_id=? AND key_hash IS NOT NULL", user).Scan(&keys); err != nil {
		t.Fatal(err)
	}
	if err := f.store.DB().QueryRow("SELECT count(*) FROM discord_blacklist WHERE discord_id=?", id).Scan(&entries); err != nil {
		t.Fatal(err)
	}
	if banned != 1 || until.Valid || sessions != 0 || keys != 0 || entries != 1 || canceled != 1 || finalized != 1 || len(f.invalidator.users) != 1 {
		t.Fatalf("revocation=%d %v %d %d %d cancel=%d finalize=%d invalidations=%v", banned, until, sessions, keys, entries, canceled, finalized, f.invalidator.users)
	}
	body := fmt.Sprintf(`{"expected_revision":%q}`, f.revision(user))
	denied := f.request("POST", routeUnban, "/admin/api/users/1/unban", body, user, "BBBBBBBBBBBBBBBBBBBBBA")
	if denied.Code != http.StatusConflict {
		t.Fatalf("blacklist unban=%d %s", denied.Code, denied.Body.String())
	}
	if _, err := f.store.DB().Exec("UPDATE users SET is_banned=0 WHERE id=?", user); err == nil {
		t.Fatal("database allowed blacklist bypass")
	}
	removed := blacklistRequest(f, false, id, "", "CCCCCCCCCCCCCCCCCCCCCA")
	if removed.Code != http.StatusNoContent {
		t.Fatalf("remove=%d %s", removed.Code, removed.Body.String())
	}
	if err := f.store.DB().QueryRow("SELECT is_banned FROM users WHERE id=?", user).Scan(&banned); err != nil || banned != 1 {
		t.Fatal("removal implicitly unbanned", err)
	}
	restored := f.request("POST", routeUnban, "/admin/api/users/1/unban", body, user, "DDDDDDDDDDDDDDDDDDDDDA")
	if restored.Code != http.StatusNoContent {
		t.Fatalf("separate unban=%d %s", restored.Code, restored.Body.String())
	}
}

func TestBlacklistRollbackFinalAuthorityAndFutureIdentity(t *testing.T) {
	f := newAdminUsersFixture(t)
	user := f.seedUser("rollback", false)
	const id = "123456789012345679"
	if _, err := f.store.DB().Exec("UPDATE users SET discord_id=? WHERE id=?", id, user); err != nil {
		t.Fatal(err)
	}
	f.addSession(user, "retained-session")
	if _, err := f.store.DB().Exec(`CREATE TRIGGER reject_blacklist BEFORE INSERT ON discord_blacklist BEGIN SELECT RAISE(ABORT,'injected failure');END`); err != nil {
		t.Fatal(err)
	}
	response := blacklistRequest(f, true, id, "reason", "EEEEEEEEEEEEEEEEEEEEEA")
	if response.Code < 500 {
		t.Fatal("failure injection ignored")
	}
	var banned, sessions int
	if err := f.store.DB().QueryRow("SELECT is_banned FROM users WHERE id=?", user).Scan(&banned); err != nil {
		t.Fatal(err)
	}
	if err := f.store.DB().QueryRow("SELECT count(*) FROM sessions WHERE user_id=?", user).Scan(&sessions); err != nil {
		t.Fatal(err)
	}
	if banned != 0 || sessions != 1 || len(f.invalidator.users) != 0 {
		t.Fatal("partial revocation escaped rollback")
	}
	if _, err := f.store.DB().Exec("DROP TRIGGER reject_blacklist"); err != nil {
		t.Fatal(err)
	}
	f.auth.err = authz.ErrForbidden
	if result := blacklistRequest(f, true, id, "reason", "FFFFFFFFFFFFFFFFFFFFFA"); result.Code != 403 {
		t.Fatal(result.Code)
	}
	f.auth.err = nil
	if result := blacklistRequest(f, true, "123456789012345680", "future identity", "GGGGGGGGGGGGGGGGGGGGGA"); result.Code != 204 {
		t.Fatalf("future=%d %s", result.Code, result.Body.String())
	}
	for _, invalid := range []string{"0", "00123", "-1", "1e3", "18446744073709551616"} {
		if result := blacklistRequest(f, true, invalid, "reason", "HHHHHHHHHHHHHHHHHHHHHA"); result.Code != 400 {
			t.Fatal(invalid, result.Code)
		}
	}
	if err := RegisterStewardRoutes(f.registrar, f.service); err != nil {
		t.Fatal(err)
	}
	if f.registrar.handler("POST", roleSteward.route(routeBlacklist)) == nil ||
		f.registrar.handler("GET", roleSteward.route(routeBlacklist)) == nil ||
		f.registrar.handler("POST", roleSteward.route(routeBlacklistRemove)) != nil {
		t.Fatal("steward blacklist route matrix is wrong")
	}
}

func TestBlacklistRemovalUsesTheConfirmedEntry(t *testing.T) {
	f := newAdminUsersFixture(t)
	const discord = "123456789012344432"
	const same = "Original note"
	const other = "123456789012344433"
	key := func(letter string) string { return strings.Repeat(letter, 21) + "A" }
	add := func(id, reason, k string) {
		t.Helper()
		if w := blacklistRequest(f, true, id, reason, key(k)); w.Code != http.StatusNoContent {
			t.Fatalf("add returned %d", w.Code)
		}
	}
	entry := func(wantCount string) BlacklistEntry {
		t.Helper()
		w := managementRequest(f, f.adminID, "GET", routeBlacklist, routeBlacklist+"?discord_id="+discord+"&page=1&page_size=20", "", "")
		var result Page[BlacklistEntry]
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Data) != 1 {
			t.Fatalf("expected one entry, status %d", w.Code)
		}
		item := result.Data[0]
		if item.DiscordID != discord || item.Reason != same || item.EventCount != wantCount || len(item.Version) != 64 || strings.Contains(w.Body.String(), "manual:") {
			t.Fatalf("unexpected entry for %s events", wantCount)
		}
		return item
	}
	body := func(version string) string { return fmt.Sprintf(`{"expected_version":%q}`, version) }
	remove := func(raw, k string, want int) {
		t.Helper()
		w := managementRequest(f, f.adminID, "POST", routeBlacklistRemove, routeBlacklist+"/"+discord+"/remove", raw, key(k))
		if w.Code != want {
			t.Fatalf("removal returned %d, expected %d", w.Code, want)
		}
	}
	add(discord, same, "A")
	original := entry("1")
	for _, invalid := range []string{" ", `{}`, `{"expected_version":null}`, `{"expected_version":12}`, `{"expected_version":""}`, body(strings.Repeat("Z", 64)), body(strings.ToUpper(original.Version)), `{"extra":false,"expected_version":"` + original.Version + `"}`, `{"expected_version":"` + original.Version + `","expected_version":"` + original.Version + `"}`} {
		remove(invalid, "B", 400)
	}
	// The old and new entries have the same creation second, first note and count.
	remove("", "C", 204)
	add(discord, same, "D")
	replacement := entry("1")
	if replacement.CreatedAt != original.CreatedAt || replacement.Version == original.Version {
		t.Fatal("same-second replacement was not distinguished")
	}
	remove(body(original.Version), "E", 409)
	add(discord, "later note", "F")
	updated := entry("2")
	remove(body(replacement.Version), "G", 409)
	if entry("2").Version != updated.Version {
		t.Fatal("rejected edit changed the entry")
	}
	add(other, same, "H")
	remove(body(updated.Version), "I", 204)
	remove(body(updated.Version), "J", 409)
	add(discord, same, "K")
	remove(body(updated.Version), "I", 204)
	remove(body(replacement.Version), "I", 409)
	remove("", "I", 409)
	current := entry("1")
	if current.Version == replacement.Version {
		t.Fatal("replayed a stale removal against a new entry")
	}
	remove(body(current.Version), "L", 204)
}

func TestBlacklistRemovalChecksInsideTheIdentityTransaction(t *testing.T) {
	f := newAdminUsersFixture(t)
	const id = "123456789012344434"
	if _, err := f.store.DB().Exec(`INSERT INTO discord_blacklist(discord_id,reason,created_at) VALUES(?,'legacy',?)`, id, adminUsersTestNow); err != nil {
		t.Fatal(err)
	}
	page, err := f.service.ListBlacklist(context.Background(), f.adminID, id, pagination.Request{Page: 1, Size: 20})
	if err != nil || len(page.Data) != 1 || page.Data[0].EventCount != "0" || page.Data[0].Version == "" {
		t.Fatal("missing comparison on pre-event entry", err)
	}
	// Simulate a note arriving between the access check and obtaining the identity lock.
	f.service.identityMu.Lock()
	f.service.identityBarrier = func(ctx context.Context, discordID string) (func(), error) {
		_, err := f.store.DB().ExecContext(ctx, `INSERT INTO discord_blacklist_events(discord_id,operation_key,actor_kind,reason_codes_json,safe_note,created_at) VALUES(?,'later','automatic','[]','an older timestamp',?)`, discordID, adminUsersTestNow-10)
		return func() {}, err
	}
	f.service.identityMu.Unlock()
	w := managementRequest(f, f.adminID, "POST", routeBlacklistRemove, routeBlacklist+"/"+id+"/remove", fmt.Sprintf(`{"expected_version":%q}`, page.Data[0].Version), strings.Repeat("L", 21)+"A")
	if w.Code != 409 {
		t.Fatalf("late addition: %d", w.Code)
	}
	page, err = f.service.ListBlacklist(context.Background(), f.adminID, id, pagination.Request{Page: 1, Size: 20})
	if err != nil || len(page.Data) != 1 || page.Data[0].EventCount != "1" {
		t.Fatal("missing late note", err)
	}
}
