package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

const maximumUnixSecond = int64(253402300799)

type OpaqueIDSource func(string) (string, error)

// ExportAdapters is the closed Generation 2 export registry. The coordinator
// converges game state before reading financial projections in one transaction.
type ExportAdapters struct {
	PersonalAutomation PersonalAutomationExporter
	RequestAdaptation  RequestAdaptationExporter
	Continuity         ContinuityExporter
	FatFish            FatFishExporter
	Identity           IdentityExporter
	Resources          ResourceExporter
	Issues             IssueExporter
	Ledger             LedgerExporter
	Activities         ActivityExporter
	Donations          DonationExporter
	Charity            CharityExporter
	Fishing            FishingExporter
	LinkLink           LinkLinkExporter
	RPS                RPSExporter
	Bidding            DuelExporter
	Likes              DuelExporter
	SteadyCatch        CatchExporter
	BlueWhale          BlueWhaleExporter
	Gwent              DuelExporter
	Blackjack          BlackjackExporter
	Randomness         RandomnessExporter
	Rankings           RankingExporter
	Penalties          PenaltyExporter
	Governance         GovernanceExporter
}

// DeleteAdapters is the closed account-deletion registry. Each adapter owns
// its domain SQL; the coordinator only fixes the cross-domain order.
type DeleteAdapters struct {
	PersonalAutomation   DeleteAdapter
	Continuity           DeleteAdapter
	AuthSessionCallerKey DeleteAdapter
	RequestAdaptation    DeleteAdapter
	Resources            DeleteAdapter
	ClaimLog             DeleteAdapter
	IssuesAnnouncements  DeleteAdapter
	Donations            DeleteAdapter
	Activities           DeleteAdapter
	Reports              DeleteAdapter
	Fishing              DeleteAdapter
	LinkLink             DeleteAdapter
	RPS                  DeleteAdapter
	Bidding              DeleteAdapter
	Likes                DeleteAdapter
	SteadyCatch          DeleteAdapter
	BlueWhale            DeleteAdapter
	Gwent                DeleteAdapter
	Blackjack            DeleteAdapter
	FatFish              DeleteAdapter
	DebugAccountStream   DeleteAdapter
	Governance           DeleteAdapter
	CharityRouting       DeleteAdapter
}

func (adapters DeleteAdapters) ordered() []DeleteAdapter {
	return []DeleteAdapter{
		adapters.Continuity,
		adapters.AuthSessionCallerKey,
		adapters.PersonalAutomation,
		adapters.RequestAdaptation,
		adapters.Resources,
		adapters.ClaimLog,
		adapters.IssuesAnnouncements,
		adapters.Donations,
		adapters.Activities,
		adapters.Reports,
		adapters.Fishing,
		adapters.LinkLink,
		adapters.RPS,
		adapters.Bidding,
		adapters.Likes,
		adapters.SteadyCatch, adapters.BlueWhale,
		adapters.Gwent,
		adapters.Blackjack,
		adapters.FatFish,
		adapters.DebugAccountStream,
		adapters.Governance,
		adapters.CharityRouting,
	}
}

// RecoveryAdapters is intentionally compile-time ordered rather than a
// runtime registry. Legal-hold expiry is owned by the coordinator and runs
// before this list.
type RecoveryAdapters struct {
	PersonalAutomation RecoveryAdapter
	Idempotency        RecoveryAdapter
	Discovery          RecoveryAdapter
	Claims             RecoveryAdapter
	Thursday           RecoveryAdapter
	Reports            RecoveryAdapter
	Fishing            RecoveryAdapter
	LinkLink           RecoveryAdapter
	RPS                RecoveryAdapter
	Bidding            RecoveryAdapter
	Likes              RecoveryAdapter
	SteadyCatch        RecoveryAdapter
	BlueWhale          RecoveryAdapter
	Gwent              RecoveryAdapter
	Blackjack          RecoveryAdapter
	FatFish            RecoveryAdapter
	Donations          RecoveryAdapter
	Secrets            RecoveryAdapter
	Governance         RecoveryAdapter
	CharityRouting     RecoveryAdapter
}

type namedRecoveryAdapter struct {
	domain  string
	adapter RecoveryAdapter
}

