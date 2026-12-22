package migration

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/ddl"
)

//go:embed release.sql
var releaseMarkerSQL string

//go:embed schema64.sql
var schema64SQL string

//go:embed schema66.sql
var schema66SQL string

// operatorMessage contains only application-owned descriptions. SQLite and
// codec errors can contain stored values or paths and must not reach the CLI.
type operatorMessage string

func (m operatorMessage) Error() string { return string(m) }

func operationFailure(ctx context.Context, topic string, err error) error {
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	for _, known := range []error{context.Canceled, context.DeadlineExceeded, db.ErrDatabaseInUse} {
		if errors.Is(err, known) {
			return known
		}
	}
	var startup *db.StartupError
	if errors.As(err, &startup) {
		return startup
	}
	var safe operatorMessage
	if errors.As(err, &safe) {
		return safe
	}
	return operatorMessage("offline upgrade: " + topic + " failed; preserve the database and check a matching recovery copy")
}

func offlineStep(ctx context.Context, phase string, version int, table, topic string, work func() error) error {
	return operationFailure(ctx, topic, progressStep(ctx, phase, version, table, work))
}

// The version marker and the full manifest must agree before any write.
func inspectVersion(ctx context.Context, q queryer) (int, error) {
	var version int
	if err := q.QueryRowContext(ctx, "SELECT version FROM schema_state WHERE id=1").Scan(&version); err != nil {
		return 0, err
	}
	want := db.PinnedGenerationTwoManifestHash
	if version != db.CurrentSchemaVersion {
		want = ""
		for _, source := range supportedSources {
			if source.SourceSchemaVersion == version {
				want = source.SourceManifestHash
				break
			}
		}
		if want == "" {
			switch {
			case version < SourceSchemaVersion:
				return 0, operatorMessage(fmt.Sprintf("schema %d is outside this v1.6.2 migration; earlier registered sources can use the v1.3.12 bridge", version))
			case version > targetSchema:
				return 0, operatorMessage(fmt.Sprintf("schema %d is newer than v1.6.2; use its matching release", version))
			default:
				return 0, operatorMessage(fmt.Sprintf("schema %d is not a supported release; use a matching recovery set", version))
			}
		}
	}
	hash, err := db.SchemaManifestHash(ctx, q)
	if err != nil {
		return 0, err
	}
	if hash != want {
		return 0, operatorMessage(fmt.Sprintf("schema %d: database structure differs from the released schema; preserve the database and use a matching recovery set", version))
	}
	// Schema 62 introduced a release marker separate from the layout.
	if version >= 62 && version < db.CurrentSchemaVersion {
		wantRelease := map[int]string{62: "v1.5.0", 63: "v1.5.1", 64: "v1.6.0", 65: "v1.6.1"}[version]
		var release string
		if err := q.QueryRowContext(ctx, "SELECT release FROM schema_state WHERE id=1").Scan(&release); err != nil {
			return 0, err
		}
		if wantRelease == "" || release != wantRelease {
			return 0, operatorMessage(fmt.Sprintf("schema %d: release marker must match %s; preserve the database and use a matching recovery set", version, wantRelease))
		}
	}
	return version, nil
}

