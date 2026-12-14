package ledger

import (
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

var (
	ErrInvalidAmount       = errors.New("ledger: invalid amount")
	ErrInvalidPlan         = errors.New("ledger: invalid plan")
	ErrInvalidReservation  = errors.New("ledger: invalid reservation")
	ErrNotFound            = errors.New("ledger: not found")
	ErrConflict            = errors.New("ledger: conflict")
	ErrInsufficientBalance = errors.New("ledger: insufficient balance")
	ErrCapacityExhausted   = errors.New("ledger: capacity exhausted")
	ErrInvariant           = errors.New("ledger: invariant violation")
	ErrRetryable           = errors.New("ledger: retryable database error")
)

// Kind identifies an operation registered by this application version.
type Kind string

// Payout operations retire the stake and issue the proceeds separately.
// Historical settle operations credited stakes to the platform.
const (
	KindFishingPayout   Kind = "fishing_payout"
	KindBlackjackPayout Kind = "blackjack_payout"
)

const (
	KindPlatformIssue        Kind = "platform_issue"
	KindPlatformRetire       Kind = "platform_retire"
	KindPlatformExchange     Kind = "platform_exchange"
	KindFundDeposit          Kind = "fund_deposit"
	KindFundReturn           Kind = "fund_return"
	KindPoolTransfer         Kind = "pool_transfer"
	KindRewardGrant          Kind = "reward_grant" // Historical awards with no reliable campaign type.
	KindSiteReward           Kind = "site_reward"
	KindRedemptionCode       Kind = "redemption_code"
	KindAttendanceTier       Kind = "attendance_tier"
	KindFundedSiteReward     Kind = "funded_site_reward"
	KindFundedRedemptionCode Kind = "funded_redemption_code"
	KindCharityRetirement    Kind = "charity_retirement"
	KindAdminUserAdjustment  Kind = "admin_user_adjustment"
	KindAdminPoolAdjustment  Kind = "admin_pool_adjustment"
	KindAccountDeleteZero    Kind = "account_delete_zero"
	KindCheckinAward         Kind = "checkin_award"
	KindAntiAbusePenalty     Kind = "anti_abuse_penalty"
	KindWelfareClaim         Kind = "welfare_claim"
	KindThursdayContribution Kind = "thursday_contribution"
	KindThursdayPayout       Kind = "thursday_payout"
	KindForwardReserve       Kind = "forward_reserve"
	KindForwardSettle        Kind = "forward_settle"
	KindForwardRelease       Kind = "forward_release"
	KindCharityReserve       Kind = "charity_reserve"
	KindCharitySettle        Kind = "charity_settle"
	KindCharityRelease       Kind = "charity_release"
	KindDonorReward          Kind = "donor_reward"
	KindThursdayFinalize     Kind = "thursday_finalize"
	KindFishingReserve       Kind = "fishing_reserve"
	KindFishingSettle        Kind = "fishing_settle"
	KindFishingRelease       Kind = "fishing_release"
	KindLinkLinkEntry        Kind = "linklink_entry"
	KindLinkLinkRefund       Kind = "linklink_refund"
	KindRPSRefund            Kind = "rps_refund"
	KindRPSQueueReserve      Kind = "rps_queue_reserve"
	KindRPSQueueRelease      Kind = "rps_queue_release"
	KindRPSSessionStart      Kind = "rps_session_start"
	KindRPSRoundCut          Kind = "rps_round_cut"
	KindRPSTerminal          Kind = "rps_terminal"
	KindGameOnboardingReward Kind = "game_onboarding_reward"
	KindActivityLoan         Kind = "activity_loan"
	KindDuelQueueReserve     Kind = "duel_queue_reserve"
	KindDuelQueueRelease     Kind = "duel_queue_release"
	KindDuelSessionStart     Kind = "duel_session_start"
	KindDuelTerminal         Kind = "duel_terminal"
	KindCatchTicket          Kind = "catch_ticket"
	KindBlueWhaleTicket      Kind = "bluewhale_ticket"
	KindCatchRefund          Kind = "catch_refund"
	KindBlueWhaleRefund      Kind = "bluewhale_refund"
	KindCatchReward          Kind = "catch_reward"
	KindBlueWhaleReward      Kind = "bluewhale_reward"
	KindBlueWhaleBadgeReward Kind = "bluewhale_badge_reward"
	KindAITicket             Kind = "ai_ticket"
	KindAITerminal           Kind = "ai_terminal"
	KindBlackjackReserve     Kind = "blackjack_reserve"
	KindBlackjackSettle      Kind = "blackjack_settle"
	KindBlackjackRelease     Kind = "blackjack_release"
	KindActivityExchange     Kind = "activity_exchange"
	KindWhaleFeedPurchase    Kind = "whale_haven_feed_purchase"
	KindWhaleExchange        Kind = "whale_haven_exchange"
	KindLakeEntry            Kind = "lake_entry"
	KindLakeExchange         Kind = "lake_exchange"
	KindLakeCollectionReward Kind = "lake_collection_reward"
	KindGachaTicketPurchase  Kind = "gacha_ticket_purchase"
	KindGachaThemeReward     Kind = "gacha_theme_reward"
	KindImageReserve         Kind = "image_reserve"
	KindImageSettle          Kind = "image_settle"
	KindImageRefund          Kind = "image_refund"
	KindImageDeleteFinalize  Kind = "image_delete_finalize"
	KindInactivityDecay      Kind = "inactivity_decay"
	KindFatFishUnlock        Kind = "fatfish_unlock"
	KindFatFishTicket        Kind = "fatfish_ticket"
	KindFatFishReward        Kind = "fatfish_reward"
	KindFatFishRefund        Kind = "fatfish_refund"
)

type sourceType string

const (
	sourceOperation        sourceType = "operation"
	sourceLogicalRequest   sourceType = "logical_request"
	sourceDispatchClaim    sourceType = "dispatch_claim"
	sourcePeriod           sourceType = "period"
	sourceFishingBatch     sourceType = "fishing_batch"
	sourceLinkLinkSession  sourceType = "linklink_session"
	sourceRPSQueue         sourceType = "rps_queue"
	sourceRPSSession       sourceType = "rps_session"
	sourceDuelQueue        sourceType = "duel_queue"
	sourceDuelSession      sourceType = "duel_session"
	sourceCatchSession     sourceType = "catch_session"
	sourceBlueWhaleSession sourceType = "bluewhale_session"
	sourceBlackjackPayment sourceType = "blackjack_payment"
	sourceImageTask        sourceType = "image_task"
)

// Asset identifies one independently conserved credit balance.
type Asset string

const (
	General     Asset = "general"
	Game        Asset = "game"
	SketchPaper Asset = "sketch_paper"
	SketchBrush Asset = "sketch_brush"
)

func (a Asset) valid() bool { return a == General || a == Game || a == SketchPaper || a == SketchBrush }

func (a Asset) credit() bool { return a == General || a == Game }

// IsActivity identifies the integer-only, independently conserved activity assets.
func (a Asset) IsActivity() bool { return a == SketchPaper || a == SketchBrush }

// Assets returns the complete asset set in stable display order.
func Assets() []Asset { return []Asset{General, Game, SketchPaper, SketchBrush} }

// AccountKind is a persisted account classification. Account creation is
// exposed only through the closed constructors in accounts.go.
type AccountKind string

const (
	AccountUser     AccountKind = "user"
	AccountPool     AccountKind = "pool"
	AccountPlatform AccountKind = "platform"
	AccountExternal AccountKind = "external"
)

// Account is an authoritative account snapshot read inside the caller's
// transaction. UserID is zero and Code is empty when not applicable.
type Account struct {
	ID        int64
	Kind      AccountKind
	Asset     Asset
	UserID    int64
	Code      string
	Balance   Amount
	CreatedAt int64
	UpdatedAt int64
}

// Meta identifies one immutable ledger operation. ActorUserID zero means a
// system operation; OperationID must be a canonical op_ identifier.
type Meta struct {
	OperationID string
	ActorUserID int64
	CreatedAt   int64
}

// Entry is one immutable result line. AccountID is zero after a user account
// has been deleted and its FK was set to NULL.
type Entry struct {
	LineNo       int
	AccountID    int64
	AccountKind  AccountKind
	Asset        Asset
	Delta        Amount
	BalanceAfter *Amount
}

// Result is the authoritative persisted operation. A source replay may
// return an earlier operation ID than the one supplied in the replay plan.
type Result struct {
	OperationID          string
	LedgerSeq            int64
	Kind                 Kind
	SourceType           string
	SourceID             string
	SourceSeq            db.U128
	ActorUserID          int64
	DonationCreditUserID int64
	DonationCreditDelta  Amount
	DonationCreditAfter  *db.U128
	Reason               string
	CreatedAt            int64
	Entries              []Entry
}

// Capacity is the singleton future-row allocation snapshot.
type Capacity struct {
	LastLedgerSeq      int64
	ReservedFutureRows db.U128
	Revision           db.U128
}

type reservationKind uint8

const (
	reservationLogicalRequest reservationKind = iota + 1
	reservationFishingBatch
	reservationThursdayPeriod
	reservationThursdayParticipant
	reservationRPSQueue
	reservationRPSSession
	reservationGameOnboarding
	reservationDuelQueue
	reservationDuelSession
	reservationCatchSession
	reservationBlueWhaleSession
	reservationBlackjackPayment
	reservationImageTask
)

// ReservationRef is an unforgeable reference to one frozen domain remaining
// column. Use the constructors below; the zero value is invalid.
type ReservationRef struct {
	kind     reservationKind
	id       string
	parentID string
}

func LogicalRequestReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationLogicalRequest, id, "req_")
}

func FishingReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationFishingBatch, id, "fb_")
}

func BlackjackReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationBlackjackPayment, id, "bjp_")
}

func ImageTaskReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationImageTask, id, "img_")
}

func ThursdayPeriodReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationThursdayPeriod, id, "thu_")
}

func ThursdayParticipantReservation(periodID, participantID string) (ReservationRef, error) {
	if !db.ValidateOpaqueID(periodID, "thu_") || !db.ValidateOpaqueID(participantID, "thp_") {
		return ReservationRef{}, ErrInvalidReservation
	}
	return ReservationRef{kind: reservationThursdayParticipant, id: participantID, parentID: periodID}, nil
}

func RPSQueueReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationRPSQueue, id, "rpsq_")
}

func RPSSessionReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationRPSSession, id, "rps_")
}

func DuelQueueReservation(id string) (ReservationRef, error) {
	if duelIDGame(id, true) == "" {
		return ReservationRef{}, ErrInvalidReservation
	}
	return ReservationRef{kind: reservationDuelQueue, id: id}, nil
}

func BlueWhaleSessionReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationBlueWhaleSession, id, "bw_")
}

func CatchSessionReservation(id string) (ReservationRef, error) {
	return opaqueReservation(reservationCatchSession, id, "sc_")
}