func (adapters RecoveryAdapters) ordered() []namedRecoveryAdapter {
	return []namedRecoveryAdapter{
		{"personal_automation", adapters.PersonalAutomation},
		{"idempotency", adapters.Idempotency},
		{"discovery", adapters.Discovery},
		{"claims", adapters.Claims},
		{"thursday", adapters.Thursday},
		{"reports", adapters.Reports},
		{"fishing", adapters.Fishing},
		{"linklink", adapters.LinkLink},
		{"rps", adapters.RPS},
		{"bidding", adapters.Bidding},
		{"likes", adapters.Likes},
		{"steadycatch", adapters.SteadyCatch}, {"bluewhale", adapters.BlueWhale},
		{"gwent", adapters.Gwent},
		{"blackjack", adapters.Blackjack},
		{"donations", adapters.Donations},
		{"fat_fish", adapters.FatFish},
		{"secrets", adapters.Secrets},
		{"governance", adapters.Governance},
		{"charity_routing", adapters.CharityRouting},
	}
}

// RetentionAdapters fixes the six-hour cleanup order. Separate game fields
// keep each reducer and retention cursor under its domain owner.
type RetentionAdapters struct {
	Ledger             RetentionAdapter
	PersonalAutomation RetentionAdapter
	RequestAdaptation  RetentionAdapter
	Continuity         RetentionAdapter
	Sessions           RetentionAdapter
	RequestLogs        RetentionAdapter
	Audits             RetentionAdapter
	Observability      RetentionAdapter
	RiskAudit          RetentionAdapter
	Issues             RetentionAdapter
	Fishing            RetentionAdapter
	LinkLink           RetentionAdapter
	RPS                RetentionAdapter
	Bidding            RetentionAdapter
	Likes              RetentionAdapter
	SteadyCatch        RetentionAdapter
	BlueWhale          RetentionAdapter
	Gwent              RetentionAdapter
	Blackjack          RetentionAdapter
	FatFish            RetentionAdapter
	Reports            RetentionAdapter
	Donations          RetentionAdapter
	Charity            RetentionAdapter
	Idempotency        RetentionAdapter
	Secrets            RetentionAdapter
	Inactivity         RetentionAdapter
	ImageActivity      RetentionAdapter
	LakeNotes          RetentionAdapter
	Gacha              RetentionAdapter
	CharityRouting     RetentionAdapter
}

type namedRetentionAdapter struct {
	domain  string
	adapter RetentionAdapter
}

func (adapters RetentionAdapters) ordered() []namedRetentionAdapter {
	return []namedRetentionAdapter{
		{"personal_automation", adapters.PersonalAutomation},
		{"continuity", adapters.Continuity},
		{"sessions", adapters.Sessions},
		{"request_logs", adapters.RequestLogs},
		{"audits", adapters.Audits},
		{"observability", adapters.Observability},
		{"risk_audit", adapters.RiskAudit},
		{"issues", adapters.Issues},
		{"fishing", adapters.Fishing},
		{"linklink", adapters.LinkLink},
		{"rps", adapters.RPS},
		{"bidding", adapters.Bidding},
		{"likes", adapters.Likes},
		{"steadycatch", adapters.SteadyCatch}, {"bluewhale", adapters.BlueWhale},
		{"gwent", adapters.Gwent},
		{"blackjack", adapters.Blackjack},
		{"reports", adapters.Reports},
		{"fat_fish", adapters.FatFish},
		{"donations", adapters.Donations},
		{"charity", adapters.Charity},
		{"idempotency", adapters.Idempotency},
		{"secrets", adapters.Secrets},
		{"inactivity", adapters.Inactivity},
		{"image_activity", adapters.ImageActivity},
		{"lake_notes", adapters.LakeNotes},
		{"gacha", adapters.Gacha},
		{"charity_routing", adapters.CharityRouting},
		{"request_adaptation", adapters.RequestAdaptation},
		{"ledger", adapters.Ledger},
	}
}

type HeldObjectAdapters struct {
	MaintenanceEvent  HeldObjectAdapter
	ReportCase        HeldObjectAdapter
	AnnouncementAudit HeldObjectAdapter
	Donation          HeldObjectAdapter
	RequestLog        HeldObjectAdapter
}

