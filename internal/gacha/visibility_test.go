package gacha

import (
	"errors"
	"slices"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
)

func TestEntryVisibilityIsDefaultOffRevisionedAndReadOnly(t *testing.T) {
	f := newFixture(t)
	entry, err := f.s.Entry(t.Context(), f.user)
	if err != nil || entry.Enabled || entry.Entered {
		t.Fatal(entry, err)
	}
	var profiles int
	if err = f.db.QueryRow("SELECT count(*) FROM gacha_profiles").Scan(&profiles); err != nil || profiles != 0 {
		t.Fatal(profiles, err)
	}
	config, err := f.s.AdminConfig(t.Context(), f.admin)
	if err != nil {
		t.Fatal(err)
	}
	enabled := true
	input := AdminInput{Kind: "settings", ExpectedRevision: config.Revision, Rules: &config.Rules, Shop: &config.Shop, EntryEnabled: &enabled}
	if _, err = f.s.AdminSave(t.Context(), f.user, "visibility-denied-0123456789", input); !errors.Is(err, authz.ErrForbidden) {
		t.Fatal(err)
	}
	saved := f.save(t, "entry-enabled", input)
	if !saved.EntryEnabled {
		t.Fatal(saved)
	}
	if _, err = f.s.AdminSave(t.Context(), f.admin, "visibility-stale-0123456789", input); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || !entry.Enabled || entry.Entered {
		t.Fatal(entry, err)
	}
	f.enter(t)
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || !entry.Entered {
		t.Fatal(entry, err)
	}
	// An older settings client must preserve the independent visibility switch.
	saved = f.save(t, "entry-preserved", AdminInput{Kind: "settings", ExpectedRevision: saved.Revision, Rules: &saved.Rules, Shop: &saved.Shop})
	if !saved.EntryEnabled {
		t.Fatal(saved)
	}
}

func TestLimitedThemeVisibilityUsesActualOpenIntervals(t *testing.T) {
	f := newFixture(t)
	has := func(theme string) bool {
		t.Helper()
		state, err := f.s.State(t.Context(), f.user)
		if err != nil {
			t.Fatal(err)
		}
		return slices.Contains(state.VisibleThemes, theme)
	}
	if has("i") || !has("a") || !has("k") {
		t.Fatal("unexpected initial themes")
	}
	id, err := db.GenerateOpaqueID("gp_")
	if err != nil {
		t.Fatal(err)
	}
	start, end := f.at.Load()+100, f.at.Load()+200
	pool := Pool{ID: id, Name: "Future", Kind: "limited", Cover: "i", Rules: DefaultRules(), Featured: []string{"i-chatgpt"}, StartsAt: &start, EndsAt: &end, Published: true}
	saved := f.save(t, "schedule", AdminInput{Kind: "pool", Pool: &pool})
	if has("i") {
		t.Fatal("future theme exposed")
	}
	pool = saved.Pools[1]
	pool.Paused = true
	f.at.Add(10)
	saved = f.save(t, "pause-before-start", AdminInput{Kind: "pool", Pool: &pool, ExpectedRevision: pool.Revision})
	f.at.Add(100)
	if has("i") {
		t.Fatal("never-open paused theme exposed")
	}
	pool = saved.Pools[1]
	pool.Paused = false
	saved = f.save(t, "resume", AdminInput{Kind: "pool", Pool: &pool, ExpectedRevision: pool.Revision})
	if !has("i") {
		t.Fatal("open theme hidden")
	}
	f.at.Add(1)
	pool = saved.Pools[1]
	pool.Paused = true
	f.save(t, "pause-after-start", AdminInput{Kind: "pool", Pool: &pool, ExpectedRevision: pool.Revision})
	f.at.Add(1000)
	if !has("i") {
		t.Fatal("previously opened theme forgotten")
	}
	f.exec(t, "INSERT INTO gacha_owned(user_id,card_id,obtained_at,source) VALUES(?,?,?,'draw')", f.user, "l-chatgpt", f.at.Load())
	if !has("l") {
		t.Fatal("owned card hidden")
	}
}

