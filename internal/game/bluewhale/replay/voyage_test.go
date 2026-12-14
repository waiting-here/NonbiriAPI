package replay

import (
	"encoding/json"
	"errors"
	"math"
	"slices"
	"testing"
)

func replayBody(t *testing.T, commands []byte, retired bool) []byte {
	t.Helper()
	body, err := json.Marshal(recording{Width: 1280, Height: 720, Commands: commands, Retired: retired})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

// Recorded card ticks and outcomes are from the standalone game. Recreate
// its circular stick input without storing one motion record per frame.
func circle(start, end int, picks ...int) []byte {
	var c []byte
	for tick := start; tick < end; tick++ {
		if len(picks) > 0 && tick == picks[0] {
			c = append(c, pick, 0)
			picks = picks[1:]
		}
		x, y := byte(int8(math.Round(127*math.Sin(float64(tick)/88)))), byte(int8(math.Round(127*math.Cos(float64(tick)/88))))
		if tick%260 == 0 {
			c = append(c, dash, x, y)
		}
		c = append(c, move, 1, 0, x, y)
	}
	return c
}
func TestVoyageCheckpointAndFirstDeepWatch(t *testing.T) {
	ctx := t.Context()
	picks := []int{
		522, 1943, 3424, 4240, 4731, 4805, 4863, 6345, 6761, 6900,
		8368, 9365, 10603, 12727, 13978, 15421, 16096, 17526, 19320, 21282,
		21966, 23508, 24824, 26250, 26913, 28487, 29901, 31199, 32601, 33661,
		35181, 36589, 38311, 39447, 40389, 41492, 42642, 44258, 46618, 48764,
		51331, 53416, 55728, 56879, 57977, 59109, 60317, 62178, 64061, 65620,
		67173, 68801, 70402, 73812, 76272, 77874, 78760, 80157, 81520, 83009,
		84121, 85414, 87011, 89621,
	}
	standard, err := VerifyRun(ctx, 42, "voyage", 0, nil, replayBody(t, circle(0, 90200, picks...), false), "checkpoint")
	if err != nil || !standard.Won || standard.Score != 388242 || standard.BattleScore != 385158 || standard.Standard == nil || standard.Ticks != 90200 {
		t.Fatalf("standard: ticks=%d score=%d err=%v", standard.Ticks, standard.Score, err)
	}
	for _, cmd := range [][]byte{{move, 1, 0, 0, 0}, {dive, dive}, {pick, 0}} {
		if _, err := VerifyRun(ctx, 42, "endless", 0, standard.Snapshot, replayBody(t, cmd, true), "finish"); !errors.Is(err, ErrInvalid) {
			t.Fatalf("invalid dive %v: %v", cmd, err)
		}
	}
	seg := append([]byte{dive}, circle(90200, 98461, 91295, 92643, 93958, 95526)...)
	saved, err := VerifyRun(ctx, 42, "endless", 0, standard.Snapshot, replayBody(t, seg, false), "seal")
	if err != nil || saved.Progress == nil || *saved.Progress != (Milestone{Progress: 9, Score: 439161, Ticks: 98365, Centis: 163942}) || saved.SegmentTicks != 8261 {
		t.Fatalf("first deep watch: %+v ticks=%d err=%v", saved.Progress, saved.SegmentTicks, err)
	}
	end, err := VerifyRun(ctx, 42, "endless", 0, saved.Snapshot, replayBody(t, circle(98461, 112000, 98461, 100021, 101557, 103322, 109584), true), "finish")
	if err != nil || !end.Returned || end.Won || end.Score != 499106 || end.Ticks != 112000 || end.Progress == nil || *end.Progress != *saved.Progress || end.Standard == nil || *end.Standard != *standard.Standard {
		t.Fatalf("later farming changed the milestone: %+v %v", end, err)
	}
}
func TestRushChoiceSaveAndLockedScores(t *testing.T) {
	ctx := t.Context()
	actions := append([]byte{build, 0}, circle(0, 1411)...)
	actions = append(actions, intermission, 0)
	first, err := VerifyRun(ctx, 42, "bossrush", 0, nil, replayBody(t, actions, false), "seal")
	if err != nil || first.Progress == nil || first.Progress.Progress != 1 || first.Progress.Ticks != 1411 || first.Build != "salvo" {
		t.Fatalf("first boss: %+v %v", first.Progress, err)
	}
	r, err := RestoreSnapshot(first.Snapshot)
	if err != nil || r.PendingUpgrades != 1 || !slices.Equal(r.Choices, []string{"motor", "offpeak", "reflux"}) || len(r.BossOrder) != 10 {
		t.Fatal("lost hand or boss order", err)
	}
	second, err := VerifyRun(ctx, 42, "bossrush", 0, first.Snapshot, replayBody(t, []byte{pick, 0}, false), "seal")
	if err != nil || second.SegmentTicks != 0 || second.Progress == nil || *second.Progress != *first.Progress {
		t.Fatal("second upgrade must not advance combat", err)
	}
	tail := []byte{pick, 0}
	last := 1411
	for _, tick := range []int{3950, 6205, 10749, 14992, 19647, 24860} {
		tail = append(tail, circle(last, tick)...)
		tail = append(tail, intermission, 0, pick, 0, pick, 0)
		last = tick
	}
	tail = append(tail, circle(last, 26405)...)
	lost, err := VerifyRun(ctx, 42, "bossrush", 0, second.Snapshot, replayBody(t, tail, false), "finish")
	if err != nil || lost.Won || lost.Returned || lost.Score != 53611 || lost.Progress == nil || *lost.Progress != (Milestone{Progress: 7, Ticks: 24860, Centis: 41433, Score: 52284}) {
		t.Fatalf("defeat changed rush record: %+v err=%v", lost, err)
	}
}
func TestVoyageAuthority(t *testing.T) {
	ctx := t.Context()
	for _, tc := range []struct {
		mode  string
		level int
		cmd   []byte
	}{
		{"express", MaxChallenge + 1, []byte{}}, {"bossrush", 1, []byte{build, 0}}, {"escort", 1, []byte{}}, {"endless", 0, []byte{dive}},
		{"voyage", 0, []byte{dive}}, {"bossrush", 0, []byte{build, 3}}, {"bossrush", 0, []byte{intermission, 1}},
		{"bossrush", 0, []byte{build, 1, build, 2}}, {"escort", 0, []byte{pick, 0}},
	} {
		if _, err := VerifyRun(ctx, 42, tc.mode, tc.level, nil, replayBody(t, tc.cmd, true), "finish"); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%+v: %v", tc, err)
		}
	}
	a10 := []int{
		206, 364, 784, 1434, 1934, 2671, 2983, 3318, 4200, 4629,
		5282, 5885, 6045, 6058, 6600, 6913, 7981, 8391, 8836, 9152,
		9732, 9945, 10045, 10519, 10840, 11678, 12323, 12378, 12835, 13137,
		13259, 14304, 14660, 14892, 15414, 15531, 15706, 16426, 16463, 16633,
		16949, 17223, 17536, 17596, 18009, 18084, 18349, 18530, 18883, 19084,
		19346, 19655, 20158, 20765, 20952, 21581, 22268, 23061, 24001, 24605,
		25307, 26225, 26576,
	}
	won, err := VerifyRun(ctx, 42, "express", 10, nil, replayBody(t, circle(0, 26657, a10...), false), "finish")
	if err != nil || !won.Won || won.Returned || won.Score != 133209 || won.BattleScore != 131195 || won.Ticks != 26657 {
		t.Fatalf("A10: %+v %v", won, err)
	}
	escort, err := VerifyRun(ctx, 42, "escort", 0, nil, replayBody(t, circle(0, 2743, 392, 529, 1504, 2019, 2191, 2647), false), "finish")
	if err != nil || escort.Won || escort.Rescued != 0 || escort.Overloads != 3 || escort.HullLoss != 367 || escort.Score != 2887 {
		t.Fatalf("escort: %+v %v", escort, err)
	}
}