func convertOffline(ctx context.Context, path string, codec *secret.Vault, apply bool, report *Result, checkpoint *auditCheckpoint) (int, error) {
	var source int
	var prepare func(context.Context) error
	if checkpoint != nil {
		prepare = func(ctx context.Context) error {
			return offlineStep(ctx, "audit_identity", 0, "", "source and deployment fingerprint", func() error { return checkpoint.prepare(ctx, path, codec) })
		}
	}
	err := db.InspectOfflineSource(ctx, path, codec, prepare, func(ctx context.Context, read *sql.DB) error {
		if err := offlineStep(ctx, "identity", 0, "", "source identity and configuration check", func() error {
			var err error
			source, err = inspectVersion(ctx, read)
			if err == nil {
				setProgressSource(ctx, source)
			}
			return err
		}); err != nil {
			return err
		}
		if !apply {
			if err := auditSource(ctx, read, codec, source, &report.GatewayChanges, checkpoint); err != nil {
				return err
			}
			if source < 65 {
				if err := offlineStep(ctx, "audit", 0, "fatfish_challenges", "check Fat Fish ticket receipts", func() error {
					info, _, err := inspectFatFish(ctx, read)
					report.FatFishReset = info
					return err
				}); err != nil {
					return err
				}
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if checkpoint != nil {
				return checkpoint.unchanged()
			}
			return nil
		}
		if source == db.CurrentSchemaVersion {
			return offlineStep(ctx, "target", 0, "", "target schema and configuration validation", func() error { return db.ValidateCurrentStorage(ctx, read, codec) })
		}
		// Release this SQLite reader while retaining the stopped-database lease.
		if err := read.Close(); err != nil {
			return err
		}
		absolute, err := filepath.Abs(path)
		if err != nil {
			return err
		}
		slash := filepath.ToSlash(absolute)
		if runtime.GOOS == "windows" && !strings.HasPrefix(slash, "/") {
			slash = "/" + slash
		}
		u := url.URL{Scheme: "file", Path: slash}
		database, err := sql.Open("sqlite", u.String()+"?mode=rw&_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)&_pragma=locking_mode(EXCLUSIVE)&_txlock=exclusive")
		if err != nil {
			return err
		}
		database.SetMaxOpenConns(1)
		defer database.Close()
		return applyUpgrade(ctx, database, codec, source, report)
	})
	if err != nil {
		return 0, operationFailure(ctx, "database access", err)
	}
	return source, nil
}

func auditSource(ctx context.Context, read *sql.DB, codec *secret.Vault, source int, gatewayChanges *[]string, checkpoint *auditCheckpoint) error {
	step := func(id, table, topic string, work func() error) error {
		return checkpoint.step(ctx, "audit", id, table, topic, nil, work)
	}
	transaction := func(work func(*sql.Tx) error) error {
		tx, err := read.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			return err
		}
		defer tx.Rollback()
		return work(tx)
	}
	if err := step("stored_credentials", "endpoint_key_secrets", "stored credential audit", func() error { return db.ValidateStoredEndpointCredentials(ctx, read, codec) }); err != nil {
		return err
	}
	if err := step("sqlite_quick_check", "", "SQLite integrity audit", func() error { return quickCheck(ctx, read) }); err != nil {
		return err
	}
	if err := step("foreign_keys", "", "SQLite foreign key audit", func() error { return checkForeignKeys(ctx, read, "PRAGMA foreign_key_check") }); err != nil {
		return err
	}
	if err := step("ledger_reservations", "credit_accounts", "ledger and reservation audit", func() error {
		return transaction(func(tx *sql.Tx) error {
			if source < 62 {
				return ledger.ValidatePreBlueWhaleRecovery(ctx, tx)
			}
			return ledger.ValidateRecovery(ctx, tx)
		})
	}); err != nil {
		return err
	}
	if source == db.CurrentSchemaVersion {
		return checkpoint.step(ctx, "target", "target_controls", "", "target schema and configuration validation", nil, func() error { return db.ValidateCurrentStorage(ctx, read, codec) })
	}
	if source >= 64 {
		return step("source_controls", "", "source configuration validation", func() error { return validateSourceControls(ctx, read, codec, source) })
	}
	if err := step("donation_receipts", "idempotency_records", "donation receipt conversion", func() error {
		asOf := time.Now().Unix()
		if checkpoint != nil {
			asOf = checkpoint.receipt.AsOf
		}
		return transaction(func(tx *sql.Tx) error { return processDonationReceipts(ctx, tx, asOf, false) })
	}); err != nil {
		return err
	}
	if source < 63 {
		if err := step("retired_likes", "game_duel_sessions", "retired Likes matches", func() error {
			return transaction(func(tx *sql.Tx) error { return retireLikes(ctx, tx, false) })
		}); err != nil {
			return err
		}
		if err := step("report_windows", "report_rate_buckets", "active account report windows", func() error {
			asOf := time.Now().Unix()
			if checkpoint != nil {
				asOf = checkpoint.receipt.AsOf
			}
			return transaction(func(tx *sql.Tx) error { return convertReportWindows(ctx, tx, read, codec, asOf, false) })
		}); err != nil {
			return err
		}
		if err := checkpoint.step(ctx, "audit", "gateway_capabilities", "gateway_model_capabilities", "Gateway capability declarations", gatewayChanges, func() error { return auditGatewayModelCapabilities(ctx, read, gatewayChanges) }); err != nil {
			return err
		}
	}
	if err := step("saved_games", "lake_notes_casts", "saved games and settings", func() error {
		return transaction(func(tx *sql.Tx) error {
			if err := processLakeStorage(ctx, tx, false, source < 63); err != nil {
				return err
			}
			// Whale Haven was introduced in schema 55.
			if source == SourceSchemaVersion {
				return nil
			}
			return migrateWhaleSettings(ctx, tx, false)
		})
	}); err != nil {
		return err
	}
	return step("source_controls", "", "source configuration validation", func() error { return validateSourceControls(ctx, read, codec, source) })
}

