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

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/donation"
	"github.com/waiting-here/NonbiriAPI/internal/whalehaven/config"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.0/ddl"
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
	manifests := map[int]string{55: legacyddl.Schema55ManifestHash, 56: legacyddl.Schema56ManifestHash, 59: legacyddl.Schema59ManifestHash}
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
		if err != nil || result.SourceSchemaVersion != 59 || result.TargetSchemaVersion != 62 {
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

func TestPartialWhaleSettingsConvertAtomically(t *testing.T) {
	path, vault := bootstrapTestPath(t, "settings.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	dbtest.RestoreSchema59Fixture(t, store.DB())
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
		if err := errors.Join(err, data.Close()); err != nil || document != partial || version != 59 {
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
	for _, tc := range []struct {
		name                    string
		full, rate, newRevision int64
	}{{"old defaults", 28, 35, 4}, {"custom meal", 40, 35, 3}, {"custom reward", 28, 15, 3}} {
		t.Run(tc.name, func(t *testing.T) {
			path, vault := bootstrapTestPath(t, "whales.sqlite"), bootstrapTestVault(t)
			store, err := db.Open(path, vault)
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			dbtest.RestoreSchema56Fixture(t, store.DB())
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
				mustExec(t, store.DB(), "INSERT INTO whale_haven_settings VALUES(?,?,?)", revision, revision, string(raw))
			}
			if err := store.Close(); err != nil {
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
			want := slices.DeleteFunc([]int{55, 56, 59, targetSchema}, func(step int) bool { return step <= version })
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
	return store
}

func databaseChecksum(t *testing.T, path string) [sha256.Size]byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// The fixture writer closed its database. Account for any new durable WAL data.
	if sidecar, err := os.Stat(path + "-wal"); err == nil && sidecar.Size() > 0 || err != nil && !os.IsNotExist(err) {
		t.Fatal("unexpected WAL", err)
	}
	return sha256.Sum256(data)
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
	}{{53, "v1.3.12"}, {28, "v1.3.12"}, {db.CurrentSchemaVersion + 1, "newer"}, {54, "differs from the released schema"}, {55, "differs from the released schema"}, {56, "differs from the released schema"}, {59, "differs from the released schema"}, {57, "not a supported release"}, {58, "not a supported release"}, {60, "not a supported release"}, {61, "not a supported release"}} {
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
	mustExec(t, database, "UPDATE schema_state SET version=?, release='v1.4.3'", targetSchema)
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
