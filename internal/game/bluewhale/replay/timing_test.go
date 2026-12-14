package replay

import (
	"math"
	"testing"
)

// A real starting deck without random encounters interfering in a boundary test.
func quietDeck(challenge int) *Run {
	r := NewVoyage("voyage", 42, 1280, 720, challenge, true)
	r.Foes = nil
	r.Drops = nil
	r.spawnIn, r.contractIn, r.fireIn = 100, 100, 100
	return r
}

func resumeDeck(t *testing.T, r *Run) *Run {
	t.Helper()
	data, err := r.MarshalSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	next, err := RestoreSnapshot(data)
	if err != nil {
		t.Fatal(err)
	}
	next.visual = r.visual
	return next
}

func TestTimersEndOnTheirBoundary(t *testing.T) {
	r := quietDeck(0)
	r.ThinkLeft, r.Overdrive, r.Hurt = tickDuration, tickDuration, tickDuration
	r.DashCharges, r.DashRecharge = 0, tickDuration+1e-12
	r.contractIn = tickDuration + 1e-12
	r.dropCrystal(r.Player, 2, false, 1, false)
	r.Step(Point{})
	if r.ThinkMeter != .84 || r.Overdrive != 0 || r.Hurt != 0 || r.Contract == nil || !r.Dash(Point{1, 0}) {
		t.Fatal("a timer consumed an extra tick or swallowed the first pickup")
	}
	for range 13 {
		r.Step(Point{})
	}
	// The dash ends 1/300 s into tick 14. Only the rest of that tick
	// carries the now-vulnerable pilot and the mark fires in that part.
	r.Hazards = []*Hazard{{Shape: "disc", Point: r.Player, Radius: 20, Delay: .01, Warning: .1, damage: 12}}
	r.Step(Point{})
	if r.HP != 68 || r.crossed || r.DashLeft != 0 {
		t.Fatal("landing kept immunity", r.HP, r.DashLeft)
	}
	if cell(Point{28 - 1e-10, 42 - 1e-10}) != cell(Point{28, 42}) || cell(Point{27.999, 42}) == cell(Point{28, 42}) {
		t.Fatal("ink grid border was rounded to the wrong cell")
	}
}

func TestCastAndLungeTiming(t *testing.T) {
	r := quietDeck(3)
	f := r.newFoe("probe")
	f.Point = Point{r.Player.X - 50, r.Player.Y}
	f.Next = tickDuration
	r.tickFoes(tickDuration, -1)
	if len(r.Hazards) == 0 {
		t.Fatal("expected a cast")
	}
	h := r.Hazards[0]
	initial := h.Delay
	r.tickHazards(tickDuration)
	if h.Delay != initial {
		t.Fatal("a new mark lost one frame of warning")
	}
	h.Delay = h.Warning + tickDuration/2
	r.tickHazards(tickDuration)
	if h.Delay != h.Warning {
		t.Fatal("the hidden wait shortened the visible warning")
	}
	r.Hazards = nil
	f.Next = 5
	f.lunge = &lunge{Point: Point{800, 800}, remaining: tickDuration + 1e-10, radius: 2}
	r.tickFoes(tickDuration, -1)
	if f.lunge != nil || f.Point != (Point{800, 800}) {
		t.Fatal("lunge lingered on its final tick")
	}
}

func TestTideClipsMovementAtAxesAndHatch(t *testing.T) {
	from, to := Point{1300, 700}, Point{1700, 700}
	if districtFraction(from, to, 0) != .5 || districtFraction(to, from, 0) != .5 ||
		district(Point{1500 - 1e-11, 700}) != 1 || district(Point{1648 + 1e-11, 980}) != -1 {
		t.Fatal("crossing or returning across the axis miscounted red time")
	}
	from.Y, to.Y = 980, 980
	if math.Abs(hatchFraction(from, to)-.74) > 1e-9 || math.Abs(districtFraction(from, to, 2)-.13) > 1e-9 {
		t.Fatal("the hatch should occupy 296 of these 400 units")
	}
	r := quietDeck(12)
	f := r.newFoe("boss")
	f.Point, f.HP, f.MaxHp, f.Shield = to, 500, 1000, 100
	r.tickEnemyTide(f, from, 2, 1, 1)
	if math.Abs(f.Shield-96.625) > 1e-9 || f.HP != 500 || r.ThinkMeter != 0 {
		t.Fatal("steam and red-zone healing must both use the swept path", f.HP, f.Shield)
	}
	r.SteamExposure = .24
	r.crossed = true
	r.tickSteamPilot(tickDuration, r.Player)
	if r.SteamExposure != .24 {
		t.Fatal("a dash accumulated steam")
	}
	r.crossed = false
	r.tickSteamPilot(tickDuration, r.Player)
	r.bark("interruption", "", 1, true)
	if r.HP != 79 || r.MaxHp != 79.9 || r.TideDamage != 0 || len(r.Effects) != 1 || r.Effects[0].Text != steamBarks[0] {
		t.Fatal("steam shares damage or speech with another source", r.HP, r.Effects)
	}
}

