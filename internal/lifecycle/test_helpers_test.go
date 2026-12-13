package lifecycle

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

type testFinalAuth struct {
	userErr        error
	adminErr       error
	freshAdminErr  error
	mu             sync.Mutex
	freshUserCalls int
	sessionChecks  int
	adminCalls     int
	freshCalls     int
}

func (auth *testFinalAuth) AuthorizeFreshUser(_ context.Context, _ *sql.Tx, _ int64) error {
	auth.mu.Lock()
	defer auth.mu.Unlock()
	auth.freshUserCalls++
	return auth.userErr
}

func (auth *testFinalAuth) RecheckUserSession(_ context.Context, _ *sql.Tx, _ int64) error {
	auth.mu.Lock()
	defer auth.mu.Unlock()
	auth.sessionChecks++
	return auth.userErr
}

func (auth *testFinalAuth) AuthorizeAdmin(_ context.Context, _ *sql.Tx, _ int64) error {
	auth.mu.Lock()
	defer auth.mu.Unlock()
	auth.adminCalls++
	return auth.adminErr
}

func (auth *testFinalAuth) AuthorizeFreshAdmin(_ context.Context, _ *sql.Tx, _ int64) error {
	auth.mu.Lock()
	defer auth.mu.Unlock()
	auth.freshCalls++
	return auth.freshAdminErr
}

type testCursorKeys struct{ err error }

func (keys testCursorKeys) DeriveGenerationTwoSubkey([]byte) ([]byte, error) {
	if keys.err != nil {
		return nil, keys.err
	}
	return []byte("0123456789abcdef0123456789abcdef"), nil
}

type testExportAdapter struct {
	mu                 sync.Mutex
	calls              []string
	tx                 *sql.Tx
	user               UserExport
	usage              UsageExport
	log                LogSummaryExport
	endpoints          []EndpointExport
	pairs              []CatalogPairExport
	models             []ModelExport
	callerKey          *CallerKeyExport
	personalAutomation []PersonalAutomationBatchExport
	issues             []IssueExport
	ledger             []LedgerEntryExport
	welfare            []WelfareExport
	thursday           []ThursdayExport
	activity           ActivityExport
	rankings           RankingExport
	penalties          []PenaltyExport
	governance         GovernanceExport
	interaction        InteractionExport
	fatFishFinalizer   ExportFinalizer
	donations          []DonationExport
	charity            CharityExport
	fishing            FishingExport
	linklink           LinkLinkExport
	rps                RPSExport
	errAt              string
	fishingFinalizer   ExportFinalizer
	linkFinalizer      ExportFinalizer
	rpsFinalizer       ExportFinalizer
}

func (adapter *testExportAdapter) record(name string, tx *sql.Tx) error {
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	if name == "fishing" {
		adapter.tx = tx
	} else if adapter.tx == nil {
		adapter.tx = tx
	} else if adapter.tx != tx {
		return ErrInvariant
	}
	adapter.calls = append(adapter.calls, name)
	if adapter.errAt == name {
		return errors.New("export failure")
	}
	return nil
}

func (adapter *testExportAdapter) ExportIdentity(_ context.Context, tx *sql.Tx, _ ExportRequest) (UserExport, UsageExport, LogSummaryExport, error) {
	err := adapter.record("identity", tx)
	return adapter.user, adapter.usage, adapter.log, err
}

func (adapter *testExportAdapter) ExportResources(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]EndpointExport, []CatalogPairExport, []ModelExport, *CallerKeyExport, error) {
	err := adapter.record("resources", tx)
	return adapter.endpoints, adapter.pairs, adapter.models, adapter.callerKey, err
}

func (adapter *testExportAdapter) ExportPersonalAutomation(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]PersonalAutomationBatchExport, error) {
	return adapter.personalAutomation, adapter.record("personal_automation", tx)
}

func (adapter *testExportAdapter) ExportIssues(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]IssueExport, error) {
	return adapter.issues, adapter.record("issues", tx)
}

