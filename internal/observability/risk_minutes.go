package observability

import (
	"context"
	"errors"
	"sync"
	"time"
)

// RiskMinutePerformance counts inputs, not users or physical rows. One row
// can receive observations of several kinds. An upsert may update a row.
// Gap inputs count supplied entries, excluding any gaps produced by triggers.
type RiskMinutePerformance struct {
	Observations    int64 `json:"observations"`
	GapInputs       int64 `json:"gap_inputs"`
	DirectUpdates   int64 `json:"direct_updates"`
	Upserts         int64 `json:"upserts"`
	Skipped         int64 `json:"skipped"`
	Unconfirmed     int64 `json:"unconfirmed"`
	UnconfirmedGaps int64 `json:"unconfirmed_gaps"`
}

func (s *performanceSeries) addRiskMinutes(b RiskMinutePerformance) {
	if s.riskMinutes == nil {
		s.riskMinutes = &RiskMinutePerformance{}
	}
	t := s.riskMinutes
	t.Observations += b.Observations
	t.GapInputs += b.GapInputs
	t.DirectUpdates += b.DirectUpdates
	t.Upserts += b.Upserts
	t.Skipped += b.Skipped
	t.Unconfirmed += b.Unconfirmed
	t.UnconfirmedGaps += b.UnconfirmedGaps
}

// BeginRiskMinuteSave includes connection waits. Count the inputs and their
// outcomes together in the completion window, after commit or rollback.
func BeginRiskMinuteSave(ctx context.Context, observations, gaps int) func(direct, skipped int, err error) {
	var p *Performance
	if ctx != nil {
		p, _ = ctx.Value(performanceContextKey{}).(*Performance)
	}
	if p == nil || observations < 0 || gaps < 0 {
		return func(int, int, error) {}
	}
	started := time.Now()
	finish := p.beginSample(performanceKey{"operation.risk_minutes", ""})
	var once sync.Once
	return func(direct, skipped int, err error) {
		once.Do(func() {
			v := RiskMinutePerformance{Observations: int64(observations), GapInputs: int64(gaps)}
			if err != nil || direct < 0 || skipped < 0 || direct > observations-skipped {
				v.Unconfirmed = v.Observations
				v.UnconfirmedGaps = v.GapInputs
			} else {
				v.DirectUpdates = int64(direct)
				v.Skipped = int64(skipped)
				v.Upserts = int64(observations - direct - skipped)
			}
			// Cancellation after a confirmed commit does not undo that commit.
			canceled := err != nil && (ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded))
			finish(time.Since(started), 0, performanceResult{riskMinutes: &v, failed: err != nil && !canceled, canceled: canceled})
		})
	}
}
