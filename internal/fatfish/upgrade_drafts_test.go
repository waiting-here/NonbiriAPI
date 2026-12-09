package fatfish

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/fatfish/engine"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/migration"
)

func TestOfflineUpgradeDiscardsOnlyUnpublishedFatFishDrafts(t *testing.T) {
	for _, source := range []int{59, 62} {
		t.Run(strconv.Itoa(source), func(t *testing.T) {
			f := versionedFishFixture(t, 1)
			ctx := t.Context()
			period, node := f.publishOne(t)
			p, err := f.s.AdminPeriod(ctx, f.admin, period)
			if err != nil {
				t.Fatal(err)
			}
			first, err := f.s.Version(ctx, f.admin, p.Nodes[0].VersionID)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.s.Unlock(ctx, f.user, period, node, UnlockInput{ExpectedRevision: p.Nodes[0].Revision}, fishKey(6000)); err != nil {
				t.Fatal(err)
			}
			cap, hash := fishCap(2)
			prepared, err := f.s.Prepare(ctx, f.user, PrepareInput{PeriodID: period, NodeID: node, ExpectedRevision: p.Nodes[0].Revision, TabCapabilityHash: hash}, fishKey(6001))
			if err != nil {
				t.Fatal(err)
			}
			started, err := f.s.Start(ctx, f.user, prepared.ID, StartInput{TabCapability: cap}, fishKey(6002))
			if err != nil {
				t.Fatal(err)
			}
			f.clock.Store(*started.StartAtMS + (int64(f.terminalTick)*1000+59)/60 + 1)
			if _, err = f.s.Submit(ctx, f.user, started.ID, SubmitInput{TabCapability: cap, Inputs: []byte("[]"), TerminalTick: f.terminalTick}, fishKey(6003)); err != nil {
				t.Fatal(err)
			}
			settled := f.waitState(t, started.ID, "settled_pass")
			balance := f.balance(t)
			versions := func(raw []byte, v int) json.RawMessage {
				l, err := engine.ParseLevel(raw)
				if err != nil {
					t.Fatal(err)
				}
				l.EngineVersion = v
				b, err := engine.NormalizedLevel(l)
				if err != nil {
					t.Fatal(err)
				}
				return b
			}
			save := func(title, id, rev string, payload json.RawMessage, k int) LevelView {
				v, err := f.s.SaveLevel(ctx, f.admin, id, LevelInput{Title: title, Description: "library description", Draft: payload, ExpectedRevision: rev}, fishKey(k))
				if err != nil {
					t.Fatal(err)
				}
				return v
			}
			current := versions(f.level, 3)
			next := save("catalog entry", first.LevelID, "1", current, 6100)
			latest, err := f.s.PublishVersion(ctx, f.admin, next.ID, next.Revision, fishKey(6101))
			if err != nil {
				t.Fatal(err)
			}
			latest, err = f.s.Version(ctx, f.admin, latest.ID)
			if err != nil {
				t.Fatal(err)
			}
			edited := save("library title", next.ID, next.Revision, versions(f.level, 2), 6102)
			oldDraft := save("old draft", "", "", f.level, 6103)
			currentDraft := save("new draft", "", "", current, 6104)
			tomb := save("deleted", "", "", current, 6105)
			if _, err = f.s.DeleteLevel(ctx, f.admin, tomb.ID, tomb.Revision, fishKey(6106)); err != nil {
				t.Fatal(err)
			}
			exact := save("same content", "", "", current, 6107)
			if _, err = f.s.PublishVersion(ctx, f.admin, exact.ID, exact.Revision, fishKey(6108)); err != nil {
				t.Fatal(err)
			}
			if source == 59 {
				dbtest.RestoreSchema59Fixture(t, f.db)
			} else {
				dbtest.RestoreSchema62Fixture(t, f.db)
			}
			path := filepath.Join(t.TempDir(), "source.db")
			if _, err = f.db.ExecContext(ctx, "VACUUM INTO ?", path); err != nil {
				t.Fatal(err)
			}
			vault := f.config.Keys.(*secret.Vault)
			verifySource := func() {
				conn, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				defer conn.Close()
				var n, ver int
				if err = conn.QueryRow("SELECT COUNT(*) FROM fatfish_levels").Scan(&n); err != nil || n != 5 {
					t.Fatal("source levels", n, err)
				}
				if err = conn.QueryRow("SELECT version FROM schema_state").Scan(&ver); err != nil || ver != source {
					t.Fatal(ver, err)
				}
			}
			if got, err := migration.Run(ctx, path, vault, migration.Options{}); err != nil || got.Status != "ready" {
				t.Fatal(got, err)
			}
			verifySource()
			if source == 62 {
				interrupted, cancel := context.WithCancel(ctx)
				_, err = migration.Run(interrupted, path, vault, migration.Options{Apply: true, Progress: func(p migration.Progress) {
					if p.Table == "fatfish_levels" && p.State == "completed" {
						cancel()
					}
				}})
				cancel()
				if err == nil {
					t.Fatal("expected cancelled apply")
				}
				verifySource()
			}
			if got, err := migration.Run(ctx, path, vault, migration.Options{Apply: true}); err != nil || got.Status != "converted" {
				t.Fatal(got, err)
			}
			store, err := db.Open(path, vault)
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			ident, err := continuity.New(store.DB(), vault, store.ReadDB())
			if err != nil {
				t.Fatal(err)
			}
			defer ident.Close()
			conf := f.config
			conf.DB, conf.ReadDB, conf.Identity = store.DB(), store.ReadDB(), ident
			s, err := New(conf)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			released, err := s.Level(ctx, f.admin, next.ID)
			if err != nil || released.Title != "library title" || released.Description != "library description" || released.Revision == edited.Revision || string(released.Draft) != string(latest.Content) {
				t.Fatal("restored working copy", released.Revision, edited.Revision, err)
			}
			for _, id := range []string{oldDraft.ID, currentDraft.ID, tomb.ID} {
				if _, err := s.Level(ctx, f.admin, id); !errors.Is(err, ErrNotFound) {
					t.Fatal("draft still visible", id, err)
				}
			}
			var deletedPayload string
			if err = store.DB().QueryRow("SELECT l.draft_json FROM fatfish_levels l JOIN fatfish_deleted_levels d ON d.level_id=l.id WHERE l.id=?", tomb.ID).Scan(&deletedPayload); err != nil || deletedPayload != "{}" {
				t.Fatal("deletion fact", deletedPayload, err)
			}
			same, err := s.Level(ctx, f.admin, exact.ID)
			if err != nil || same.Revision != exact.Revision {
				t.Fatal("unchanged working copy", same.Revision, err)
			}
			saved, err := s.SaveLevel(ctx, f.admin, first.LevelID, LevelInput{Title: "continue", Draft: current, ExpectedRevision: released.Revision}, fishKey(6200))
			if err != nil || saved.ID != first.LevelID {
				t.Fatal(saved, err)
			}
			if _, err = s.SaveLevel(ctx, f.admin, "", LevelInput{Title: "new", Draft: f.level}, fishKey(6201)); err != nil {
				t.Fatal("valid new import", err)
			}
			gotPeriod, err := s.AdminPeriod(ctx, f.admin, period)
			if err != nil || !reflect.DeepEqual(p, gotPeriod) {
				t.Fatal("activity changed", err)
			}
			gotVer, err := s.Version(ctx, f.admin, first.ID)
			if err != nil || !reflect.DeepEqual(first, gotVer) {
				t.Fatal("bound version changed", err)
			}
			got, err := s.Challenge(ctx, f.user, started.ID, "")
			if err != nil || got.State != settled.State || got.EngineVersion != 1 || !reflect.DeepEqual(got.Result, settled.Result) {
				t.Fatal("settlement changed", err)
			}
			balanceFixture := &fishFixture{db: store.DB(), user: f.user}
			if balanceFixture.balance(t) != balance {
				t.Fatal("balance changed")
			}
		})
	}
}
