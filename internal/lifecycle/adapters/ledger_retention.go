package adapters

import (
	"context"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

type LedgerRetention struct{ store *db.Store }

func NewLedgerRetention(store *db.Store) *LedgerRetention {
	return &LedgerRetention{store: store}
}

func (a *LedgerRetention) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (lifecycle.WorkResult, error) {
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	result, err := ledger.RetainDetails(ctx, a.store, now, limit)
	if errors.Is(err, ledger.ErrInvariant) {
		return lifecycle.WorkResult{}, errors.Join(lifecycle.ErrInvariant, err)
	}
	return lifecycle.WorkResult{Processed: result.Processed, More: result.More}, err
}
