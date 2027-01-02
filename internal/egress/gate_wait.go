package egress

import (
	"context"
	"sync/atomic"
	"time"
)

type gateWaitKey struct{}

// GateWaitRecorder accumulates completed permit waits for one request.
// The zero value is ready to use. Never retain an endpoint or a context.
type GateWaitRecorder struct {
	waits atomic.Pointer[GateWaits]
}

// GateWaits classifies each blocked acquisition by the limits it hit first.
// Interrupted waits are included in both the classification and duration.
type GateWaits struct {
	GlobalOnly, EndpointOnly, Both int64
	Interrupted                    int64
	Elapsed                        time.Duration
}

func (w GateWaits) Count() int64 {
	return w.GlobalOnly + w.EndpointOnly + w.Both
}

// WithGateWaitRecorder enables wait accounting without changing permit limits.
func WithGateWaitRecorder(ctx context.Context, recorder *GateWaitRecorder) context.Context {
	return context.WithValue(ctx, gateWaitKey{}, recorder)
}

func (r *GateWaitRecorder) Snapshot() GateWaits {
	if current := r.waits.Load(); current != nil {
		return *current
	}
	return GateWaits{}
}

func (r *GateWaitRecorder) add(globalFull, endpointFull, interrupted bool, elapsed time.Duration) {
	for {
		prev := r.waits.Load()
		var next GateWaits
		if prev != nil {
			next = *prev
		}
		switch {
		case globalFull && endpointFull:
			next.Both++
		case globalFull:
			next.GlobalOnly++
		default:
			next.EndpointOnly++
		}
		if interrupted {
			next.Interrupted++
		}
		next.Elapsed += elapsed
		if r.waits.CompareAndSwap(prev, &next) {
			return
		}
	}
}
