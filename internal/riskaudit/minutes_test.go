package riskaudit

import (
	"reflect"
	"sync"
	"testing"
)

func TestRiskMinuteCategoriesHaveIndependentClocksAndPageOrder(t *testing.T) {
	ctx := t.Context()
	f := newAuditFixture(t)
	user := f.user(1)
	start := f.now - 120
	makeValue := func(kind string, n int64) Minute {
		return Minute{Epoch: "active", UserID: user, Minute: start, Kind: kind,
			RPMCommitted: n, RPMReleased: n + 1, RPMPending: n + 2, RPMDenied: n + 3, ConcurrencyDenied: n + 4,
			OccupancyMillis: n + 5, Peak: int(n + 6), ConcurrencyLimit: 3, Coverage: int(n + 7),
			ConfigRevision: n + 8, UpdatedAt: start + n}
	}
	read := func(kind string, limit int, more bool, want ...Minute) {
		t.Helper()
		tx, err := f.store.DB().BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		got, truncated, err := readMinutePage(ctx, tx, []int64{user}, Window{From: start, To: f.now, Kind: kind}, limit)
		if err != nil || truncated != more || len(got) != len(want) || len(want) > 0 && !reflect.DeepEqual(got, want) {
			t.Fatalf("kind=%s, limit=%d, got=%+v, more=%t, want=%+v, err=%v", kind, limit, got, truncated, want, err)
		}
	}
	self := makeValue("self", 20)
	// The collector can split categories across transactions and flush a
	// category before the total. Unselected categories must not use a slot
	// in the logical page or imply a complete observation.
	if err := f.repository.SaveMinutes(ctx, []Minute{self}, nil); err != nil {
		t.Fatal(err)
	}
	read("total", 1, false)
	read("charity", 1, false)
	read("self", 1, false, self)

	total, charity, unknown := makeValue("total", 100), makeValue("charity", 25), makeValue("unclassified", 5)
	zero := int64(0)
	total.SaturationMicrosMillis = &zero
	late := makeValue("self", 30)
	updates := []Minute{total, charity, unknown, late, makeValue("self", 15), makeValue("charity", 1)}
	var wg sync.WaitGroup
	for _, item := range updates {
		wg.Go(func() {
			if err := f.repository.SaveMinutes(ctx, []Minute{item}, nil); err != nil {
				t.Errorf("%s: %v", item.Kind, err)
			}
		})
	}
	wg.Wait()
	f.checkMinutes(1, 1, 0, 0)
	read("", 1, false, total)
	read("self", 2, false, late, total)
	read("self", 1, true, late)
	read("charity", 2, false, charity, total)
	read("unclassified", 1, true, total)
	read("unclassified", 2, false, total, unknown)

	// An equal-clock correction replaces only that observation. A new epoch
	// remains separate even with exactly the same timestamp.
	charity.RPMLimit = 60
	restarted := total
	restarted.Epoch = "restarted"
	if err := f.repository.SaveMinutes(ctx, []Minute{restarted, charity, self}, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(2, 2, 0, 0)
	read("charity", 3, false, charity, total, restarted)
	read("self", 2, true, late, total)
	read("unclassified", 3, false, total, unknown, restarted)
	f.exec("DELETE FROM users WHERE id=?", user)
	if err := f.repository.SaveMinutes(ctx, updates, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(0, 0, 0, 0)
}

// A scan freezes source IDs. The live user list uses the same order and
// half-open window while seeing sources added since the scan began.
func TestRiskCandidateUsersRespectSourceWatermark(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	at := f.now - 300
	minute, both, source, late, discovery := f.user(1), f.user(1), f.user(1), f.user(1), f.user(1)
	for _, id := range []int64{minute, both} {
		if err := f.repository.SaveMinutes(ctx, []Minute{{Epoch: "a", UserID: id, Minute: at, Kind: "charity", ConfigRevision: 1, UpdatedAt: at}}, nil); err != nil {
			t.Fatal(err)
		}
	}
	add := func(id int64, kind string) {
		f.source(id, kind, "192.0.2.7", "direct_peer", "Example/1", "model", "success", 0)
	}
	add(both, "self")
	add(source, "unclassified")
	add(discovery, "discovery")
	var watermark int64
	if err := f.store.DB().QueryRow("SELECT max(source_id) FROM request_source_facts").Scan(&watermark); err != nil {
		t.Fatal(err)
	}
	add(late, "charity")
	check := func(after, from, to int64, upper any, limit int, want ...int64) {
		t.Helper()
		rows, err := f.store.DB().QueryContext(ctx, candidateUsers, after, from, to, upper, limit)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var got []int64
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				t.Fatal(err)
			}
			got = append(got, id)
		}
		if err := rows.Err(); err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("users=%v want %v err %v", got, want, err)
		}
	}
	check(0, at, at+1, nil, 100, minute, both, source, late)
	check(0, at, at+1, watermark, 100, minute, both, source)
	check(0, at, at+1, 0, 100, minute, both)
	check(minute, at, at+1, watermark, 1, both)
	check(both, at, at+1, watermark, 1, source)
	check(0, at-1, at, nil, 100)
	check(0, at+1, f.now, nil, 100)
	f.exec("DELETE FROM users WHERE id=?", minute)
	f.exec("UPDATE request_source_facts SET user_id=NULL WHERE user_id=?", source)
	check(0, at, at+1, nil, 100, both, late)
}

