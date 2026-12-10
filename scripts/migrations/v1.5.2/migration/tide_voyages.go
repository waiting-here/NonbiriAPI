package migration

import (
	"context"
	"database/sql"

	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
)

// Page through the two live slot indexes. Old results and unexpired A0–A4
// saves can outnumber the tickets that need a refund by orders of magnitude.
func retireAdvancedVoyages(ctx context.Context, tx *sql.Tx, now int64) error {
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		return err
	}
	type ticket struct {
		user int64
		id   string
	}
	for _, live := range []string{"status='playing'", "status='sealed'"} {
		var after ticket
		for {
			rows, err := tx.QueryContext(ctx, `SELECT user_id,id FROM game_bluewhale_sessions WHERE `+live+
				` AND challenge>=5 AND (user_id,id)>(?,?) ORDER BY user_id,id LIMIT 64`, after.user, after.id)
			if err != nil {
				return err
			}
			var page []ticket
			for rows.Next() {
				var item ticket
				if err := rows.Scan(&item.user, &item.id); err != nil {
					rows.Close()
					return err
				}
				page = append(page, item)
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return err
			}
			if err := rows.Close(); err != nil {
				return err
			}
			for _, item := range page {
				if err := bluewhale.CancelVoyageTx(ctx, tx, ports.Solo, item.user, item.id, "tide_rules_changed", now); err != nil {
					return err
				}
			}
			if len(page) < 64 {
				break
			}
			after = page[len(page)-1]
		}
	}
	return nil
}