func TestSegmentBoundaryKeepsHandOrProgress(t *testing.T) {
	r := NewVoyage("voyage", 42, 800, 600, 4, false)
	r.Mode = "endless"
	r.route = routes["endless"]
	r.BossesDown = 4
	r.Progress = &Milestone{Progress: 9, Ticks: 16500, Score: 30000, Centis: 27500}
	r.ticks = MaxTicks - 1
	if !r.Step(Point{}) || r.Phase != "play" {
		t.Fatal("cumulative hour ended a new segment")
	}
	r.SegmentTicks = MaxTicks - 1
	r.XP = 12
	if !r.Step(Point{}) || r.Phase != "pick" || r.Pick(0) {
		t.Fatal("last tick must let the pilot save the unpicked hand")
	}
	data, err := r.MarshalSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	restored, err := RestoreSnapshot(data)
	if err != nil || restored.SegmentTicks != 0 || !restored.Pick(0) || !restored.Step(Point{}) || restored.ticks != MaxTicks+2 {
		t.Fatal("could not resume across an hour", err)
	}
	restored.SegmentTicks = MaxTicks - 1
	if !restored.Step(Point{}) || restored.Phase != "returned" || *restored.Progress != *r.Progress || restored.Step(Point{}) {
		t.Fatal("failed to return a completed segment with its progress intact")
	}
}
func TestAdvancementAcrossGroupAndShield(t *testing.T) {
	for a := 0; a <= MaxChallenge; a++ {
		want := 1
		if a >= 4 {
			want++
		}
		if a >= 9 {
			want++
		}
		r := NewVoyage("voyage", 3, 1280, 720, a, false)
		r.Mode = "endless"
		r.route = routes["endless"]
		r.BossesDown = 4
		r.Time = 74.99
		r.majorWave()
		if len(r.majors) != 0 {
			t.Fatal("early arrival")
		}
		r.Time = 75
		r.majorWave()
		if len(r.majors) != want {
			t.Fatalf("A%d got %d majors", a, len(r.majors))
		}
		seen := map[string]bool{}
		for _, f := range slices.Clone(r.majors) {
			if seen[f.Kind] {
				t.Fatal("duplicate opponent")
			}
			seen[f.Kind] = true
			hp := f.MaxHp
			r.damage(f, hp*.5)
			if a >= 8 {
				if f.Shield != hp*.5 || f.HP != hp*.5 {
					t.Fatal("missing shield")
				}
				r.damage(f, hp*.5)
				if f.HP != hp*.5 || f.Frenzy != 12 {
					t.Fatal("shield did not absorb the hit")
				}
			} else if f.Shield != 0 {
				t.Fatal("early shield")
			}
			r.damage(f, hp)
			if len(r.majors) > 0 && (r.Progress != nil || len(r.Lineup) != want) {
				t.Fatal("partial group incorrectly counted as cleared")
			}
		}
		if r.Progress == nil || r.Progress.Progress != 9 || len(r.Lineup) > 0 || r.NextRole != "boss" || r.NextArrival != 150 {
			t.Fatal("missing complete group")
		}
		r.Time = 149.99
		r.majorWave()
		if len(r.majors) != 0 {
			t.Fatal("next watch started too early")
		}
		r.Time = 150
		r.majorWave()
		if len(r.majors) != want || !r.hasBoss() {
			t.Fatal("boss group missing")
		}
	}
}
func TestTideInkAndPilotHealth(t *testing.T) {
	r := NewVoyage("express", 42, 800, 600, 10, false)
	announced := r.NextZone
	r.Time = 30
	r.tickDanger(tickDuration, r.Player)
	if r.DangerZone != announced || r.NextZone == announced || district(r.Player) != -1 {
		t.Fatal("wrong tide transition")
	}
	r.Player = Point{50, 50}
	r.DangerZone = 0
	for range 30 {
		r.tickDanger(tickDuration, r.Player)
	}
	if r.HP != 79 || r.MaxHp != 79.9 {
		t.Fatalf("red zone HP %v/%v", r.HP, r.MaxHp)
	}
	r.earn(20000)
	if r.HP != 82 || r.MaxHp != 82.9 {
		t.Fatalf("score HP %v/%v", r.HP, r.MaxHp)
	}
	r.traceInk(Point{30, 50}, r.Player)
	r.crossed = true
	r.tickInk(tickDuration)
	if r.InkLoad != 0 {
		t.Fatal("dash collected ink")
	}
	r.crossed = false
	r.addInk(100)
	for range 60 {
		r.tickInk(tickDuration)
	}
	if r.HP != 74 || r.MaxHp != 82.1 {
		t.Fatalf("overflow HP %v/%v", r.HP, r.MaxHp)
	}
	r.Player = Point{200, 200}
	for range 60 {
		r.tickInk(tickDuration)
	}
	if math.Abs(r.InkLoad-80) > 1e-6 {
		t.Fatal("fresh ink locked the pilot in place")
	}
	r.Player = Point{250, 250}
	r.tickInk(tickDuration)
	r.Player = Point{200, 200}
	before := r.InkLoad
	r.tickInk(tickDuration)
	if r.InkLoad != before {
		t.Fatal("pale ink continued to drain")
	}
	r.drainInk()
	if r.InkLoad != 0 || len(r.InkCells) > 0 {
		t.Fatal("drain left footprints")
	}
}
func TestTideBoundaryHealsTheAnnouncedDistrictAndProtectsCenterAndDash(t *testing.T) {
	r := NewVoyage("voyage", 42, 1280, 720, 8, false)
	// This seed starts in the upper left and announces the upper right.
	oldDistrict, newDistrict := Point{40, 40}, Point{worldW - 40, 40}
	if r.DangerZone != district(oldDistrict) || r.NextZone != district(newDistrict) {
		t.Fatal(r.DangerZone, r.NextZone)
	}
	enemy := &Foe{Point: oldDistrict, HP: 50, MaxHp: 100}
	boss := &Foe{Point: newDistrict, HP: 50, MaxHp: 100, data: enemyType{boss: true}}
	boss.Shield = 10
	r.Foes = []*Foe{enemy, boss}
	r.Player = Point{worldW / 2, worldH / 2}
	r.Time = tidePeriod - tickDuration
	if !r.Step(Point{}) {
		t.Fatal("tide boundary")
	}
	healed := enemy.HP
	if r.DangerZone != district(newDistrict) || healed <= 50 || boss.Shield != 10 || r.TideDamage != 0 {
		t.Fatal(healed, boss.Shield, r.TideDamage)
	}
	r.Player = Point{newDistrict.X - 60, newDistrict.Y}
	if !r.Dash(Point{1, 0}) || !r.Step(Point{}) {
		t.Fatal("dash")
	}
	if enemy.HP != healed || boss.HP != 50 || boss.Shield <= 10 || r.TideDamage != 0 {
		t.Fatal(enemy.HP, boss.HP, boss.Shield, r.TideDamage)
	}
	r.crossed = false
	r.tickDanger(tickDuration, r.Player)
	if r.TideDamage <= 0 {
		t.Fatal("ordinary movement in the new district did not accrue damage")
	}
}

