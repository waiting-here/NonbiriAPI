package whalehaven

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
)

func newForagingFixture(t *testing.T) *stationFixture {
	t.Helper()
	f := newStationFixture(t)
	f.enable(t)
	if _, err := f.store.DB().Exec("UPDATE maintenance_state SET enabled=0 WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestForagingFindsFoodWhileKeepersAreOffline(t *testing.T) {
	f := newForagingFixture(t)
	guest, host := f.user(t, "hungry"), f.user(t, "neighbor")
	f.adopt(t, guest, "Fin")
	f.adopt(t, host, "Shell")
	set := func(id int64, expr string, values ...any) {
		t.Helper()
		if _, err := f.store.DB().Exec("UPDATE whale_haven_profiles SET "+expr+" WHERE user_id=?", append(values, id)...); err != nil {
			t.Fatal(err)
		}
	}
	guestDoor := f.call(t, guest, "profile", nil, "", 200)["social"].(map[string]any)["door"].(string)
	stationHouseAction(t, f, guest, "enable-automatic-meal-visits", map[string]any{"type": "set_preference", "key": "autoVisitEnabled", "enabled": true})
	set(guest, "snapshot=json_set(snapshot,'$.whale.satiety',24)")
	set(host, "snapshot=json_set(snapshot,'$.home.troughGrams',50,'$.whale.isSleeping',json('true'))")
	plan := func(roll int) []foodVisit {
		t.Helper()
		_, pairs, err := f.service.findFoodVisits(t.Context(), "", func(n int) int { return roll % n })
		if err != nil {
			t.Fatal(err)
		}
		return pairs
	}
	f.at = f.at.Add(19 * time.Second)
	if len(plan(3)) != 0 || len(plan(2)) != 1 {
		t.Fatal("short steps should have a three percent chance")
	}
	f.at = f.at.Add(time.Second)
	if len(plan(38)) != 0 || len(plan(37)) != 1 {
		t.Fatal("twenty-second steps should have a 38 percent chance")
	}
	if _, err := f.store.DB().Exec("INSERT INTO whale_haven_master_history VALUES(?,0),(?,1)", f.at.Add(-12*time.Second).UnixMilli(), f.at.Add(-3*time.Second).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if len(plan(3)) != 0 || len(plan(2)) != 1 {
		t.Fatal("time with the game closed must not count toward a full step")
	}
	for _, guard := range []struct {
		id                      int64
		path, blocked, restored string
	}{
		{guest, "$.whale.isSleeping", "true", "false"},
		{guest, "$.whale.satiety", "35", "24"},
		{guest, "$.home.troughGrams", "15", "0"},
		{host, "$.home.troughGrams", "49", "50"},
		{host, "$.home.unclaimedPearls", "25", "0"},
	} {
		set(guard.id, "snapshot=json_set(snapshot,?,json(?))", guard.path, guard.blocked)
		pairs := plan(0)
		if (guard.id == guest && len(pairs) != 0) || (guard.id == host && !slices.Equal(pairs, []foodVisit{{guest: guestDoor}})) {
			t.Fatalf("unexpected departure with %s=%v: %v", guard.path, guard.blocked, pairs)
		}
		set(guard.id, "snapshot=json_set(snapshot,?,json(?))", guard.path, guard.restored)
	}
	set(guest, "snapshot=json_set(snapshot,'$.home.buffs.autoRefillEnabled',json('true'),'$.home.buffs.autoRefillTickets',1,'$.inventory.silver_fish',1)")
	if len(plan(0)) != 0 {
		t.Fatal("authorized refill must precede foraging")
	}
	if _, err := f.store.DB().Exec("UPDATE whale_haven_settings SET document=json_set(document,'$.values.feed_silver_fish_grams',400) WHERE revision=2"); err != nil {
		t.Fatal(err)
	}
	if len(plan(0)) != 1 {
		t.Fatal("an oversized serving must leave the hungry whale free to forage")
	}
	set(guest, "snapshot=json_set(snapshot,'$.home.buffs.autoRefillEnabled',json('false'))")
	set(host, "snapshot=json_set(snapshot,'$.home.unclaimedPearls',24,'$.home.pearlProgress',70,'$.home.wageProgress',30)")
	if !slices.Equal(plan(0), []foodVisit{{guest: guestDoor}}) {
		t.Fatal("a bank filled by fractional production and wages cannot feed a guest")
	}
	set(host, "snapshot=json_set(snapshot,'$.home.unclaimedPearls',0,'$.home.pearlProgress',0,'$.home.wageProgress',0)")
	pairs := plan(0)
	if len(pairs) != 1 {
		t.Fatalf("wanted one visit, got %v", pairs)
	}
	pair := pairs[0]
	for _, id := range []int64{guest, host} {
		set(id, "is_open=0")
		if !slices.Equal(plan(0), []foodVisit{{guest: guestDoor}}) {
			t.Fatal("closed home admitted a visit")
		}
		set(id, "is_open=1")
	}
	// The worker must recheck eligibility after selection and before writing.
	dbfixture.FreezeDiscord(t, f.store.DB(), guest)
	if len(plan(0)) != 0 {
		t.Fatal("frozen guest selected")
	}
	if err := f.service.commitFoodVisit(t.Context(), pair); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec("DELETE FROM discord_access_checks WHERE user_id=?", guest); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(plan(0), pairs) {
		t.Fatal("a stale selection sent the frozen guest away")
	}

	// A ban or a meal between the read-pool selection and the write must win.
	if _, err := f.store.DB().Exec("UPDATE users SET is_banned=1 WHERE id=?", host); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(plan(0), []foodVisit{{guest: guestDoor}}) {
		t.Fatal("banned host selected")
	}
	if _, err := f.store.DB().Exec("UPDATE users SET is_banned=0 WHERE id=?", host); err != nil {
		t.Fatal(err)
	}
	set(host, "snapshot=json_set(snapshot,'$.home.troughGrams',49)")
	if err := f.service.commitFoodVisit(t.Context(), pair); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := f.store.DB().QueryRow("SELECT count(*) FROM whale_haven_visits").Scan(&n); err != nil || n != 0 {
		t.Fatalf("stale eligibility created a visit: %d %v", n, err)
	}
	stationHouseAction(t, f, guest, "recall-after-host-bowl-emptied", map[string]any{"type": "recall_home"})
	f.at = f.at.Add(time.Minute)
	set(host, "snapshot=json_set(snapshot,'$.home.troughGrams',50)")
	if _, err := f.service.forageBatch(t.Context(), "", func(int) int { return 0 }); err != nil {
		t.Fatal(err)
	}
	if err := f.service.commitFoodVisit(t.Context(), pair); err != nil {
		t.Fatal(err)
	}
	p := f.call(t, guest, "profile", nil, "", http.StatusOK)
	away := p["social"].(map[string]any)["away"].(map[string]any)
	if away["target"] != pair.host || away["allow_hire"] != true {
		t.Fatalf("unexpected away state: %v", away)
	}
	for _, table := range []string{"whale_haven_footprints", "whale_haven_events WHERE kind IN ('visit_out','guest_in')"} {
		if err := f.store.DB().QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != 2 {
			t.Fatalf("%s: %d %v", table, n, err)
		}
	}
	f.at = f.at.Add(time.Minute)
	p = f.call(t, guest, "profile", nil, "", http.StatusOK)
	location := p["snapshot"].(map[string]any)["whale"].(map[string]any)["location"].(map[string]any)
	if location["eatenGrams"].(float64) <= 0 {
		t.Fatalf("guest did not eat: %v", location)
	}
	rev := strconv.Itoa(int(p["snapshot"].(map[string]any)["revision"].(float64)))
	p = f.call(t, guest, "actions", map[string]any{"type": "recall_home", "expected_profile_revision": rev, "expected_settings_revision": p["settings_revision"]}, "recall-foraging-whale-home", 200)
	if p["social"].(map[string]any)["away"] != nil {
		t.Fatal("automatic visitor could not be recalled")
	}
}

func TestForagingDoorSweepAndWrappedHostSample(t *testing.T) {
	f := newForagingFixture(t)
	for i := range forageBatchSize + 2 {
		door := fmt.Sprintf("BAY%02d", i)
		id := f.user(t, door)
		if _, err := f.store.DB().Exec("INSERT INTO whale_haven_profiles VALUES(?,?,1,'Fin',1,'{}',0)", id, door); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := f.store.ReadDB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	first, err := forageDoors(t.Context(), tx, "", forageBatchSize, false)
	if err != nil || len(first) != forageBatchSize {
		t.Fatalf("first page: %v %v", first, err)
	}
	last, err := forageDoors(t.Context(), tx, first[len(first)-1], forageBatchSize, false)
	if err != nil || !slices.Equal(last, []string{"BAY16", "BAY17"}) {
		t.Fatalf("last page: %v %v", last, err)
	}
	hosts, err := forageNeighbors(t.Context(), tx, "BAY16", 16, nil)
	if err != nil || len(hosts) != forageBatchSize || hosts[0] != "BAY17" || !slices.Equal(hosts[1:], first[:forageBatchSize-1]) {
		t.Fatalf("wrapped host sample: %v %v", hosts, err)
	}
	guests := []*resident{{door: "BAY17"}, {door: "BAY00"}}
	one, err := forageNeighbors(t.Context(), tx, "BAY16", 1, guests)
	if err != nil || !slices.Equal(one, []string{"BAY01"}) {
		t.Fatalf("one neighbor, excluding guests: %v %v", one, err)
	}
	all, err := forageNeighbors(t.Context(), tx, "BAY16", 128, nil)
	if err != nil || !slices.Equal(all, append(append([]string{"BAY17"}, first...), "BAY16")) {
		t.Fatalf("large sample must wrap only once: %v %v", all, err)
	}
}

func TestForagingCanFindARefillFromAnEarlierServingSize(t *testing.T) {
	f := newForagingFixture(t)
	guest, host := f.user(t, "hungry"), f.user(t, "cook")
	guestDoor := f.adopt(t, guest, "Fin")["social"].(map[string]any)["door"].(string)
	hostDoor := f.adopt(t, host, "Shell")["social"].(map[string]any)["door"].(string)
	if _, err := f.store.DB().Exec("UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.whale.satiety',15,'$.whale.autoVisitEnabled',json('true')) WHERE user_id=?", guest); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec("UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.home.buffs.autoRefillEnabled',json('true'),'$.inventory.silver_fish',1) WHERE user_id=?", host); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec("INSERT INTO whale_haven_settings SELECT 3,?,json_set(document,'$.values.feed_silver_fish_grams',400) FROM whale_haven_settings WHERE revision=2", f.at.Add(10*time.Second).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	f.at = f.at.Add(30 * time.Second)
	// The guest rolls twice (departure and destination), the host once.
	rolls := []int{99, 0, 0}
	if guestDoor < hostDoor {
		rolls = []int{0, 0, 99}
	}
	draw := func(n int) int {
		if n != 100 {
			return 0
		}
		roll := rolls[0]
		rolls = rolls[1:]
		return roll
	}
	_, pairs, err := f.service.findFoodVisits(t.Context(), "", draw)
	if err != nil || !slices.Equal(pairs, []foodVisit{{guestDoor, hostDoor}}) {
		t.Fatalf("host had a fitting serving before the policy change: %v %v", pairs, err)
	}
}

func TestForagingRespectsLastGuestSlotAndGameSwitches(t *testing.T) {
	f := newForagingFixture(t)
	host := f.user(t, "host")
	door := f.adopt(t, host, "Bay")["social"].(map[string]any)["door"].(string)
	if _, err := f.store.DB().Exec("UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.home.troughGrams',100) WHERE user_id=?", host); err != nil {
		t.Fatal(err)
	}
	var pairs []foodVisit
	for _, nick := range []string{"one", "two", "three"} {
		id := f.user(t, nick)
		p := f.adopt(t, id, nick)
		if _, err := f.store.DB().Exec("UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.whale.satiety',12,'$.whale.autoVisitEnabled',json('true')) WHERE user_id=?", id); err != nil {
			t.Fatal(err)
		}
		pairs = append(pairs, foodVisit{p["social"].(map[string]any)["door"].(string), door})
	}
	f.at = f.at.Add(30 * time.Second)
	switches := []struct{ off, on string }{
		{"UPDATE maintenance_state SET enabled=1 WHERE id=1", "UPDATE maintenance_state SET enabled=0 WHERE id=1"},
		{"UPDATE site_config SET value='0' WHERE key='games_enabled'", "UPDATE site_config SET value='1' WHERE key='games_enabled'"},
		{"UPDATE whale_haven_settings SET document=json_set(document,'$.enabled',json('false')) WHERE revision=2", "UPDATE whale_haven_settings SET document=json_set(document,'$.enabled',json('true')) WHERE revision=2"},
	}
	for _, toggle := range switches {
		if _, err := f.store.DB().Exec(toggle.off); err != nil {
			t.Fatal(err)
		}
		if _, picked, err := f.service.findFoodVisits(t.Context(), "", func(int) int { return 0 }); err != nil || len(picked) != 0 {
			t.Fatalf("disabled game selected %v: %v", picked, err)
		}
		if err := f.service.commitFoodVisit(t.Context(), pairs[0]); err != nil {
			t.Fatal(err)
		}
		if _, err := f.store.DB().Exec(toggle.on); err != nil {
			t.Fatal(err)
		}
	}
	if _, picked, err := f.service.findFoodVisits(t.Context(), "", func(int) int { return 0 }); err != nil || len(picked) != 3 || picked[2].host != "" {
		t.Fatalf("two guest slots: %v %v", picked, err)
	}
	var wg sync.WaitGroup
	for _, p := range pairs {
		wg.Go(func() {
			if err := f.service.commitFoodVisit(t.Context(), p); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	var n int
	if err := f.store.DB().QueryRow("SELECT count(*) FROM whale_haven_visits WHERE host_id=?", host).Scan(&n); err != nil || n != 2 {
		t.Fatalf("overlapping visitors: %d %v", n, err)
	}
	if _, picked, err := f.service.findFoodVisits(t.Context(), "", func(int) int { return 0 }); err != nil || len(picked) != 0 {
		t.Fatalf("full host selected %v: %v", picked, err)
	}
}

func TestHungerTripsChooseDestinationsAndKeepWildWhalesAtSea(t *testing.T) {
	f := newForagingFixture(t)
	guest, host := f.user(t, "fin"), f.user(t, "shell")
	adopted := f.adopt(t, guest, "Fin")
	guestDoor := adopted["social"].(map[string]any)["door"].(string)
	hostDoor := f.adopt(t, host, "Shell")["social"].(map[string]any)["door"].(string)
	readWhale := func(p map[string]any) map[string]any { return p["snapshot"].(map[string]any)["whale"].(map[string]any) }
	if readWhale(adopted)["autoVisitEnabled"] != false {
		t.Fatal("new whale opted in")
	}
	// An existing home predating meal preferences loads with the same defaults.
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(json_remove(snapshot,
		'$.whale.autoVisitEnabled','$.whale.needsKeeperMeal'),'$.whale.satiety',24,'$.inventory.silver_fish',1) WHERE user_id=?`, guest); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.home.troughGrams',180,'$.whale.isSleeping',json('true')) WHERE user_id=?`, host); err != nil {
		t.Fatal(err)
	}
	plan := func(destination int) foodVisit {
		t.Helper()
		// Roll for destination immediately after this guest rolls to depart.
		destinationRoll := 3
		if guestDoor < hostDoor {
			destinationRoll = 2
		}
		_, pairs, err := f.service.findFoodVisits(t.Context(), "", func(n int) int {
			destinationRoll--
			if destinationRoll == 0 {
				if n != 100 {
					t.Fatalf("unexpected destination range %d", n)
				}
				return destination
			}
			return 0
		})
		if err != nil || len(pairs) != 1 || pairs[0].guest != guestDoor {
			t.Fatalf("wanted one trip, got %v (%v)", pairs, err)
		}
		return pairs[0]
	}
	preference := func(enabled bool, key string) {
		stationHouseAction(t, f, guest, key, map[string]any{"type": "set_preference", "key": "autoVisitEnabled", "enabled": enabled})
	}
	f.at = f.at.Add(time.Minute)
	if plan(0).host != "" {
		t.Fatal("old snapshot acquired automatic meal visits")
	}
	preference(true, "enable-before-selecting-host")
	f.at = f.at.Add(time.Second)
	for _, roll := range []int{0, 74, 75, 99} {
		if pair := plan(roll); (roll >= 75 && pair.host != "") || (roll < 75 && pair.host != hostDoor) {
			t.Fatalf("default destination roll %d chose %v", roll, pair)
		}
	}
	setSearch := func(percent, homes int) {
		t.Helper()
		if _, err := f.store.DB().Exec(`INSERT INTO whale_haven_settings
			SELECT revision+1,?,json_set(document,'$.values.forage_visit_percent',?,'$.values.forage_host_limit',?)
			FROM whale_haven_settings ORDER BY revision DESC LIMIT 1`, f.at.UnixMilli(), percent, homes); err != nil {
			t.Fatal(err)
		}
	}
	setSearch(0, 128)
	if pair := plan(0); pair.host != "" {
		t.Fatalf("0%% chose %v", pair)
	}
	setSearch(41, 1)
	if plan(40).host != hostDoor || plan(41).host != "" {
		t.Fatal("custom visit probability ignored")
	}
	setSearch(100, 1)
	if pair := plan(99); pair.host != hostDoor {
		t.Fatalf("100%% chose %v", pair)
	}
	pair := plan(0)
	preference(false, "keeper-changes-mind-before-departure")
	if err := f.service.commitFoodVisit(t.Context(), pair); err != nil {
		t.Fatal(err)
	}
	away := f.call(t, guest, "profile", nil, "", 200)
	startWhale := readWhale(away)
	if loc := startWhale["location"].(map[string]any); loc["kind"] != "foraging" || loc["neighborId"] != nil || away["social"].(map[string]any)["away"] != nil {
		t.Fatal("wild trip had a host", loc)
	}
	stationHouseAction(t, f, guest, "leave-food-out-for-whale-at-sea", map[string]any{"type": "use_feed", "feedId": "silver_fish"})
	stationHouseAction(t, f, guest, "close-door-while-foraging", map[string]any{"type": "set_open", "open": false})
	preference(true, "turn-meal-visits-on-at-sea")
	f.at = f.at.Add(time.Second)
	after := readWhale(f.call(t, guest, "profile", nil, "", 200))
	socialNear(t, after["satiety"].(float64), startWhale["satiety"].(float64)-.045)
	f.at = f.at.AddDate(3, 0, 0)
	p := f.call(t, guest, "profile", nil, "", 200)
	if readWhale(p)["location"].(map[string]any)["kind"] != "foraging" || readWhale(p)["satiety"] != float64(0) || p["snapshot"].(map[string]any)["home"].(map[string]any)["troughGrams"] != float64(180) {
		t.Fatal("wild whale returned, ate at home, or stopped getting hungry")
	}
	var prints, moves int
	if err := f.store.ReadDB().QueryRow("SELECT (SELECT count(*) FROM whale_haven_footprints),(SELECT count(*) FROM whale_haven_movements)").Scan(&prints, &moves); err != nil || prints != 0 || moves != 0 {
		t.Fatal(prints, moves, err)
	}
	tx, err := f.store.ReadDB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := Export(t.Context(), tx, guest, f.at.Unix(), 100)
	tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	var download struct {
		Profile struct {
			Whale struct {
				AutoVisitEnabled bool
				Location         struct{ Kind string }
			}
			Home struct{ KeeperFeedGrams float64 }
		}
	}
	if err = json.Unmarshal(raw, &download); err != nil || download.Profile.Whale.Location.Kind != "foraging" || !download.Profile.Whale.AutoVisitEnabled || download.Profile.Home.KeeperFeedGrams != 180 {
		t.Fatalf("owner export: %v %s", err, raw)
	}
	stationHouseAction(t, f, guest, "open-door-while-foraging", map[string]any{"type": "set_open", "open": true})
	items := f.call(t, host, "neighbors/search?q="+guestDoor, nil, "", 200)["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["whaleAtHome"] != false {
		t.Fatal(items)
	}
	stationHouseAction(t, f, host, "visit-while-host-at-sea", map[string]any{"type": "send_visit", "target": guestDoor})
	room := stationHouse(t, f, host, guestDoor, 200)
	if room["house"].(map[string]any)["whaleAtHome"] != false || len(room["guests"].([]any)) != 1 {
		t.Fatal(room)
	}
	p = f.call(t, guest, "profile", nil, "", 200)
	send := visitAction(p, "send_visit")
	send["target"] = hostDoor
	f.call(t, guest, "actions", send, "cannot-send-wild-whale-to-visit", 409)
	recall := visitAction(p, "recall_home")
	for range 2 {
		p = f.call(t, guest, "actions", recall, "ring-for-foraging-whale-once", 200)
		if readWhale(p)["location"].(map[string]any)["kind"] != "home" {
			t.Fatal("ring did not recall whale")
		}
	}
	f.call(t, guest, "actions", visitAction(p, "recall_home"), "second-distinct-ring-after-return", 409)
}

func TestFlickRestrictsOnlyAutomaticVisitsUntilKeeperFeedsWhale(t *testing.T) {
	f := newForagingFixture(t)
	guest, host := f.user(t, "guest"), f.user(t, "host")
	guestDoor := f.adopt(t, guest, "Fin")["social"].(map[string]any)["door"].(string)
	hostDoor := f.adopt(t, host, "Shell")["social"].(map[string]any)["door"].(string)
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,
		'$.home.troughGrams',CASE WHEN user_id=? THEN 180 ELSE 0 END,
		'$.whale.satiety',CASE WHEN user_id=? THEN 24 ELSE 100 END,
		'$.inventory.berry_teacake',1)`, host, guest); err != nil {
		t.Fatal(err)
	}
	stationHouseAction(t, f, guest, "enable-meal-trips-before-flick", map[string]any{"type": "set_preference", "key": "autoVisitEnabled", "enabled": true})
	f.at = f.at.Add(time.Minute)
	if _, err := f.service.forageBatch(t.Context(), "", func(int) int { return 0 }); err != nil {
		t.Fatal(err)
	}
	stationHouseAction(t, f, guest, "turn-off-visits-before-forehead-flick", map[string]any{"type": "set_preference", "key": "autoVisitEnabled", "enabled": false})
	stationHouseAction(t, f, host, "flick-automatic-visitor", map[string]any{"type": "catch_guest", "neighborId": guestDoor, "action": "flick"})
	stationHouseAction(t, f, guest, "turn-visits-on-after-forehead-flick", map[string]any{"type": "set_preference", "key": "autoVisitEnabled", "enabled": true})
	f.at = f.at.Add(time.Second)
	_, trips, err := f.service.findFoodVisits(t.Context(), "", func(int) int { return 0 })
	if err != nil || len(trips) != 1 || trips[0].host != "" {
		t.Fatal(trips, err)
	}
	stationHouseAction(t, f, guest, "manual-visit-after-flick", map[string]any{"type": "send_visit", "target": hostDoor, "allowHire": false})
	p := f.call(t, host, "profile", nil, "", 200)
	hire := visitAction(p, "catch_guest")
	hire["action"], hire["neighborId"] = "hire", guestDoor
	f.call(t, host, "actions", hire, "manual-visitor-refused-work", 409)
	stationHouseAction(t, f, host, "send-manual-visitor-back-gently", map[string]any{"type": "catch_guest", "neighborId": guestDoor, "action": "gentle"})
	p = f.call(t, guest, "profile", nil, "", 200)
	if p["snapshot"].(map[string]any)["whale"].(map[string]any)["needsKeeperMeal"] != true {
		t.Fatal("gentle sendoff lifted previous restriction")
	}
	stationHouseAction(t, f, guest, "hand-feed-rice-ball-after-flick", map[string]any{"type": "use_feed", "feedId": "berry_teacake"})
	if _, err := f.store.DB().Exec("UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.whale.satiety',24) WHERE user_id=?", guest); err != nil {
		t.Fatal(err)
	}
	f.at = f.at.Add(time.Second)
	if _, err := f.service.forageBatch(t.Context(), "", func(int) int { return 0 }); err != nil {
		t.Fatal(err)
	}
	stationHouseAction(t, f, guest, "disable-visits-during-meal", map[string]any{"type": "set_preference", "key": "autoVisitEnabled", "enabled": false})
	stationHouseAction(t, f, host, "hire-automatic-visitor-after-change", map[string]any{"type": "catch_guest", "neighborId": guestDoor, "action": "hire"})
	p = f.call(t, guest, "profile", nil, "", 200)
	if p["social"].(map[string]any)["away"].(map[string]any)["working"] != true || p["snapshot"].(map[string]any)["whale"].(map[string]any)["needsKeeperMeal"] != false {
		t.Fatal("preference changed an existing hire or rice ball failed to clear restriction")
	}
}
