package ratelimit

import (
	"context"
	"testing"
	"time"
)

func TestGlobalOnlySharesWindowWithoutPersonalBucketAndStartsAtDispatch(t *testing.T) {
	clock := newFakeClock()
	config := rpmTestConfig()
	config.GlobalLimit = 2
	config.PerUserLimit = 1
	config.MaxUserKeys = 1
	limiter, err := NewRPM(config, WithClock(clock))
	if err != nil {
		t.Fatal(err)
	}
	defer limiter.Close()
	first, decision, err := limiter.ReserveGlobal(context.Background())
	if err != nil || !decision.Allowed {
		t.Fatal(decision, err)
	}
	user, decision, err := limiter.Reserve(context.Background(), "person")
	if err != nil || !decision.Allowed {
		t.Fatal("global request consumed user bucket", decision, err)
	}
	if next, decision, err := limiter.ReserveGlobal(context.Background()); err != nil || next != nil || decision.Reason != RPMGlobalLimit {
		t.Fatal("separate global counter", decision, err)
	}
	user.Release()
	clock.Advance(20 * time.Second)
	held, decision, err := limiter.ReserveGlobal(context.Background())
	if err != nil || held == nil || decision.GlobalCount != 2 {
		t.Fatal("pruning removed a still-waiting global call", decision, err)
	}
	if third, decision, err := limiter.ReserveGlobal(context.Background()); err != nil || third != nil || decision.Reason != RPMGlobalLimit {
		t.Fatal("expired provisional deadline bypassed cap", decision, err)
	}
	held.Release()

	if current, _, _ := limiter.SampleGlobal(); current != 1 {
		t.Fatal("waiting reservation expired before dispatch", current)
	}
	first.Commit()
	clock.Advance(9 * time.Second)
	if current, _, _ := limiter.SampleGlobal(); current != 1 {
		t.Fatal("window did not start at dispatch", current)
	}
	clock.Advance(2 * time.Second)
	if current, _, _ := limiter.SampleGlobal(); current != 0 {
		t.Fatal("dispatched hit never expired", current)
	}
}

func TestGlobalRetryDeadlineWithImportedUserAndWaitingDispatch(t *testing.T) {
	clock := newFakeClock()
	cfg := rpmTestConfig()
	cfg.GlobalLimit = 2
	r, err := NewRPM(cfg, WithClock(clock))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	wait, d, err := r.ReserveGlobal(t.Context())
	if err != nil || !d.Allowed {
		t.Fatal(d, err)
	}
	clock.Advance(2 * time.Second)
	if d, err := r.Record("person"); err != nil || !d.Allowed {
		t.Fatal(d, err)
	}
	now := clock.Now()
	if err := r.MergeUser("recovered", []WindowFact{{ID: "user-only", At: now.Add(-9 * time.Second), Expires: now.Add(time.Second)}}); err != nil {
		t.Fatal(err)
	}
	check := func(want time.Duration) {
		t.Helper()
		_, d, err := r.ReserveGlobal(t.Context())
		if err != nil || d.Allowed || d.Reason != RPMGlobalLimit || d.RetryAfter != want {
			t.Fatal(d, err, want)
		}
	}
	check(8 * time.Second)
	clock.Advance(8 * time.Second)
	check(2 * time.Second)
	if !wait.Commit() {
		t.Fatal("dispatch failed")
	}
	check(2 * time.Second)
	clock.Advance(2 * time.Second)
	h, d, err := r.ReserveGlobal(t.Context())
	if err != nil || !d.Allowed {
		t.Fatal(d, err)
	}
	h.Release()
}
