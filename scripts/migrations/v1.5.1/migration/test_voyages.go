package migration

import (
	"context"
	"database/sql"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

// The test release has no transferable recording. Settle its outstanding tickets
// under the same cancellation and expiry rules as the service, inside the upgrade.
func closeTestVoyages(ctx context.Context, tx *sql.Tx, now int64) error {
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		return err
	}
	for {
		var id string
		var createdAt, expiresAt int64
		err := tx.QueryRowContext(ctx,
			"SELECT id,created_at,expires_at FROM game_bluewhale_sessions WHERE status='playing' ORDER BY expires_at,id LIMIT 1").Scan(&id, &createdAt, &expiresAt)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		at := max(now, createdAt)
		cancelled := at < expiresAt
		status := "abandoned"
		if cancelled {
			status = "cancelled"
		}
		op, err := db.GenerateOpaqueID("op_")
		if err != nil {
			return err
		}
		err = ports.Solo.Finish(ctx, tx, finance.SoloFinish{
			Meta: ledger.Meta{OperationID: op, CreatedAt: at}, SessionID: id, Cancelled: cancelled,
		}, func(ctx context.Context, tx *sql.Tx, operation string) error {
			_, err := tx.ExecContext(ctx, "UPDATE game_bluewhale_sessions SET status=?,terminal_at=?,terminal_operation_id=NULLIF(?,''),ledger_rows_remaining=zeroblob(16),last_request_hash=NULL WHERE id=? AND status='playing'", status, at, operation, id)
			return err
		})
		if err != nil {
			return err
		}
	}
}
