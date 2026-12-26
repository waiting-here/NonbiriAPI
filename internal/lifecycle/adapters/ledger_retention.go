package adapters

import (
	"context"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

type LedgerRetention struct {
	store    *db.Store
	requests claim.TerminalRetention
}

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
	if err != nil {
		return lifecycle.WorkResult{}, err
	}
	// Drain newly eligible details and rechecks before scanning another
	// request page. This also bounds the queue during a historical catch-up.
	if result.Processed > 0 {
		work := observability.LedgerDue
		if result.Rechecked {
			work = observability.LedgerRecheck
		}
		return lifecycle.WorkResult{Processed: result.Processed, More: true, LedgerWork: work}, nil
	}
	requestCtx := observability.RetentionWriterContext(ctx, "terminal_requests")
	page, err := a.requests.Retain(requestCtx, a.store.DB(), now, limit)
	if errors.Is(err, claim.ErrInvariant) {
		return lifecycle.WorkResult{}, errors.Join(lifecycle.ErrInvariant, err)
	}
	return lifecycle.WorkResult{Processed: page.Scanned, More: page.More, LedgerWork: observability.TerminalRequestScan}, err
}
