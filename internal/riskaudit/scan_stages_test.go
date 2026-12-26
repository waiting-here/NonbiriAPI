package riskaudit

import (
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

func TestScanStagesCountEmptySelectionAndExpiryOnce(t *testing.T) {
	f := newAuditFixture(t)
	actor := Actor{Admin: true, UserID: f.admin}
	scanRuleFixture(t, f)
	user := f.user(1)
	f.source(user, "self", "192.0.2.10", "direct_peer", "Example/1", "model", "success", 0)
	perf := observability.NewPerformance()
	ctx := perf.Context(t.Context())
	check := func(want map[string]int) {
		t.Helper()
		for _, row := range perf.Drain() {
			if !strings.HasPrefix(row.Route, "risk_scan.") {
				continue
			}
			if want[row.Route] == 0 || int(row.Completed) != want[row.Route] || row.Active != 0 || row.Failures != 0 || row.Canceled != 0 {
				t.Fatalf("unexpected scan stage %+v, remaining %v", row, want)
			}
			delete(want, row.Route)
		}
		if len(want) != 0 {
			t.Fatalf("missing stages %v", want)
		}
	}
	for _, kind := range []string{"user_ips", "shared_ips", "users", "client_hits"} {
		input := scanInput("stage_measurement_" + kind)
		input.ScanKind = kind
		scan, err := f.repository.CreateScan(ctx, actor, input)
		if err != nil || scan.State != "queued" {
			t.Fatal(kind, scan.State, err)
		}
		batches := 2 // One group followed by a successful empty lookup.
		if kind == "client_hits" {
			batches = 1 // The short candidate batch finishes the task.
		}
		for range batches {
			if progress, err := f.repository.ProcessScanBatch(ctx); err != nil || !progress {
				t.Fatal(kind, progress, err)
			}
		}
		if progress, err := f.repository.ProcessScanBatch(ctx); err != nil || progress {
			t.Fatal(kind, progress, err)
		}
		prefix := "risk_scan." + kind + "."
		check(map[string]int{prefix + "next": batches, prefix + "group": 1, prefix + "checkpoint": batches})
	}
	f.now += int64(ScanLifetime/time.Second) - 1
	if _, err := f.repository.CleanupScans(ctx); err != nil {
		t.Fatal(err)
	}
	check(nil)
	f.now++
	if result, err := f.repository.CleanupScans(ctx); err != nil || result.Processed == 0 {
		t.Fatal(result, err)
	}
	check(map[string]int{"risk_scan.expiry": 1})
}
