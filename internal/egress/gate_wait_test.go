package egress

import (
	"context"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

func TestGateWaitsClassifyFirstBlockAcrossLimitChanges(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const origin = "https://one.example"
		g, err := NewGate(ConcurrencyLimits{Global: 2, PerEndpoint: 1})
		if err != nil {
			t.Fatal(err)
		}
		var recorder GateWaitRecorder
		ctx := WithGateWaitRecorder(t.Context(), &recorder)
		held, err := g.Acquire(ctx, origin)
		if err != nil {
			t.Fatal(err)
		}
		done, cancel := context.WithCancel(ctx)
		cancel()
		if _, err := g.Acquire(done, origin); err != context.Canceled {
			t.Fatal(err)
		}
		if got := recorder.Snapshot(); got != (GateWaits{}) {
			t.Fatal(got)
		}

		// Only the alias is full at first. A wakeup changes the reason, but
		// the caller is still waiting for the same permit.
		go func() {
			time.Sleep(2 * time.Second)
			if err := g.SetLimits(ConcurrencyLimits{Global: 1, PerEndpoint: 1}); err != nil {
				t.Error(err)
			}
			time.Sleep(3 * time.Second)
			held.Release()
		}()
		permit, err := g.acquireAliases(ctx, "https://two.example", "https://ONE.example:443")
		if err != nil {
			t.Fatal(err)
		}
		defer permit.Release()
		if got := recorder.Snapshot(); got != (GateWaits{EndpointOnly: 1, Elapsed: 5 * time.Second}) {
			t.Fatal(got)
		}
		timeout, stop := context.WithTimeout(ctx, 2*time.Second)
		defer stop()
		if _, err := g.Acquire(timeout, "https://three.example"); err != context.DeadlineExceeded {
			t.Fatal(err)
		}
		wait, interrupt := context.WithCancel(ctx)
		go func() {
			time.Sleep(500 * time.Millisecond)
			interrupt()
		}()
		if _, err := g.Acquire(wait, origin); err != context.Canceled {
			t.Fatal(err)
		}
		want := GateWaits{EndpointOnly: 1, GlobalOnly: 1, Both: 1, Interrupted: 2, Elapsed: 7500 * time.Millisecond}
		if got := recorder.Snapshot(); got != want {
			t.Fatalf("got %+v, want %+v", got, want)
		}
		permit.Release()
		if n, peak, limit := g.SampleGlobal(); n != 0 || peak != 1 || limit != 1 {
			t.Fatal(n, peak, limit)
		}
	})
}

func TestGateWaitsConcurrentCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const endpoint = "https://one.example"
		g, err := NewGate(ConcurrencyLimits{Global: 1, PerEndpoint: 1})
		if err != nil {
			t.Fatal(err)
		}
		held, err := g.Acquire(t.Context(), endpoint)
		if err != nil {
			t.Fatal(err)
		}
		defer held.Release()
		var recorder GateWaitRecorder
		ctx, cancel := context.WithCancel(WithGateWaitRecorder(t.Context(), &recorder))
		defer cancel()
		const n = 32
		var workers sync.WaitGroup
		for range n {
			workers.Go(func() {
				if _, err := g.Acquire(ctx, endpoint); err != context.Canceled {
					t.Error(err)
				}
				if sample := recorder.Snapshot(); sample.Both != sample.Interrupted || sample.Elapsed != time.Duration(sample.Both)*time.Second {
					t.Errorf("partial update: %+v", sample)
				}
			})
		}
		synctest.Wait()
		time.Sleep(time.Second)
		if got := recorder.Snapshot(); got != (GateWaits{}) {
			t.Fatal(got)
		}
		cancel()
		workers.Wait()
		if got := recorder.Snapshot(); got != (GateWaits{Both: n, Interrupted: n, Elapsed: n * time.Second}) {
			t.Fatal(got)
		}
	})
}
