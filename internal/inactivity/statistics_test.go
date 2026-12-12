package inactivity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/big"
	"slices"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

func TestParticipationAcrossDaysAndRetirement(t *testing.T) {
	e := fixture(t)
	ctx := context.Background()
	a := e.user(t, "first", 1, 1000, 1000)
	b := e.user(t, "second", 1, 1000, 1000)
	c := e.user(t, "login-only", 6, 1000, 1000)
	const offset = 330
	today := db.SiteDayKey(testNow, offset)
	run := func(fn func(*sql.Tx)) {
		t.Helper()
		tx, err := e.store.DB().Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		fn(tx)
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	record := func(tx *sql.Tx, user, at int64, source useractivity.Source) {
		t.Helper()
		if err := useractivity.ObserveTx(ctx, tx, user, at, source); err != nil {
			t.Fatal(err)
		}
	}
	report := func(q useractivity.Query) useractivity.Report {
		t.Helper()
		tx, err := e.store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		r, err := useractivity.ReportTx(ctx, tx, testNow, q)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	run(func(tx *sql.Tx) { record(tx, a, today-day, useractivity.CheckIn) })
	if r := report(useractivity.Query{}); r.Offset != nil || r.StartedAt != nil {
		t.Fatal("assumed a site day before configuration")
	}
	if err := e.store.SetSiteTimezoneOffsetMinutes(offset); err != nil {
		t.Fatal(err)
	}
	if r := report(useractivity.Query{}); r.Period.Observed != 0 || r.StartedAt != nil {
		t.Fatal("fabricated past activity")
	}
	run(func(tx *sql.Tx) {
		record(tx, b, today-35*day, useractivity.Login)
		record(tx, a, today-1, useractivity.BlueWhale)
		record(tx, a, today, useractivity.CharityAPI)
		record(tx, b, today, useractivity.Fishing)
		record(tx, b, today, useractivity.Gwent)
		record(tx, c, today, useractivity.Login)
		var before, after int
		if err := tx.QueryRow("SELECT total_changes()").Scan(&before); err != nil {
			t.Fatal(err)
		}
		record(tx, b, today+1, useractivity.Gwent)
		if err := useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: c, At: testNow, Kind: useractivity.Gwent, Fresh: false}); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRow("SELECT total_changes()").Scan(&after); err != nil {
			t.Fatal(err)
		}
		if before != after {
			t.Fatal("duplicate action wrote participation again")
		}
		entries, err := useractivity.ParticipationTx(ctx, tx, b, testNow)
		if err != nil || len(entries) != 2 || !slices.Equal(entries[1].Sources, []string{"fishing", "gwent"}) {
			t.Fatal(entries, err)
		}
	})
	if err := e.store.SetSiteTimezoneOffsetMinutes(0); err == nil {
		t.Fatal("site time changed after measurement")
	}
	r := report(useractivity.Query{})
	if r.Day.Active != 2 || r.Month.Active != 2 || r.Registered != 3 || r.Period.Observed != 30 || r.Previous.Observed != 6 || len(r.Trend) != 30 {
		t.Fatal(r.Day, r.Month, r.Registered, r.Period, r.Previous)
	}
	var games *useractivity.Breakdown
	for i := range r.Groups {
		if r.Groups[i].Group == "games" {
			games = &r.Groups[i]
		}
	}
	if games == nil || games.Period != 2 || games.Day != 1 || games.Matching != 2 {
		t.Fatal(games)
	}
	q := useractivity.Query{Criteria: useractivity.Criteria{Any: [][]string{{"gwent", "bluewhale", "fishing"}, {"charity", "personal"}}}}
	r = report(q)
	if r.Day.Active != 0 || r.Week.Active != 1 || r.Period.Active != 1 || r.Trend[28].Active != 0 || r.Trend[29].Active != 0 {
		t.Fatal("intersect within each interval", r.Day, r.Week, r.Period)
	}
	q.Any = q.Any[:1]
	q.Without = []string{"charity"}
	r = report(q)
	if r.Period.Active != 1 || r.Trend[28].Active != 1 || r.Trend[29].Active != 1 {
		t.Fatal("exclusion applied per event", r.Period)
	}
	q.Any = [][]string{{"login", "charity", "gwent"}}
	q.Without = nil
	if report(q).Day.Active != 3 {
		t.Fatal("login must be selectable")
	}
	// Account-level export never follows the removed association. The history
	// itself still participates in interval-level deduplication.
	run(func(tx *sql.Tx) {
		if err := DeleteTx(ctx, tx, c); err != nil {
			t.Fatal(err)
		}
	})
	if r = report(q); r.Day.Active != 3 || r.Day.Current != 2 {
		t.Fatal(r.Day)
	}
	run(func(tx *sql.Tx) {
		entries, err := useractivity.ParticipationTx(ctx, tx, c, testNow)
		if err != nil || len(entries) != 0 {
			t.Fatal(entries, err)
		}
		// Reuse even the same account number. Its old participation cannot be inherited.
		record(tx, c, today, useractivity.Login)
	})
	if r = report(q); r.Day.Active != 4 || r.Day.Current != 3 {
		t.Fatal(r.Day)
	}
}

