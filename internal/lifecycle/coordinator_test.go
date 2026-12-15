package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
)

func TestNewRequiresEveryClosedAdapterFamily(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	tests := []struct {
		name   string
		mutate func(*Config)
	}{
		{"store", func(config *Config) { config.Store = nil }},
		{"user auth", func(config *Config) { config.UserAuth = nil }},
		{"admin auth", func(config *Config) { config.AdminAuth = nil }},
		{"cursor keys", func(config *Config) { config.CursorKeys = nil }},
		{"retirement", func(config *Config) { config.Retirement = nil }},
		{"ledger", func(config *Config) { config.Ledger = nil }},
		{"automation export", func(config *Config) { config.Export.PersonalAutomation = nil }},
		{"automation delete", func(config *Config) { config.Delete.PersonalAutomation = nil }},
		{"automation recovery", func(config *Config) { config.Recovery.PersonalAutomation = nil }},
		{"automation retention", func(config *Config) { config.Retention.PersonalAutomation = nil }},
		{"export", func(config *Config) { config.Export.RPS = nil }},
		{"ranking export", func(config *Config) { config.Export.Rankings = nil }},
		{"penalty export", func(config *Config) { config.Export.Penalties = nil }},
		{"governance export", func(config *Config) { config.Export.Governance = nil }},
		{"adaptation export", func(config *Config) { config.Export.RequestAdaptation = nil }},
		{"continuity export", func(config *Config) { config.Export.Continuity = nil }},
		{"fish export", func(config *Config) { config.Export.FatFish = nil }},
		{"fish delete", func(config *Config) { config.Delete.FatFish = nil }},
		{"fish recovery", func(config *Config) { config.Recovery.FatFish = nil }},
		{"fish retention", func(config *Config) { config.Retention.FatFish = nil }},
		{"governance delete", func(config *Config) { config.Delete.Governance = nil }},
		{"governance recovery", func(config *Config) { config.Recovery.Governance = nil }},
		{"lake retention", func(config *Config) { config.Retention.LakeNotes = nil }},
		{"routing delete", func(config *Config) { config.Delete.CharityRouting = nil }},
		{"routing recovery", func(config *Config) { config.Recovery.CharityRouting = nil }},
		{"routing retention", func(config *Config) { config.Retention.CharityRouting = nil }},
		{"continuity delete", func(config *Config) { config.Delete.Continuity = nil }},
		{"continuity retention", func(config *Config) { config.Retention.Continuity = nil }},
		{"adaptation delete", func(config *Config) { config.Delete.RequestAdaptation = nil }},
		{"adaptation retention", func(config *Config) { config.Retention.RequestAdaptation = nil }},
		{"delete", func(config *Config) { config.Delete.Reports = nil }},
		{"recovery", func(config *Config) { config.Recovery.Claims = nil }},
		{"retention", func(config *Config) { config.Retention.RequestLogs = nil }},
		{"held objects", func(config *Config) { config.HeldObjects.Donation = nil }},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			config := fixture.config
			test.mutate(&config)
			if _, err := New(config); !errors.Is(err, ErrInvalid) {
				t.Fatalf("New error = %v, want ErrInvalid", err)
			}
		})
	}
}

