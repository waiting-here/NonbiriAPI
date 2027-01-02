package riskaudit

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

func TestMinutePerformanceFollowsTransactionOutcome(t *testing.T) {
	f := newAuditFixture(t)
	p := observability.NewPerformance()
	ctx := observability.WorkerContext(p.Context(t.Context()), "risk_collection")
	first := Minute{Epoch: "synthetic-private-epoch", UserID: f.user(1), Minute: f.now - 120, Kind: "total", RPMCommitted: 1, RPMLimit: 10, ConcurrencyLimit: 1, ConfigRevision: 1, UpdatedAt: f.now - 90}
	newer := first
	newer.RPMCommitted++
	newer.UpdatedAt++
	other := newer
	other.Kind = "self"
	gap := Gap{Epoch: first.Epoch, Minute: first.Minute, Reason: "restart", LostCount: 37}
	// The rejected batch must not contribute either the direct update or the gap.
	if err := f.repository.SaveMinutes(ctx, []Minute{first}, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.repository.SaveMinutes(ctx, []Minute{newer, {}}, []Gap{gap}); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	// The stale total skips both attempts. The final item takes the upsert path
	// even though all three observations address the same physical row.
	if err := f.repository.SaveMinutes(ctx, []Minute{newer, first, other}, []Gap{gap}); err != nil {
		t.Fatal(err)
	}
	canceled, stop := context.WithCancel(ctx)
	stop()
	if err := f.repository.SaveMinutes(canceled, []Minute{first}, nil); err == nil {
		t.Fatal("accepted a canceled batch")
	}
	f.checkMinutes(1, 1, 0, 0)
	var losses int
	if err := f.store.DB().QueryRow("SELECT SUM(lost_count) FROM risk_audit_gaps WHERE reason='restart'").Scan(&losses); err != nil || losses != 37 {
		t.Fatal(losses, err)
	}
	rows := p.Drain()
	if len(rows) != 1 || rows[0].Route != "operation.risk_minutes" || rows[0].Completed != 4 || rows[0].Canceled != 1 || rows[0].Failures != 1 || rows[0].ServerErrors != 0 {
		t.Fatalf("batch results: %+v", rows)
	}
	data, err := json.Marshal(rows[0])
	if err != nil || strings.Contains(string(data), first.Epoch) {
		t.Fatal("unexpected minute telemetry", err)
	}
	var out struct {
		Counts map[string]int64 `json:"risk_minutes"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}
	want := map[string]int64{"observations": 7, "gap_inputs": 2, "direct_updates": 1, "upserts": 2, "skipped": 1, "unconfirmed": 3, "unconfirmed_gaps": 1}
	if !reflect.DeepEqual(out.Counts, want) {
		t.Fatalf("outcome counts %v, want %v", out.Counts, want)
	}
}
