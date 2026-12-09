package ratelimit

import (
	"container/heap"
	"container/list"
	"iter"
	"time"
)

// Recovery can add user-only events out of order. Waiting global reservations
// enter the expiry heap only at dispatch, when their accounting window starts.
type rpmExpiries []*rpmEvent

func (q rpmExpiries) Len() int           { return len(q) }
func (q rpmExpiries) Less(i, j int) bool { return q[i].expires.Before(q[j].expires) }
func (q rpmExpiries) Swap(i, j int) {
	q[i], q[j] = q[j], q[i]
	q[i].expiryIndex = i
	q[j].expiryIndex = j
}
func (q *rpmExpiries) Push(value any) {
	e := value.(*rpmEvent)
	e.expiryIndex = len(*q)
	*q = append(*q, e)
}
func (q *rpmExpiries) Pop() any {
	last := len(*q) - 1
	e := (*q)[last]
	(*q)[last] = nil
	*q = (*q)[:last]
	e.expiryIndex = -1
	return e
}

type rpmUserWindow struct{ list.List }

func (w *rpmUserWindow) count() int {
	if w == nil {
		return 0
	}
	return w.Len()
}
func (w *rpmUserWindow) events(yield func(*rpmEvent) bool) {
	if w == nil {
		return
	}
	for entry := w.Front(); entry != nil; entry = entry.Next() {
		if !yield(entry.Value.(*rpmEvent)) {
			return
		}
	}
}

func (r *RPM) addUserEventLocked(e *rpmEvent) {
	window := r.users[e.user]
	if window == nil {
		window = &rpmUserWindow{}
		r.users[e.user] = window
	}
	e.userEntry = window.PushBack(e)
	heap.Push(&r.expiries, e)
}
func (r *RPM) removeLocked(e *rpmEvent) {
	if e.expiryIndex < 0 && e.globalIndex < 0 {
		return
	}
	if e.expiryIndex >= 0 {
		heap.Remove(&r.expiries, e.expiryIndex)
	}
	if e.globalIndex >= 0 {
		last := len(r.global) - 1
		r.global[e.globalIndex] = r.global[last]
		r.global[e.globalIndex].globalIndex = e.globalIndex
		r.global[last] = nil
		r.global = r.global[:last]
		e.globalIndex = -1
	}
	if e.userEntry != nil {
		window := r.users[e.user]
		window.Remove(e.userEntry)
		e.userEntry = nil
		if window.Len() == 0 {
			delete(r.users, e.user)
		}
	}
	r.eventCount--
}
func (r *RPM) pruneLocked(now time.Time) {
	for len(r.expiries) > 0 && !r.expiries[0].expires.After(now) {
		r.removeLocked(r.expiries[0])
	}
}

func earliestRPMExpiry(events iter.Seq[*rpmEvent], now time.Time) time.Duration {
	var first time.Time
	for event := range events {
		if event.expires.After(now) && (first.IsZero() || event.expires.Before(first)) {
			first = event.expires
		}
	}
	if first.IsZero() {
		return 0
	}
	return first.Sub(now)
}

// rememberExpiry tracks the first instant a throttle entry can expire.
func rememberExpiry(first *time.Time, expires time.Time) {
	if first.IsZero() || expires.Before(*first) {
		*first = expires
	}
}
