package migration

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/donation"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/checkpoint"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/internal/whalehaven/config"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/ddl"
)

// The source program creates this populated database. Its own executable
// also checks rejection of the upgraded database after this test returns.
func TestConvertReleasedDatabase(t *testing.T) {
	store := convertReleasedFixture(t, "NONBIRI_UPGRADE_FIXTURE", 0x42, 54, legacyddl.Schema54ManifestHash)
	ctx := t.Context()
	var valid bool
	err := store.DB().QueryRow(`SELECT EXISTS(SELECT 1 FROM legal_holds h JOIN donations d ON CAST(d.id AS TEXT)=h.object_ref WHERE h.state='active' AND h.object_kind='donation' AND h.basis='Synthetic preservation requirement') AND EXISTS(SELECT 1 FROM site_config WHERE key='legal_privacy_override_en' AND value=?) AND EXISTS(SELECT 1 FROM caller_keys WHERE generation=7) AND EXISTS(SELECT 1 FROM credential_versions) AND EXISTS(SELECT 1 FROM credit_accounts WHERE balance_sign=-1)`, "Synthetic privacy.\nPreserve punctuation, spaces, and tabs.\t").Scan(&valid)
	if err != nil || !valid {
		t.Fatal("preserved governance, credential and wallet state", valid, err)
	}
	service, err := donation.New(donation.Config{Store: store})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var owner int64
	if err = tx.QueryRow("SELECT id FROM users WHERE username='dual-positive'").Scan(&owner); err != nil {
		t.Fatal(err)
	}
	exported, err := service.ExportUserTx(ctx, tx, owner, time.Now().Unix(), 100)
	if err != nil || len(exported) != 1 || len(exported[0].Keys) != 1 || len(exported[0].Keys[0].ModelLimits) != 1 {
		t.Fatal("owner export", exported, err)
	}
	model := exported[0].Keys[0].ModelLimits[0]
	if model.UpstreamModelID != "source-model" || !model.HistoricalCostsPartial || model.Used.Calls != "1" || model.Used.Credits != "1.125" || model.Used.Tokens != "19" || *model.Remaining.Tokens != "23" {
		t.Fatal(model)
	}
}

func TestConvertReleasedAttendanceDatabase(t *testing.T) {
	if os.Getenv("NONBIRI_RELEASED_ATTENDANCE_FIXTURE") == "" {
		t.Skip("the pinned release gate supplies the source")
	}
	version, err := strconv.Atoi(os.Getenv("NONBIRI_UPGRADE_SOURCE_SCHEMA"))
	manifests := map[int]string{55: legacyddl.Schema55ManifestHash, 56: legacyddl.Schema56ManifestHash, 59: legacyddl.Schema59ManifestHash, 62: legacyddl.Schema62ManifestHash, 63: legacyddl.Schema63ManifestHash, 64: legacyddl.Schema64ManifestHash, 65: legacyddl.Schema65ManifestHash}
	if err != nil || manifests[version] == "" {
		t.Fatal("unsupported attendance fixture", version, err)
	}
	convertReleasedFixture(t, "NONBIRI_RELEASED_ATTENDANCE_FIXTURE", 0, version, manifests[version])
}