func (adapters HeldObjectAdapters) forKind(kind HeldObjectKind) HeldObjectAdapter {
	switch kind {
	case HeldMaintenanceEvent:
		return adapters.MaintenanceEvent
	case HeldReportCase:
		return adapters.ReportCase
	case HeldAnnouncementAudit:
		return adapters.AnnouncementAudit
	case HeldDonation:
		return adapters.Donation
	case HeldRequestLog:
		return adapters.RequestLog
	default:
		return nil
	}
}

type Config struct {
	Store       *db.Store
	UserAuth    UserFinalAuthorizer
	AdminAuth   AdminFinalAuthorizer
	SystemAuth  SystemDeleteAuthorizer
	CursorKeys  CursorKeyDeriver
	Retirement  RetirementBoundary
	Ledger      LedgerDeleteAdapter
	Export      ExportAdapters
	Delete      DeleteAdapters
	Recovery    RecoveryAdapters
	Retention   RetentionAdapters
	HeldObjects HeldObjectAdapters
	Now         func() time.Time
	NewID       OpaqueIDSource
}

type Coordinator struct {
	database    *sql.DB
	readDB      *sql.DB
	userAuth    UserFinalAuthorizer
	adminAuth   AdminFinalAuthorizer
	systemAuth  SystemDeleteAuthorizer
	retirement  RetirementBoundary
	ledger      LedgerDeleteAdapter
	export      ExportAdapters
	delete      DeleteAdapters
	recovery    RecoveryAdapters
	retention   RetentionAdapters
	heldObjects HeldObjectAdapters
	cursorKeys  CursorKeyDeriver
	now         func() time.Time
	newID       OpaqueIDSource
	closed      atomic.Bool

	runGate sync.Mutex
	runMu   sync.Mutex

	runGeneration           uint64
	lastRecoveryGeneration  uint64
	lastRecoveryResult      error
	lastRetentionGeneration uint64
	lastRetentionResult     error
	lastRunResult           error
}

func New(config Config) (*Coordinator, error) {
	if config.Store == nil || config.Store.DB() == nil || config.UserAuth == nil || config.AdminAuth == nil || config.CursorKeys == nil ||
		config.Retirement == nil || config.Ledger == nil || !completeExportAdapters(config.Export) ||
		!completeDeleteAdapters(config.Delete) || !completeRecoveryAdapters(config.Recovery) ||
		!completeRetentionAdapters(config.Retention) || !completeHeldObjectAdapters(config.HeldObjects) {
		return nil, ErrInvalid
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	if config.NewID == nil {
		config.NewID = db.GenerateOpaqueID
	}
	return &Coordinator{
		database: config.Store.DB(), readDB: config.Store.ReadDB(), userAuth: config.UserAuth, adminAuth: config.AdminAuth, systemAuth: config.SystemAuth,
		retirement: config.Retirement, ledger: config.Ledger, export: config.Export,
		delete: config.Delete, recovery: config.Recovery, retention: config.Retention,
		heldObjects: config.HeldObjects, cursorKeys: config.CursorKeys, now: config.Now, newID: config.NewID,
	}, nil
}

func completeExportAdapters(a ExportAdapters) bool {
	return a.PersonalAutomation != nil && a.Identity != nil && a.Resources != nil && a.Issues != nil && a.Ledger != nil &&
		a.Activities != nil && a.Donations != nil && a.Charity != nil && a.Fishing != nil &&
		a.LinkLink != nil && a.RPS != nil && a.Bidding != nil && a.Likes != nil && a.SteadyCatch != nil && a.BlueWhale != nil && a.Gwent != nil && a.Blackjack != nil && a.Randomness != nil &&
		a.Rankings != nil && a.Penalties != nil && a.Governance != nil &&
		a.RequestAdaptation != nil && a.Continuity != nil && a.FatFish != nil
}

func completeDeleteAdapters(a DeleteAdapters) bool {
	for _, adapter := range a.ordered() {
		if adapter == nil {
			return false
		}
	}
	return true
}

func completeRecoveryAdapters(a RecoveryAdapters) bool {
	for _, adapter := range a.ordered() {
		if adapter.adapter == nil {
			return false
		}
	}
	return true
}

func completeRetentionAdapters(a RetentionAdapters) bool {
	for _, adapter := range a.ordered() {
		if adapter.adapter == nil {
			return false
		}
	}
	return true
}

func completeHeldObjectAdapters(a HeldObjectAdapters) bool {
	return a.MaintenanceEvent != nil && a.ReportCase != nil && a.AnnouncementAudit != nil &&
		a.Donation != nil && a.RequestLog != nil
}

func validDecision(userID, decisionNow int64) bool {
	return userID > 0 && decisionNow >= 0 && decisionNow <= maximumUnixSecond
}

// Release the read transaction before asking for the single writer. The
// actual export checks the session again, including any intervening revocation.
func (coordinator *Coordinator) prepareCharity(ctx context.Context, request ExportRequest) (FinishCharityExport, error) {
	tx, err := coordinator.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, fmt.Errorf("lifecycle: begin preparing export: %w", err)
	}
	defer tx.Rollback()
	if err := coordinator.userAuth.AuthorizeFreshUser(ctx, tx, request.UserID); err != nil {
		return nil, err
	}
	return coordinator.export.Charity.PrepareCharity(ctx, tx, request)
}

