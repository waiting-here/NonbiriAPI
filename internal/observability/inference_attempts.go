package observability

import "sync/atomic"

// The first matching range wins. Only these fixed field names reach the
// performance log, even for a nonstandard upstream response.
var retryStatuses = [...]struct {
	low, high int
	key       string
}{
	{0, 0, "no_status"},
	{200, 200, "status_200"},
	{401, 401, "status_401"},
	{403, 403, "status_403"},
	{404, 404, "status_404"},
	{429, 429, "status_429"},
	{500, 500, "status_500"},
	{502, 502, "status_502"},
	{503, 503, "status_503"},
	{400, 499, "other_4xx"},
	{500, 599, "other_5xx"},
	{100, 399, "other_status"},
}

type retryEntries [len(retryStatuses)]atomic.Int64

func (s *inferenceSample) markAttempt(previousStatus int) {
	if s.attempted.CompareAndSwap(false, true) {
		return
	}
	// Allocate the extra counters only when a second connector actually starts.
	entries := s.retryEntries.Load()
	if entries == nil {
		entries = new(retryEntries)
		if !s.retryEntries.CompareAndSwap(nil, entries) {
			entries = s.retryEntries.Load()
		}
	}
	for i, bucket := range retryStatuses {
		if previousStatus >= bucket.low && previousStatus <= bucket.high {
			entries[i].Add(1)
			return
		}
	}
	entries[0].Add(1) // No valid status.
}

func (window *InferencePerformance) addAttempts(s *inferenceSample) int64 {
	if !s.attempted.Load() {
		return 0
	}
	attempts := int64(1)
	if entries := s.retryEntries.Load(); entries != nil {
		// Use the same reads for both totals, including at a window boundary.
		for i := range entries {
			if n := entries[i].Load(); n != 0 {
				if window.RetryPreviousStatus == nil {
					window.RetryPreviousStatus = make(map[string]int64)
				}
				window.RetryPreviousStatus[retryStatuses[i].key] += n
				attempts += n
			}
		}
	}
	return attempts
}