func (adapter *testExportAdapter) ExportLedger(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]LedgerEntryExport, error) {
	return adapter.ledger, adapter.record("ledger", tx)
}

func (adapter *testExportAdapter) ExportGovernance(_ context.Context, tx *sql.Tx, _ ExportRequest) (GovernanceExport, error) {
	return adapter.governance, adapter.record("governance", tx)
}

func (adapter *testExportAdapter) ExportRequestAdaptations(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]RequestAdaptationExport, error) {
	return adapter.interaction.RequestAdaptations, adapter.record("request_adaptation", tx)
}

func (adapter *testExportAdapter) ExportContinuity(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]ContinuityEligibilityExport, error) {
	return adapter.interaction.Continuity, adapter.record("continuity", tx)
}

func (adapter *testExportAdapter) ExportFatFish(_ context.Context, tx *sql.Tx, _ ExportRequest) (FatFishExport, ExportFinalizer, error) {
	return adapter.interaction.FatFish, adapter.fatFishFinalizer, adapter.record("fat_fish", tx)
}

func (adapter *testExportAdapter) ExportActivities(_ context.Context, tx *sql.Tx, _ ExportRequest) (ActivityExport, error) {
	err := adapter.record("activities", tx)
	value := adapter.activity
	value.WelfareClaims, value.Thursday = adapter.welfare, adapter.thursday
	return value, err
}

func (adapter *testExportAdapter) ExportRankings(_ context.Context, tx *sql.Tx, _ ExportRequest) (RankingExport, error) {
	return adapter.rankings, adapter.record("rankings", tx)
}

func (adapter *testExportAdapter) ExportPenalties(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]PenaltyExport, error) {
	return adapter.penalties, adapter.record("penalties", tx)
}

func (adapter *testExportAdapter) ExportDonations(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]DonationExport, error) {
	return adapter.donations, adapter.record("donations", tx)
}

func (adapter *testExportAdapter) PrepareCharity(_ context.Context, _ *sql.Tx, _ ExportRequest) (FinishCharityExport, error) {
	return func(_ context.Context, tx *sql.Tx) (CharityExport, error) {
		return adapter.charity, adapter.record("charity", tx)
	}, nil
}

func (adapter *testExportAdapter) ExportFishing(_ context.Context, tx *sql.Tx, _ ExportRequest) (FishingExport, ExportFinalizer, error) {
	return adapter.fishing, adapter.fishingFinalizer, adapter.record("fishing", tx)
}

func (adapter *testExportAdapter) ExportLinkLink(_ context.Context, tx *sql.Tx, _ ExportRequest) (LinkLinkExport, ExportFinalizer, error) {
	return adapter.linklink, adapter.linkFinalizer, adapter.record("linklink", tx)
}

func (adapter *testExportAdapter) ExportRPS(_ context.Context, tx *sql.Tx, _ ExportRequest) (RPSExport, ExportFinalizer, error) {
	return adapter.rps, adapter.rpsFinalizer, adapter.record("rps", tx)
}

type testFinalizer struct {
	mu      sync.Mutex
	commits int
	aborts  int
}

type testDuelExport struct {
	owner *testExportAdapter
	name  string
	value DuelExport
	end   ExportFinalizer
}

func (a testDuelExport) ExportDuel(_ context.Context, tx *sql.Tx, _ ExportRequest) (DuelExport, ExportFinalizer, error) {
	return a.value, a.end, a.owner.record(a.name, tx)
}
func (a testDuelExport) ExportCatch(_ context.Context, tx *sql.Tx, _ ExportRequest) (CatchExport, ExportFinalizer, error) {
	return CatchExport{}, a.end, a.owner.record(a.name, tx)
}
func (a testDuelExport) ExportBlueWhale(_ context.Context, tx *sql.Tx, _ ExportRequest) (BlueWhaleExport, ExportFinalizer, error) {
	return BlueWhaleExport{}, a.end, a.owner.record(a.name, tx)
}
func (a testDuelExport) ExportBlackjack(_ context.Context, tx *sql.Tx, _ ExportRequest) (BlackjackExport, ExportFinalizer, error) {
	return BlackjackExport{}, a.end, a.owner.record(a.name, tx)
}