func TestExportUsesOneFinalTransactionFrozenOrderAndEmptyArrays(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	finalizers := []*testFinalizer{{}, {}, {}}
	fixture.exports.fishingFinalizer = finalizers[0]
	fixture.exports.linkFinalizer = finalizers[1]
	fixture.exports.rpsFinalizer = finalizers[2]
	coordinator := mustNewLifecycleCoordinator(t, fixture.config)
	body, err := coordinator.Export(context.Background(), 7, 100)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}
	wantOrder := []string{"fishing", "linklink", "rps", "bidding", "likes", "steadycatch", "bluewhale", "gwent", "blackjack", "fat_fish", "randomness", "identity", "donations", "resources", "personal_automation", "issues", "ledger", "activities", "charity", "rankings", "penalties", "governance", "request_adaptation", "continuity"}
	if !reflect.DeepEqual(fixture.exports.calls, wantOrder) {
		t.Fatalf("export order = %v, want %v", fixture.exports.calls, wantOrder)
	}
	if fixture.auth.freshUserCalls != 1 || fixture.auth.sessionChecks != 1 {
		t.Fatalf("export used %d elevations and %d session rechecks, want one each", fixture.auth.freshUserCalls, fixture.auth.sessionChecks)
	}
	var document ExportDocument
	if err := json.Unmarshal(body, &document); err != nil {
		t.Fatalf("decode export: %v", err)
	}
	if document.SchemaVersion != SchemaVersion || document.GeneratedAt != 100 {
		t.Fatalf("export header = version %d at %d", document.SchemaVersion, document.GeneratedAt)
	}
	if document.Endpoints == nil || document.CatalogPairs == nil || document.Models == nil || document.PersonalAutomation == nil || document.Issues == nil ||
		document.CreditLedger == nil || document.WelfareClaims == nil || document.Thursday == nil || document.Donations == nil ||
		document.Fishing.Pending == nil || document.Fishing.Terminal == nil || document.Fishing.PondQueue == nil || document.Fishing.PondStats == nil || document.LinkLink.Summaries == nil || document.RPS.Summaries == nil ||
		document.Gwent.History == nil || document.Gwent.CurrentRounds == nil || document.GameOnboardingHolds == nil || document.Loans == nil || document.Penalties == nil || document.GameRankings.Totals == nil || document.GameRankings.Events == nil {
		t.Fatal("an empty export collection encoded as null")
	}
	for index, finalizer := range finalizers {
		if finalizer.commits != 1 || finalizer.aborts != 0 {
			t.Fatalf("export finalizer %d commits=%d aborts=%d", index, finalizer.commits, finalizer.aborts)
		}
	}
	if document.ImageTasks == nil || document.LimitedActivities.Exchanges == nil || document.Inactivity.Runs == nil || document.LakeNotes.Casts == nil || document.LakeNotes.Entries == nil || document.LakeNotes.Exchanges == nil {
		t.Fatal("governance export arrays encoded as null")
	}
	if document.RequestAdaptations == nil || document.Continuity == nil || document.FatFish.Summaries == nil || document.FatFish.Progress == nil {
		t.Fatal("interaction export arrays encoded as null")
	}
}

func TestExportRejectsCollectionAndEncodedBodyBeyondFrozenBounds(t *testing.T) {
	t.Run("collection limit plus one", func(t *testing.T) {
		fixture := newLifecycleTestFixture(t, 100)
		finalizer := &testFinalizer{}
		fixture.exports.fishingFinalizer = finalizer
		fixture.exports.endpoints = make([]EndpointExport, CollectionLimit+1)
		coordinator := mustNewLifecycleCoordinator(t, fixture.config)
		if _, err := coordinator.Export(context.Background(), 7, 100); !errors.Is(err, ErrTooLarge) {
			t.Fatalf("Export error = %v, want ErrTooLarge", err)
		}
		if finalizer.aborts != 1 || finalizer.commits != 0 {
			t.Fatalf("oversized export finalizer commits=%d aborts=%d", finalizer.commits, finalizer.aborts)
		}
	})

	t.Run("nested pending seat limit plus one", func(t *testing.T) {
		fixture := newLifecycleTestFixture(t, 100)
		fixture.exports.rps.Pending = &RPSPendingExport{Seats: make([]RPSPendingSeatExport, CollectionLimit+1)}
		coordinator := mustNewLifecycleCoordinator(t, fixture.config)
		if _, err := coordinator.Export(context.Background(), 7, 100); !errors.Is(err, ErrTooLarge) {
			t.Fatalf("Export error = %v, want ErrTooLarge", err)
		}
	})

	t.Run("exact body limit and plus one", func(t *testing.T) {
		fixture := newLifecycleTestFixture(t, 100)
		coordinator := mustNewLifecycleCoordinator(t, fixture.config)
		baseline, err := coordinator.Export(context.Background(), 7, 100)
		if err != nil {
			t.Fatalf("baseline Export: %v", err)
		}
		padding := MaxExportBytes - len(baseline)
		if padding <= 0 {
			t.Fatalf("baseline export unexpectedly uses %d bytes", len(baseline))
		}
		fixture.exports.user.Username = strings.Repeat("x", padding)
		exact, err := coordinator.Export(context.Background(), 7, 100)
		if err != nil {
			t.Fatalf("exact-limit Export: %v", err)
		}
		if len(exact) != MaxExportBytes {
			t.Fatalf("exact export length = %d, want %d", len(exact), MaxExportBytes)
		}
		fixture.exports.user.Username += "x"
		if _, err := coordinator.Export(context.Background(), 7, 100); !errors.Is(err, ErrTooLarge) {
			t.Fatalf("plus-one Export error = %v, want ErrTooLarge", err)
		}
	})
}