func TestCableAnchorLandingAndManualCut(t *testing.T) {
	r := quietDeck(17)
	r.Time = 27 - tickDuration/2
	start := r.Player
	r.Step(Point{1, 0})
	if r.Anchor == nil || math.Abs(r.Anchor.X-start.X-141*tickDuration/2) > 1e-9 {
		t.Fatal("late anchor", r.Anchor)
	}
	r = resumeDeck(t, r)
	target := *r.Anchor
	r.Time = 30 - tickDuration/2
	r.Player = Point{target.X + 120, target.Y}
	r.Cargo = []*Pickup{{Point: Point{target.X + 60, target.Y}, Kind: "ticket", expiresAt: 41}}
	r.dropCrystal(Point{target.X + 40, target.Y}, 4, false, 2, true)
	r.Hazards = []*Hazard{{Point: Point{target.X + 60, target.Y}, Shape: "disc", Delay: .5, Warning: .6, Radius: 8}}
	r.Step(Point{})
	if r.CablePull == nil || r.Anchor != nil || r.Dash(Point{}) || !r.CablePull.DodgeStarted {
		t.Fatal("manual dash during a pull")
	}
	r = resumeDeck(t, r)
	for range 8 {
		r.Step(Point{})
	}
	if r.CablePull != nil || r.Player != target || r.DashCharges != 1 || r.Dodges != 1 || len(r.Cargo)+len(r.Drops) != 0 || r.Score != 770 || r.XP != 4 {
		t.Fatal("cable failed to dodge and collect", r.Player, r.DashCharges, r.Dodges, r.Score, r.XP)
	}
	for _, tc := range []struct {
		at  float64
		cut bool
	}{{28.99, false}, {29, true}} {
		r := quietDeck(11)
		r.Anchor = &target
		r.Time = tc.at
		if r.canCutCable() != tc.cut || !r.Dash(Point{1, 0}) || r.CableCut != tc.cut {
			t.Fatal("cut window", tc)
		}
		for r.Time < 30-timeEpsilon {
			r.Step(Point{})
		}
		if (r.CablePull == nil) != tc.cut || r.CableCut || r.Anchor != nil || r.venting() != 0 {
			t.Fatal("cut result or early steam", tc)
		}
	}
}

func TestDeepOpenerAndLightningAtTheDiveBoundary(t *testing.T) {
	r := quietDeck(19)
	r.BossesDown = 3
	f := r.newFoe("boss")
	f.pattern = 2
	r.damage(f, f.HP*.5)
	if f.Tuning.Tier != 6 || f.pattern != 2 {
		t.Fatal("half-health reset the required third cast")
	}
	f.Point, f.arrived = r.Player, true
	f.Shield, f.HP = 0, 1
	r.Ranks["chain"], r.Ranks["route"] = 1, 1
	r.Time = tidePeriod
	next := r.NextZone
	r.Anchor = &Point{r.Player.X + 80, r.Player.Y}
	r.lightning()
	if !r.canDive() || r.chainIn != 1.62 {
		t.Fatal("winning lightning lost its cooldown", r.Phase, r.chainIn)
	}
	r = resumeDeck(t, r)
	if !r.Dive() || r.DangerZone != next || r.TideCycle != 1 || r.CablePull == nil || r.chainIn != 1.62 {
		t.Fatal("dive resumed in the previous tide")
	}
}
