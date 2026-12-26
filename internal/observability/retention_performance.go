package observability

// LedgerWork identifies the kind of unit returned by the ledger adapter.
// It does not name a request or imply that the item was deleted.
type LedgerWork uint8

const (
	LedgerDue LedgerWork = iota + 1
	LedgerRecheck
	TerminalRequestScan
)

// RetentionBatch describes one adapter call and any resulting change to the
// next limit. A zero limit means cancellation before the adapter ran.
type RetentionBatch struct {
	Limit, Processed                          int
	Accepted                                  bool
	LedgerWork                                LedgerWork
	BudgetMiss, BudgetCut, WaitCap, GrowthCap bool
}

// RetentionPerformance counts individual batches in the window they finish.
// The enclosing row still counts a domain once per sweep.
type RetentionPerformance struct {
	Batches      int64 `json:"batches"`
	LimitSum     int64 `json:"limit_sum"`
	Accepted     int64 `json:"accepted"`
	Processed    int64 `json:"processed"`
	BudgetMisses int64 `json:"budget_misses,omitempty"`
	BudgetCuts   int64 `json:"budget_cuts,omitempty"`
	WaitCaps     int64 `json:"wait_caps,omitempty"`
	GrowthCaps   int64 `json:"growth_caps,omitempty"`
	Due          int64 `json:"ledger_due,omitempty"`
	Rechecked    int64 `json:"ledger_rechecked,omitempty"`
	Scanned      int64 `json:"terminal_scanned,omitempty"`
}

func (s *performanceSeries) addRetention(b RetentionBatch) {
	if b.Limit <= 0 {
		return
	}
	if s.retention == nil {
		s.retention = &RetentionPerformance{}
	}
	r := s.retention
	r.Batches++
	r.LimitSum += int64(b.Limit)
	if b.BudgetMiss {
		r.BudgetMisses++
	}
	if b.BudgetCut {
		r.BudgetCuts++
	}
	if b.WaitCap {
		r.WaitCaps++
	}
	if b.GrowthCap {
		r.GrowthCaps++
	}
	if !b.Accepted {
		return
	}
	r.Accepted++
	r.Processed += int64(b.Processed)
	switch b.LedgerWork {
	case LedgerDue:
		r.Due += int64(b.Processed)
	case LedgerRecheck:
		r.Rechecked += int64(b.Processed)
	case TerminalRequestScan:
		r.Scanned += int64(b.Processed)
	}
}