func DuelSessionReservation(id string) (ReservationRef, error) {
	if duelIDGame(id, false) == "" {
		return ReservationRef{}, ErrInvalidReservation
	}
	return ReservationRef{kind: reservationDuelSession, id: id}, nil
}

func duelIDGame(id string, queue bool) string {
	if queue {
		if db.ValidateOpaqueID(id, "bidq_") {
			return "bidding"
		}
		if db.ValidateOpaqueID(id, "likq_") {
			return "likes"
		}
		if db.ValidateOpaqueID(id, "gwtq_") {
			return "gwent"
		}
	} else {
		if db.ValidateOpaqueID(id, "bid_") {
			return "bidding"
		}
		if db.ValidateOpaqueID(id, "lik_") {
			return "likes"
		}
		if db.ValidateOpaqueID(id, "gwt_") {
			return "gwent"
		}
	}
	return ""
}

// GameOnboardingHold reserves the single future reward operation.
func GameOnboardingHold(id string) (ReservationRef, error) {
	return opaqueReservation(reservationGameOnboarding, id, "goh_")
}

func opaqueReservation(kind reservationKind, id, prefix string) (ReservationRef, error) {
	if !db.ValidateOpaqueID(id, prefix) {
		return ReservationRef{}, ErrInvalidReservation
	}
	return ReservationRef{kind: kind, id: id}, nil
}

func (r ReservationRef) equal(other ReservationRef) bool {
	return r.kind == other.kind && r.id == other.id && r.parentID == other.parentID
}