func TestExportAbortsEveryPreparedFinalizerWhenLaterDomainFails(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	finalizers := []*testFinalizer{{}, {}, {}}
	fixture.exports.fishingFinalizer = finalizers[0]
	fixture.exports.linkFinalizer = finalizers[1]
	fixture.exports.rpsFinalizer = finalizers[2]
	fixture.exports.errAt = "rps"
	coordinator := mustNewLifecycleCoordinator(t, fixture.config)
	if _, err := coordinator.Export(context.Background(), 7, 100); err == nil {
		t.Fatal("export unexpectedly succeeded")
	}
	for index, finalizer := range finalizers {
		if finalizer.commits != 0 || finalizer.aborts != 1 {
			t.Fatalf("failed export finalizer %d commits=%d aborts=%d", index, finalizer.commits, finalizer.aborts)
		}
	}
}

func TestPersonalExportCollectionsFailRatherThanTruncate(t *testing.T) {
	for _, tc := range []struct {
		name string
		seed func(*testExportAdapter, int)
	}{
		{"holds", func(a *testExportAdapter, n int) { a.activity.GameOnboardingHolds = make([]OnboardingHoldExport, n) }},
		{"request adaptations", func(a *testExportAdapter, n int) {
			a.interaction.RequestAdaptations = make([]RequestAdaptationExport, n)
		}},
		{"automation batches and results", func(a *testExportAdapter, n int) {
			a.personalAutomation = []PersonalAutomationBatchExport{{Results: make([]PersonalAutomationStepExport, n-1)}}
		}},
		{"continuity", func(a *testExportAdapter, n int) { a.interaction.Continuity = make([]ContinuityEligibilityExport, n) }},
		{"combined fish records", func(a *testExportAdapter, n int) {
			a.interaction.FatFish.Summaries = make([]FatFishSummaryExport, n/2)
			a.interaction.FatFish.Progress = make([]FatFishProgressExport, n-n/2)
		}},
		{"loans", func(a *testExportAdapter, n int) { a.activity.Loans = make([]LoanExport, n) }},
		{"ranking totals", func(a *testExportAdapter, n int) { a.rankings.Totals = make([]RankingTotalExport, n) }},
		{"ranking events", func(a *testExportAdapter, n int) { a.rankings.Events = make([]RankingEventExport, n) }},
		{"penalties", func(a *testExportAdapter, n int) { a.penalties = make([]PenaltyExport, n) }},
		{"lake casts", func(a *testExportAdapter, n int) { a.governance.LakeNotes.Casts = make([]LakeCastExport, n) }},
		{"lake entries", func(a *testExportAdapter, n int) { a.governance.LakeNotes.Entries = make([]LakeEntryExport, n) }},
		{"lake exchanges", func(a *testExportAdapter, n int) { a.governance.LakeNotes.Exchanges = make([]LakeExchangeExport, n) }},
		{"image tasks", func(a *testExportAdapter, n int) { a.governance.ImageTasks = make([]ImageTaskExport, n) }},
		{"activity exchanges", func(a *testExportAdapter, n int) {
			a.governance.LimitedActivities.Exchanges = make([]ActivityExchangeExport, n)
		}},
		{"inactivity runs", func(a *testExportAdapter, n int) { a.governance.Inactivity.Runs = make([]InactivityRunExport, n) }},
		{"combined penalty actions", func(a *testExportAdapter, n int) {
			a.penalties = []PenaltyExport{{Actions: make([]PenaltyActionExport, n/2)}, {Actions: make([]PenaltyActionExport, n-n/2)}}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newLifecycleTestFixture(t, 100)
			coordinator := mustNewLifecycleCoordinator(t, fixture.config)
			tc.seed(fixture.exports, CollectionLimit)
			if _, err := coordinator.Export(context.Background(), 7, 100); err != nil {
				t.Fatalf("exact limit: %v", err)
			}
			finalizer := &testFinalizer{}
			fixture.exports.linkFinalizer = finalizer
			tc.seed(fixture.exports, CollectionLimit+1)
			body, err := coordinator.Export(context.Background(), 7, 100)
			if !errors.Is(err, ErrTooLarge) || body != nil || finalizer.commits != 0 || finalizer.aborts != 1 {
				t.Fatalf("oversize result: bytes=%d error=%v commits=%d aborts=%d", len(body), err, finalizer.commits, finalizer.aborts)
			}
		})
	}
}