func TestEscortLandingAndDamage(t *testing.T) {
	for _, saved := range []int{0, 1, 3} {
		r := NewVoyage("escort", 7, 800, 600, 0, false)
		e := r.Escort
		b := &e.Boat
		b.Shield = 0
		b.Overload = 1
		r.Foes = nil
		f := r.newFoe("rate")
		f.Point = b.Point
		if r.lockBoat(f, "ram") {
			t.Fatal("point blank ram")
		}
		for range 30 {
			r.tickHull(tickDuration)
		}
		if r.lossTenths() != 10 {
			t.Fatalf("hull loss %d", r.lossTenths())
		}
		r.healBoat(50, "")
		if r.lossTenths() != 10 {
			t.Fatal("repair erased damage")
		}
		e.Leg = 3
		e.Rescued = saved
		e.BlockadeSpawned = true
		b.Point = e.Pier.Point
		r.sailStep(tickDuration)
		if (r.Phase == "won") != (saved > 0) || e.Phase != "arrived" {
			t.Fatalf("landed with %d: %s", saved, r.Phase)
		}
	}
}

func TestRushRematchesAndDockRepairs(t *testing.T) {
	// One shuffle opens with the eels. The other draws them as the final boss.
	for _, tc := range []struct {
		seed uint32
		eels int
	}{{42, 0}, {8, 9}} {
		r := NewVoyage("bossrush", tc.seed, 1280, 720, 0, false)
		if !r.Build(2) || r.Level != 12 || r.MaxHp != 110 {
			t.Fatal("wake build missing")
		}
		seen := map[string]bool{}
		for i := range 10 {
			f := r.majors[0]
			if seen[f.Kind] || (f.Kind == "rollouteels") != (i == tc.eels) {
				t.Fatalf("seed %d, round %d: %s", tc.seed, i+1, f.Kind)
			}
			seen[f.Kind] = true
			if f.Kind == "rollouteels" && ((i == 0 && f.Tuning.Tier != 2) || (i == 9 && f.Tuning.Tier != 5)) {
				t.Fatalf("wrong boss tier %d", f.Tuning.Tier)
			}
			r.HP = 20
			r.damage(f, f.HP)
			if i < 9 {
				if r.Phase != "intermission" || r.Pick(0) || r.Step(Point{}) {
					t.Fatal("intermission advanced combat")
				}
				before := r.HP
				if !r.Intermission(1) || r.HP != before+math.Round(r.MaxHp*.45) || r.DashCharges != r.maxCharges() {
					t.Fatal("repair did not carry to next round")
				}
			}
		}
		if r.Phase != "won" || r.Progress.Progress != 10 || r.Progress.Score != r.Score || r.Intermission(0) {
			t.Fatal("last boss did not seal final score")
		}
	}
}