func applyUpgrade(ctx context.Context, database *sql.DB, codec *secret.Vault, source int, report *Result) (result error) {
	// Roll back synchronously before releasing the ownership lease on cancellation.
	tx, err := database.BeginTx(context.WithoutCancel(ctx), nil)
	if err != nil {
		return operationFailure(ctx, "exclusive database access", err)
	}
	committed := false
	defer func() {
		if !committed {
			finish := beginProgress(ctx, "rollback", 0, "")
			rollback := tx.Rollback()
			if errors.Is(rollback, sql.ErrTxDone) {
				rollback = nil
			}
			finish(rollback)
			if rollback != nil {
				result = operationFailure(ctx, "transaction rollback", rollback)
			}
		}
	}()
	if err := offlineStep(ctx, "identity", 0, "", "source identity and configuration check", func() error {
		if err := db.ValidateDatabaseIdentity(ctx, tx); err != nil {
			return err
		}
		version, err := inspectVersion(ctx, tx)
		if err != nil {
			return err
		}
		if version != source {
			return errors.New("conversion source changed before exclusive access")
		}
		return validateSourceControls(ctx, tx, codec, source)
	}); err != nil {
		return err
	}
	if source == SourceSchemaVersion {
		if err := migrateSchema54(ctx, tx); err != nil {
			return err
		}
	}
	if source < 56 {
		if err := offlineStep(ctx, "migration", 56, "attendance_periods", "attendance presentation", func() error {
			_, err := tx.ExecContext(ctx, legacyddl.AttendancePresentationSQL)
			return err
		}); err != nil {
			return err
		}
	}
	if source < 59 {
		if err := offlineStep(ctx, "migration", 59, "dispatch_caller_parameter_errors", "Google caller error receipts", func() error {
			_, err := tx.ExecContext(ctx, legacyddl.GoogleCallerParameterSQL)
			return err
		}); err != nil {
			return err
		}
		if err := offlineStep(ctx, "migration", 59, "charity_reservations", "fractional discount snapshots", func() error {
			_, err := tx.ExecContext(ctx, legacyddl.CharityDiscountPrecisionSQL)
			return err
		}); err != nil {
			return err
		}
		if err := offlineStep(ctx, "migration", 59, "whale_haven_settings", "Whale Haven visit reward rate", func() error {
			return updateVisitRewardRate(ctx, tx, time.Now().UnixMilli())
		}); err != nil {
			return err
		}
		if err := offlineStep(ctx, "migration", 59, "request_logs", "caller error log index", func() error {
			_, err := tx.ExecContext(ctx, legacyddl.RequestLogCallerErrorIndexSQL)
			return err
		}); err != nil {
			return err
		}
		if err := offlineStep(ctx, "migration", 59, "companion_matches", "companion games and restart settlement", func() error {
			if err := UpgradeGameCancellation(ctx, tx); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, legacyddl.CompanionProgramsSQL+"\n"+legacyddl.CompanionMatchesSQL)
			return err
		}); err != nil {
			return err
		}
	}
	if source < 62 {
		if err := offlineStep(ctx, "migration", 62, "dispatch_caller_parameter_errors", "reported input validation receipts", func() error {
			_, err := tx.ExecContext(ctx, legacyddl.CallerValidationSQL)
			return err
		}); err != nil {
			return err
		}
		if err := offlineStep(ctx, "migration", 62, "game_bluewhale_sessions", "Blue Whale game sessions and score rankings", func() error {
			_, err := tx.ExecContext(ctx, legacyddl.BlueWhaleSQL)
			return err
		}); err != nil {
			return err
		}
	}
	if source < 63 {
		if err := migrateThrough63(ctx, tx, database, codec); err != nil {
			return err
		}
	}
	if source < 64 {
		if err := migrateThrough64(ctx, tx, source); err != nil {
			return err
		}
	}
	if source < 65 {
		if err := offlineStep(ctx, "migration", 65, "fatfish_levels", "reset Fat Fish and refund open tickets", func() error {
			return resetFatFish(ctx, tx, report)
		}); err != nil {
			return err
		}
	}
	if err := offlineStep(ctx, "migration", 66, "request_logs", "add optional sampling settings and request log indexes", func() error {
		_, err := tx.ExecContext(ctx, schema66SQL)
		return err
	}); err != nil {
		return err
	}
	// Both target checks run on this exclusive transaction on every conversion.
	if err := targetStep(ctx, "target_foreign_keys", "target foreign key validation", func() error { return checkForeignKeys(ctx, tx, "PRAGMA foreign_key_check") }); err != nil {
		return err
	}
	if err := targetStep(ctx, "target_controls", "target schema and configuration validation", func() error { return db.ValidateCurrentStorage(ctx, tx, codec) }); err != nil {
		return err
	}
	return offlineStep(ctx, "commit", 0, "", "transaction commit", func() error {
		err := tx.Commit()
		committed = err == nil
		return err
	})
}

