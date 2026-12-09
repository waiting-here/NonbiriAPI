package duel_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory/presets"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/migration"
)

func TestOfflineLikesReleasedSources(t *testing.T) {
	for _, source := range []int{59, 62} {
		t.Run(strconv.Itoa(source), func(t *testing.T) {
			ctx := t.Context()
			rules, err := likeshistory.NewRules()
			if err != nil {
				t.Fatal(err)
			}
			f := recordedFixture(t, rules, presets.Legacy, "quick")
			f.terminalMatch(true, 0)
			f.clock.Add(duel.RetentionSeconds)
			if _, err := f.s.Retain(ctx, f.clock.Load(), 100, time.Now().Add(2*time.Second)); err != nil {
				t.Fatal(err)
			}
			var anon, anonRound string
			if err := f.db.QueryRow("SELECT header_json FROM game_duel_anonymous").Scan(&anon); err != nil {
				t.Fatal(err)
			}
			if err := f.db.QueryRow("SELECT record_json FROM game_duel_anonymous_rounds").Scan(&anonRound); err != nil {
				t.Fatal(err)
			}
			v := f.matched()
			f.action(0, v, basicPlan)
			f.action(1, v, basicPlan)
			settled := f.read(0).Current
			f.clock.Store(*settled.Deadline)
			v = *f.read(0).Current
			in := duel.ActionInput{Identity: f.identity(0), IdempotencyKey: f.key(), SessionID: v.ID, PhaseSeq: v.PhaseSeq, Action: []byte(basicPlan)}
			receipt, err := f.s.Action(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			if source == 59 {
				dbtest.RestoreSchema59Fixture(t, f.db)
			} else {
				dbtest.RestoreSchema62Fixture(t, f.db)
			}
			path := filepath.Join(t.TempDir(), "source.db")
			if _, err := f.db.Exec("VACUUM INTO ?", path); err != nil {
				t.Fatal(err)
			}
			vault, err := secret.New(bytes.Repeat([]byte{0x41}, secret.MasterKeyBytes))
			if err != nil {
				t.Fatal(err)
			}
			defer vault.Close()
			inspect := func(want int, old bool) {
				t.Helper()
				d, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				defer d.Close()
				if rawLikesCount(t, d, "SELECT version FROM schema_state") != want {
					t.Fatal("release identity changed")
				}
				var terminal, marked int
				if err := d.QueryRow(`SELECT state='terminal',coalesce(json_extract(server_state_json,'$.recorded'),0) FROM game_duel_sessions WHERE id=?`, v.ID).Scan(&terminal, &marked); err != nil {
					t.Fatal(err)
				}
				if (terminal == 0) != old || (marked == 0) != old {
					t.Fatal("partial conversion", terminal, marked)
				}
				if rawLikesCount(t, d, "SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('game_duel_session_frozen','game_duel_terminal_immutable','game_duel_round_immutable')") != 3 {
					t.Fatal("missing immutable guards")
				}
				var h, r string
				if err := d.QueryRow("SELECT header_json FROM game_duel_anonymous").Scan(&h); err != nil {
					t.Fatal(err)
				}
				if err := d.QueryRow("SELECT record_json FROM game_duel_anonymous_rounds").Scan(&r); err != nil {
					t.Fatal(err)
				}
				if h != anon || r != anonRound {
					t.Fatal("already anonymous history changed")
				}
				var ops int
				if err := d.QueryRow(`SELECT count(*) FROM credit_operations WHERE source_id=? AND kind='duel_terminal'`, v.ID).Scan(&ops); err != nil || (ops == 0) != old || ops > 1 {
					t.Fatal("refund count", ops, err)
				}
			}
			if result, err := migration.Run(ctx, path, vault, migration.Options{}); err != nil || result.Status != "ready" {
				t.Fatal(result, err)
			}
			inspect(source, true)
			if source == 62 {
				db, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				var original, guard string
				if err := db.QueryRow("SELECT record_json FROM game_duel_rounds WHERE session_id=? AND round_no=1", v.ID).Scan(&original); err != nil {
					t.Fatal(err)
				}
				if err := db.QueryRow("SELECT sql FROM sqlite_schema WHERE name='game_duel_round_immutable'").Scan(&guard); err != nil {
					t.Fatal(err)
				}
				change := func(sqlText string, args ...any) {
					tx, err := db.BeginTx(ctx, nil)
					if err != nil {
						t.Fatal(err)
					}
					defer tx.Rollback()
					if _, err := tx.Exec("DROP TRIGGER game_duel_round_immutable"); err != nil {
						t.Fatal(err)
					}
					if _, err := tx.Exec(sqlText, args...); err != nil {
						t.Fatal(err)
					}
					if _, err := tx.Exec(guard); err != nil {
						t.Fatal(err)
					}
					if err := tx.Commit(); err != nil {
						t.Fatal(err)
					}
				}
				change(`UPDATE game_duel_rounds SET record_json=json_set(record_json,'$.facts.after.energy',json_extract(record_json,'$.facts.after.energy')+1) WHERE session_id=? AND round_no=1`, v.ID)
				for _, apply := range []bool{false, true} {
					if _, err := migration.Run(ctx, path, vault, migration.Options{Apply: apply}); err == nil {
						t.Fatal("valid-looking mismatched round accepted", apply)
					}
					inspect(source, true)
				}
				change("UPDATE game_duel_rounds SET record_json=? WHERE session_id=? AND round_no=1", original, v.ID)
				db.Close()
			}
			if source == 62 {
				stop, cancel := context.WithCancel(ctx)
				defer cancel()
				_, err := migration.Run(stop, path, vault, migration.Options{Apply: true, Progress: func(p migration.Progress) {
					if p.Table == "game_duel_sessions" && p.State == "completed" {
						cancel()
					}
				}})
				if err == nil {
					t.Fatal("interrupted conversion committed")
				}
				inspect(source, true)
			}
			if result, err := migration.Run(ctx, path, vault, migration.Options{Apply: true}); err != nil || result.Status != "converted" {
				t.Fatal(result, err)
			}
			if result, err := migration.Run(ctx, path, vault, migration.Options{Apply: true}); err != nil || result.Status != "current" {
				t.Fatal(result, err)
			}
			inspect(63, false)
			d, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer d.Close()
			f.options.Database = d
			f.options.ReadDatabase = d
			currentFixture(t, f)
			if err := f.s.ValidatePersistedState(ctx); err != nil {
				t.Fatal(err)
			}
			again, err := f.s.Action(ctx, in)
			if err != nil || !again.Replayed || !bytes.Equal(again.Body, receipt.Body) {
				t.Fatal("original action receipt unavailable", err)
			}
			recent := f.read(0).LatestResult
			if recent == nil || recent.Reason != "server_restart" || recent.OwnRefund.General == "" {
				t.Fatal("participant refund summary", recent)
			}
			detail, err := f.s.HistoryDetail(ctx, f.identity(0), v.ID)
			if err != nil {
				t.Fatal(err)
			}
			var recorded map[string]any
			if json.Unmarshal(detail.TerminalActions[detail.Result.You], &recorded) != nil || recorded["kind"] != "plan" {
				t.Fatal("original locked plan lost")
			}
		})
	}
}
