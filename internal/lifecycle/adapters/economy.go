// Package adapters binds domain-owned lifecycle seams to the closed account
// lifecycle contracts without exposing domain SQL or broad response objects.
package adapters

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/charity"
	"github.com/waiting-here/NonbiriAPI/internal/donation"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

// ActivityLifecycleOwner is the complete activity-domain boundary needed by
// account lifecycle. The domain retains all SQL and settlement algorithms.
type ActivityLifecycleOwner interface {
	ExportUserTx(context.Context, *sql.Tx, int64, int) (activities.UserExport, error)
	ExportLoansTx(context.Context, *sql.Tx, int64, int) ([]activities.LoanReceipt, error)
	PrepareUserDeletion(context.Context, *sql.Tx, int64, int64) error
}

// DonationLifecycleOwner is the complete donation-domain boundary needed by
// account lifecycle. Cleanup owns its own bounded transaction.
type DonationLifecycleOwner interface {
	ExportUserTx(context.Context, *sql.Tx, int64, int64, int) ([]donation.ExportDonation, error)
	PrepareAccountDeletion(context.Context, *sql.Tx, int64, int64) error
	Cleanup(context.Context, int64, int) (int, error)
}

// CharityLifecycleOwner exposes only the consumer aggregate and bounded
// terminal cleanup. Claim/ledger own consumer deletion handoff separately.
type CharityLifecycleOwner interface {
	PrepareConsumerTx(context.Context, *sql.Tx, int64, int64) (charity.FinishConsumerExport, error)
	Cleanup(context.Context, int64, int) (int, error)
}

type ActivityAdapter struct {
	owner ActivityLifecycleOwner
}

func NewActivity(owner ActivityLifecycleOwner) *ActivityAdapter {
	return &ActivityAdapter{owner: owner}
}

func (adapter *ActivityAdapter) ExportActivities(
	ctx context.Context,
	tx *sql.Tx,
	request lifecycle.ExportRequest,
) (lifecycle.ActivityExport, error) {
	if adapter == nil || adapter.owner == nil {
		return lifecycle.ActivityExport{}, lifecycle.ErrUnavailable
	}
	value, err := adapter.owner.ExportUserTx(ctx, tx, request.UserID, request.Limit)
	if err != nil {
		if errors.Is(err, activities.ErrResourceLimit) {
			return lifecycle.ActivityExport{}, lifecycle.ErrTooLarge
		}
		return lifecycle.ActivityExport{}, err
	}
	welfare := make([]lifecycle.WelfareExport, len(value.WelfareClaims))
	for index, item := range value.WelfareClaims {
		welfare[index] = lifecycle.WelfareExport{Asset: string(item.Asset),
			SiteDay: item.SiteDay, Threshold: item.Threshold, Cap: item.Cap,
			Awarded: item.Awarded, CreatedAt: item.CreatedAt,
		}
	}
	thursday := make([]lifecycle.ThursdayExport, len(value.Thursday))
	for index, item := range value.Thursday {
		thursday[index] = lifecycle.ThursdayExport{
			PeriodID: item.PeriodID, PeriodKey: item.PeriodKey, Count: item.Count,
			Contributed: item.Contributed, Eligible: item.Eligible, Settled: item.Settled,
			Payout: item.Payout, UnpaidReason: cloneString(item.UnpaidReason),
			CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		}
	}
	out := lifecycle.ActivityExport{WelfareClaims: welfare, Thursday: thursday,
		Checkins:       make([]lifecycle.CheckinExport, len(value.Checkins)),
		GameOnboarding: make([]lifecycle.OnboardingExport, len(value.GameOnboarding))}
	for i, item := range value.Checkins {
		out.Checkins[i] = lifecycle.CheckinExport{Asset: string(item.Asset), SiteDay: item.SiteDay, Award: item.Award, CreatedAt: item.CreatedAt}
	}
	for i, item := range value.GameOnboarding {
		out.GameOnboarding[i] = lifecycle.OnboardingExport{GameKey: item.GameKey, TaskKey: item.TaskKey, Award: item.Award, CompletedAt: item.CompletedAt, OperationID: item.OperationID}
	}
	out.GameOnboardingHolds = make([]lifecycle.OnboardingHoldExport, len(value.GameOnboardingHolds))
	for i, item := range value.GameOnboardingHolds {
		out.GameOnboardingHolds[i] = lifecycle.OnboardingHoldExport{ID: item.ID, GameKey: item.GameKey, TaskKey: item.TaskKey, CreatedAt: item.CreatedAt}
	}
	loans, err := adapter.owner.ExportLoansTx(ctx, tx, request.UserID, request.Limit)
	if errors.Is(err, activities.ErrResourceLimit) {
		return lifecycle.ActivityExport{}, lifecycle.ErrTooLarge
	}
	if err != nil {
		return lifecycle.ActivityExport{}, err
	}
	out.Loans = make([]lifecycle.LoanExport, len(loans))
	for i, item := range loans {
		out.Loans[i] = lifecycle.LoanExport{
			ID: item.ID, OperationID: item.OperationID, CreatedAt: item.CreatedAt,
			Principal: item.Principal, A: item.A, B: item.B, Nominal: item.Nominal,
			Disbursed: item.Disbursed, Fee: item.Fee, Repayment: item.Repayment, Interest: item.Interest,
			GeneralBefore: item.GeneralBefore, GeneralAfter: item.GeneralAfter, GameBefore: item.GameBefore, GameAfter: item.GameAfter,
		}
	}
	return out, nil
}