func migrateThrough64(ctx context.Context, tx *sql.Tx, source int) error {
	// Apply current defaults once for every source, including a direct
	// upgrade from schema 63. Keep this outside the older chazuke step.
	if err := offlineStep(ctx, "migration", 64, "whale_haven_settings", "complete Whale Haven settings and neighbor search defaults", func() error {
		return migrateWhaleSettings(ctx, tx, true)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "dispatch_claims", "retire duplicate indexes and limit recovery queues to live records", func() error {
		_, err := tx.ExecContext(ctx, retireIndexes)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "donation_usage_reservations", "pack donation cursors and build ordered indexes", func() error {
		_, err := tx.ExecContext(ctx, copyDonationUsage+db.MaintenanceIndexes)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "lake_notes_casts", "compact lake checkpoints without advancing play", func() error {
		return processLakeStorage(ctx, tx, true, source < 63)
	}); err != nil {
		return err
	}
	// No historical usage can be inferred from a last-seen timestamp.
	if err := offlineStep(ctx, "migration", 64, "credit_fund", "start tracking new community receipts", func() error {
		// Widen the two checks in place. No row format changes and no
		// multi-gigabyte copy of live credit entries is required.
		if err := replaceReleasedChecks(ctx, tx,
			releasedTableChecks{"credit_accounts", "876626136736ee9dab1db6c2e12b2ac49370cca3c5a0e5817193f25a21149e50", [][2]string{{"CHECK(kind IN ('user','external') OR balance_sign IN (0,1))", "CHECK(kind IN ('user','external') OR (kind='platform' AND code='platform') OR balance_sign IN (0,1))"}}},
			releasedTableChecks{"credit_entries", "376840c0754ab9fcb9e087ca6771ebaf148b27e7b1c782680e66ad84d8d4ea47", [][2]string{{"CHECK(account_kind_snapshot NOT IN ('pool','platform') OR balance_after_sign IN (0,1))", "CHECK(account_kind_snapshot<>'pool' OR balance_after_sign IN (0,1))"}}},
		); err != nil {
			return err
		}
		// Reuse the space from the former all-status queue for live work only.
		_, err := tx.ExecContext(ctx, "DROP INDEX idx_reward_claims_work;"+db.CreditFundSchema)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "activity_loans", "settle new loans with platform holdings", func() error {
		_, err := tx.ExecContext(ctx, "DROP TRIGGER activity_loan_operation_insert;"+db.ActivityLoanInsertGuard)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "audience_days", "create daily participation tables", func() error {
		_, err := tx.ExecContext(ctx, db.AudienceSchema)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "risk_audit_minutes", "group retained risk observations and enable capacity alerts", func() error {
		if err := replaceReleasedChecks(ctx, tx, releasedTableChecks{
			"admin_alerts", "e9c18cf07ee2a71c65ae49907a6559332692bc20916f261fc4798c283392a8b5",
			[][2]string{{"'account_deleted'", "'account_deleted','risk_minute_capacity'"}},
		}); err != nil {
			return err
		}
		return migrateRiskMinutes(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "charity_reservations", "retain settled charity receipts independently of request history", func() error {
		// No column, index, row or timestamp changes. Terminal requests
		// from every source use the same online retention pass.
		if err := replaceReleasedChecks(ctx, tx, releasedTableChecks{
			"charity_reservations", "d30e64a9a42c977014899a1963cab63ee3d67cdc23f1a8ac1376f4ee7e3fe9e0",
			[][2]string{{"logical_request_id TEXT NOT NULL UNIQUE REFERENCES logical_requests(id) ON DELETE CASCADE CHECK(length(logical_request_id)", "logical_request_id TEXT NOT NULL UNIQUE CHECK(length(logical_request_id)"}},
		}); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, db.RequestReceiptSchema)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "dispatch_claims", "allow account deletion after a donor reward was posted", func() error {
		if err := replaceReleasedChecks(ctx, tx, releasedTableChecks{
			"dispatch_claims", "b680d8e2188322809da034a41c58661334cac5b7c25e1e8fe0c8b31fdd4e18f8",
			[][2]string{{
				"donor_reward_state='posted' AND donor_reward_actual_milli>0 AND receiver_user_id IS NOT NULL)",
				"donor_reward_state='posted' AND donor_reward_actual_milli>0)",
			}},
		}); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, db.DispatchRewardSchema)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "site_config", "convert Discord eligibility rules", func() error { return upgradeDiscord(ctx, tx) }); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "idempotency_records", "donation receipt conversion", func() error {
		return processDonationReceipts(ctx, tx, time.Now().Unix(), true)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "game_bluewhale_bests", "enable Blue Whale A11 to A20 and copy first clear rewards", func() error {
		return migrateAdvancedVoyages(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "user_foreground_languages", "foreground language and cancellation records", func() error {
		_, err := tx.ExecContext(ctx, schema64SQL)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "economy_audit_buckets", "recover historical platform receipts and refunds", func() error {
		return backfillPlatformFlows(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "credit_operation_assets", "rekey retained asset lookups by ledger sequence", func() error {
		return rekeyCreditOperationAssets(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "credit_wallet_history", "index retained wallet entries", func() error {
		// Read entries in their physical primary-key order. Only owned nonzero lines
		// probe the covering operation index, in the same operation-ID order.
		_, err := tx.ExecContext(ctx, db.CreditWalletHistorySchema+`
INSERT INTO credit_wallet_history(account_id,ledger_seq,line_no,created_at,kind,delta_sign)
 SELECT e.account_id,o.ledger_seq,e.line_no,o.created_at,o.kind,e.delta_sign
 FROM credit_entries e CROSS JOIN credit_operations o INDEXED BY idx_credit_operations_history ON o.id=e.operation_id
 WHERE e.account_kind_snapshot='user' AND e.account_id IS NOT NULL AND e.delta_sign<>0
 ORDER BY e.operation_id,e.line_no;
DROP INDEX idx_credit_operations_history;`)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "game_bluewhale_sessions", "settle outstanding Blue Whale voyages", func() error {
		return retireUnfinishedVoyages(ctx, tx, time.Now().Unix())
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "worker_checkpoints", "preserve held activity retention domains", func() error {
		return expandActivityHolds(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "agent_request_settings", "carry forward the default assistant driver", func() error {
		return migrateDefaultDriver(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 64, "ai_agent_settings", "preserve assistant templates and tool settings", func() error {
		return migrateAssistantSettings(ctx, tx)
	}); err != nil {
		return err
	}
	return nil
}

func migrateThrough63(ctx context.Context, tx *sql.Tx, database *sql.DB, codec *secret.Vault) error {
	if err := offlineStep(ctx, "migration", 63, "game_duel_sessions", "retired Likes matches and refunds", func() error { return retireLikes(ctx, tx, true) }); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "gateway_model_capabilities", "retire Gateway capability declarations", func() error {
		if err := auditGatewayModelCapabilities(ctx, tx, nil); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, legacyddl.RetireGatewayModelCapabilitiesSQL)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "whale_haven_settings", "Whale Haven chazuke visit tracking", func() error {
		_, err := tx.ExecContext(ctx, legacyddl.WhaleHavenChazukeVisitSQL)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "game_bluewhale_sessions", "Blue Whale challenge rewards, checkpoints and mode rankings", func() error {
		// Preserve unfinished tickets until the schema 64 rule-change settlement.
		_, err := tx.ExecContext(ctx, legacyddl.BlueWhaleSchema63SQL)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "image_activity_tasks", "image and duel retention indexes", func() error {
		_, err := tx.ExecContext(ctx, legacyddl.RetentionIndexesSQL)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "image_model_capability_revisions", "picture-book capability storage", func() error {
		return migrateImageCapabilities(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "model_catalog_entries", "discovered provider labels", func() error {
		return migrateDiscoveredProviders(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "endpoint_key_secrets", "credential comparison material", func() error {
		return fillCredentialReviewMaterial(ctx, tx, codec)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "report_rate_buckets", "active account report windows", func() error {
		return convertReportWindows(ctx, tx, database, codec, time.Now().Unix(), true)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "endpoints", "default service selection origins", func() error {
		return migrateDefaultOrigins(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "credit_operations", "ledger retention references", func() error { return migrateCreditRetention(ctx, tx) }); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 63, "schema_state", "v1.5.1 database identity", func() error {
		_, err := tx.ExecContext(ctx, releaseMarkerSQL)
		return err
	}); err != nil {
		return err
	}
	return nil
}

// Append a prospective correction to the old defaults without rewriting
// historical meals or changing a site's customized reward or meal size.
func updateVisitRewardRate(ctx context.Context, tx *sql.Tx, at int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO whale_haven_settings(revision,effective_at,document)
		SELECT revision+1,MAX(effective_at,?),json_set(document,'$.values.visit_grams_per_pearl',28)
		FROM (SELECT revision,effective_at,document FROM whale_haven_settings ORDER BY revision DESC LIMIT 1)
		WHERE json_extract(document,'$.values.guest_full_grams')=28
		AND json_extract(document,'$.values.visit_grams_per_pearl')=35`, at)
	return err
}

func migrateSchema54(ctx context.Context, tx *sql.Tx) error {
	if err := offlineStep(ctx, "migration", 55, "whale_haven_profiles", "create Whale Haven wallets and houses", func() error {
		_, err := tx.ExecContext(ctx, legacyddl.WhaleHavenSQL)
		return err
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 55, "donation_model_quotas", "model quota conversion", func() error {
		if _, err := tx.ExecContext(ctx, legacyddl.ModelConsumptionSQL+legacyddl.DonationExpiryIndexSQL+legacyddl.GoogleModelCooldownSQL); err != nil {
			return err
		}
		return backfillModelConsumption(ctx, tx)
	}); err != nil {
		return err
	}
	if err := offlineStep(ctx, "migration", 55, "request_attempts", "attempt health conversion", func() error {
		if _, err := tx.ExecContext(ctx, legacyddl.AttemptHealthSQL); err != nil {
			return err
		}
		if err := backfillAttemptStreaks(ctx, tx); err != nil {
			return err
		}
		return backfillAttemptBackoffs(ctx, tx)
	}); err != nil {
		return err
	}
	return nil
}

func targetStep(ctx context.Context, id, topic string, work func() error) error {
	return operationFailure(ctx, topic, namedProgressStep(ctx, "target", 0, "", id, work))
}

func quickCheck(ctx context.Context, q queryer) error {
	rows, err := q.QueryContext(ctx, "PRAGMA quick_check")
	if err != nil {
		return err
	}
	count := 0
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			rows.Close()
			return err
		}
		if value != "ok" {
			rows.Close()
			return errors.New("source integrity check failed")
		}
		count++
	}
	err = errors.Join(rows.Err(), rows.Close())
	if err != nil {
		return err
	}
	if count != 1 {
		return errors.New("source integrity result is missing")
	}
	return nil
}

type queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func checkForeignKeys(ctx context.Context, q queryer, query string) error {
	rows, err := q.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	invalid := rows.Next()
	err = errors.Join(rows.Err(), rows.Close())
	if err != nil {
		return err
	}
	if invalid {
		return errors.New("schema migration left invalid references")
	}
	return nil
}