func TestBlueWhaleUpgradePreservesRankingHistory(t *testing.T) {
	path, vault := bootstrapTestPath(t, "rank.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	dbtest.RestoreSchema59Fixture(t, store.DB())
	mustExec(t, store.DB(), `INSERT INTO users(discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES('rank-source','player',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
	mustExec(t, store.DB(), `INSERT INTO game_rank_events(seq,user_id,game_key,source_id,settled_at,loss_sign,loss_mag,positive_profit,charity_expires_at)
 SELECT X'00000000000000000000000000000001',id,'bidding','source',10,0,zeroblob(16),zeroblob(16),604810 FROM users WHERE discord_id='rank-source'`)
	mustExec(t, store.DB(), `INSERT INTO game_bidding_net_rebuild_events SELECT seq,user_id,loss_sign,loss_mag,settled_at FROM game_rank_events WHERE source_id='source'`)
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, apply := range []bool{false, true} {
		result, err := Run(t.Context(), path, vault, Options{Apply: apply})
		if err != nil || result.SourceSchemaVersion != 59 || result.TargetSchemaVersion != 66 {
			t.Fatal(result, err)
		}
	}
	target, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	var present bool
	err = target.DB().QueryRow(`SELECT EXISTS(SELECT 1 FROM game_rank_events r JOIN game_bidding_net_rebuild_events h ON h.source_seq=r.seq AND h.user_id=r.user_id WHERE r.source_id='source' AND h.settled_at=10)`).Scan(&present)
	if err != nil || !present {
		t.Fatal(present, err)
	}
}

func TestSchema63WhaleHavenPreservesOperatorSettings(t *testing.T) {
	ctx := t.Context()
	path, vault := bootstrapTestPath(t, "haven.sqlite"), bootstrapTestVault(t)
	source, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	dbtest.RestoreSchema63Fixture(t, source.DB())
	cfg := config.Defaults()
	cfg.Enabled, cfg.ExchangeEnabled = true, true
	cfg.Values["welfare_cut_bp"] = 0
	cfg.Values["daily_exchange_pearls"] = 150
	delete(cfg.Values, "forage_visit_percent")
	delete(cfg.Values, "forage_host_limit")
	doc, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	// A previous revision is still used to settle offline visits.
	mustExec(t, source.DB(), `INSERT INTO whale_haven_settings(revision,effective_at,document)
	 VALUES(2,100,json_set(?, '$.exchange_enabled', json('false'))),(3,200,?)`, string(doc), string(doc))
	if err = source.Close(); err != nil {
		t.Fatal(err)
	}
	if result, err := Run(ctx, path, vault, Options{Apply: true}); err != nil || result.Status != "converted" || result.SourceSchemaVersion != 63 {
		t.Fatal(result, err)
	}
	target, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	tx, err := target.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	got, rev, err := config.Read(ctx, tx)
	if err != nil || rev != 3 || !got.Enabled || !got.ExchangeEnabled {
		t.Fatalf("settings after upgrade: revision=%d, game=%t, exchange=%t, err=%v", rev, got.Enabled, got.ExchangeEnabled, err)
	}
	history, err := config.History(ctx, tx, 100, 200)
	if err != nil || len(history) != 2 || history[0].Settings.ExchangeEnabled || !history[1].Settings.ExchangeEnabled ||
		history[0].Settings.Value("forage_visit_percent") != 75 || history[0].Settings.Value("forage_host_limit") != 16 {
		t.Fatalf("previous Whale Haven settings lost: %v", err)
	}
	cfg.Values["forage_visit_percent"] = 75
	cfg.Values["forage_host_limit"] = 16
	for key, want := range cfg.Values {
		if value, ok := got.Values[key]; !ok || value != want {
			t.Errorf("%s = %d (present=%t), want %d", key, value, ok, want)
		}
	}
}

func TestPartialWhaleSettingsConvertAtomically(t *testing.T) {
	for _, source := range []struct {
		version int
		restore func(*testing.T, *sql.DB)
	}{{59, dbtest.RestoreSchema59Fixture}, {63, dbtest.RestoreSchema63Fixture}} {
		t.Run(strconv.Itoa(source.version), func(t *testing.T) {
			checkPartialWhaleSettings(t, source.version, source.restore)
		})
	}
}

func checkPartialWhaleSettings(t *testing.T, sourceVersion int, restore func(*testing.T, *sql.DB)) {
	t.Helper()
	path, vault := bootstrapTestPath(t, "settings.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	restore(t, store.DB())
	const partial = `{"enabled":true,"values":{"visit_grams_per_pearl":15},"note":"preserved"}`
	mustExec(t, store.DB(), "INSERT INTO whale_haven_settings VALUES(2,12,?),(3,13,?)", partial, `{"values":{"visit_grams_per_pearl":-4}}`)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, apply := range []bool{false, true} {
		if _, err := Run(t.Context(), path, vault, Options{Apply: apply}); err == nil {
			t.Fatal("invalid settings accepted", apply)
		}
		data, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		var document string
		var version int
		err = data.QueryRow("SELECT document,(SELECT version FROM schema_state) FROM whale_haven_settings WHERE revision=2").Scan(&document, &version)
		if err := errors.Join(err, data.Close()); err != nil || document != partial || version != sourceVersion {
			t.Fatal("source changed", version, err)
		}
	}
	data, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, data, "UPDATE whale_haven_settings SET document='{}' WHERE revision=3")
	if err := data.Close(); err != nil {
		t.Fatal(err)
	}
	if result, err := Run(t.Context(), path, vault, Options{Apply: true}); err != nil || result.Status != "converted" {
		t.Fatal(result, err)
	}
	target, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	tx, err := target.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	history, err := config.History(t.Context(), tx, 12, 13)
	if err != nil || len(history) != 2 || history[0].AtMS != 12 || !history[0].Settings.Enabled || history[0].Settings.Value("visit_grams_per_pearl") != 15 || history[1].AtMS != 13 || history[1].Settings.Enabled || history[1].Settings.Value("visit_grams_per_pearl") != config.Defaults().Value("visit_grams_per_pearl") {
		t.Fatal("economic epochs changed", err)
	}
	for _, epoch := range history {
		if epoch.Settings.Value("forage_visit_percent") != 75 || epoch.Settings.Value("forage_host_limit") != 16 {
			t.Fatal("missing foraging defaults", epoch.AtMS)
		}
	}
	var note string
	if err := tx.QueryRow("SELECT json_extract(document,'$.note') FROM whale_haven_settings WHERE revision=2").Scan(&note); err != nil || note != "preserved" {
		t.Fatal("unrelated field changed", err)
	}
}

func TestSchema56CallerErrorIndexUpgrade(t *testing.T) {
	path, vault := bootstrapTestPath(t, "logs.sqlite"), bootstrapTestVault(t)
	source, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	dbtest.RestoreSchema56Fixture(t, source.DB())
	assertRetainedManifest(t, source.DB(), legacyddl.Schema56ManifestHash)
	const id = "req_000000000000000000001A"
	mustExec(t, source.DB(), `INSERT INTO logical_requests(id,route_kind,state,attempt_limit,caller_result_class,caller_status,caller_error_code,accounting_state,settlement_destination,ledger_rows_remaining,created_at,terminal_at)
VALUES(?,'charity_responses','terminal',1,'failed',400,'invalid_request','none','user',zeroblob(16),100,101)`, id)
	mustExec(t, source.DB(), `INSERT INTO request_logs(logical_request_id,route_kind,caller_result_class,caller_status,status_code,caller_error_code,error_code,started_at,completed_at)
VALUES(?,'charity_responses','failed',400,400,'invalid_request','invalid_request',100,101)`, id)
	if err := source.Close(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	_, err = Run(ctx, path, vault, Options{Apply: true, Progress: func(p Progress) {
		if p.Table == "request_logs" && p.State == "completed" {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) {
		t.Fatal("expected cancellation after index build", err)
	}
	if check, err := Run(t.Context(), path, vault, Options{}); err != nil || check.SourceSchemaVersion != 56 || check.Status != "ready" {
		t.Fatal("rolled-back source", check, err)
	}
	if got, err := Run(t.Context(), path, vault, Options{Apply: true}); err != nil || got.SourceSchemaVersion != 56 || got.Status != "converted" {
		t.Fatal(got, err)
	}
	target, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	var actualID string
	var started, completed int64
	if err := target.ReadDB().QueryRow("SELECT logical_request_id,started_at,completed_at FROM request_logs WHERE caller_error_code=?", "invalid_request").Scan(&actualID, &started, &completed); err != nil || actualID != id || started != 100 || completed != 101 {
		t.Fatal("retained caller error", actualID, started, completed, err)
	}
}

func TestSchema56VisitRewardRateChangesProspectively(t *testing.T) {
	vault := bootstrapTestVault(t)
	newSource := releasedCopies(t, vault, dbtest.RestoreSchema56Fixture)
	for _, tc := range []struct {
		name                    string
		full, rate, newRevision int64
	}{{"old defaults", 28, 35, 4}, {"custom meal", 40, 35, 3}, {"custom reward", 28, 15, 3}} {
		t.Run(tc.name, func(t *testing.T) {
			path, source := newSource(t)
			cfg := config.Defaults()
			cfg.Enabled = true
			cfg.Values["visit_grams_per_pearl"] = 35
			cfg.Values["guest_sneak_mg_per_second"] = 12
			for revision := 2; revision <= 3; revision++ {
				if revision == 3 {
					cfg.Values["guest_full_grams"] = tc.full
					cfg.Values["visit_grams_per_pearl"] = tc.rate
				}
				raw, err := json.Marshal(cfg)
				if err != nil {
					t.Fatal(err)
				}
				mustExec(t, source, "INSERT INTO whale_haven_settings VALUES(?,?,?)", revision, revision, string(raw))
			}
			if err := source.Close(); err != nil {
				t.Fatal(err)
			}
			for _, want := range []string{"converted", "current"} {
				if result, err := Run(t.Context(), path, vault, Options{Apply: true}); err != nil || result.Status != want {
					t.Fatal(result, err)
				}
			}
			target, err := db.Open(path, vault)
			if err != nil {
				t.Fatal(err)
			}
			defer target.Close()
			tx, err := target.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			got, rev, err := config.Read(t.Context(), tx)
			if err != nil || rev != tc.newRevision || got.Value("guest_full_grams") != tc.full || got.Value("guest_sneak_mg_per_second") != 12 || !got.Enabled {
				t.Fatal("current settings", rev, got, err)
			}
			wantRate := tc.rate
			if rev == 4 {
				wantRate = 28
			}
			history, err := config.History(t.Context(), tx, 3, time.Now().UnixMilli())
			if err != nil || len(history) != int(rev-2) || history[0].Settings.Value("visit_grams_per_pearl") != tc.rate || got.Value("visit_grams_per_pearl") != wantRate || history[len(history)-1].Settings.Value("visit_grams_per_pearl") != wantRate {
				t.Fatal("effective visit rate", rev, history, err)
			}
		})
	}
}

func convertReleasedFixture(t *testing.T, fixtureEnv string, keyByte byte, version int, manifest string) *db.Store {
	t.Helper()
	path := os.Getenv(fixtureEnv)
	if path == "" {
		t.Skip("the pinned release gate supplies the source")
	}
	cli := os.Getenv("NONBIRI_UPGRADE_CLI")
	if cli == "" {
		t.Fatal("missing upgrade executable")
	}
	t.Setenv("NONBIRI_MASTER_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{keyByte}, 32)))
	t.Setenv("NONBIRI_MASTER_KEY_FILE", "")
	vault := testVault(t, keyByte)
	ctx := t.Context()
	assertServiceRejectsReleasedFixture(t, path, version)
	if err := db.InspectContext(ctx, path, vault, func(ctx context.Context, source *sql.DB) error {
		assertRetainedManifest(t, source, manifest)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		mode    string
		status  string
		version int
	}{{"--check", "ready", version}, {"--apply", "converted", version}, {"--check", "current", db.CurrentSchemaVersion}, {"--apply", "current", db.CurrentSchemaVersion}} {
		command := exec.CommandContext(ctx, cli, tc.mode, "--database", path)
		if sh := os.Getenv("NONBIRI_UPGRADE_SHELL"); sh != "" {
			command = exec.CommandContext(ctx, sh, cli, tc.mode, "--database", path)
		}
		var progress bytes.Buffer
		command.Stderr = &progress
		out, err := command.Output()
		if err != nil {
			t.Fatalf("%s: %v (%s)", tc.mode, err, progress.Bytes())
		}
		var got Result
		if err = json.Unmarshal(out, &got); err != nil || got.Status != tc.status || got.SourceSchemaVersion != tc.version || got.TargetSchemaVersion != db.CurrentSchemaVersion || got.TargetManifestHash != db.PinnedGenerationTwoManifestHash {
			t.Fatal(got, err)
		}
		if tc.status == "converted" {
			decoder := json.NewDecoder(&progress)
			var steps []int
			for {
				var event Progress
				err := decoder.Decode(&event)
				if errors.Is(err, io.EOF) {
					break
				}
				if err != nil {
					t.Fatal(err)
				}
				if event.Phase == "migration" && event.State == "completed" {
					steps = append(steps, event.MigrationVersion)
				}
			}
			want := slices.DeleteFunc([]int{55, 56, 59, 62, 63, 64, 65, targetSchema}, func(step int) bool { return step <= version })
			if got := slices.Compact(steps); !slices.Equal(got, want) {
				t.Fatal("unexpected release transitions", got, want)
			}
		}
	}
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	tx, err := store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	haven, _, err := config.Read(ctx, tx)
	configured := version >= 55
	if err != nil || haven.Enabled != configured || haven.ExchangeEnabled != configured ||
		haven.Value("forage_visit_percent") != 75 || haven.Value("forage_host_limit") != 16 {
		t.Fatalf("Whale Haven from schema %d: game=%t, exchange=%t, err=%v", version, haven.Enabled, haven.ExchangeEnabled, err)
	}
	if configured && (haven.Value("welfare_cut_bp") != 0 || haven.Value("daily_exchange_pearls") != 150) {
		t.Fatalf("schema %d lost the configured cut or daily limit", version)
	}
	return store
}

// Build the historical layout once per table-driven test. Each case gets a
// private copy before inserting any of its facts or opening the converter.
func releasedCopies(t *testing.T, vault *secret.Vault, restore func(*testing.T, *sql.DB)) func(*testing.T) (string, *sql.DB) {
	t.Helper()
	path := bootstrapTestPath(t, "original.sqlite")
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	restore(t, store.DB())
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	image := closedDatabaseBytes(t, path)
	return func(t *testing.T) (string, *sql.DB) {
		t.Helper()
		path := bootstrapTestPath(t, "case.sqlite")
		if err := os.WriteFile(path, image, 0600); err != nil {
			t.Fatal(err)
		}
		d, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = d.Close() })
		d.SetMaxOpenConns(1)
		mustExec(t, d, "PRAGMA foreign_keys=ON")
		return path, d
	}
}

func databaseChecksum(t *testing.T, path string) [sha256.Size]byte {
	t.Helper()
	return sha256.Sum256(closedDatabaseBytes(t, path))
}

func closedDatabaseBytes(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// The fixture writer closed its database. Account for any new durable WAL data.
	if sidecar, err := os.Stat(path + "-wal"); err == nil && sidecar.Size() > 0 || err != nil && !os.IsNotExist(err) {
		t.Fatal("unexpected WAL", err)
	}
	return data
}

func assertServiceRejectsReleasedFixture(t *testing.T, path string, version int) {
	t.Helper()
	t.Setenv("NONBIRI_DB_PATH", path)
	t.Setenv("NONBIRI_LISTEN_ADDR", "127.0.0.1:0")
	t.Setenv("NONBIRI_SITE_BASE_URL", "https://127.0.0.1")
	t.Setenv("NONBIRI_ADMIN_HOST", "127.0.0.2")
	t.Setenv("NONBIRI_DISCORD_CLIENT_ID", "fixture-client")
	t.Setenv("NONBIRI_DISCORD_CLIENT_SECRET", "fixture-secret")
	t.Setenv("NONBIRI_ADMIN_USERNAME", "fixture-admin")
	t.Setenv("NONBIRI_ADMIN_PASSWORD", "fixture-password")
	before := databaseChecksum(t, path)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, os.Getenv("NONBIRI_UPGRADE_SERVICE")).CombinedOutput()
	mismatch := fmt.Sprintf("required schema %d, actual %d", targetSchema, version)
	if ctx.Err() != nil || err == nil || !bytes.Contains(output, []byte(mismatch)) {
		t.Fatalf("expected service to reject released schema %d: %v: %s", version, err, output)
	}
	if databaseChecksum(t, path) != before {
		t.Fatal("service changed released database")
	}
}

func TestUnsupportedUpgradeSourcesRemainUnchanged(t *testing.T) {
	vault := bootstrapTestVault(t)
	path := bootstrapTestPath(t, "source.sqlite")
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		marker  int
		message string
	}{{53, "v1.3.12"}, {28, "v1.3.12"}, {db.CurrentSchemaVersion + 1, "newer"}, {54, "differs from the released schema"}, {55, "differs from the released schema"}, {56, "differs from the released schema"}, {59, "differs from the released schema"}, {62, "differs from the released schema"}, {63, "differs from the released schema"}, {64, "differs from the released schema"}, {65, "differs from the released schema"}, {57, "not a supported release"}, {58, "not a supported release"}, {60, "not a supported release"}, {61, "not a supported release"}} {
		database, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		mustExec(t, database, "UPDATE schema_state SET version=?", tc.marker)
		if err = database.Close(); err != nil {
			t.Fatal(err)
		}
		before := databaseChecksum(t, path)
		for _, apply := range []bool{false, true} {
			if _, err = Run(t.Context(), path, vault, Options{Apply: apply}); err == nil || !strings.Contains(err.Error(), tc.message) {
				t.Fatal(tc, apply, err)
			}
		}
		if databaseChecksum(t, path) != before {
			t.Fatal("unsupported database changed", tc.marker)
		}
		if err = db.InspectContext(t.Context(), path, vault, func(ctx context.Context, q *sql.DB) error {
			assertRetainedManifest(t, q, db.PinnedGenerationTwoManifestHash)
			var marker int
			if err := q.QueryRowContext(ctx, "SELECT version FROM schema_state WHERE id=1").Scan(&marker); err != nil || marker != tc.marker {
				t.Fatal(marker, err)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	database, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, database, "UPDATE schema_state SET version=?, release='v1.5.0'", targetSchema)
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	before := databaseChecksum(t, path)
	for _, apply := range []bool{false, true} {
		_, err := Run(t.Context(), path, vault, Options{Apply: apply})
		var mismatch *db.StartupError
		if !errors.As(err, &mismatch) || mismatch.Reason != "release_mismatch" {
			t.Fatal("wrong release marker", apply, err)
		}
	}
	if databaseChecksum(t, path) != before {
		t.Fatal("wrong-release database changed")
	}

	database, err = sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	restoreSourceLayout(t, database)
	if err = database.Close(); err != nil {
		t.Fatal(err)
	}
	wrong := testVault(t, 0x31)
	if _, err = Run(t.Context(), path, wrong, Options{Apply: true}); err == nil {
		t.Fatal("incorrect key accepted")
	}
	var startup *db.StartupError
	if !errors.As(err, &startup) || startup.Kind != db.StartupCredentialReject {
		t.Fatal(err)
	}
	if status, err := Run(t.Context(), path, vault, Options{}); err != nil || status.Status != "ready" {
		t.Fatal(status, err)
	}
}

func TestUnreleasedWalletLayoutIsRejectedWithoutRepair(t *testing.T) {
	path, vault := bootstrapTestPath(t, "wallet-layout.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dbtest.RestoreSchema63Fixture(t, store.DB())
	// Preserve the pre-wallet development layout exactly. The current
	// conversion also adds platform flow columns that did not exist then.
	mustExec(t, store.DB(), `CREATE TABLE user_foreground_languages (
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 lang TEXT NOT NULL CHECK(lang IN ('zh','en')),
 observed_at_ms INTEGER NOT NULL CHECK(typeof(observed_at_ms)='integer' AND observed_at_ms>0)
);
ALTER TABLE game_bluewhale_sessions ADD COLUMN closure_reason TEXT;
UPDATE schema_state SET version=64,release='v1.6.0' WHERE id=1;`)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	checkRejected := func(wantManifest string) {
		t.Helper()
		if err := db.InspectContext(t.Context(), path, vault, func(_ context.Context, d *sql.DB) error {
			assertRetainedManifest(t, d, wantManifest)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		before := databaseChecksum(t, path)
		for _, apply := range []bool{false, true} {
			if _, err := Run(t.Context(), path, vault, Options{Apply: apply}); err == nil || !strings.Contains(err.Error(), "differs from the released schema") {
				t.Fatal("previous layout accepted", apply, err)
			}
		}
		if reopened, err := db.Open(path, vault); err == nil {
			reopened.Close()
			t.Fatal("previous layout opened for service")
		}
		if databaseChecksum(t, path) != before {
			t.Fatal("previous layout changed")
		}
	}
	checkRejected("1c1319ea2b7154fa10062b7ae1c414cbaa2f86e31f9b5bb932b0e64edc3e4d8f")

	// An intermediate layout already had the wallet table but kept the old index.
	database, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, database, db.CreditWalletHistorySchema)
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	checkRejected("9e7980e0958a1dc864459073516ca7dc2ba3d9189f1dcf0c17eae6d8e6089035")
}

func TestSchema62RequiresItsReleaseMarker(t *testing.T) {
	checkSourceReleaseMarker(t, dbtest.RestoreSchema62Fixture)
}

func TestSchema65RequiresItsReleaseMarker(t *testing.T) {
	checkSourceReleaseMarker(t, dbtest.RestoreSchema65Fixture)
}

func TestSchema64RequiresItsReleaseMarker(t *testing.T) {
	checkSourceReleaseMarker(t, dbtest.RestoreSchema64Fixture)
}

func checkSourceReleaseMarker(t *testing.T, restore func(*testing.T, *sql.DB)) {
	t.Helper()
	path, vault := bootstrapTestPath(t, "release.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	restore(t, store.DB())
	mustExec(t, store.DB(), "UPDATE schema_state SET release='unrecognized'")
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	before := databaseChecksum(t, path)
	for _, apply := range []bool{false, true} {
		_, err := Run(t.Context(), path, vault, Options{Apply: apply})
		if err == nil || !strings.Contains(err.Error(), "release marker") {
			t.Errorf("apply=%v: want source release mismatch, got %v", apply, err)
		}
	}
	if databaseChecksum(t, path) != before {
		t.Fatal("wrong-release source changed")
	}
}

func TestSchema62To63UpgradeMigratesLakeRetiresRunableGatewayAndPreservesBlueWhaleContinuity(t *testing.T) {
	path, vault := bootstrapTestPath(t, "schema62.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dbtest.RestoreSchema62Fixture(t, store.DB())
	assertRetainedManifest(t, store.DB(), legacyddl.Schema62ManifestHash)

	// Production-equivalent Runable Opus 5.5 declaration plus standard Bedrock Anthropic and OpenAI targets.
	mustExec(t, store.DB(), `INSERT INTO gateway_model_capabilities(base_url,model,policy_json,revision,updated_at) VALUES
 ('https://gateway.runable.example/v3/ai','anthropic/claude-opus-5.5','{"adapter":"anthropic_always_adaptive","efforts":["low","medium","high","xhigh","max"],"max_output_tokens":128000,"storage":"reject","cache":"anthropic_explicit"}',1,100),
 ('https://gateway.runable.example/v3/ai','bedrock/us.anthropic.claude-sonnet-4-6-v1:0','{"adapter":"anthropic_adaptive","efforts":["low","medium","high","max"],"max_output_tokens":64000,"storage":"reject","cache":"anthropic_explicit"}',1,100),
 ('https://gateway.runable.example/v3/ai','openai/gpt-5','{"adapter":"openai_responses","efforts":["none","minimal","low","medium","high","xhigh","max"],"max_output_tokens":128000,"storage":"openai","cache":"reject"}',1,100)`)

	// v1.5.0 encodeStoredCast output for a previously imported double-hook encounter.
	mustExec(t, store.DB(), `INSERT INTO users(discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES
 ('bw-veteran','veteran',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1),
 ('bw-active','active',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
	var veteranID, activeID int64
	if err := store.DB().QueryRow(`SELECT id FROM users WHERE discord_id='bw-veteran'`).Scan(&veteranID); err != nil {
		t.Fatal(err)
	}
	if err := store.DB().QueryRow(`SELECT id FROM users WHERE discord_id='bw-active'`).Scan(&activeID); err != nil {
		t.Fatal(err)
	}
	castID := "lnc_" + strings.Repeat("c", 21) + "A"
	releasedCast, err := os.ReadFile("testdata/lake-v150-checkpoint.json")
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, store.DB(), `INSERT INTO lake_notes_casts(id,user_id,rules_id,phase,paused,generation,revision,last_tick,snapshot,reward_plan,held,active_elapsed_ns,created_at,updated_at,terminal_at,storage_version)
 VALUES(?,?,?,'cancelled',1,1,1,83,?,X'7b7d',0,100,10,20,20,2)`, castID, veteranID, lake150Rules, releasedCast)

	// Record first-clear continuity, completed and playing Blue Whale sessions, and legacy single-score bests.
	cont, err := continuity.New(store.DB(), vault, store.ReadDB())
	if err != nil {
		t.Fatal(err)
	}
	defer cont.Close()
	tx, err := store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cont.BindUserTx(t.Context(), tx, veteranID); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	claimed, err := continuity.ClaimEligibilityTx(t.Context(), tx, veteranID, continuity.GameOnboarding, "bluewhale:first_clear:express", "v1", 50, nil)
	if err != nil || !claimed {
		tx.Rollback()
		t.Fatal("claim first clear", claimed, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	completedID := "bw_" + strings.Repeat("1", 21) + "A"
	playingID := "bw_" + strings.Repeat("2", 21) + "Q"
	mustExec(t, store.DB(), `INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,ledger_rows_remaining,last_request_hash,created_at,expires_at,terminal_at)
 VALUES(?,?,'express',42,'completed',100000,100000,0,1000000,1,1000000,8500,zeroblob(16),zeroblob(32),40,86440,50)`, completedID, veteranID)
	mustExec(t, store.DB(), `INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,ledger_rows_remaining,created_at,expires_at)
 VALUES(?,?,'voyage',77,'playing',0,0,0,5000000,X'00000000000000000000000000000001',60,86460)`, playingID, activeID)
	mustExec(t, store.DB(), `UPDATE credit_capacity SET reserved_future_rows=nbi_u128(1) WHERE id=1`)
	mustExec(t, store.DB(), `INSERT INTO game_bluewhale_bests(user_id,mode,score,achieved_at) VALUES(?,'express',8500,50),(?,'voyage',4200,55)`, veteranID, activeID)

	// Give the veteran an unexpired ticket bought from both wallets.
	liveID := "bw_" + strings.Repeat("4", 21) + "A"
	tx, err = store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	fundBlueWhaleWallets(t, tx, veteranID)
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		t.Fatal(err)
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	err = ports.Solo.Start(t.Context(), tx, finance.SoloStart{Meta: ledger.Meta{OperationID: op, ActorUserID: veteranID, CreatedAt: now},
		UserID: veteranID, SessionID: liveID, Ticket: ledger.AmountFromMilli(80000), MayReward: true}, func(ctx context.Context, tx *sql.Tx, paid ledger.Payment, hold db.U128) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,entry_operation_id,ledger_rows_remaining,created_at,expires_at) VALUES(?,?,'express',42,'playing',80000,?,?,1000000,?,?,?,?)", liveID, veteranID, paid.General.Big().Int64(), paid.Game.Big().Int64(), op, db.EncodeU128(hold), now, now+86400)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	// Historical Whale Haven settings before chazuke and foraging controls, plus an active visit row.
	legacySettings := config.Defaults()
	legacySettings.Enabled = true
	legacySettings.Values["visit_grams_per_pearl"] = 15
	for _, k := range []string{"feed_chazuke_price_milli", "feed_chazuke_mood", "feed_chazuke_affection", "feed_chazuke_grams", "feed_chazuke_base_pearls", "feed_chazuke_digest_seconds", "forage_visit_percent", "forage_host_limit"} {
		delete(legacySettings.Values, k)
	}
	rawSettings, err := json.Marshal(legacySettings)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, store.DB(), `INSERT INTO whale_haven_settings(revision,effective_at,document) VALUES(2,100,?)`, string(rawSettings))
	mustExec(t, store.DB(), `INSERT INTO whale_haven_profiles(user_id,door,is_open,whale_name,revision,snapshot,updated_at) VALUES(?,'door-vet',1,'Nami',1,'{}',10),(?,'door-act',1,'Sora',1,'{}',10)`, veteranID, activeID)
	mustExec(t, store.DB(), `INSERT INTO whale_haven_visits(guest_id,host_id,started_at,allow_hire,working,work_left_ms,eaten_grams,silver_eaten_grams) VALUES(?,?,20,1,0,0,12,6)`, activeID, veteranID)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	before := databaseChecksum(t, path)
	var checkTables []string
	for _, suffix := range []string{".env", ".seal"} {
		if err := os.WriteFile(path+suffix, []byte("fixture"+suffix), 0600); err != nil {
			t.Fatal(err)
		}
	}
	options := Options{AuditConfig: path + ".env", AuditSeal: path + ".seal", Progress: func(p Progress) {
		if p.Table != "" {
			checkTables = append(checkTables, p.Table)
		}
	}}
	checkRes, err := Run(t.Context(), path, vault, options)
	if err != nil || checkRes.Status != "ready" || checkRes.SourceSchemaVersion != 62 || checkRes.TargetSchemaVersion != 66 {
		t.Fatalf("schema 62 --check failed: %+v %v", checkRes, err)
	}
	if len(checkRes.GatewayChanges) != 3 || !strings.Contains(checkRes.GatewayChanges[0], "above 128000") ||
		!strings.Contains(checkRes.GatewayChanges[0], "no longer forces adaptive thinking") ||
		!strings.Contains(checkRes.GatewayChanges[1], "above 64000") ||
		strings.Contains(strings.Join(checkRes.GatewayChanges, " "), "runable.example") {
		t.Fatalf("incomplete or unsafe Gateway change report: %v", checkRes.GatewayChanges)
	}
	var gatewayReused bool
	options.Progress = func(p Progress) {
		if p.Step == "gateway_capabilities" && p.State == "reused" {
			gatewayReused = true
		}
	}
	again, err := Run(t.Context(), path, vault, options)
	if err != nil || !gatewayReused || !slices.Equal(again.GatewayChanges, checkRes.GatewayChanges) {
		t.Fatal("resumed audit lost legacy declarations", again, err)
	}
	if !slices.Contains(checkTables, "lake_notes_casts") {
		t.Fatalf("schema 62 --check did not scan lake_notes_casts: %v", checkTables)
	}
	if databaseChecksum(t, path) != before {
		t.Fatal("schema 62 --check modified source database")
	}

	// Cancel after the refund but before the target identity is committed.
	cancelCtx, cancel := context.WithCancel(t.Context())
	defer cancel()
	_, err = Run(cancelCtx, path, vault, Options{Apply: true, Progress: func(p Progress) {
		if p.Table == "game_bluewhale_sessions" && p.State == "completed" {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) || databaseChecksum(t, path) != before {
		t.Fatalf("interrupted conversion did not preserve the source: %v", err)
	}

	var applySteps []int
	var applyTables []string
	applyRes, err := Run(t.Context(), path, vault, Options{Apply: true, Progress: func(p Progress) {
		if p.Phase == "migration" && p.State == "completed" {
			applySteps = append(applySteps, p.MigrationVersion)
			applyTables = append(applyTables, p.Table)
		}
	}})
	if err != nil || applyRes.Status != "converted" || applyRes.SourceSchemaVersion != 62 || applyRes.TargetSchemaVersion != 66 {
		t.Fatalf("schema 62 --apply failed: %+v %v", applyRes, err)
	}
	if got := slices.Compact(applySteps); !slices.Equal(got, []int{63, 64, 65, 66}) || !slices.Contains(applyTables, "lake_notes_casts") {
		t.Fatalf("unexpected schema 62 -> 66 steps=%v tables=%v", applySteps, applyTables)
	}

	rerun, err := Run(t.Context(), path, vault, Options{Apply: true})
	if err != nil || rerun.Status != "current" {
		t.Fatal("retry after committed conversion", rerun, err)
	}

	target, err := db.Open(path, vault)
	if err != nil {
		t.Fatal("open converted schema 66:", err)
	}
	defer target.Close()

	var raw []byte
	var identity, phase string
	var version, tick, generation, revision int
	if err := target.ReadDB().QueryRow("SELECT storage_version,rules_id,snapshot,phase,last_tick,generation,revision FROM lake_notes_casts WHERE id=?", castID).Scan(&version, &identity, &raw, &phase, &tick, &generation, &revision); err != nil {
		t.Fatal(err)
	}
	restored, err := checkpoint.Decode(raw)
	if err != nil || version != checkpoint.Version || identity != rules.RulesID || phase != "cancelled" || tick != 83 || generation != 1 || revision != 1 || restored.Snapshot.FollowHooks != 2 || restored.Snapshot.Effects.BarbedCount != 2 {
		t.Fatal("release checkpoint changed", identity, phase, tick, generation, revision, err)
	}
	var gatewayObjects, bestCount int
	if err := target.ReadDB().QueryRow(`SELECT (SELECT count(*) FROM sqlite_schema WHERE name GLOB '*gateway_model_capabilities*'), (SELECT count(*) FROM game_bluewhale_bests)`).Scan(&gatewayObjects, &bestCount); err != nil || gatewayObjects != 0 || bestCount != 0 {
		t.Fatalf("expected retired gateway objects=0 and cleared bests=0, got %d, %d (%v)", gatewayObjects, bestCount, err)
	}

	var score, rewardMilli, firstClear, elapsed, rankSeq int64
	if err := target.ReadDB().QueryRow(`SELECT score,reward_milli,first_clear,elapsed_seconds,rank_seq FROM game_bluewhale_sessions WHERE id=? AND last_request_hash=zeroblob(32)`, completedID).Scan(&score, &rewardMilli, &firstClear, &elapsed, &rankSeq); err != nil || score != 8500 || rewardMilli != 1000000 || firstClear != 1 || elapsed != 0 || rankSeq != 0 {
		t.Fatalf("completed legacy session altered: score=%d reward=%d clear=%d elapsed=%d seq=%d err=%v", score, rewardMilli, firstClear, elapsed, rankSeq, err)
	}
	var playingStatus string
	if err := target.ReadDB().QueryRow(`SELECT status FROM game_bluewhale_sessions WHERE id=?`, playingID).Scan(&playingStatus); err != nil || playingStatus != "cancelled" {
		t.Fatalf("expired test voyage not closed: %q %v", playingStatus, err)
	}

	var refund, wallets, active int
	if err := target.ReadDB().QueryRow("SELECT (SELECT count(*) FROM game_bluewhale_sessions WHERE id=? AND status='cancelled' AND terminal_operation_id IS NOT NULL AND ledger_rows_remaining=zeroblob(16)), (SELECT count(*) FROM credit_accounts WHERE user_id=? AND asset_type IN ('general','game') AND balance_sign=1 AND balance_mag=nbi_u128(50000)), (SELECT count(*) FROM game_bluewhale_sessions WHERE terminal_at IS NULL)", liveID, veteranID).Scan(&refund, &wallets, &active); err != nil || refund != 1 || wallets != 2 || active != 0 {
		t.Fatalf("refund=%d restored wallets=%d active=%d: %v", refund, wallets, active, err)
	}

	verifyTx, err := target.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer verifyTx.Rollback()
	hasClear, err := continuity.HasEligibilityTx(t.Context(), verifyTx, veteranID, continuity.GameOnboarding, "bluewhale:first_clear:express", "v1", 100)
	if err != nil || !hasClear {
		t.Fatalf("continuity first clear lost: %v %v", hasClear, err)
	}
	gotSettings, gotRev, err := config.Read(t.Context(), verifyTx)
	if err != nil || gotRev != 2 || !gotSettings.Enabled || gotSettings.Value("visit_grams_per_pearl") != 15 || gotSettings.Value("feed_chazuke_price_milli") != 20000000 || gotSettings.Value("feed_chazuke_base_pearls") != 20 {
		t.Fatalf("whale haven settings backfill mismatch: rev=%d settings=%+v err=%v", gotRev, gotSettings, err)
	}
	if gotSettings.Value("forage_visit_percent") != 75 || gotSettings.Value("forage_host_limit") != 16 {
		t.Fatal("legacy automatic visit behavior changed")
	}
	var chazukeVisited float64
	if err := verifyTx.QueryRow(`SELECT chazuke_eaten_grams FROM whale_haven_visits WHERE guest_id=?`, activeID).Scan(&chazukeVisited); err != nil || chazukeVisited != 0 {
		t.Fatalf("visit chazuke_eaten_grams mismatch: %v %v", chazukeVisited, err)
	}

	// Verify active ledger recovery also accounts for a sealed endless session.
	sealedID := "bw_" + strings.Repeat("3", 21) + "g"
	if _, err := verifyTx.ExecContext(t.Context(), `INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,score,elapsed_seconds,sealed_snapshot,sealed_at,ledger_rows_remaining,created_at,expires_at) VALUES(?,?,'endless',99,'sealed',100000,100000,0,0,1200,300,'{"stage":4}',80,X'00000000000000000000000000000001',70,86470)`, sealedID, veteranID); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyTx.ExecContext(t.Context(), `UPDATE credit_capacity SET reserved_future_rows=nbi_u128(1) WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	outstanding, err := ledger.RecoverNonterminal(db.ActiveRecoveryContext(t.Context()), verifyTx)
	if err != nil || len(outstanding) != 1 {
		t.Fatalf("expected only the new sealed session reservation, got %+v (%v)", outstanding, err)
	}
}

func TestSchema62GatewayCapabilitiesRejectsNonEquivalentDeclarationsWithoutModifyingSource(t *testing.T) {
	vault := bootstrapTestVault(t)
	newSource := releasedCopies(t, vault, dbtest.RestoreSchema62Fixture)
	cases := []struct {
		name    string
		baseURL string
		model   string
		policy  string
		wantSub string
	}{
		{
			name:    "lossy omit_false storage",
			baseURL: "https://private-gateway.example/v3/ai",
			model:   "anthropic/claude-opus-5.5",
			policy:  `{"adapter":"anthropic_always_adaptive","efforts":["low","medium","high","xhigh","max"],"max_output_tokens":128000,"storage":"omit_false","cache":"anthropic_explicit"}`,
			wantSub: "omit_false",
		},
		{
			name:    "custom max_output_tokens cap",
			baseURL: "https://private-gateway.example/v3/ai",
			model:   "anthropic/claude-opus-5.5",
			policy:  `{"adapter":"anthropic_always_adaptive","efforts":["low","medium","high","xhigh","max"],"max_output_tokens":4096,"storage":"reject","cache":"anthropic_explicit"}`,
			wantSub: "max_output_tokens",
		},
		{
			name:    "accidental 1-token cap",
			baseURL: "https://private-gateway.example/v3/ai",
			model:   "anthropic/claude-opus-5.5",
			policy:  `{"adapter":"anthropic_always_adaptive","efforts":["low","medium","high","xhigh","max"],"max_output_tokens":1,"storage":"reject","cache":"anthropic_explicit"}`,
			wantSub: "max_output_tokens=1",
		},
		{
			name:    "cropped anthropic efforts",
			baseURL: "https://private-gateway.example/v3/ai",
			model:   "anthropic/claude-opus-5.5",
			policy:  `{"adapter":"anthropic_always_adaptive","efforts":["low","high"],"max_output_tokens":128000,"storage":"reject","cache":"anthropic_explicit"}`,
			wantSub: "effort",
		},
		{
			name:    "non-prefixed model with vendor adapter",
			baseURL: "https://private-gateway.example/v3/ai",
			model:   "private-custom-opus",
			policy:  `{"adapter":"anthropic_always_adaptive","efforts":["low","medium","high","xhigh","max"],"max_output_tokens":128000,"storage":"reject","cache":"anthropic_explicit"}`,
			wantSub: "standard anthropic/ or openai/ prefix",
		},
		{
			name:    "openai model rejecting store",
			baseURL: "https://private-gateway.example/v3/ai",
			model:   "openai/gpt-5",
			policy:  `{"adapter":"openai_responses","efforts":["none","minimal","low","medium","high","xhigh","max"],"max_output_tokens":128000,"storage":"reject","cache":"reject"}`,
			wantSub: "store",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path, source := newSource(t)
			mustExec(t, source, `INSERT INTO gateway_model_capabilities(base_url,model,policy_json,revision,updated_at) VALUES(?,?,?,1,10)`, tc.baseURL, tc.model, tc.policy)
			if err := source.Close(); err != nil {
				t.Fatal(err)
			}
			before := databaseChecksum(t, path)
			for _, apply := range []bool{false, true} {
				_, err := Run(t.Context(), path, vault, Options{Apply: apply})
				if err == nil || !strings.Contains(err.Error(), tc.wantSub) {
					t.Fatalf("apply=%v: expected %q rejection, got %v", apply, tc.wantSub, err)
				}
				if strings.Contains(err.Error(), tc.baseURL) || strings.Contains(err.Error(), tc.model) {
					t.Fatalf("apply=%v: operator error leaked stored target details: %v", apply, err)
				}
				if databaseChecksum(t, path) != before {
					t.Fatalf("apply=%v: rejected source database modified", apply)
				}
			}
		})
	}
}

func TestGatewayRetirementUsesReleasedAdapterDefaults(t *testing.T) {
	const source = "https://gateway.example/v3/ai"
	const model = "openai/gpt-5"
	const chat = `{"adapter":"openai_chat","efforts":["none","minimal","low","medium","high","xhigh"],"storage":"openai"}`
	for _, tc := range []struct {
		raw   string
		valid bool
	}{
		{chat, true},
		{strings.Replace(chat, `,"storage":"openai"`, "", 1), false},
		{strings.Replace(chat, `"xhigh"`, `"xhigh","max"`, 1), false},
		{strings.Replace(chat, "openai_chat", "openai_responses", 1), false},
		{`{}`, false},
	} {
		var p legacyGatewayPolicy
		if err := validateRetirableGatewayRow(source, model, tc.raw, &p); (err == nil) != tc.valid {
			t.Fatalf("policy=%s valid=%v err=%v", tc.raw, tc.valid, err)
		}
	}
}

func fundBlueWhaleWallets(t *testing.T, tx *sql.Tx, owner int64) {
	t.Helper()
	for _, asset := range []ledger.Asset{ledger.General, ledger.Game} {
		wallet, err := ledger.CreateUserAssetAccount(t.Context(), tx, owner, asset, 100)
		if err != nil {
			t.Fatal(err)
		}
		external, err := ledger.CodedAssetAccount(t.Context(), tx, "external", asset)
		if err != nil {
			t.Fatal(err)
		}
		op, err := db.GenerateOpaqueID("op_")
		if err != nil {
			t.Fatal(err)
		}
		meta := ledger.Meta{OperationID: op, ActorUserID: owner, CreatedAt: 100}
		var plan ledger.Plan
		if asset == ledger.Game {
			plan, err = ledger.NewAdminGameAdjustment(meta, wallet.ID, external.ID, ledger.AmountFromMilli(50000), "funding")
		} else {
			plan, err = ledger.NewAdminUserAdjustment(meta, wallet.ID, external.ID, ledger.AmountFromMilli(50000), 0, ledger.Amount{}, "funding")
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err = ledger.Apply(t.Context(), tx, plan); err != nil {
			t.Fatal(err)
		}
	}
}
