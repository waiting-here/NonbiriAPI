package finance

import (
	"context"
	"database/sql"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func grantBlueWhaleBadge(ctx context.Context, tx *sql.Tx, user, at int64) error {
	wallet, err := ledger.UserAccount(ctx, tx, user)
	if err != nil {
		return err
	}
	id, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return err
	}
	plan, err := ledger.NewBlueWhaleBadgeReward(ledger.Meta{OperationID: id, ActorUserID: user, CreatedAt: at}, wallet.ID)
	if err != nil {
		return err
	}
	if _, err = ledger.Apply(ctx, tx, plan); err != nil {
		return err
	}
	return authz.PromoteDonationLevelTx(ctx, tx, user, at)
}
