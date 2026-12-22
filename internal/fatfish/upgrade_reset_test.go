package fatfish

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/fatfish/engine"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/migration"
)

// Reproduce the request receipt namespace written by released servers.
type releasedFishKeys struct{ KeyDeriver }

func (k releasedFishKeys) DeriveGenerationTwoSubkey(domain []byte) ([]byte, error) {
	if string(domain) == "NonbiriAPI/fatfish-idempotency/v2" {
		domain = []byte("NonbiriAPI/fatfish-idempotency/v1")
	}
	return k.KeyDeriver.DeriveGenerationTwoSubkey(domain)
}

func pendingChallenge(t *testing.T, f *fishFixture, period, node, revision, state string) string {
	t.Helper()
	ctx := t.Context()
	cap, hash := fishCap(3)
	p, err := f.s.Prepare(ctx, f.user, PrepareInput{PeriodID: period, NodeID: node, ExpectedRevision: revision, TabCapabilityHash: hash}, fishKey(6300))
	if err != nil {
		t.Fatal(err)
	}
	if state == "prepared" {
		return p.ID
	}
	started, err := f.s.Start(ctx, f.user, p.ID, StartInput{TabCapability: cap}, fishKey(6301))
	if err != nil {
		t.Fatal(err)
	}
	if state == "verifying" {
		f.clock.Store(*started.StartAtMS + (int64(f.terminalTick)*1000+59)/60 + 1)
		f.s.workerSlots <- struct{}{}
		f.s.workerSlots <- struct{}{}
		if _, err = f.s.Submit(ctx, f.user, p.ID, SubmitInput{TabCapability: cap, Inputs: []byte("[]"), TerminalTick: f.terminalTick}, fishKey(6302)); err != nil {
			t.Fatal(err)
		}
		f.s.Close()
	}
	return p.ID
}