// Export builds and commits one authoritative snapshot. The encoded
// bytes are finalized before commit so an oversized document never commits a
// lazy-expiry write performed by a domain exporter.
func (coordinator *Coordinator) Export(ctx context.Context, userID, decisionNow int64) ([]byte, error) {
	if coordinator == nil || ctx == nil || !validDecision(userID, decisionNow) {
		return nil, ErrInvalid
	}
	if coordinator.closed.Load() {
		return nil, ErrClosed
	}
	request := ExportRequest{UserID: userID, DecisionNow: decisionNow, Limit: CollectionLimit}
	finishCharity, err := coordinator.prepareCharity(ctx, request)
	if err != nil {
		return nil, err
	}
	tx, err := coordinator.database.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("lifecycle: begin export: %w", err)
	}
	defer tx.Rollback()
	var finalizers []ExportFinalizer
	finalizersFinished := false
	defer func() {
		if finalizersFinished {
			return
		}
		for index := len(finalizers) - 1; index >= 0; index-- {
			_ = finalizers[index].Abort()
		}
	}()
	if err := coordinator.userAuth.RecheckUserSession(ctx, tx, userID); err != nil {
		return nil, err
	}

	document := ExportDocument{SchemaVersion: SchemaVersion, GeneratedAt: decisionNow}
	if document.BrowserAssociations, err = exportBrowserAssociations(ctx, tx, userID, decisionNow); err != nil {
		return nil, err
	}
	if document.StewardPermissions, err = exportStewardPermissions(ctx, tx, userID); err != nil {
		return nil, err
	}
	// Lazy game completion can post rewards and ranking contributions. Read
	// balances, ledgers and holds only after all such writes have converged.
	var finalizer ExportFinalizer
	if document.Fishing, finalizer, err = coordinator.export.Fishing.ExportFishing(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.LinkLink, finalizer, err = coordinator.export.LinkLink.ExportLinkLink(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.RPS, finalizer, err = coordinator.export.RPS.ExportRPS(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.Bidding, finalizer, err = coordinator.export.Bidding.ExportDuel(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.Likes, finalizer, err = coordinator.export.Likes.ExportDuel(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.SteadyCatch, finalizer, err = coordinator.export.SteadyCatch.ExportCatch(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.BlueWhale, finalizer, err = coordinator.export.BlueWhale.ExportBlueWhale(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.Gwent, finalizer, err = coordinator.export.Gwent.ExportDuel(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.Blackjack, finalizer, err = coordinator.export.Blackjack.ExportBlackjack(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.FatFish, finalizer, err = coordinator.export.FatFish.ExportFatFish(ctx, tx, request); finalizer != nil {
		finalizers = append(finalizers, finalizer)
	}
	if err != nil {
		return nil, err
	}
	if document.Randomness, err = coordinator.export.Randomness.ExportRandomness(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.User, document.Usage, document.LogSummary, err = coordinator.export.Identity.ExportIdentity(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.User.DiscordAccess, err = exportDiscordAccess(ctx, tx, userID); err != nil {
		return nil, err
	}
	// Expiring a donation can end its service approvals and retire credential
	// versions. Export the related resources only after those changes.
	if document.Donations, err = coordinator.export.Donations.ExportDonations(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.Endpoints, document.CatalogPairs, document.Models, document.CallerKey, err = coordinator.export.Resources.ExportResources(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.ConnectionExportCollections, err = exportConnections(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.PersonalAutomation, err = coordinator.export.PersonalAutomation.ExportPersonalAutomation(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.Issues, err = coordinator.export.Issues.ExportIssues(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.CreditLedger, err = coordinator.export.Ledger.ExportLedger(ctx, tx, request); err != nil {
		return nil, err
	}
	activity, err := coordinator.export.Activities.ExportActivities(ctx, tx, request)
	if err != nil {
		return nil, err
	}
	document.WelfareClaims, document.Thursday = activity.WelfareClaims, activity.Thursday
	document.Checkins, document.GameOnboarding = activity.Checkins, activity.GameOnboarding
	document.GameOnboardingHolds, document.Loans = activity.GameOnboardingHolds, activity.Loans
	if document.Charity, err = finishCharity(ctx, tx); err != nil {
		return nil, err
	}
	if document.GameRankings, err = coordinator.export.Rankings.ExportRankings(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.Penalties, err = coordinator.export.Penalties.ExportPenalties(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.GovernanceExport, err = coordinator.export.Governance.ExportGovernance(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.RequestAdaptations, err = coordinator.export.RequestAdaptation.ExportRequestAdaptations(ctx, tx, request); err != nil {
		return nil, err
	}
	if document.Continuity, err = coordinator.export.Continuity.ExportContinuity(ctx, tx, request); err != nil {
		return nil, err
	}
	if len(document.LimitedActivities.Exchanges) > CollectionLimit || len(document.ImageTasks) > CollectionLimit || len(document.Inactivity.Runs) > CollectionLimit || len(document.Inactivity.Participation) > CollectionLimit {
		return nil, ErrTooLarge
	}
	normalizeExportDocument(&document)
	if err := validateExportCollectionBounds(document); err != nil {
		return nil, err
	}
	body, err := json.Marshal(document)
	if err != nil {
		return nil, fmt.Errorf("lifecycle: encode export: %w", err)
	}
	if len(body) > MaxExportBytes {
		return nil, ErrTooLarge
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("lifecycle: commit export: %w", err)
	}
	finalizersFinished = true
	for _, prepared := range finalizers {
		_ = prepared.Commit()
	}
	return body, nil
}

func normalizeExportDocument(document *ExportDocument) {
	if document.PersonalAutomation == nil {
		document.PersonalAutomation = []PersonalAutomationBatchExport{}
	}
	for i := range document.PersonalAutomation {
		if document.PersonalAutomation[i].Results == nil {
			document.PersonalAutomation[i].Results = []PersonalAutomationStepExport{}
		}
	}
	if document.RequestAdaptations == nil {
		document.RequestAdaptations = []RequestAdaptationExport{}
	}
	for i := range document.RequestAdaptations {
		if document.RequestAdaptations[i].Modes == nil {
			document.RequestAdaptations[i].Modes = map[string]string{}
		}
		item := &document.RequestAdaptations[i]
		if item.ForwardHeaders == nil {
			item.ForwardHeaders = []string{}
		}
		if item.FixedHeaders == nil {
			item.FixedHeaders = []AdaptationValueExport{}
		}
		if item.BodyDefaults == nil {
			item.BodyDefaults = []AdaptationValueExport{}
		}
		if item.BodyForced == nil {
			item.BodyForced = []AdaptationValueExport{}
		}
		if item.NativeExtensionPaths == nil {
			item.NativeExtensionPaths = []string{}
		}
	}
	if document.Continuity == nil {
		document.Continuity = []ContinuityEligibilityExport{}
	}
	if document.FatFish.Summaries == nil {
		document.FatFish.Summaries = []FatFishSummaryExport{}
	}
	if document.FatFish.Progress == nil {
		document.FatFish.Progress = []FatFishProgressExport{}
	}
	if document.LimitedActivities.Exchanges == nil {
		document.LimitedActivities.Exchanges = []ActivityExchangeExport{}
	}
	if document.LakeNotes.Casts == nil {
		document.LakeNotes.Casts = []LakeCastExport{}
	}
	if document.LakeNotes.Entries == nil {
		document.LakeNotes.Entries = []LakeEntryExport{}
	}
	if document.LakeNotes.Exchanges == nil {
		document.LakeNotes.Exchanges = []LakeExchangeExport{}
	}
	if document.ImageTasks == nil {
		document.ImageTasks = []ImageTaskExport{}
	}
	if document.Inactivity.Participation == nil {
		document.Inactivity.Participation = []ParticipationDayExport{}
	}
	if document.Inactivity.Runs == nil {
		document.Inactivity.Runs = []InactivityRunExport{}
	}
	if document.GameOnboardingHolds == nil {
		document.GameOnboardingHolds = []OnboardingHoldExport{}
	}
	if document.Loans == nil {
		document.Loans = []LoanExport{}
	}
	if document.GameRankings.Totals == nil {
		document.GameRankings.Totals = []RankingTotalExport{}
	}
	if document.GameRankings.Events == nil {
		document.GameRankings.Events = []RankingEventExport{}
	}
	if document.Penalties == nil {
		document.Penalties = []PenaltyExport{}
	}
	for i := range document.Penalties {
		if document.Penalties[i].Actions == nil {
			document.Penalties[i].Actions = []PenaltyActionExport{}
		}
	}
	if document.Randomness == nil {
		document.Randomness = []RandomnessProofExport{}
	}
	if document.BlueWhale.Sessions == nil {
		document.BlueWhale.Sessions = []json.RawMessage{}
	}
	if document.BlueWhale.Bests == nil {
		document.BlueWhale.Bests = []json.RawMessage{}
	}
	if document.SteadyCatch.Sessions == nil {
		document.SteadyCatch.Sessions = []json.RawMessage{}
	}
	if document.Blackjack.History == nil {
		document.Blackjack.History = []BlackjackHistoryExport{}
	}
	for _, value := range []*DuelExport{&document.Bidding, &document.Likes, &document.Gwent} {
		if value.CurrentRounds == nil {
			value.CurrentRounds = []DuelRoundExport{}
		}
		if value.History == nil {
			value.History = []DuelMatchExport{}
		}
		for i := range value.History {
			if value.History[i].Rounds == nil {
				value.History[i].Rounds = []DuelRoundExport{}
			}
		}
	}
	if document.Endpoints == nil {
		document.Endpoints = []EndpointExport{}
	}
	if document.CatalogPairs == nil {
		document.CatalogPairs = []CatalogPairExport{}
	}
	if document.Models == nil {
		document.Models = []ModelExport{}
	}
	if document.Issues == nil {
		document.Issues = []IssueExport{}
	}
	if document.Checkins == nil {
		document.Checkins = []CheckinExport{}
	}
	if document.GameOnboarding == nil {
		document.GameOnboarding = []OnboardingExport{}
	}
	if document.CreditLedger == nil {
		document.CreditLedger = []LedgerEntryExport{}
	}
	if document.WelfareClaims == nil {
		document.WelfareClaims = []WelfareExport{}
	}
	if document.Thursday == nil {
		document.Thursday = []ThursdayExport{}
	}
	if document.Donations == nil {
		document.Donations = []DonationExport{}
	}
	if document.Fishing.Pending == nil {
		document.Fishing.Pending = []FishingPendingExport{}
	}
	if document.Fishing.Terminal == nil {
		document.Fishing.Terminal = []FishingBatchExport{}
	}
	if document.Fishing.PondQueue == nil {
		document.Fishing.PondQueue = []FishingPondQueuedExport{}
	}
	if document.Fishing.PondStats == nil {
		document.Fishing.PondStats = []FishingPondStatExport{}
	}
	if document.LinkLink.Summaries == nil {
		document.LinkLink.Summaries = []LinkLinkSummaryExport{}
	}
	if document.RPS.Summaries == nil {
		document.RPS.Summaries = []RPSSummaryExport{}
	}
	if document.RPS.Pending != nil && document.RPS.Pending.Seats == nil {
		document.RPS.Pending.Seats = []RPSPendingSeatExport{}
	}
	for index := range document.Endpoints {
		if document.Endpoints[index].Keys == nil {
			document.Endpoints[index].Keys = []EndpointKeyExport{}
		}
	}
	for index := range document.CatalogPairs {
		pair := &document.CatalogPairs[index]
		if pair.AutomaticEntries == nil {
			pair.AutomaticEntries = []CatalogEntryExport{}
		}
		if pair.ManualEntries == nil {
			pair.ManualEntries = []CatalogEntryExport{}
		}
	}
	for index := range document.Models {
		if document.Models[index].Bindings == nil {
			document.Models[index].Bindings = []BindingExport{}
		}
	}
	for index := range document.Donations {
		if document.Donations[index].Keys == nil {
			document.Donations[index].Keys = []DonationKeyExport{}
		}
	}
	for index := range document.Fishing.Terminal {
		if document.Fishing.Terminal[index].Outcomes == nil {
			document.Fishing.Terminal[index].Outcomes = []FishingOutcomeExport{}
		}
	}
}

func validateExportCollectionBounds(document ExportDocument) error {
	automationRows := len(document.PersonalAutomation)
	for _, batch := range document.PersonalAutomation {
		if len(batch.Results) > CollectionLimit-automationRows {
			return ErrTooLarge
		}
		automationRows += len(batch.Results)
	}
	if automationRows > CollectionLimit {
		return ErrTooLarge
	}
	if len(document.LakeNotes.Casts) > CollectionLimit || len(document.LakeNotes.Entries) > CollectionLimit || len(document.LakeNotes.Exchanges) > CollectionLimit {
		return ErrTooLarge
	}
	if len(document.FatFish.Summaries) > CollectionLimit || len(document.FatFish.Progress) > CollectionLimit-len(document.FatFish.Summaries) {
		return ErrTooLarge
	}
	blackjackRows := len(document.Blackjack.History)
	if document.Blackjack.Current != nil {
		blackjackRows++
	}
	if blackjackRows > CollectionLimit {
		return ErrTooLarge
	}
	for _, value := range []DuelExport{document.Bidding, document.Likes, document.Gwent} {
		rows := len(value.CurrentRounds) + len(value.History)
		if value.Competitive != nil {
			rows++
		}
		if value.Queue != nil {
			rows++
		}
		if value.Current != nil {
			rows++
		}
		for _, item := range value.History {
			rows += len(item.Rounds)
			if item.Competitive != nil {
				rows++
			}
		}
		if rows > CollectionLimit {
			return ErrTooLarge
		}
	}
	lengths := []int{
		len(document.Connections), len(document.Credentials), len(document.CredentialVersions), len(document.Grants), len(document.DiscoverySources), len(document.SourceRevisions), len(document.BindingTargets), len(document.DonationUses), len(document.NativeServiceEvidence),
		len(document.RequestAdaptations), len(document.Continuity), len(document.SteadyCatch.Sessions), len(document.BlueWhale.Sessions), len(document.BlueWhale.Bests),
		len(document.GameOnboardingHolds), len(document.Loans), len(document.GameRankings.Totals), len(document.GameRankings.Events), len(document.Penalties),
		len(document.Randomness),
		len(document.Endpoints), len(document.CatalogPairs), len(document.Models), len(document.Issues),
		len(document.Checkins), len(document.GameOnboarding), len(document.CreditLedger), len(document.WelfareClaims), len(document.Thursday), len(document.Donations),
		len(document.Fishing.Pending), len(document.Fishing.Terminal), len(document.LinkLink.Summaries), len(document.RPS.Summaries),
		len(document.Fishing.PondQueue), len(document.Fishing.PondStats),
	}
	penaltyActions := 0
	for _, penalty := range document.Penalties {
		if len(penalty.Actions) > CollectionLimit-penaltyActions {
			return ErrTooLarge
		}
		penaltyActions += len(penalty.Actions)
	}
	for _, endpoint := range document.Endpoints {
		lengths = append(lengths, len(endpoint.Keys))
	}
	for _, pair := range document.CatalogPairs {
		lengths = append(lengths, len(pair.AutomaticEntries), len(pair.ManualEntries))
	}
	for _, model := range document.Models {
		lengths = append(lengths, len(model.Bindings))
	}
	for _, donation := range document.Donations {
		lengths = append(lengths, len(donation.Keys))
	}
	for _, batch := range document.Fishing.Terminal {
		lengths = append(lengths, len(batch.Outcomes))
	}
	if document.RPS.Pending != nil {
		lengths = append(lengths, len(document.RPS.Pending.Seats))
	}
	for _, length := range lengths {
		if length > CollectionLimit {
			return ErrTooLarge
		}
	}
	return nil
}

// DeleteAccount executes every domain handoff and the final ledger/user delete
// in one transaction. Process-local retirement is committed only afterward.
func (coordinator *Coordinator) DeleteAccount(ctx context.Context, userID, decisionNow int64) error {
	return coordinator.deleteAccount(ctx, DeleteRequest{UserID: userID, DecisionNow: decisionNow, Source: DeleteSelf, ActorUserID: userID})
}

func (coordinator *Coordinator) DeleteAccountBySystem(ctx context.Context, userID, decisionNow int64) error {
	return coordinator.deleteAccount(ctx, DeleteRequest{UserID: userID, DecisionNow: decisionNow, Source: DeleteSystem})
}

func (coordinator *Coordinator) deleteAccount(ctx context.Context, request DeleteRequest) error {
	return coordinator.deleteAccountWithControl(ctx, request, nil)
}

func (coordinator *Coordinator) deleteAccountWithControl(ctx context.Context, request DeleteRequest, control *adminDeletionControl) error {
	userID, decisionNow := request.UserID, request.DecisionNow
	if coordinator == nil || ctx == nil || !validDecision(userID, decisionNow) || !request.Source.Valid() {
		return ErrInvalid
	}
	if coordinator.closed.Load() {
		return ErrClosed
	}
	retirement, err := coordinator.retirement.BeginUserRetirement(ctx, userID)
	if err != nil {
		return err
	}
	retirementFinished := false
	defer func() {
		if !retirementFinished {
			retirement.Abort()
		}
	}()

	tx, err := coordinator.database.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("lifecycle: begin account deletion: %w", err)
	}
	defer tx.Rollback()
	switch request.Source {
	case DeleteSelf:
		err = coordinator.userAuth.AuthorizeFreshUser(ctx, tx, userID)
	case DeleteAdmin:
		err = coordinator.adminAuth.AuthorizeFreshAdmin(ctx, tx, request.ActorUserID)
	case DeleteSystem:
		if coordinator.systemAuth == nil {
			return ErrForbidden
		}
		err = coordinator.systemAuth.AuthorizeSystemDeletion(ctx, tx, userID)
	}
	if err != nil {
		return err
	}
	if control != nil {
		if err := control.begin(ctx, tx, request); err != nil {
			return err
		}
		if control.replayed {
			return tx.Commit()
		}
	}
	finalizers, err := coordinator.prepareDeletionTx(ctx, tx, request)
	abortFinalizers := func() { finishDeleteFinalizers(finalizers, false) }
	if err != nil {
		abortFinalizers()
		return err
	}
	if control != nil {
		if err := control.complete(ctx, tx); err != nil {
			abortFinalizers()
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		abortFinalizers()
		return fmt.Errorf("lifecycle: commit account deletion: %w", err)
	}
	retirement.Commit()
	retirementFinished = true
	for _, finalizer := range finalizers {
		if finalizer != nil {
			finalizer.Commit()
		}
	}
	return nil
}

func (coordinator *Coordinator) Close() error {
	if coordinator == nil {
		return nil
	}
	coordinator.closed.Store(true)
	return nil
}

func joinErrors(items []error) error {
	filtered := items[:0]
	for _, err := range items {
		if err != nil {
			filtered = append(filtered, err)
		}
	}
	return errors.Join(filtered...)
}
