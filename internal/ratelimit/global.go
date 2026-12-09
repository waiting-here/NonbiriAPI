package ratelimit

import (
	"context"
	"crypto/rand"
	"slices"
	"time"
)

// ReserveGlobal participates in the same global window as inference without
// applying or consuming a personal window. A waiting global reservation stays
// active until dispatch or release; its counting window starts at dispatch.
func (r *RPM) ReserveGlobal(ctx context.Context) (*RPMReservation, RPMDecision, error) {
	if r == nil || ctx == nil {
		return nil, RPMDecision{}, ErrInvalidConfig
	}
	if err := ctx.Err(); err != nil {
		return nil, RPMDecision{}, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil, RPMDecision{}, ErrClosed
	}
	now := r.clock.Now()
	r.pruneLocked(now)
	decision := RPMDecision{Allowed: true, Reason: RPMAllowed, GlobalCount: len(r.global), GlobalLimit: r.limits.GlobalLimit}
	if len(r.global) >= r.limits.GlobalLimit {
		decision.Allowed = false
		decision.Reason = RPMGlobalLimit
		decision.RetryAfter = r.globalRetryAfterLocked(now)
		return nil, decision, nil
	}
	if r.eventCount >= r.maxEvents {
		decision.Allowed = false
		decision.Reason = RPMCapacity
		return nil, decision, ErrCapacity
	}
	event := &rpmEvent{globalIndex: len(r.global), expiryIndex: -1, id: rand.Text(), at: now, expires: now.Add(r.window), globalOnly: true}
	event.state.Store(uint32(rpmEventActive))
	r.global = append(r.global, event)
	r.globalPeak = max(r.globalPeak, len(r.global))
	r.eventCount++
	r.waitingGlobal++
	decision.GlobalCount++
	event.decision = decision
	return &RPMReservation{limiter: r, event: event}, decision, nil
}

func (r *RPM) globalRetryAfterLocked(now time.Time) time.Duration {
	if r.waitingGlobal == 0 && len(r.expiries) > 0 && r.expiries[0].globalIndex >= 0 {
		return r.expiries[0].expires.Sub(now)
	}
	// Imported user-only facts do not delay global retries. Waiting global
	// reservations retain their existing advisory retry deadline.
	return earliestRPMExpiry(slices.Values(r.global), now)
}
