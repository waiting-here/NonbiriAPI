package duel_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/internal/game/likes"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory/presets"
)

func recordedFixture(t *testing.T, registry *likeshistory.Rules, release presets.Release, mode string) *fixture {
	t.Helper()
	c, err := release.Public(mode)
	if err != nil {
		t.Fatal(err)
	}
	old, err := registry.ResolveCatalog(mode, c.ContentHash)
	if err != nil {
		t.Fatal(err)
	}
	f := adminFixture(t, "likes", old)
	f.mode = mode
	for _, settings := range [][2]string{{"enabled", "1"}, {"ticket_milli", "5000"}, {"rake_platform_bp", "0"}, {"rake_welfare_bp", "0"}, {"rake_thursday_bp", "0"}} {
		if _, err := f.db.Exec("UPDATE site_config SET value=? WHERE key=?", settings[1], "game_likes_"+mode+"_"+settings[0]); err != nil {
			t.Fatal(err)
		}
	}
	return f
}
func currentFixture(t *testing.T, f *fixture) {
	t.Helper()
	f.s.Close()
	current, err := likes.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	f.options.Rules = current
	f.rules = current
	f.s, err = duel.New(f.options)
	if err != nil {
		t.Fatal(err)
	}
}
func recordWire(t *testing.T, f *fixture, id string) []byte {
	t.Helper()
	var result []any
	for seat := range 2 {
		detail, err := f.s.HistoryDetail(f.ctx, f.identity(seat), id)
		if err != nil {
			t.Fatal(err)
		}
		rounds, err := f.s.Rounds(f.ctx, f.identity(seat), id, duel.PageInput{}, false)
		if err != nil {
			t.Fatal(err)
		}
		tx, err := f.db.BeginTx(f.ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		export, done, err := f.s.ExportTx(f.ctx, tx, f.users[seat], f.clock.Load(), 100)
		tx.Rollback()
		if done != nil {
			done.Abort()
		}
		if err != nil {
			t.Fatal(err)
		}
		result = append(result, detail, rounds, export)
	}
	admin, err := f.s.AdminExport(adminContext(), duel.AdminExportInput{Dataset: "recent"})
	if err != nil {
		t.Fatal(err)
	}
	result = append(result, admin)
	body, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	return body
}
func TestRecordedLikesAllRetiredCatalogsKeepParticipantAndAdminHistory(t *testing.T) {
	registry, err := likeshistory.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	for _, release := range []presets.Release{presets.BalanceV3, presets.PriorBalance, presets.Previous, presets.Legacy} {
		for _, mode := range []string{"standard", "quick"} {
			t.Run(release.DesignVersion()+"/"+mode, func(t *testing.T) {
				f := recordedFixture(t, registry, release, mode)
				id := f.terminalMatch(true, 1)
				before := recordWire(t, f, id)
				round := f.enqueue(0, 3)
				var queue duel.QueueReceipt
				if json.Unmarshal(round.Body, &queue) != nil {
					t.Fatal("queue receipt")
				}
				retireFixture(t, f, registry)
				currentFixture(t, f)
				after := recordWire(t, f, id)
				if !bytes.Equal(before, after) {
					t.Fatal("participant detail, rounds, user export or admin export changed")
				}
				cat, err := f.s.PublicCatalog()
				if err != nil {
					t.Fatal(err)
				}
				snap, err := release.Public(mode)
				if err != nil {
					t.Fatal(err)
				}
				var public struct {
					Compatible []json.RawMessage `json:"compatible_modes"`
				}
				if err = json.Unmarshal(cat, &public); err != nil {
					t.Fatal(err)
				}
				expected, err := json.Marshal(snap)
				if err != nil || len(public.Compatible) != 1 || !bytes.Equal(public.Compatible[0], expected) {
					t.Fatal("old public mode missing or changed", err)
				}
				var n int
				if err := f.db.QueryRow(`SELECT count(*) FROM credit_operations WHERE source_id=? AND kind='duel_queue_release'`, queue.QueueID).Scan(&n); err != nil || n != 1 {
					t.Fatal("original queue refund", n, err)
				}
				f.ledger()
				f.admin.denied.Store(true)
				if _, err = f.s.AdminDetail(adminContext(), "recent", id); err == nil {
					t.Fatal("expired admin permission accepted")
				}
				f.admin.denied.Store(false)
				for seat := range 2 {
					tx, err := f.db.BeginTx(f.ctx, nil)
					if err != nil {
						t.Fatal(err)
					}
					done, err := f.s.PrepareDeleteTx(f.ctx, tx, f.users[seat], f.clock.Load())
					if err != nil {
						tx.Rollback()
						t.Fatal(err)
					}
					if err := tx.Commit(); err != nil {
						t.Fatal(err)
					}
					done.Commit()
					if _, err := f.s.HistoryDetail(f.ctx, f.identity(seat), id); !errors.Is(err, duel.ErrNotFound) {
						t.Fatal("deleted participant retained access", err)
					}
					if seat == 0 {
						if _, err := f.s.HistoryDetail(f.ctx, f.identity(1), id); err != nil {
							t.Fatal("other seat lost access", err)
						}
					}
				}
				var header string
				if err := f.db.QueryRow("SELECT header_json FROM game_duel_anonymous WHERE content_hash=?", snap.ContentHash).Scan(&header); err != nil {
					t.Fatal(err)
				}
				if err := f.s.ValidatePersistedState(f.ctx); err != nil {
					t.Fatal(err)
				}
			})
		}
	}
}

func rawLikesCount(t *testing.T, db *sql.DB, query string) int {
	t.Helper()
	var n int
	if err := db.QueryRow(query).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestRetireLikesRejectsUnknownOrMismatchedSourceCatalog(t *testing.T) {
	rules, err := likeshistory.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	f := recordedFixture(t, rules, presets.Previous, "quick")
	v := f.matched()
	for _, unknown := range []bool{true, false} {
		tx, err := f.db.BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if unknown {
			_, err = tx.Exec(`INSERT INTO game_duel_catalogs SELECT game_key,lower(hex(zeroblob(32))),rules_version,design_version,schema_version,catalog_json FROM game_duel_catalogs WHERE game_key='likes'`)
		} else {
			_, err = tx.Exec(`DROP TRIGGER game_duel_catalog_immutable; UPDATE game_duel_catalogs SET catalog_json='{}' WHERE game_key='likes'`)
		}
		if err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		for _, apply := range []bool{false, true} {
			if err := duel.RetireLikesRecords(f.ctx, tx, rules, f.options.Finance, f.clock.Load(), apply); err == nil {
				tx.Rollback()
				t.Fatal("untrusted source accepted", unknown, apply)
			}
		}
		if err := tx.Rollback(); err != nil {
			t.Fatal(err)
		}
	}
	if f.read(0).Current.ID != v.ID || rawLikesCount(t, f.db, "SELECT count(*) FROM game_likes_recorded_catalogs") != 0 {
		t.Fatal("damaged source check changed the original game")
	}
}

func TestRecordedLikesPublicCatalogReusesSuccessfulRead(t *testing.T) {
	registry, err := likeshistory.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	f := recordedFixture(t, registry, presets.Legacy, "quick")
	f.terminalMatch(false, 0)
	retireFixture(t, f, registry)
	currentFixture(t, f)
	first, err := f.s.PublicCatalog()
	if err != nil {
		t.Fatal(err)
	}
	original := bytes.Clone(first)
	first[0] = 'x'
	if err := f.options.ReadDatabase.Close(); err != nil {
		t.Fatal(err)
	}
	cached, err := f.s.PublicCatalog()
	if err != nil || !bytes.Equal(cached, original) {
		t.Fatal("verified immutable catalog must not require another read or alias the external result", err)
	}
}