func (a testDuelExport) ExportRandomness(_ context.Context, tx *sql.Tx, _ ExportRequest) ([]RandomnessProofExport, error) {
	return nil, a.owner.record(a.name, tx)
}

func (finalizer *testFinalizer) Commit() bool {
	finalizer.mu.Lock()
	defer finalizer.mu.Unlock()
	finalizer.commits++
	return finalizer.commits == 1 && finalizer.aborts == 0
}

func (finalizer *testFinalizer) Abort() bool {
	finalizer.mu.Lock()
	defer finalizer.mu.Unlock()
	finalizer.aborts++
	return finalizer.aborts == 1 && finalizer.commits == 0
}

type testDeleteAdapter struct {
	name      string
	calls     *[]string
	finalizer DeleteFinalizer
	err       error
	update    func(context.Context, *sql.Tx, DeleteRequest) error
}

func (adapter testDeleteAdapter) PrepareDelete(ctx context.Context, tx *sql.Tx, request DeleteRequest) (DeleteFinalizer, error) {
	if adapter.calls != nil {
		*adapter.calls = append(*adapter.calls, adapter.name)
	}
	if adapter.update != nil {
		if err := adapter.update(ctx, tx, request); err != nil {
			return nil, err
		}
	}
	return adapter.finalizer, adapter.err
}

type testLedgerDelete struct {
	calls       *[]string
	operationID string
	err         error
	deleteUser  bool
}

func (ledger *testLedgerDelete) ZeroAndDeleteAccount(ctx context.Context, tx *sql.Tx, request DeleteRequest, operationID string) error {
	if ledger.calls != nil {
		*ledger.calls = append(*ledger.calls, "ledger")
	}
	ledger.operationID = operationID
	if ledger.err != nil {
		return ledger.err
	}
	if ledger.deleteUser {
		_, err := tx.ExecContext(ctx, `DELETE FROM users WHERE id=?`, request.UserID)
		return err
	}
	return nil
}

type testRetirement struct {
	mu      sync.Mutex
	commits int
	aborts  int
}

func (retirement *testRetirement) Commit() bool {
	retirement.mu.Lock()
	defer retirement.mu.Unlock()
	retirement.commits++
	return retirement.commits == 1 && retirement.aborts == 0
}

func (retirement *testRetirement) Abort() bool {
	retirement.mu.Lock()
	defer retirement.mu.Unlock()
	retirement.aborts++
	return retirement.aborts == 1 && retirement.commits == 0
}

type testRetirementBoundary struct {
	retirement Retirement
	err        error
}

func (boundary testRetirementBoundary) BeginUserRetirement(context.Context, int64) (Retirement, error) {
	if boundary.err != nil {
		return nil, boundary.err
	}
	return boundary.retirement, nil
}

type testRecoveryAdapter struct {
	name string
	run  func(context.Context, int64, int, time.Time) (WorkResult, error)
}

func (adapter testRecoveryAdapter) RecoverBeforeListener(ctx context.Context, now int64, limit int, deadline time.Time) (WorkResult, error) {
	if adapter.run != nil {
		return adapter.run(ctx, now, limit, deadline)
	}
	return WorkResult{}, nil
}

type testRetentionAdapter struct {
	name string
	run  func(context.Context, int64, int, time.Time) (WorkResult, error)
}

func (adapter testRetentionAdapter) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (WorkResult, error) {
	if adapter.run != nil {
		return adapter.run(ctx, now, limit, deadline)
	}
	return WorkResult{}, nil
}

