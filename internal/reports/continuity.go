package reports

import (
	"context"
	"database/sql"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/reports/ratekey"
)

func (keys *reportKeys) identityRateDigest(key continuity.Key) ([32]byte, error) {
	if keys == nil {
		return [32]byte{}, ErrUnavailable
	}
	keys.mu.RLock()
	defer keys.mu.RUnlock()
	if keys.closed {
		return [32]byte{}, ErrClosed
	}
	return ratekey.Account(keys.rate[:], key[:]), nil
}

func (repository *Repository) accountRateTx(ctx context.Context, tx *sql.Tx, userID int64) ([32]byte, error) {
	key, err := continuity.BoundKeyTx(ctx, tx, userID)
	if err != nil {
		return [32]byte{}, err
	}
	return repository.keys.identityRateDigest(key)
}