func TestMinuteEvidenceExplainsExcludedObservations(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Revision = 2
	valid := Minute{UserID: 5, Epoch: "initial", Kind: "total", RPMLimit: 10, RPMCommitted: 10, ConcurrencyLimit: 1, ConfigRevision: 2}
	values := make([]Minute, 14)
	for i := range values {
		values[i] = valid
		values[i].Minute = 600 + int64(i)*60
		values[i].UpdatedAt = values[i].Minute + 60
	}
	values[1].ConfigRevision = 1 // Still has coverage=0.
	values[2].UpdatedAt--
	values[3].RPMPending = 1
	values[4].ConcurrencyLimit = 0
	values[5].Coverage = CoverageDropped
	values[6].Coverage = CoverageClock
	values[7].Coverage = CoverageLimitChanged
	values[8].Epoch = "old"
	values[9].Minute = values[8].Minute
	values[10].Kind = "self"
	values[10].RPMCommitted = 3
	gaps := map[int64]bool{values[11].Minute: true}
	summary, criteria := summarizeMinutes(5, values, gaps, cfg, values[13].Minute+30, "self")
	if summary.CompleteMinutes != 2 || summary.IncompleteMinutes != 11 || summary.RPMCommitted != 3 || summary.HighRPMMinutes != 1 || summary.RPMRisk {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	evidence, coverage := criteria.evidence(values, false)
	want := []string{"counted", "earlier_settings", "incomplete", "pending", "missing_limit", "gap", "clock", "limit_changed", "overlap", "overlap", "breakdown", "gap", "counted", "partial_window"}
	if coverage != "observed_minutes" || len(evidence) != len(want) {
		t.Fatalf("got %d observations with %q", len(evidence), coverage)
	}
	for i, reason := range want {
		if (reason == "counted") != (evidence[i].Signals != nil) {
			t.Fatalf("unexpected signal interpretation on row %d (%s)", i, reason)
		}
		if evidence[i].StreakUse != reason || !reflect.DeepEqual(evidence[i].Minute, values[i]) {
			t.Errorf("row %d: got %+v, want %s with unchanged evidence", i, evidence[i], reason)
		}
	}
}

func TestMinuteEvidenceKeepsWindowContextWhenClipped(t *testing.T) {
	values := make([]Minute, 101)
	for i := range values {
		at := 600 + int64(i)*60
		values[i] = Minute{UserID: 5, Epoch: "current", Minute: at, Kind: "total", RPMLimit: 1, ConcurrencyLimit: 1, ConfigRevision: 1, UpdatedAt: at + 60}
	}
	// Only one of these two rows survives clipping. Both must stay excluded.
	values[0].Minute, values[0].Epoch, values[0].UpdatedAt = values[1].Minute, "another", values[1].UpdatedAt
	summary, criteria := summarizeMinutes(5, values, nil, DefaultConfig(), 7200, "total")
	if summary.CompleteMinutes != 99 || summary.IncompleteMinutes != 2 {
		t.Fatal(summary)
	}
	for partial, want := range map[bool]string{false: "latest_100_observations", true: "bounded_scan"} {
		rows, coverage := criteria.evidence(values, partial)
		if coverage != want || len(rows) != 100 || rows[0].StreakUse != "overlap" || rows[99].StreakUse != "counted" {
			t.Fatalf("partial=%v coverage=%q rows=%d", partial, coverage, len(rows))
		}
	}
}

func TestMinuteSignalsUseTheSameThresholdAsTheStreak(t *testing.T) {
	cfg := DefaultConfig()
	cfg.ConsecutiveMinutes = 1
	zero, full := int64(0), int64(48000000000)
	for _, test := range []struct {
		name       string
		calls      int64
		saturation *int64
		want       MinuteSignals
	}{
		{"historical occupancy", 8, nil, MinuteSignals{RPM: true, Concurrency: true}},
		{"observed idle", 8, &zero, MinuteSignals{RPM: true}},
		{"one pool at the threshold", 7, &full, MinuteSignals{Concurrency: true}},
		{"neither reaches threshold", 7, &zero, MinuteSignals{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			rows := []Minute{{UserID: 1, Epoch: "one", Kind: "total", ConfigRevision: cfg.Revision, Minute: 600, UpdatedAt: 660, RPMLimit: 10, RPMCommitted: test.calls, ConcurrencyLimit: 5, OccupancyMillis: 240000, Peak: 5, SaturationMicrosMillis: test.saturation}}
			sum, criteria := summarizeMinutes(1, rows, nil, cfg, 660, "total")
			evidence, _ := criteria.evidence(rows, false)
			if len(evidence) != 1 || evidence[0].Signals == nil || *evidence[0].Signals != test.want || sum.RPMRisk != test.want.RPM || sum.ConcurrencyRisk != test.want.Concurrency {
				t.Fatalf("summary=%+v evidence=%+v want=%+v", sum, evidence, test.want)
			}
		})
	}
}
