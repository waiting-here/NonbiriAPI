package worker

import (
	"encoding/json"
	"strings"
)

const RetentionKey = "lifecycle_retention_v1"

// RetentionFailure contains only coordinator-owned names and safe codes. The
// retention cursor records which adapters must wait for operator intervention.
type RetentionFailure struct {
	Domain string `json:"domain"`
	Code   string `json:"code"`
}

func (c Checkpoint) RetentionFailures() ([]RetentionFailure, error) {
	if c.WorkerKey != RetentionKey || c.Cursor == "" {
		return nil, nil // Earlier versions did not identify the blocked adapter.
	}
	var failures []RetentionFailure
	if len(c.Cursor) > 8192 || json.Unmarshal([]byte(c.Cursor), &failures) != nil || len(failures) == 0 || len(failures) > 64 {
		return nil, ErrInvalidCheckpoint
	}
	for _, f := range failures {
		if f.Domain == "" || len(f.Domain) > 64 || strings.Trim(f.Domain, "abcdefghijklmnopqrstuvwxyz_0123456789") != "" {
			return nil, ErrInvalidCheckpoint
		}
		switch f.Code {
		case string(ErrorInvariant), string(ErrorRetryable), string(ErrorDBBusy), "deadline_exceeded":
		default:
			return nil, ErrInvalidCheckpoint
		}
	}
	return failures, nil
}

func (c Checkpoint) LifecycleStatus() string {
	switch {
	case c.LastError == ErrorNone:
		return "scheduled"
	case c.NextAttemptAt == maxUnix:
		return "blocked"
	case c.NextAttemptAt == 0:
		return "queued"
	case c.LastError == ErrorInvariant && c.WorkerKey == RetentionKey && c.Cursor != "":
		return "partially_blocked"
	default:
		return "retrying"
	}
}