func (adapter *ActivityAdapter) PrepareDelete(
	ctx context.Context,
	tx *sql.Tx,
	request lifecycle.DeleteRequest,
) (lifecycle.DeleteFinalizer, error) {
	if adapter == nil || adapter.owner == nil {
		return nil, lifecycle.ErrUnavailable
	}
	if err := adapter.owner.PrepareUserDeletion(ctx, tx, request.UserID, request.DecisionNow); err != nil {
		return nil, err
	}
	return nil, nil
}

type DonationAdapter struct {
	owner DonationLifecycleOwner
}

func NewDonation(owner DonationLifecycleOwner) *DonationAdapter {
	return &DonationAdapter{owner: owner}
}

func (adapter *DonationAdapter) ExportDonations(
	ctx context.Context,
	tx *sql.Tx,
	request lifecycle.ExportRequest,
) ([]lifecycle.DonationExport, error) {
	if adapter == nil || adapter.owner == nil {
		return nil, lifecycle.ErrUnavailable
	}
	values, err := adapter.owner.ExportUserTx(ctx, tx, request.UserID, request.DecisionNow, request.Limit)
	if err != nil {
		if errors.Is(err, donation.ErrResourceLimit) {
			return nil, lifecycle.ErrTooLarge
		}
		return nil, err
	}
	out := make([]lifecycle.DonationExport, len(values))
	for index, value := range values {
		out[index] = lifecycle.DonationExport{
			OwnerHiddenAt: value.OwnerHiddenAt,
			ID:            value.ID, Status: value.Status, Description: value.Description,
			ReviewResult: mapDonationReview(value.ReviewResult),
			Keys:         mapDonationKeys(value.Keys),
			CreatedAt:    value.CreatedAt,
			UpdatedAt:    value.UpdatedAt,
		}
	}
	return out, nil
}

func (adapter *DonationAdapter) PrepareDelete(
	ctx context.Context,
	tx *sql.Tx,
	request lifecycle.DeleteRequest,
) (lifecycle.DeleteFinalizer, error) {
	if adapter == nil || adapter.owner == nil {
		return nil, lifecycle.ErrUnavailable
	}
	if err := adapter.owner.PrepareAccountDeletion(ctx, tx, request.UserID, request.DecisionNow); err != nil {
		return nil, err
	}
	return nil, nil
}

func (adapter *DonationAdapter) Retain(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budget time.Time,
) (lifecycle.WorkResult, error) {
	if adapter == nil || adapter.owner == nil {
		return lifecycle.WorkResult{}, lifecycle.ErrUnavailable
	}
	workerCtx, cancel := context.WithDeadline(ctx, budget)
	defer cancel()
	processed, err := adapter.owner.Cleanup(workerCtx, decisionNow, limit)
	if err != nil {
		return lifecycle.WorkResult{}, err
	}
	return lifecycle.WorkResult{Processed: processed, More: processed == limit}, nil
}

