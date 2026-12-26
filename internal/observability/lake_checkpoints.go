package observability

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
)

// LakeCheckpointPerformance covers only POSTs to the checkpoint endpoint, a
// subset of the existing lake-notes row. Conflict reasons partition its 409s.
// Successful read-only replies exclude ordinary terminal settlements.
type LakeCheckpointPerformance struct {
	Completed       int64            `json:"completed"`
	Conflicts       int64            `json:"conflicts"`
	Reasons         map[string]int64 `json:"reasons,omitempty"`
	ClockLeadTicks  map[string]int64 `json:"clock_lead_ticks,omitempty"`
	Stopped         int64            `json:"stopped,omitempty"`
	ReadOnlyReplays int64            `json:"readonly_replays,omitempty"`
}

type LakeDecision uint32

const (
	LakeReceiptConflict LakeDecision = iota + 1
	LakeControlChanged
	LakeEnded
	LakePaused
	LakeDiscontinuous
	lakeAheadUpToSix
	lakeAheadUpToSixty
	lakeAheadOverSixty
	LakeReplayChanged
	LakeStopped
	LakeReadOnlyReplay
)

type checkpointKey struct{}
type checkpointSample struct {
	decision atomic.Uint32
}

func isCheckpoint(path string) bool {
	tail, ok := strings.CutPrefix(path, "/api/games/lake-notes/casts/")
	if !ok {
		return false
	}
	id, action, _ := strings.Cut(tail, "/")
	return id != "" && action == "checkpoint"
}

// MarkLakeDecision supplies a possible reason, never a separate counter.
// The outer HTTP handler assigns exactly one outcome in the completion window.
func MarkLakeDecision(ctx context.Context, decision LakeDecision) {
	if sample, ok := ctx.Value(checkpointKey{}).(*checkpointSample); ok {
		sample.decision.Store(uint32(decision))
	}
}

// MarkLakeClockLead buckets only the excess beyond the allowed progress.
// At 60 ticks per second the boundaries are 100 ms and one second.
// Keep the bucket and the decision together until the final HTTP status is known.
func MarkLakeClockLead(ctx context.Context, ticks uint64) {
	switch {
	case ticks == 0:
		return
	case ticks <= 6:
		MarkLakeDecision(ctx, lakeAheadUpToSix)
	case ticks <= 60:
		MarkLakeDecision(ctx, lakeAheadUpToSixty)
	default:
		MarkLakeDecision(ctx, lakeAheadOverSixty)
	}
}

func (s *performanceSeries) addCheckpoint(status int, sample *checkpointSample) {
	if s.lake == nil {
		s.lake = &LakeCheckpointPerformance{}
	}
	window := s.lake
	window.Completed++
	decision := LakeDecision(sample.decision.Load())
	switch status {
	case http.StatusConflict:
		window.Conflicts++
		if window.Reasons == nil {
			window.Reasons = make(map[string]int64)
		}
		reason := "other"
		var lead string
		switch decision {
		case LakeReceiptConflict:
			reason = "receipt"
		case LakeControlChanged:
			reason = "changed"
		case LakeEnded:
			reason = "ended"
		case LakePaused:
			reason = "paused"
		case LakeDiscontinuous:
			reason = "input"
		case lakeAheadUpToSix:
			lead = "one_to_six"
		case lakeAheadUpToSixty:
			lead = "seven_to_sixty"
		case lakeAheadOverSixty:
			lead = "over_sixty"
		case LakeReplayChanged:
			reason = "replay_changed"
		}
		if lead != "" {
			reason = "clock"
			if window.ClockLeadTicks == nil {
				window.ClockLeadTicks = make(map[string]int64)
			}
			window.ClockLeadTicks[lead]++
		}
		window.Reasons[reason]++
	case http.StatusOK:
		switch decision {
		case LakeStopped:
			window.Stopped++
		case LakeReadOnlyReplay:
			window.ReadOnlyReplays++
		}
	}
}
