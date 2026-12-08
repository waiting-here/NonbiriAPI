package bluewhale

import (
	"context"
	"database/sql"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func markJSON(mark *RankMark) any {
	if mark == nil {
		return nil
	}
	return string(game.ConfigJSON(mark))
}

func centis(ticks int) int { return int((int64(ticks)*100 + 30) / 60) }

func verifiedMark(r *record, result replay.Result, live bool) *RankMark {
	m := RankMark{Mode: r.Mode, Challenge: r.Challenge, Progress: 1, Centis: centis(result.Ticks), Score: result.Score}
	switch r.Mode {
	case "express", "voyage":
		if !result.Won {
			return nil
		}
	case "escort":
		if !result.Won || result.Rescued < 1 {
			return nil
		}
		m.Progress = result.Rescued
		m.Overloads = result.Overloads
		m.LossTenths = result.HullLoss
	case "bossrush", "endless":
		if result.Progress == nil || result.Progress.Progress < 1 || r.Mode == "endless" && result.Progress.Progress < 9 {
			return nil
		}
		m.Progress = result.Progress.Progress
		m.Centis = centis(result.Progress.Ticks)
		m.Score = result.Progress.Score
		m.Live = live
		if r.Mode == "bossrush" {
			m.Build = result.Build
		}
	default:
		return nil
	}
	return &m
}

func (s *Service) confirm(ctx context.Context, tx *sql.Tx, r *record, result replay.Result, action string, now int64) error {
	r.Score, r.ElapsedSeconds, r.ElapsedCentis = result.Score, result.Ticks/60, centis(result.Ticks)
	m := verifiedMark(r, result, action == "seal")
	if m == nil || r.Mark != nil && m.Progress <= r.Mark.Progress {
		return nil
	}
	alreadyRanked := r.Mark != nil
	if !r.Legacy {
		best, err := publishRank(ctx, tx, r.User, r.ID, *m, now)
		if err != nil {
			return err
		}
		r.Mark = m
		r.PersonalBest = best
		var badge string
		switch {
		case (m.Mode == "express" || m.Mode == "voyage") && m.Challenge == 10:
			badge = m.Mode + "_a10"
		case m.Mode == "bossrush" && m.Progress == 10:
			badge = "bossrush_10"
		case m.Mode == "escort" && m.Progress == 3:
			badge = "escort_3"
		}
		if badge != "" {
			if _, err := continuity.ClaimEligibilityTx(ctx, tx, r.User, continuity.GameOnboarding, badgePrefix+badge, "v1", now, nil); err != nil {
				return err
			}
		}
	}
	if alreadyRanked || r.FirstClear {
		return nil
	}
	claimed, err := continuity.ClaimEligibilityTx(ctx, tx, r.User, continuity.GameOnboarding, awardScope(r.Mode, r.Challenge), "v1", now, nil)
	if err != nil {
		return err
	}
	if claimed {
		r.FirstClear = true
		r.RewardPaid = r.RewardLimit
		r.Reward = game.FormatAmount(r.RewardPaid)
	}
	if action == "finish" {
		r.newReward = r.RewardPaid
		return nil
	}
	if r.RewardLimit == 0 {
		return nil
	}
	hold, err := db.DecodeU128(r.Hold)
	if err != nil || hold[15] == 0 {
		return host.ErrInvariant
	}
	hold[15]--
	if !claimed {
		// A prior run earned this award. The saved game can no longer need its reserved row.
		ref, err := ledger.BlueWhaleSessionReservation(r.ID)
		if err != nil {
			return err
		}
		return ledger.ReleaseReserved(ctx, tx, ref, db.U128{15: 1}, func(ctx context.Context, tx *sql.Tx) error {
			return changed(tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET ledger_rows_remaining=? WHERE id=? AND user_id=? AND status='playing' AND ledger_rows_remaining=?`, db.EncodeU128(hold), r.ID, r.User, r.Hold))
		})
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return err
	}
	return s.finance.Finish(ctx, tx, finance.SoloFinish{Meta: ledger.Meta{OperationID: op, CreatedAt: now}, SessionID: r.ID, Reward: ledger.AmountFromMilli(r.RewardPaid), Intermediate: true}, func(ctx context.Context, tx *sql.Tx, _ string) error {
		return changed(tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET ledger_rows_remaining=?,first_clear=1,reward_milli=? WHERE id=? AND user_id=? AND status='playing' AND first_clear=0 AND ledger_rows_remaining=?`, db.EncodeU128(hold), r.RewardPaid, r.ID, r.User, r.Hold))
	})
}

func saveCheckpoint(ctx context.Context, tx *sql.Tx, r record, result replay.Result, action string, digest []byte, now int64) error {
	if action == "checkpoint" {
		standard := game.ConfigJSON(StandardResult{FirstClear: r.FirstClear, Reward: r.Reward, Score: r.Score, ElapsedSeconds: r.ElapsedSeconds, ElapsedCentis: r.ElapsedCentis, PersonalBest: r.PersonalBest})
		// Keep the voyage receipt independent of later outcomes on the same ticket.
		return changed(tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET mode='endless',standard_result=?,checkpoint_hash=?,segment=segment+1,sealed_snapshot=?,resumed_at=COALESCE(resumed_at,created_at)+?,first_reward_milli=endless_reward_milli,first_clear=0,reward_milli=0,score=?,elapsed_seconds=?,elapsed_centis=?,last_request_hash=NULL WHERE id=? AND user_id=? AND status='playing' AND mode='voyage'`, string(standard), digest, string(result.Snapshot), result.SegmentTicks/60, result.BattleScore, r.ElapsedSeconds, r.ElapsedCentis, r.ID, r.User))
	}
	return changed(tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET status='sealed',score=?,elapsed_seconds=?,elapsed_centis=?,sealed_snapshot=?,sealed_at=?,last_request_hash=?,rank_mark=?,personal_best=?,first_clear=?,reward_milli=? WHERE id=? AND user_id=? AND status='playing'`, r.Score, r.ElapsedSeconds, r.ElapsedCentis, string(result.Snapshot), max(now, r.CreatedAt), digest, markJSON(r.Mark), r.PersonalBest, r.FirstClear, r.RewardPaid, r.ID, r.User))
}