type CharityAdapter struct {
	owner CharityLifecycleOwner
}

func NewCharity(owner CharityLifecycleOwner) *CharityAdapter {
	return &CharityAdapter{owner: owner}
}

func (adapter *CharityAdapter) PrepareCharity(
	ctx context.Context, tx *sql.Tx, request lifecycle.ExportRequest,
) (lifecycle.FinishCharityExport, error) {
	if adapter == nil || adapter.owner == nil {
		return nil, lifecycle.ErrUnavailable
	}
	finish, err := adapter.owner.PrepareConsumerTx(ctx, tx, request.UserID, request.DecisionNow)
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context, tx *sql.Tx) (lifecycle.CharityExport, error) {
		value, err := finish(ctx, tx)
		if err != nil {
			return lifecycle.CharityExport{}, err
		}
		return lifecycle.CharityExport{
			UsageDetails: consumerUsageDetails(value),
			RequestCount: value.RequestCount, OriginalCharge: value.OriginalCharge,
			Charged: value.Charged, Saved: value.Saved, DonorReward: value.DonorReward,
			UncachedInput: value.UncachedInput, CacheWriteInput: value.CacheWriteInput,
			CacheReadInput: value.CacheReadInput, Output: value.Output,
			UsageUnknownCount: value.UsageUnknownCount,
		}, nil
	}, nil
}

func (adapter *CharityAdapter) Retain(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budget time.Time,
) (lifecycle.WorkResult, error) {
	if adapter == nil || adapter.owner == nil {
		return lifecycle.WorkResult{}, lifecycle.ErrUnavailable
	}
	workerCtx, cancel := context.WithDeadline(ctx, budget)
	defer cancel()
	processed, err := adapter.owner.Cleanup(workerCtx, decisionNow, limit)
	if err != nil {
		return lifecycle.WorkResult{}, err
	}
	return lifecycle.WorkResult{Processed: processed, More: processed == limit}, nil
}

func mapDonationReview(value *donation.ReviewResult) *lifecycle.DonationReviewExport {
	if value == nil {
		return nil
	}
	return &lifecycle.DonationReviewExport{
		Decision: value.Decision, Reason: value.Reason, ReviewedAt: value.ReviewedAt,
	}
}

func mapDonationKeys(values []donation.ExportDonationKey) []lifecycle.DonationKeyExport {
	out := make([]lifecycle.DonationKeyExport, len(values))
	for index, value := range values {
		manual := make([]lifecycle.DonationManualModelExport, len(value.ManualModels))
		for i, item := range value.ManualModels {
			manual[i] = lifecycle.DonationManualModelExport{UpstreamModelID: item.UpstreamModelID, DisplayName: item.DisplayName}
		}
		out[index] = lifecycle.DonationKeyExport{
			SmartBackoff: value.Backoff,
			Review:       lifecycle.DonationKeyReviewExport{Required: value.Review.Required, Revision: cloneString(value.Review.Revision), MaterialAvailable: value.Review.MaterialAvailable}, ManualModels: manual,
			RecurringLimits: mapRecurringLimits(value.RecurringLimits),
			ModelLimits:     mapModelLimits(value.ModelLimits),
			ID:              value.ID, EndpointKeyID: cloneString(value.EndpointKeyID),
			DisplayHead: value.DisplayHead, DisplayTail: value.DisplayTail,
			SafeSource: lifecycle.DonationSafeSourceExport{
				Kind: value.SafeSource.Kind, ConnectorType: value.SafeSource.ConnectorType,
				BaseURL: value.SafeSource.BaseURL, ChannelID: cloneString(value.SafeSource.ChannelID),
				Name: cloneString(value.SafeSource.Name),
			},
			PhysicalEnabled: value.PhysicalEnabled, CharityState: value.CharityState, RateLimitedUntil: cloneInt64(value.RateLimitedUntil),
			Limits: lifecycle.DonationLimitsExport{
				Price: cloneString(value.Limits.Price), Calls: cloneString(value.Limits.Calls),
				Tokens: cloneString(value.Limits.Tokens),
			},
			Usage: lifecycle.DonationUsageExport{
				PriceUsed: value.Usage.PriceUsed, PriceInflight: value.Usage.PriceInflight,
				CallsUsed: value.Usage.CallsUsed, CallsInflight: value.Usage.CallsInflight,
				TokensUsed: value.Usage.TokensUsed, TokensInflight: value.Usage.TokensInflight,
			},
			TokenReserve:        value.TokenReserve,
			AuthorizedExpiresAt: cloneInt64(value.AuthorizedExpiresAt),
			ExpiresAt:           cloneInt64(value.ExpiresAt),
			Streak: lifecycle.DonationStreakExport{
				Generation: value.Streak.Generation, Count: value.Streak.Count,
				FailureDisabled: value.Streak.FailureDisabled,
			},
			EndedReason: cloneString(value.EndedReason),
		}
	}
	return out
}

