package observability

import (
	"context"
	"sync/atomic"
)

type DrawDecision uint8

const (
	DrawCommitted DrawDecision = iota + 1
	DrawReplayed
	DrawTickets
	DrawClosed
	DrawOther
)

type drawKey struct{}
type drawSample struct {
	bucket atomic.Pointer[string]
}

// MarkGachaDraw records at most one service result per POST. Only fixed
// aggregate labels cross this boundary. The HTTP wrapper owns the window.
func MarkGachaDraw(ctx context.Context, quantity int, decision DrawDecision) {
	sample, _ := ctx.Value(drawKey{}).(*drawSample)
	if sample == nil || (quantity != 1 && quantity != 10) {
		return
	}
	prefix := "single."
	if quantity == 10 {
		prefix = "ten."
	}
	suffix := "other"
	switch decision {
	case DrawCommitted:
		suffix = "committed"
	case DrawReplayed:
		suffix = "replayed"
	case DrawTickets:
		suffix = "tickets"
	case DrawClosed:
		suffix = "closed"
	}
	bucket := prefix + suffix
	sample.bucket.CompareAndSwap(nil, &bucket)
}