type testHeldObjectAdapter struct {
	inspect func(context.Context, *sql.Tx, string, int64) (HeldObjectState, error)
	consume func(context.Context, *sql.Tx, string) error
	read    func(context.Context, *sql.Tx, string, int64) (bool, error)
}

func (adapter testHeldObjectAdapter) InspectForCreate(ctx context.Context, tx *sql.Tx, ref string, now int64) (HeldObjectState, error) {
	if adapter.inspect != nil {
		return adapter.inspect(ctx, tx, ref, now)
	}
	return HeldObjectState{Exists: true, OrdinaryDeadline: maximumUnixSecond}, nil
}

func (adapter testHeldObjectAdapter) ConsumeMarker(ctx context.Context, tx *sql.Tx, ref string) error {
	if adapter.consume != nil {
		return adapter.consume(ctx, tx, ref)
	}
	return nil
}

func (adapter testHeldObjectAdapter) ReadHeld(ctx context.Context, tx *sql.Tx, ref string, now int64) (bool, error) {
	if adapter.read != nil {
		return adapter.read(ctx, tx, ref, now)
	}
	return true, nil
}

type lifecycleTestFixture struct {
	store   *db.Store
	auth    *testFinalAuth
	exports *testExportAdapter
	config  Config
}

func newLifecycleTestFixture(t *testing.T, now int64) *lifecycleTestFixture {
	t.Helper()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatalf("secret.New: %v", err)
	}
	t.Cleanup(func() { _ = vault.Close() })
	path := filepath.Join(t.TempDir(), "lifecycle.sqlite")

	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	fixtureUser := seedLifecycleUser(t, store.DB(), "export-fixture", false, now)
	if _, err := store.DB().Exec(`UPDATE users SET id=7 WHERE id=?`, fixtureUser); err != nil {
		t.Fatal(err)
	}
	auth := &testFinalAuth{}
	exports := &testExportAdapter{governance: GovernanceExport{LakeNotes: testLakeNotesExport()}}
	deleteCalls := []string{}
	noopDelete := func(name string) DeleteAdapter { return testDeleteAdapter{name: name, calls: &deleteCalls} }
	noopRecovery := func(name string) RecoveryAdapter { return testRecoveryAdapter{name: name} }
	noopRetention := func(name string) RetentionAdapter { return testRetentionAdapter{name: name} }
	held := testHeldObjectAdapter{}
	retirement := &testRetirement{}
	config := Config{
		Store: store, UserAuth: auth, AdminAuth: auth, CursorKeys: testCursorKeys{},
		Retirement: testRetirementBoundary{retirement: retirement}, Ledger: &testLedgerDelete{},
		Export: ExportAdapters{
			PersonalAutomation: exports,
			RequestAdaptation:  exports, Continuity: exports, FatFish: exports,
			Identity: exports, Resources: exports, Issues: exports, Ledger: exports, Activities: exports,
			Donations: exports, Charity: exports, Fishing: exports, LinkLink: exports, RPS: exports,
			Bidding: testDuelExport{owner: exports, name: "bidding"}, Likes: testDuelExport{owner: exports, name: "likes"}, SteadyCatch: testDuelExport{owner: exports, name: "steadycatch"}, BlueWhale: testDuelExport{owner: exports, name: "bluewhale"}, Gwent: testDuelExport{owner: exports, name: "gwent"},
			Blackjack:  testDuelExport{owner: exports, name: "blackjack"},
			Randomness: testDuelExport{owner: exports, name: "randomness"},
			Rankings:   exports, Penalties: exports, Governance: exports,
		},
		Delete: DeleteAdapters{
			PersonalAutomation:   noopDelete("personal_automation"),
			FatFish:              noopDelete("fat_fish"),
			RequestAdaptation:    noopDelete("request_adaptation"),
			Continuity:           noopDelete("continuity"),
			CharityRouting:       noopDelete("charity_routing"),
			Governance:           noopDelete("governance"),
			AuthSessionCallerKey: noopDelete("auth"), Resources: noopDelete("resources"), ClaimLog: noopDelete("claim_log"),
			IssuesAnnouncements: noopDelete("issues"), Donations: noopDelete("donations"), Activities: noopDelete("activities"),
			Reports: noopDelete("reports"), Fishing: noopDelete("fishing"), LinkLink: noopDelete("linklink"),
			RPS: noopDelete("rps"), DebugAccountStream: noopDelete("debug"),
			Bidding: noopDelete("bidding"), Likes: noopDelete("likes"), SteadyCatch: noopDelete("steadycatch"), BlueWhale: noopDelete("bluewhale"), Gwent: noopDelete("gwent"), Blackjack: noopDelete("blackjack"),
		},
		Recovery: RecoveryAdapters{
			PersonalAutomation: noopRecovery("personal_automation"),
			FatFish:            noopRecovery("fat_fish"),
			CharityRouting:     noopRecovery("charity_routing"),
			Governance:         noopRecovery("governance"),
			Idempotency:        noopRecovery("idempotency"), Discovery: noopRecovery("discovery"), Claims: noopRecovery("claims"),
			Thursday: noopRecovery("thursday"), Reports: noopRecovery("reports"), Fishing: noopRecovery("fishing"),
			LinkLink: noopRecovery("linklink"), RPS: noopRecovery("rps"), Donations: noopRecovery("donations"), Secrets: noopRecovery("secrets"),
			Bidding: noopRecovery("bidding"), Likes: noopRecovery("likes"), SteadyCatch: noopRecovery("steadycatch"), BlueWhale: noopRecovery("bluewhale"), Gwent: noopRecovery("gwent"), Blackjack: noopRecovery("blackjack"),
		},
		Retention: RetentionAdapters{
			Ledger:             noopRetention("ledger"),
			PersonalAutomation: noopRetention("personal_automation"),
			FatFish:            noopRetention("fat_fish"),
			RequestAdaptation:  noopRetention("request_adaptation"),
			Continuity:         noopRetention("continuity"),
			CharityRouting:     noopRetention("charity_routing"),
			Inactivity:         noopRetention("inactivity"),
			ImageActivity:      noopRetention("image_activity"),
			LakeNotes:          noopRetention("lake_notes"),
			Gacha:              noopRetention("gacha"),
			Sessions:           noopRetention("sessions"), RequestLogs: noopRetention("request_logs"), Audits: noopRetention("audits"),
			Observability: noopRetention("observability"), RiskAudit: noopRetention("risk_audit"),
			Issues: noopRetention("issues"), Fishing: noopRetention("fishing"), LinkLink: noopRetention("linklink"),
			RPS: noopRetention("rps"), Reports: noopRetention("reports"), Donations: noopRetention("donations"),
			Bidding: noopRetention("bidding"), Likes: noopRetention("likes"), SteadyCatch: noopRetention("steadycatch"), BlueWhale: noopRetention("bluewhale"), Gwent: noopRetention("gwent"), Blackjack: noopRetention("blackjack"),
			Charity: noopRetention("charity"), Idempotency: noopRetention("idempotency"), Secrets: noopRetention("secrets"),
		},
		HeldObjects: HeldObjectAdapters{
			MaintenanceEvent: held, ReportCase: held, AnnouncementAudit: held, Donation: held, RequestLog: held,
		},
		Now: func() time.Time { return time.Unix(now, 0) }, NewID: db.GenerateOpaqueID,
	}
	return &lifecycleTestFixture{store: store, auth: auth, exports: exports, config: config}
}

func mustNewLifecycleCoordinator(t *testing.T, config Config) *Coordinator {
	t.Helper()
	coordinator, err := New(config)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return coordinator
}

func testLakeNotesExport() LakeNotesExport {
	return LakeNotesExport{RulesID: rules.RulesID, ProfileRevision: "0", Profile: rules.InitialProfile()}
}