func seedLifecycleUser(t *testing.T, database *sql.DB, name string, admin bool, now int64) int64 {
	t.Helper()
	adminValue := 0
	if admin {
		adminValue = 1
	}
	zero := db.EncodeU128(db.U128{})
	result, err := database.Exec(`
INSERT INTO users(
 discord_id,username,is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,
 total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,
 total_unknown_usage_requests,revision,created_at,updated_at
) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, "lifecycle-"+name, name, adminValue, zero, zero, zero, zero, zero, zero, zero, zero, now, now)
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	id, err := result.LastInsertId()
	if err != nil {
		t.Fatalf("user id: %v", err)
	}
	return id
}

func configuredDeleteAdapters(calls *[]string, finalizers []*testFinalizer, failureAt string, updateName bool) DeleteAdapters {
	makeAdapter := func(index int, name string) DeleteAdapter {
		adapter := testDeleteAdapter{name: name, calls: calls, finalizer: finalizers[index]}
		if index == 0 && updateName {
			adapter.update = func(ctx context.Context, tx *sql.Tx, request DeleteRequest) error {
				_, err := tx.ExecContext(ctx, `UPDATE users SET username='prepared-delete' WHERE id=?`, request.UserID)
				return err
			}
		}
		if name == failureAt {
			adapter.err = errors.New("delete adapter failure")
			adapter.finalizer = nil
		}
		return adapter
	}
	return DeleteAdapters{
		PersonalAutomation: makeAdapter(19, "personal_automation"),
		Gwent:              makeAdapter(20, "gwent"),
		SteadyCatch:        makeAdapter(21, "steadycatch"), BlueWhale: makeAdapter(22, "bluewhale"),
		FatFish:              makeAdapter(18, "fat_fish"),
		RequestAdaptation:    makeAdapter(17, "request_adaptation"),
		Continuity:           makeAdapter(16, "continuity"),
		CharityRouting:       makeAdapter(15, "charity_routing"),
		Governance:           makeAdapter(14, "governance"),
		AuthSessionCallerKey: makeAdapter(0, "auth"), Resources: makeAdapter(1, "resources"), ClaimLog: makeAdapter(2, "claim_log"),
		IssuesAnnouncements: makeAdapter(3, "issues"), Donations: makeAdapter(4, "donations"), Activities: makeAdapter(5, "activities"),
		Reports: makeAdapter(6, "reports"), Fishing: makeAdapter(7, "fishing"), LinkLink: makeAdapter(8, "linklink"),
		RPS: makeAdapter(9, "rps"), Bidding: makeAdapter(10, "bidding"), Likes: makeAdapter(11, "likes"), Blackjack: makeAdapter(12, "blackjack"), DebugAccountStream: makeAdapter(13, "debug"),
	}
}

func TestDeleteAccountCommitsDatabaseBeforeRetirementAndFinalizers(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	userID := seedLifecycleUser(t, fixture.store.DB(), "delete-success", false, 100)
	calls := []string{}
	finalizers := make([]*testFinalizer, 23)
	for index := range finalizers {
		finalizers[index] = &testFinalizer{}
	}
	retirement := &testRetirement{}
	ledger := &testLedgerDelete{calls: &calls, deleteUser: true}
	config := fixture.config
	config.Delete = configuredDeleteAdapters(&calls, finalizers, "", false)
	config.Retirement = testRetirementBoundary{retirement: retirement}
	config.Ledger = ledger
	config.NewID = func(prefix string) (string, error) {
		if prefix != "op_" {
			t.Fatalf("operation prefix = %q", prefix)
		}
		return "op_AAAAAAAAAAAAAAAAAAAAAA", nil
	}
	coordinator := mustNewLifecycleCoordinator(t, config)
	if err := coordinator.DeleteAccount(context.Background(), userID, 100); err != nil {
		t.Fatalf("DeleteAccount: %v", err)
	}
	wantOrder := []string{"continuity", "auth", "personal_automation", "request_adaptation", "resources", "claim_log", "issues", "donations", "activities", "reports", "fishing", "linklink", "rps", "bidding", "likes", "steadycatch", "bluewhale", "gwent", "blackjack", "fat_fish", "debug", "governance", "charity_routing", "ledger"}
	if !reflect.DeepEqual(calls, wantOrder) {
		t.Fatalf("delete order = %v, want %v", calls, wantOrder)
	}
	if ledger.operationID != "op_AAAAAAAAAAAAAAAAAAAAAA" {
		t.Fatalf("ledger operation id = %q", ledger.operationID)
	}
	var count int
	if err := fixture.store.DB().QueryRow(`SELECT count(*) FROM users WHERE id=?`, userID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("deleted user count = %d, err=%v", count, err)
	}
	if retirement.commits != 1 || retirement.aborts != 0 {
		t.Fatalf("retirement commits=%d aborts=%d", retirement.commits, retirement.aborts)
	}
	for index, finalizer := range finalizers {
		if finalizer.commits != 1 || finalizer.aborts != 0 {
			t.Fatalf("finalizer %d commits=%d aborts=%d", index, finalizer.commits, finalizer.aborts)
		}
	}
}

func TestDeleteAccountFailureRollsBackAndAbortsPreparedState(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	userID := seedLifecycleUser(t, fixture.store.DB(), "delete-rollback", false, 100)
	calls := []string{}
	finalizers := make([]*testFinalizer, 23)
	for index := range finalizers {
		finalizers[index] = &testFinalizer{}
	}
	retirement := &testRetirement{}
	config := fixture.config
	config.Delete = configuredDeleteAdapters(&calls, finalizers, "reports", true)
	config.Retirement = testRetirementBoundary{retirement: retirement}
	config.Ledger = &testLedgerDelete{calls: &calls, deleteUser: true}
	coordinator := mustNewLifecycleCoordinator(t, config)
	if err := coordinator.DeleteAccount(context.Background(), userID, 100); err == nil {
		t.Fatal("DeleteAccount unexpectedly succeeded")
	}
	var username string
	if err := fixture.store.DB().QueryRow(`SELECT username FROM users WHERE id=?`, userID).Scan(&username); err != nil {
		t.Fatalf("read rolled-back user: %v", err)
	}
	if username != "delete-rollback" {
		t.Fatalf("rolled-back username = %q", username)
	}
	if retirement.commits != 0 || retirement.aborts != 1 {
		t.Fatalf("retirement commits=%d aborts=%d", retirement.commits, retirement.aborts)
	}
	for index, finalizer := range finalizers {
		if index < 6 || index == 16 || index == 17 || index == 19 {
			if finalizer.aborts != 1 || finalizer.commits != 0 {
				t.Fatalf("prepared finalizer %d commits=%d aborts=%d", index, finalizer.commits, finalizer.aborts)
			}
		} else if finalizer.aborts != 0 || finalizer.commits != 0 {
			t.Fatalf("unprepared finalizer %d changed", index)
		}
	}
	if strings.Contains(strings.Join(calls, ","), "ledger") {
		t.Fatalf("ledger ran after adapter failure: %v", calls)
	}
}

func TestExportKeepsStoredDonationScopeWhenEffectiveLevelChanges(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	policy := authz.DefaultStewardPermissions(5)
	policy.Revision = "1"
	policy.DonationScope = authz.DonationScopeEnhanced
	policy.Permissions["egress.read"] = true
	grants, _ := json.Marshal(policy.Permissions)
	limits, _ := json.Marshal(policy.Limits)
	previous, _ := json.Marshal(authz.DefaultStewardPermissions(5))
	next, _ := json.Marshal(policy)
	if _, err := f.store.DB().Exec(`INSERT INTO steward_permissions(user_id,revision,permissions,limits,donation_scope,created_at,updated_at) VALUES(7,1,?,?,'enhanced',100,100)`, string(grants), string(limits)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec(`INSERT INTO steward_permission_audits(user_id,actor_user_id,from_revision,to_revision,previous_policy,next_policy,created_at) VALUES(7,NULL,0,1,?,?,100)`, string(previous), string(next)); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct {
		level int
		scope authz.DonationScope
	}{{5, authz.DonationScopeEnhanced}, {6, authz.DonationScopeFull}, {1, authz.DonationScopeNone}} {
		if _, err := f.store.DB().Exec(`UPDATE users SET level=? WHERE id=7`, entry.level); err != nil {
			t.Fatal(err)
		}
		tx, err := f.store.DB().BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		got, err := exportStewardPermissions(t.Context(), tx, 7)
		tx.Rollback()
		if err != nil || got.Effective.DonationScope != entry.scope || got.Stored == nil || got.Stored.DonationScope != authz.DonationScopeEnhanced || len(got.History) != 1 || got.History[0].Previous.DonationScope != authz.DonationScopeStandard || got.History[0].Next.DonationScope != authz.DonationScopeEnhanced {
			t.Fatalf("scope export %+v %v", got, err)
		}
		if _, present := got.Effective.Permissions["egress.read"]; present || !got.Stored.Permissions["egress.read"] || !got.History[0].Next.Permissions["egress.read"] {
			t.Fatal("historical route grants must be preserved separately from effective grants")
		}
	}
}

type expireOnPreparation struct {
	auth     *testFinalAuth
	prepared bool
}

func (c *expireOnPreparation) PrepareCharity(_ context.Context, _ *sql.Tx, _ ExportRequest) (FinishCharityExport, error) {
	c.prepared = true
	c.auth.userErr = authz.ErrUnauthorized
	return func(context.Context, *sql.Tx) (CharityExport, error) {
		return CharityExport{}, errors.New("ran after loss of authorization")
	}, nil
}
func TestExportChecksAuthorizationBeforeReadingAndBeforeAnyWrites(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	owner := &expireOnPreparation{auth: fixture.auth}
	fixture.config.Export.Charity = owner
	coordinator := mustNewLifecycleCoordinator(t, fixture.config)
	fixture.auth.userErr = authz.ErrUnauthorized
	if _, err := coordinator.Export(t.Context(), 7, 100); !errors.Is(err, authz.ErrUnauthorized) || owner.prepared {
		t.Fatalf("unauthorized read: prepared=%t err=%v", owner.prepared, err)
	}
	if fixture.auth.freshUserCalls != 1 || fixture.auth.sessionChecks != 0 {
		t.Fatal("the first transaction must consume an elevation before reading any export data")
	}
	fixture.auth.userErr = nil
	body, err := coordinator.Export(t.Context(), 7, 100)
	if !errors.Is(err, authz.ErrUnauthorized) || !owner.prepared || len(fixture.exports.calls) > 0 || len(body) > 0 {
		t.Fatalf("revoked before final transaction: prepared=%t calls=%v err=%v", owner.prepared, fixture.exports.calls, err)
	}
}