func mapModelLimits(values []donationquota.ModelExport) []lifecycle.DonationModelLimitExport {
	out := make([]lifecycle.DonationModelLimitExport, len(values))
	limits := func(value donationquota.ModelLimits) lifecycle.ModelQuotaLimitsExport {
		return lifecycle.ModelQuotaLimitsExport{Calls: cloneString(value.Calls), Credits: cloneString(value.Credits), Tokens: cloneString(value.Tokens), InputTokens: cloneString(value.InputTokens), OutputTokens: cloneString(value.OutputTokens)}
	}
	amounts := func(value donationquota.ModelAmounts) lifecycle.ModelQuotaAmountsExport {
		return lifecycle.ModelQuotaAmountsExport{Calls: value.Calls, Credits: value.Credits, Tokens: value.Tokens, InputTokens: value.InputTokens, OutputTokens: value.OutputTokens}
	}
	for index, value := range values {
		out[index] = lifecycle.DonationModelLimitExport{
			HistoricalCostsPartial: value.HistoricalCostsPartial, UpstreamModelID: value.UpstreamModelID, Limits: limits(value.Limits), Used: amounts(value.Used), Reserved: amounts(value.Reserved), Remaining: limits(value.Remaining),
			UnattributedTotalTokens: value.UnattributedTotalTokens, TrackingStartedAt: cloneInt64(value.TrackingStartedAt), RecurringLimits: mapRecurringLimits(value.RecurringLimits),
		}
	}
	return out
}

func mapRecurringLimits(values []donationquota.RuleView) []lifecycle.RecurringLimitExport {
	out := make([]lifecycle.RecurringLimitExport, len(values))
	for index, v := range values {
		id := ""
		if v.ID != nil {
			id = *v.ID
		}
		var week *int
		if v.WeekStartsOn != nil {
			n := *v.WeekStartsOn
			week = &n
		}
		out[index] = lifecycle.RecurringLimitExport{ID: id, Mode: v.Mode, Interval: v.Interval,
			Alignment: cloneString(v.Alignment), AnchorLocal: cloneString(v.AnchorLocal), TimeZone: v.TimeZone, WeekStartsOn: week, Metric: v.Metric,
			Limit: v.Limit, Used: v.Used, Reserved: v.Reserved, Remaining: v.Remaining, State: v.State,
			PeriodStart: cloneInt64(v.PeriodStart), PeriodEnd: cloneInt64(v.PeriodEnd), NextTransitionAt: cloneInt64(v.NextTransitionAt)}
	}
	return out
}

func cloneString(value *string) *string {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func cloneInt64(value *int64) *int64 {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

var (
	_ lifecycle.ActivityExporter = (*ActivityAdapter)(nil)
	_ lifecycle.DeleteAdapter    = (*ActivityAdapter)(nil)
	_ lifecycle.DonationExporter = (*DonationAdapter)(nil)
	_ lifecycle.DeleteAdapter    = (*DonationAdapter)(nil)
	_ lifecycle.RetentionAdapter = (*DonationAdapter)(nil)
	_ lifecycle.CharityExporter  = (*CharityAdapter)(nil)
	_ lifecycle.RetentionAdapter = (*CharityAdapter)(nil)
)