func TestOfflineUpgradeResetsFatFishWithoutErasingPayments(t *testing.T) {
	for _, tc := range []struct {
		source int
		state  string
	}{
		{59, "active"}, {62, "verifying"}, {64, "prepared"}, {64, "active"}, {64, "verifying"},
	} {
		source := tc.source
		t.Run(strconv.Itoa(source)+"/"+tc.state, func(t *testing.T) {
			f := versionedFishFixture(t, 1)
			f.s.keys = releasedFishKeys{f.config.Keys}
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
			f.waitState(t, started.ID, "settled_pass")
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
			_, err = f.s.PublishVersion(ctx, f.admin, next.ID, next.Revision, fishKey(6101))
			if err != nil {
				t.Fatal(err)
			}
			save("library title", next.ID, next.Revision, versions(f.level, 2), 6102)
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
			pending := pendingChallenge(t, f, period, node, p.Nodes[0].Revision, tc.state)
			refunds := 1
			if tc.state == "prepared" {
				refunds = 0
			}
			charged := f.balance(t)
			if balance != "15500" || refunds == 1 && charged != "13500" || refunds == 0 && charged != balance {
				t.Fatalf("unexpected original balances %s, %s", balance, charged)
			}
			switch source {
			case 59:
				dbtest.RestoreSchema59Fixture(t, f.db)
			case 62:
				dbtest.RestoreSchema62Fixture(t, f.db)
			case 64:
				dbtest.RestoreSchema64Fixture(t, f.db)
			}
			path := dbtest.SnapshotForOfflineUpgrade(t, f.db)
			vault := f.config.Keys.(*secret.Vault)
			verifySource := func() {
				t.Helper()
				conn, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				defer conn.Close()
				var levels, ver, refunds int
				var state string
				if err = conn.QueryRow(`SELECT version, (SELECT count(*) FROM fatfish_levels),
 (SELECT count(*) FROM fatfish_financial_receipts WHERE kind='refund'),
 (SELECT state FROM fatfish_challenges WHERE id=?) FROM schema_state`, pending).Scan(&ver, &levels, &refunds, &state); err != nil || ver != source || levels != 5 || refunds != 0 || state != tc.state {
					t.Fatal("source modified", ver, levels, refunds, state, err)
				}
				if got := (&fishFixture{db: conn, user: f.user}).balance(t); got != charged {
					t.Fatal("source balance changed", got)
				}
			}
			check, err := migration.Run(ctx, path, vault, migration.Options{})
			want := migration.FatFishReset{Levels: 5, Versions: 3, Periods: 1, Nodes: 1, Playtests: 1, Challenges: 3, Progress: 1, RefundTickets: refunds}
			if err != nil || check.Status != "ready" || !reflect.DeepEqual(check.FatFishReset, &want) {
				t.Fatal("check", check.Status, check.FatFishReset, err)
			}
			verifySource()
			if tc.state == "verifying" {
				interrupted, cancel := context.WithCancel(ctx)
				defer cancel()
				_, err = migration.Run(interrupted, path, vault, migration.Options{Apply: true, Progress: func(p migration.Progress) {
					if p.Table == "fatfish_levels" && p.State == "completed" {
						cancel()
					}
				}})
				if !errors.Is(err, context.Canceled) {
					t.Fatal("expected cancelled apply", err)
				}
				verifySource()
			}
			applied, err := migration.Run(ctx, path, vault, migration.Options{Apply: true})
			if err != nil || applied.Status != "converted" || !reflect.DeepEqual(applied.FatFishReset, &want) {
				t.Fatal("apply", applied.Status, applied.FatFishReset, err)
			}
			var saved LevelView
			func() {
				t.Helper()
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
				for _, id := range []string{next.ID, oldDraft.ID, currentDraft.ID, tomb.ID, exact.ID} {
					if _, err := s.Level(ctx, f.admin, id); !errors.Is(err, ErrNotFound) {
						t.Fatal("old level still visible", id, err)
					}
				}
				for _, table := range []string{"levels", "level_versions", "deleted_levels", "periods", "nodes", "node_revisions", "graph_layouts", "playtests", "challenges", "progress", "period_progress"} {
					var count int
					if err := store.DB().QueryRow("SELECT count(*) FROM fatfish_" + table).Scan(&count); err != nil || count != 0 {
						t.Fatal(table, count, err)
					}
				}
				var off, claims, receipts, tickets int
				if err := store.DB().QueryRow(`SELECT
 (SELECT count(*) FROM limited_activity_configs c JOIN limited_activity_revisions r USING(activity_key,revision)
 WHERE c.activity_key='fat-fish' AND c.visible=0 AND c.starts_at IS NULL AND c.ends_at IS NULL AND r.visible=0),
 (SELECT count(*) FROM fatfish_reward_claims WHERE operation_id IS NOT NULL),
 (SELECT count(*) FROM fatfish_financial_receipts WHERE kind='refund' AND receipt_key=?),
 (SELECT count(*) FROM fatfish_financial_receipts WHERE kind='ticket')`, "refund:"+pending).Scan(&off, &claims, &receipts, &tickets); err != nil || off != 1 || claims != 4 || receipts != refunds || tickets != 1+refunds {
					t.Fatal("activity status or financial history", off, claims, receipts, tickets, err)
				}
				if got := (&fishFixture{db: store.DB(), user: f.user}).balance(t); got != balance {
					t.Fatal("unsettled ticket was not refunded exactly once", got)
				}
				// Retained receipts from an old tab must not resurrect a ghost level.
				if _, err := s.SaveLevel(ctx, f.admin, "", LevelInput{Title: "Test level", Draft: f.level}, fishKey(1)); !errors.Is(err, ErrConflict) {
					t.Fatal("old mutation receipt was usable", err)
				}
				saved, err = s.SaveLevel(ctx, f.admin, "", LevelInput{Title: "new", Draft: versions(f.level, 4)}, fishKey(6201))
				if err != nil {
					t.Fatal("v4 import", err)
				}
				if version, err := s.PublishVersion(ctx, f.admin, saved.ID, saved.Revision, fishKey(6202)); err != nil || version.EngineVersion != 4 {
					t.Fatal("v4 version", version.EngineVersion, err)
				}
			}()
			if again, err := migration.Run(ctx, path, vault, migration.Options{Apply: true}); err != nil || again.Status != "current" || again.FatFishReset != nil {
				t.Fatal("repeat conversion", again, err)
			}
			reopened, err := db.Open(path, vault)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.Close()
			var kept int
			if err := reopened.DB().QueryRow("SELECT count(*) FROM fatfish_level_versions WHERE level_id=? AND engine_version=4", saved.ID).Scan(&kept); err != nil || kept != 1 {
				t.Fatal("repeat conversion removed a new level", kept, err)
			}
			if got := (&fishFixture{db: reopened.DB(), user: f.user}).balance(t); got != balance {
				t.Fatal("duplicate credit", got)
			}
		})
	}
}

