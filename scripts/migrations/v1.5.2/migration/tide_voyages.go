package migration

import (
	"context"
	"database/sql"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/ranking"
)

// Each successful closure removes that slot from its partial index in the
// exclusive transaction. No terminal history or caller-supplied inputs enter the batch.
func retireUnfinishedVoyages(ctx context.Context, tx *sql.Tx, now int64) error {
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		return err
	}
	type ticket struct {
		user     int64
		id       string
		paidDive bool
	}
	var paidDiveAt *int64
	for _, query := range []string{
		"SELECT user_id,id,mode='endless' AND price_milli>0 FROM game_bluewhale_sessions INDEXED BY idx_bluewhale_active_user WHERE status='playing' LIMIT 64",
		"SELECT user_id,id,mode='endless' AND price_milli>0 FROM game_bluewhale_sessions INDEXED BY idx_bluewhale_sealed_user WHERE status='sealed' LIMIT 64",
	} {
		for {
			rows, err := tx.QueryContext(ctx, query)
			if err != nil {
				return err
			}
			var batch []ticket
			for rows.Next() {
				var item ticket
				if err := rows.Scan(&item.user, &item.id, &item.paidDive); err != nil {
					rows.Close()
					return err
				}
				batch = append(batch, item)
			}
			if err := errors.Join(rows.Err(), rows.Close()); err != nil {
				return err
			}
			for _, item := range batch {
				at := now
				if item.paidDive {
					if paidDiveAt == nil {
						settlementAt, err := prepareDiveRanking(ctx, tx, now)
						if err != nil {
							return err
						}
						paidDiveAt = &settlementAt
					}
					at = *paidDiveAt
				}
				if err := bluewhale.CloseVoyageForRulesChangeTx(ctx, tx, ports.Solo, item.user, item.id, at); err != nil {
					return err
				}
			}
			if len(batch) < 64 {
				break
			}
		}
	}
	return nil
}

// Paid returns record a loss through the normal settlement path. Advance the
// ranking to their shared decision time before recording any contribution.
// Free returns and cancelled tickets never enter this path.
func prepareDiveRanking(ctx context.Context, tx *sql.Tx, now int64) (int64, error) {
	var at, epoch int64
	err := tx.QueryRowContext(ctx, `SELECT max(?,coalesce((SELECT max(created_at) FROM game_bluewhale_sessions INDEXED BY idx_bluewhale_active_user WHERE status='playing' AND mode='endless' AND price_milli>0),0),
       coalesce((SELECT max(created_at) FROM game_bluewhale_sessions INDEXED BY idx_bluewhale_sealed_user WHERE status='sealed' AND mode='endless' AND price_milli>0),0)),started_at FROM game_statistics_epoch WHERE id=1`, now).Scan(&at, &epoch)
	if err != nil || at < epoch {
		return at, err
	}
	var changes int64
	if err = tx.QueryRowContext(ctx, "SELECT total_changes()").Scan(&changes); err != nil {
		return 0, err
	}
	for {
		var ready bool
		err = progressStep(ctx, "bluewhale_return_ranking", 0, "game_rank_events", func() error {
			var e error
			ready, e = ranking.AdvanceTx(ctx, tx, at)
			return e
		})
		if err != nil || ready {
			return at, err
		}
		var next int64
		if err = tx.QueryRowContext(ctx, "SELECT total_changes()").Scan(&next); err != nil {
			return 0, err
		}
		if next == changes {
			return 0, ranking.ErrCatchingUp
		}
		changes = next
	}
}
