package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestAccountExportIncludesOnlyOwnCurrentPresetNames(t *testing.T) {
	f := newDuelWireFixture(t)
	const path = "/api/games/likes/loadouts/1"
	const other = "Second player's deck"
	for seat, name := range []string{"First draft", other} {
		r := f.call(seat, http.MethodPut, path, map[string]any{
			"expected_revision": "0", "name": name, "mode": "quick",
			"loadout": map[string]any{"role": "ChatGPT", "harness": nil, "skills": []string{"PUB01"}},
		}, false)
		if r.Code != http.StatusOK {
			t.Fatalf("create preset for player %d: HTTP %d", seat, r.Code)
		}
	}
	// Read the actual download independently of the game's in-memory export type.
	check := func(seat int, revision, name, absent string) {
		t.Helper()
		r := f.call(seat, http.MethodPost, "/api/account/export", nil, true)
		var doc struct {
			Likes struct {
				Loadouts []struct {
					Slot                 int
					Revision, Name, Mode string
					Loadout              struct{ Role string }
				}
			}
		}
		if r.Code != http.StatusOK || json.Unmarshal(r.Body.Bytes(), &doc) != nil || len(doc.Likes.Loadouts) != 1 {
			t.Fatalf("player %d: export HTTP %d, want one saved preset", seat, r.Code)
		}
		item := doc.Likes.Loadouts[0]
		if item.Slot != 1 || item.Revision != revision || item.Name != name || item.Mode != "quick" || item.Loadout.Role != "ChatGPT" {
			t.Fatalf("player %d: exported preset = %+v, want revision %s name %q", seat, item, revision, name)
		}
		if strings.Contains(r.Body.String(), absent) || strings.Contains(r.Body.String(), "First draft") {
			t.Fatalf("player %d: download contains a foreign or outdated name", seat)
		}
	}
	const renamed = "夜の池 🐟"
	for _, edit := range []struct{ from, to, name string }{{"1", "2", renamed}, {"2", "3", ""}} {
		r := f.call(0, http.MethodPatch, path, map[string]any{"expected_revision": edit.from, "name": edit.name}, false)
		if r.Code != http.StatusOK {
			t.Fatalf("rename preset: HTTP %d", r.Code)
		}
		check(0, edit.to, edit.name, other)
		check(1, "1", other, renamed)
	}
}

func TestCustomPresetsUseCurrentBanAuthorization(t *testing.T) {
	f := newDuelWireFixture(t)
	setBan := func(until any) {
		t.Helper()
		if _, err := f.store.DB().Exec(`UPDATE users SET is_banned=1,banned_until=? WHERE id=?`, until, f.users[0]); err != nil {
			t.Fatal(err)
		}
	}
	save := func(slot, revision string, want int) {
		t.Helper()
		response := f.call(0, http.MethodPut, "/api/games/likes/loadouts/"+slot, map[string]any{
			"expected_revision": revision, "mode": "quick",
			"loadout": map[string]any{"role": "ChatGPT", "harness": nil, "skills": []string{"PUB01"}},
		}, false)
		if response.Code != want {
			t.Fatalf("save slot %s: status=%d want=%d body=%s", slot, response.Code, want, response.Body.String())
		}
		if want == http.StatusOK {
			var item struct {
				Revision string `json:"revision"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &item); err != nil || item.Revision == revision {
				t.Fatal("successful save did not advance revision", item, err)
			}
		}
	}
	save("1", "0", http.StatusOK)
	setBan(f.clock.Load() + 3600)
	save("2", "0", http.StatusForbidden)
	save("1", "1", http.StatusForbidden)
	setBan(f.clock.Load() - 1)
	save("2", "0", http.StatusOK)
	save("1", "1", http.StatusOK)
	setBan(nil)
	save("3", "0", http.StatusForbidden)
	save("1", "2", http.StatusForbidden)
	var count, revision int
	if err := f.store.DB().QueryRow(`SELECT count(*) FROM game_likes_loadouts WHERE user_id=?`, f.users[0]).Scan(&count); err != nil || count != 2 {
		t.Fatal("forbidden save changed slot count", count, err)
	}
	if err := f.store.DB().QueryRow(`SELECT revision FROM game_likes_loadouts WHERE user_id=? AND slot=1`, f.users[0]).Scan(&revision); err != nil || revision != 2 {
		t.Fatal("forbidden overwrite changed revision", revision, err)
	}
}