func TestSchema65PreservesFatFishAndOpenTicket(t *testing.T) {
	ctx := t.Context()
	f := versionedFishFixture(t, 4)
	period, node := f.publishOne(t)
	p, err := f.s.AdminPeriod(ctx, f.admin, period)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.s.Unlock(ctx, f.user, period, node, UnlockInput{ExpectedRevision: p.Nodes[0].Revision}, fishKey(6000)); err != nil {
		t.Fatal(err)
	}
	id := pendingChallenge(t, f, period, node, p.Nodes[0].Revision, "active")
	paid := f.balance(t)
	dbtest.RestoreSchema65Fixture(t, f.db)
	path := dbtest.SnapshotForOfflineUpgrade(t, f.db)
	for _, apply := range []bool{false, true} {
		got, err := migration.Run(ctx, path, f.config.Keys.(*secret.Vault), migration.Options{Apply: apply})
		if err != nil || got.SourceSchemaVersion != 65 || got.FatFishReset != nil {
			t.Fatal(got, err)
		}
		conn, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		var levels, tickets, refunds int
		var state string
		if err = conn.QueryRow(`SELECT (SELECT count(*) FROM fatfish_level_versions WHERE engine_version=4),
 (SELECT count(*) FROM fatfish_financial_receipts WHERE receipt_key=?),
 (SELECT count(*) FROM fatfish_financial_receipts WHERE kind='refund'),
 (SELECT state FROM fatfish_challenges WHERE id=?)`, "ticket:"+id, id).Scan(&levels, &tickets, &refunds, &state); err != nil || levels != 1 || tickets != 1 || refunds != 0 || state != "active" || (&fishFixture{db: conn, user: f.user}).balance(t) != paid {
			t.Fatal("changed level or live challenge", apply, levels, tickets, refunds, state, err)
		}
		if err = conn.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSchema64FatFishFreeAndUnmatchedTickets(t *testing.T) {
	for _, price := range []string{"0", "2"} {
		t.Run(price, func(t *testing.T) {
			ctx := t.Context()
			f := versionedFishFixture(t, 3)
			period, node := f.publishWithAmounts(t, Amounts{UnlockCost: "0", TicketPrice: price, FirstClearReward: "0", StarRewards: [3]string{"0", "0", "0"}})
			p, err := f.s.AdminPeriod(ctx, f.admin, period)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.s.Unlock(ctx, f.user, period, node, UnlockInput{ExpectedRevision: p.Nodes[0].Revision}, fishKey(6101)); err != nil {
				t.Fatal(err)
			}
			id := pendingChallenge(t, f, period, node, p.Nodes[0].Revision, "active")
			before := f.balance(t)
			if price != "0" {
				if _, err := f.db.Exec("DELETE FROM fatfish_financial_receipts WHERE receipt_key=?", "ticket:"+id); err != nil {
					t.Fatal(err)
				}
			}
			dbtest.RestoreSchema64Fixture(t, f.db)
			path := dbtest.SnapshotForOfflineUpgrade(t, f.db)
			vault := f.config.Keys.(*secret.Vault)
			for _, apply := range []bool{false, true} {
				got, err := migration.Run(ctx, path, vault, migration.Options{Apply: apply})
				if price == "0" {
					if err != nil || got.FatFishReset == nil || got.FatFishReset.RefundTickets != 0 {
						t.Fatal("no refund on a free challenge", got, err)
					}
				} else if err == nil || !strings.Contains(err.Error(), "payment receipts") {
					t.Fatal("missing charge receipt should stop conversion", err)
				}
			}
			conn, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			var version, levels, refunds int
			if err := conn.QueryRow(`SELECT version,(SELECT count(*) FROM fatfish_levels),
 (SELECT count(*) FROM credit_operations WHERE kind='fatfish_refund') FROM schema_state`).Scan(&version, &levels, &refunds); err != nil {
				t.Fatal(err)
			}
			if price == "0" && (version != 66 || levels != 0) || price != "0" && (version != 64 || levels != 1) || refunds != 0 || (&fishFixture{db: conn, user: f.user}).balance(t) != before {
				t.Fatal("unexpected final database", version, levels, refunds)
			}
		})
	}
}
