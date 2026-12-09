package migration

import (
	"context"
	"database/sql"
	"github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/ddl"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory"
	"time"
)

func retireLikes(ctx context.Context, tx *sql.Tx, apply bool) error {
	if apply {
		if _, err := tx.ExecContext(ctx, ddl.RecordedLikesSQL); err != nil {
			return err
		}
	}
	var has bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_duel_catalogs WHERE game_key='likes')`).Scan(&has); err != nil {
		return err
	}
	if !has {
		return nil
	}
	rules, err := likeshistory.NewRules()
	if err != nil {
		return err
	}
	port, err := finance.ForModule("likes")
	if err != nil {
		return err
	}
	return duel.RetireLikesRecords(ctx, tx, rules, port.Duel, time.Now().Unix(), apply)
}