func TestPoolEntrancesRequireVisibilityAndCurrentOpenInterval(t *testing.T) {
	f := newFixture(t)
	now := f.at.Load()
	expected := map[string]PoolEntry{}
	for _, tc := range []struct {
		name                       string
		start, end                 int64
		published, paused, visible bool
	}{
		{"Open", now, now + 200, true, false, true},
		{"Also-open", now - 20, now + 100, true, false, true},
		{"Future", now + 1, now + 200, true, false, false},
		{"Ended", now - 20, now, true, false, false},
		{"Paused", now - 20, now + 200, true, true, false},
		{"Draft", now - 20, now + 200, false, false, false},
	} {
		id, err := db.GenerateOpaqueID("gp_")
		if err != nil {
			t.Fatal(err)
		}
		pool := Pool{ID: id, Name: tc.name, NameEN: "English " + tc.name, Kind: "limited", Cover: "i", Rules: DefaultRules(), Featured: []string{"i-chatgpt"}, StartsAt: &tc.start, EndsAt: &tc.end, Published: tc.published, Paused: tc.paused}
		f.save(t, tc.name, AdminInput{Kind: "pool", Pool: &pool})
		if tc.visible {
			expected[id] = PoolEntry{ID: id, Name: tc.name, NameEN: pool.NameEN, Cover: "i", Featured: pool.Featured, StartsAt: tc.start, EndsAt: tc.end}
		}
	}
	entry, err := f.s.Entry(t.Context(), f.user)
	if err != nil || entry.Enabled || len(entry.Pools) != 0 {
		t.Fatal(entry, err)
	}
	config, err := f.s.AdminConfig(t.Context(), f.admin)
	if err != nil {
		t.Fatal(err)
	}
	enabled := true
	f.save(t, "show-entrances", AdminInput{Kind: "settings", ExpectedRevision: config.Revision, Rules: &config.Rules, Shop: &config.Shop, EntryEnabled: &enabled})
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || !entry.Enabled || entry.Entered || len(entry.Pools) != len(expected) {
		t.Fatal(entry, err)
	}
	for _, pool := range entry.Pools {
		want, ok := expected[pool.ID]
		if !ok || pool.Name != want.Name || pool.NameEN != want.NameEN || pool.Cover != want.Cover || pool.StartsAt != want.StartsAt || pool.EndsAt != want.EndsAt || !slices.Equal(pool.Featured, want.Featured) {
			t.Fatal(pool, want)
		}
	}
	if f.scalar(t, "SELECT count(*) FROM gacha_profiles") != 0 {
		t.Fatal("directory granted welcome tickets")
	}
	f.at.Add(200)
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || len(entry.Pools) != 0 {
		t.Fatal(entry, err)
	}
}

func TestEntryCheckinFlagsTrackStandardAndLimitedPools(t *testing.T) {
	f := newFixture(t)
	config, err := f.s.AdminConfig(t.Context(), f.admin)
	if err != nil {
		t.Fatal(err)
	}
	enabled := true
	f.save(t, "enable-entry-checkin-flags", AdminInput{Kind: "settings", ExpectedRevision: config.Revision, Rules: &config.Rules, Shop: &config.Shop, EntryEnabled: &enabled})

	entry, err := f.s.Entry(t.Context(), f.user)
	if err != nil || !entry.Enabled || !entry.CanCheckin || entry.CanCheckinLimited {
		t.Fatalf("initial entry flags: %+v err=%v", entry, err)
	}

	now := f.at.Load()
	start, end := now-10, now+3600
	poolID, err := db.GenerateOpaqueID("gp_")
	if err != nil {
		t.Fatal(err)
	}
	pool := Pool{ID: poolID, Name: "Festival", Kind: "limited", Cover: "i", Rules: DefaultRules(), Featured: []string{"i-chatgpt"}, StartsAt: &start, EndsAt: &end, Published: true}
	f.save(t, "open-limited-pool", AdminInput{Kind: "pool", Pool: &pool})

	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || !entry.CanCheckin || !entry.CanCheckinLimited {
		t.Fatalf("with open limited pool: %+v err=%v", entry, err)
	}

	f.enter(t)
	if _, err := f.s.Act(t.Context(), f.user, "checkin-standard-012345678901", Action{Action: "check-in"}); err != nil {
		t.Fatal(err)
	}
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || entry.CanCheckin || !entry.CanCheckinLimited {
		t.Fatalf("after standard check-in: %+v err=%v", entry, err)
	}

	if _, err := f.s.Act(t.Context(), f.user, "checkin-limited-0123456789012", Action{Action: "limited-check-in"}); err != nil {
		t.Fatal(err)
	}
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || entry.CanCheckin || entry.CanCheckinLimited {
		t.Fatalf("after limited check-in: %+v err=%v", entry, err)
	}
}