func TestParticipationSignBitAndBoundedRetention(t *testing.T) {
	e := fixture(t)
	ctx := context.Background()
	const offset = -240
	if err := e.store.SetSiteTimezoneOffsetMinutes(offset); err != nil {
		t.Fatal(err)
	}
	today := db.SiteDayKey(testNow, offset)
	a, b := e.user(t, "slot-64", 1, 1000, 0), e.user(t, "slot-65", 1, 1000, 0)
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO audience_members(slot,user_id) VALUES(64,?)`, a); err != nil {
		t.Fatal(err)
	}
	for _, action := range []struct {
		user, at int64
		kind     useractivity.Source
	}{
		{a, today - 399*day - 1, useractivity.Fishing},
		{a, today - 399*day, useractivity.Gwent},
		{a, today, useractivity.CharityAPI}, {b, today, useractivity.PersonalAPI},
	} {
		if err = useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: action.user, At: action.at, Fresh: true, Kind: action.kind}); err != nil {
			t.Fatal(err)
		}
	}
	var first, second int64
	if err = tx.QueryRow(`SELECT members FROM audience_days WHERE day_key=? AND band=0`, today).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(`SELECT members FROM audience_days WHERE day_key=? AND band=1`, today).Scan(&second); err != nil || first != -1<<63 || second != 1 {
		t.Fatal(first, second, err)
	}
	days, err := useractivity.ParticipationTx(ctx, tx, a, testNow)
	if err != nil || len(days) != 2 || days[0].Sources[0] != "gwent" || days[1].Sources[0] != "charity" {
		t.Fatal(days, err)
	}
	if _, err = tx.Exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1024)
 INSERT INTO audience_days(day_key,band,source,members) SELECT ?,x,1,1 FROM n`, today-400*day); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for _, want := range []int64{1024, 1, 0} {
		n, err := useractivity.Expire(ctx, e.store.ReadDB(), e.store.DB(), testNow)
		if err != nil || n != want {
			t.Fatal(n, want, err)
		}
	}
	var n int
	if err = e.store.DB().QueryRow("SELECT count(*) FROM audience_days").Scan(&n); err != nil || n != 3 {
		t.Fatal(n, err)
	}
}

func TestCleanupStatisticsUseExecutionTimeAndPreservePrecision(t *testing.T) {
	e := fixture(t)
	ctx := context.Background()
	if err := e.store.SetSiteTimezoneOffsetMinutes(0); err != nil {
		t.Fatal(err)
	}
	a := e.user(t, "hidden-name", 1, 1000, 0)
	today := db.SiteDayKey(testNow, 0)
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	const value = "170141183460469231731687303715884105727"
	for _, it := range []struct {
		user         any
		at           int64
		action, g, h string
	}{
		{a, today - day - 1, "decay", "55", "55"},
		{a, today - day, "decay", value, "1"}, {a, today - 1, "decay", value, "0"},
		{a, today, "protection", "0", "0"}, {nil, today + 1, "decay", "0", "0"},
	} {
		id, err := db.GenerateOpaqueID("op_")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(`INSERT INTO inactivity_runs(id,user_id,policy_revision,activity_epoch,due_slot,action,general_milli,game_milli,created_at,deidentify_at,retain_until) VALUES(?,?,1,1,?,?,?,?,?,?,?)`, id, it.user, it.at-2*day, it.action, it.g, it.h, it.at, it.at+identityLife, it.at+auditLife); err != nil {
			t.Fatal(err)
		}
	}
	window := func(start, end int64) useractivity.Window { return useractivity.Window{Start: start, End: end} }
	yesterday, current := window(today-day, today), window(today, today+day)
	report := useractivity.Report{Period: window(today-day, today+day), Trend: []useractivity.Window{yesterday, current}}
	stats, err := readCleanup(ctx, tx, &report)
	if err != nil {
		t.Fatal(err)
	}
	large, _ := new(big.Int).SetString(value, 10)
	if stats.People != nil || stats.GeneralMilli != large.Add(large, large).String() || stats.GameMilli != "1" || stats.Decay != 3 || stats.NoCharge != 1 || stats.Protection != 1 || stats.Trend[0].Decay != 2 {
		t.Fatal(stats)
	}
	report.Period, report.Trend = yesterday, []useractivity.Window{yesterday}
	stats, err = readCleanup(ctx, tx, &report)
	if err != nil || stats.People == nil || *stats.People != 1 || stats.Decay != 2 {
		t.Fatal(stats, err)
	}
	encoded, err := json.Marshal(stats)
	if err != nil || strings.Contains(string(encoded), "user_id") || strings.Contains(string(encoded), "hidden-name") {
		t.Fatal(string(encoded), err)
	}
	if _, err = e.s.statistics(context.Background(), useractivity.Query{}); !errors.Is(err, ErrForbidden) {
		t.Fatal(err)
	}
}

func TestParticipationDoesNotChangePolicyTiming(t *testing.T) {
	e := fixture(t)
	if err := e.store.SetSiteTimezoneOffsetMinutes(0); err != nil {
		t.Fatal(err)
	}
	user := e.user(t, "participant", 1, 1000, 1000)
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	ctx := t.Context()
	if err := RecordActiveTx(ctx, tx, ActiveEvent{UserID: user, At: testNow - 1, Fresh: true, Kind: useractivity.LakeNotes, PolicyOnly: true}); err != nil {
		t.Fatal(err)
	}
	if err := useractivity.ObserveTx(ctx, tx, user, testNow, useractivity.Fishing); err != nil {
		t.Fatal(err)
	}
	var last, seq int64
	if err := tx.QueryRow("SELECT last_active_at,activity_seq FROM user_activity_state WHERE user_id=?", user).Scan(&last, &seq); err != nil {
		t.Fatal(err)
	}
	if last != testNow-1 || seq != 1 {
		t.Fatalf("policy time = %d; seq = %d", last, seq)
	}
	got, err := useractivity.ReportTx(ctx, tx, testNow, useractivity.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if got.Day.Active != 1 || got.Categories[useractivity.Fishing-1].Day != 1 || got.Categories[useractivity.LakeNotes-1].Day != 0 {
		t.Fatal("policy-only event counted as a game session")
	}
}
