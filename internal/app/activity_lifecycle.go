package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/appearance"
	"github.com/waiting-here/NonbiriAPI/internal/attendance"
	"github.com/waiting-here/NonbiriAPI/internal/gacha"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/imageactivity"
	"github.com/waiting-here/NonbiriAPI/internal/inactivity"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
	"github.com/waiting-here/NonbiriAPI/internal/limitedactivities"
	"github.com/waiting-here/NonbiriAPI/internal/rewards"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
	"github.com/waiting-here/NonbiriAPI/internal/whalehaven"
)

func (a *activityRuntime) ExportGovernance(ctx context.Context, tx *sql.Tx, r lifecycle.ExportRequest) (lifecycle.GovernanceExport, error) {
	var out lifecycle.GovernanceExport
	limited, err := a.limited.ExportUserTx(ctx, tx, r.UserID, r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	out.LimitedActivities.Wallet = lifecycle.ActivityWalletExport{General: limited.Wallet.General, Paper: limited.Wallet.Paper, Brush: limited.Wallet.Brush}
	out.LimitedActivities.Exchanges = make([]lifecycle.ActivityExchangeExport, 0, len(limited.Exchanges))
	for _, e := range limited.Exchanges {
		out.LimitedActivities.Exchanges = append(out.LimitedActivities.Exchanges, lifecycle.ActivityExchangeExport{
			OperationID: e.OperationID, ActivityKey: e.ActivityKey, ConfigRevision: e.ConfigRevision,
			Asset: string(e.Asset), Quantity: e.Quantity, UnitPrice: e.UnitPrice, Cost: e.Cost, LedgerSeq: e.LedgerSeq, CreatedAt: e.CreatedAt,
		})
	}
	images, err := a.images.ExportUserTx(ctx, tx, r.UserID, a.now().Unix(), r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	out.ImageTasks = make([]lifecycle.ImageTaskExport, 0, len(images.Tasks))
	for _, e := range images.Tasks {
		out.ImageTasks = append(out.ImageTasks, lifecycle.ImageTaskExport{
			ID: e.ID, Status: e.Status, N: e.N, CreatedAt: e.CreatedAt, DispatchedAt: e.DispatchedAt, CompletedAt: e.CompletedAt,
			BillingState: e.BillingState, Charge: lifecycle.ImagePriceExport{Paper: e.Charge.Paper, Brush: e.Charge.Brush},
			Refund: lifecycle.ImagePriceExport{Paper: e.Refund.Paper, Brush: e.Refund.Brush}, ActualImages: e.ActualImages,
		})
	}
	policy, err := inactivity.ExportTx(ctx, tx, r.UserID, r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	days, err := useractivity.ParticipationTx(ctx, tx, r.UserID, a.now().Unix())
	if err != nil {
		return out, activityExportError(err)
	}
	out.Inactivity.Participation = make([]lifecycle.ParticipationDayExport, 0, len(days))
	for _, item := range days {
		out.Inactivity.Participation = append(out.Inactivity.Participation, lifecycle.ParticipationDayExport(item))
	}
	if e := policy.Activity; e != nil {
		out.Inactivity.Activity = &lifecycle.ActiveStateExport{
			ObservationStartedAt: e.ObservationStartedAt, LastActiveAt: e.LastActiveAt, ActivitySeq: e.ActivitySeq,
			ActivityEpoch: e.ActivityEpoch, LastDecayAt: e.LastDecayAt,
		}
	}
	out.Inactivity.Runs = make([]lifecycle.InactivityRunExport, 0, len(policy.Runs))
	for _, e := range policy.Runs {
		out.Inactivity.Runs = append(out.Inactivity.Runs, lifecycle.InactivityRunExport{
			ID: e.ID, UserID: e.UserID, PolicyRevision: e.PolicyRevision, ActivityEpoch: e.ActivityEpoch, DueSlot: e.DueSlot,
			Action: e.Action, GeneralMilli: e.GeneralMilli, GameMilli: e.GameMilli, OperationID: e.OperationID, CreatedAt: e.CreatedAt,
		})
	}
	lake, err := a.lake.ExportUserTx(ctx, tx, r.UserID, r.DecisionNow, r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	out.LakeNotes = lifecycle.LakeNotesExport{RulesID: lake.RulesID, ProfileRevision: lake.ProfileRevision, Profile: lake.Profile}
	for _, cast := range lake.Casts {
		out.LakeNotes.Casts = append(out.LakeNotes.Casts, lifecycle.LakeCastExport{
			ID: cast.ID, SourcePeriodID: cast.SourcePeriodID, RulesID: cast.RulesID,
			Generation: cast.Generation, Revision: cast.Revision, AckTick: cast.AckTick,
			Phase: cast.Phase, Paused: cast.Paused, State: cast.State,
		})
	}
	for _, entry := range lake.Entries {
		out.LakeNotes.Entries = append(out.LakeNotes.Entries, lifecycle.LakeEntryExport{
			PeriodID: entry.PeriodID, PeriodRevision: entry.PeriodRevision, FeeMilli: entry.FeeMilli,
			OperationID: entry.OperationID, LedgerSeq: entry.LedgerSeq, CreatedAt: entry.CreatedAt,
		})
	}
	for _, exchange := range lake.Exchanges {
		out.LakeNotes.Exchanges = append(out.LakeNotes.Exchanges, lifecycle.LakeExchangeExport{
			ID: exchange.ID, Direction: string(exchange.Direction), Quantity: exchange.Quantity,
			PeriodID: exchange.PeriodID, PeriodRevision: exchange.PeriodRevision, SettingsRevision: exchange.SettingsRevision,
			SourceAmount: exchange.SourceAmount, TargetAmount: exchange.TargetAmount,
			SourceLot: exchange.SourceLot, TargetLot: exchange.TargetLot,
			OperationID: exchange.OperationID, LedgerSeq: exchange.LedgerSeq, CreatedAt: exchange.CreatedAt,
		})
	}
	cards, err := a.gacha.ExportUserTx(ctx, tx, r.UserID, a.now().Unix(), r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	out.Gacha, err = json.Marshal(cards)
	if err != nil {
		return out, err
	}
	rewardReceipts, err := a.rewards.ExportUserTx(ctx, tx, r.UserID, r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	out.Rewards, err = json.Marshal(rewardReceipts)
	if err != nil {
		return out, err
	}
	attendanceRecords, err := a.attendance.ExportUserTx(ctx, tx, r.UserID, r.DecisionNow, r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	out.Attendance, err = json.Marshal(attendanceRecords)
	if err != nil {
		return out, err
	}
	out.WhaleHaven, err = whalehaven.Export(ctx, tx, r.UserID, r.DecisionNow, r.Limit)
	if err != nil {
		return out, activityExportError(err)
	}
	skin, err := a.appearance.ExportUserTx(ctx, tx, r.UserID)
	if err != nil {
		return out, err
	}
	out.Appearance, err = json.Marshal(skin)
	return out, err
}

func activityExportError(err error) error {
	if errors.Is(err, whalehaven.ErrExportLimit) || errors.Is(err, limitedactivities.ErrExportLimit) || errors.Is(err, imageactivity.ErrExportLimit) || errors.Is(err, inactivity.ErrTooLarge) || errors.Is(err, gacha.ErrExportLimit) || errors.Is(err, rewards.ErrExportLimit) || errors.Is(err, attendance.ErrExportLimit) {
		return lifecycle.ErrTooLarge
	}
	return err
}

func (a *activityRuntime) PrepareDelete(ctx context.Context, tx *sql.Tx, r lifecycle.DeleteRequest) (lifecycle.DeleteFinalizer, error) {
	f, err := a.limited.PrepareDeleteTx(ctx, tx, r.UserID, r.DecisionNow)
	if err != nil {
		return nil, err
	}
	if _, err = a.lake.PrepareDeleteTx(ctx, tx, r.UserID, r.DecisionNow); err != nil {
		f.Abort()
		return nil, err
	}
	if err = whalehaven.CloseAccountTx(ctx, tx, r.UserID, r.DecisionNow); err != nil {
		f.Abort()
		return nil, err
	}
	if err = appearance.DeleteUserTx(ctx, tx, r.UserID); err != nil {
		f.Abort()
		return nil, err
	}
	if err = a.rewards.DeleteUserTx(ctx, tx, r.UserID); err != nil {
		f.Abort()
		return nil, err
	}
	if err = attendance.DeleteUserTx(ctx, tx, r.UserID); err != nil {
		f.Abort()
		return nil, err
	}
	if err = a.gacha.DeleteUserTx(ctx, tx, r.UserID); err != nil {
		f.Abort()
		return nil, err
	}
	if err = inactivity.DeleteTx(ctx, tx, r.UserID); err != nil {
		f.Abort()
		return nil, err
	}
	return f, nil
}

func (a *activityRuntime) RecoverBeforeListener(ctx context.Context, _ int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	if a.recovered.Load() {
		return lifecycle.WorkResult{}, nil
	}
	budget := min(time.Until(deadline), lifecycle.WorkerBudget)
	if budget <= 0 {
		return lifecycle.WorkResult{}, context.DeadlineExceeded
	}
	// Fat Fish has its own typed maintenance owner; the catalog remains the
	// shared authority for pause, ban and delete handoffs, never a second sweep.
	r, err := a.images.RecoverBeforeListener(ctx, a.now().Unix(), limit, budget)
	if err != nil {
		return r, err
	}
	budget = min(time.Until(deadline), lifecycle.WorkerBudget)
	if r.Processed == limit || budget <= 0 {
		r.More = true
		return r, nil
	}
	lake, err := a.lakeHost.RecoverModule(ctx, game.LakeNotesID, a.now().Unix(), limit-r.Processed, deadline)
	r.Processed += lake.Processed
	r.More = r.More || lake.More
	if err == nil && !r.More {
		a.recovered.Store(true)
	}
	return r, err
}

// These independent jobs each get the lifecycle coordinator's full batch budget.
type activityRetention func(context.Context, int64, int, time.Time) (lifecycle.WorkResult, error)

func (run activityRetention) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	return run(ctx, now, limit, deadline)
}

func (a *activityRuntime) retainInactivity(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	result, err := a.inactivity.Retain(ctx, now, limit, deadline, nil)
	return lifecycle.WorkResult{Processed: result.Processed, More: result.More}, err
}

func (a *activityRuntime) retainImages(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	budget := min(time.Until(deadline), lifecycle.WorkerBudget)
	if budget <= 0 {
		return lifecycle.WorkResult{}, context.DeadlineExceeded
	}
	return a.images.Retain(ctx, now, limit, budget)
}

func (a *activityRuntime) retainLakeNotes(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	result, err := a.lakeHost.RetainModule(ctx, game.LakeNotesID, now, limit, deadline)
	return lifecycle.WorkResult{Processed: result.Processed, More: result.More}, err
}
