package observability

import (
	"context"
	"errors"
	"sync"
	"testing"
)

func TestRiskMinuteSaveCountsOnceInCompletionWindow(t *testing.T) {
	p := NewPerformance()
	ctx := p.Context(t.Context())
	saved := BeginRiskMinuteSave(ctx, 5, 1)
	failed := BeginRiskMinuteSave(ctx, 2, 4)
	before, http := p.drain()
	if len(before) != 1 || before[0].Active != 2 || before[0].Completed != 0 || before[0].RiskMinutes != nil || http != (HTTPPerformance{}) {
		t.Fatalf("open: %+v %+v", before, http)
	}
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() { saved(2, 1, nil) })
		group.Go(func() { failed(1, 1, errors.New("rollback")) })
	}
	group.Wait()
	rows, http := p.drain()
	if len(rows) != 1 || rows[0].Active != 0 || rows[0].Completed != 2 || rows[0].Failures != 1 || rows[0].RiskMinutes == nil || http != (HTTPPerformance{}) {
		t.Fatalf("finished: %+v %+v", rows, http)
	}
	want := RiskMinutePerformance{Observations: 7, GapInputs: 5, DirectUpdates: 2, Upserts: 2, Skipped: 1, Unconfirmed: 2, UnconfirmedGaps: 4}
	if got := *rows[0].RiskMinutes; got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	canceled, cancel := context.WithCancel(ctx)
	confirmed := BeginRiskMinuteSave(canceled, 1, 0)
	cancel()
	confirmed(1, 0, nil)
	BeginRiskMinuteSave(ctx, 0, 3)(0, 0, nil)
	next := p.Drain()
	if len(next) != 1 || next[0].Completed != 2 || next[0].Canceled != 0 || next[0].RiskMinutes == nil || *next[0].RiskMinutes != (RiskMinutePerformance{Observations: 1, DirectUpdates: 1, GapInputs: 3}) || *rows[0].RiskMinutes != want {
		t.Fatalf("next window changed saved results: %+v", next)
	}
	BeginRiskMinuteSave(nil, 1, 0)(0, 0, nil)
	BeginRiskMinuteSave(context.Background(), 1, 0)(0, 0, nil)
	BeginRiskMinuteSave(ctx, -1, 0)(0, 0, nil)
	if len(p.Drain()) != 0 {
		t.Fatal("disabled calls added a series")
	}
}
