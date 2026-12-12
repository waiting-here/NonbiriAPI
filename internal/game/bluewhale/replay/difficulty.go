package replay

import (
	"math"
	"slices"
)

const maxTier = 6

func validTier(tier int) bool { return tier >= 1 && tier <= maxTier }

var anchors = [...][4]float64{
	{0, 1.02, .76, 1}, {5, 1.06, .8, 1}, {11, 1.72, .86, 1.03}, {15, 2.43, 1.25, 1.15},
	{19, 2.66, 1.7, 1.2}, {23, 3.65, 2.2, 1.22}, {27, 4.83, 3.53, 1.27}, {31, 6.18, 3.85, 1.43},
	{35, 7.28, 4.32, 1.47}, {42, 10.18, 5.52, 1.61}, {46, 10.7, 6.08, 1.68},
}

func interpolate(d float64, column int) float64 {
	for i := 1; i < len(anchors); i++ {
		a, b := anchors[i-1], anchors[i]
		if d <= b[0] {
			return a[column] + (b[column]-a[column])*clip((d-a[0])/(b[0]-a[0]), 0, 1)
		}
	}
	return anchors[len(anchors)-1][column]
}
func (r *Run) cleared() float64 {
	switch r.Mode {
	case "express":
		return 0
	case "bossrush":
		return [...]float64{1.5, 2.2, 2.9, 3.6, 4.35, 5.1, 5.9, 6.7, 7.8, 8.6}[min(9, r.BossesDown)]
	case "escort":
		return float64(r.Escort.Leg)
	case "voyage":
		return min(3, float64(r.BossesDown))
	}
	return float64(r.BossesDown)
}
func (r *Run) difficulty() float64 {
	level := float64(r.Level)
	if r.Mode == "bossrush" {
		level = max(level, 12+float64(min(9, r.BossesDown))*1.25)
	}
	cleared := r.cleared()
	earned := max(0, level-1)
	equipment := min(27, earned) + .32*clip(earned-27, 0, 33)
	base := equipment + 2.75*min(3, cleared) + 5*max(0, cleared-3)
	extra := max(0, earned-60) * (.08 / 2.1)
	return base + (24+max(0, base-46))*math.Expm1(.78*math.Log1p(extra))
}
func speedFactor(a int) float64 { return choose(a >= 6, 1.18, choose(a >= 1, 1.06, 1.)) }

var drills = []string{"wrap", "spinner", "probe", "tabskipper"}

// Higher ascensions advance the move set and chip denomination without
// giving early watches the late-game hull and speed curve.
func (r *Run) routeTier(d float64) int {
	natural := 1
	for _, start := range [...]float64{14, 30, 41, 52, 72} {
		if d >= start {
			natural++
		}
	}
	if r.Challenge < 14 {
		return natural
	}
	shift := choose(r.Challenge >= 19, 2, 1)
	switch r.Mode {
	case "express":
		return 1 + shift
	case "voyage":
		return min(3, r.BossesDown) + 1 + shift
	case "endless":
		return min(maxTier, max(r.BossesDown+1, natural)+shift)
	}
	return natural
}

// Tuning is locked at spawn, even when a card choice changes the next wave.
func (r *Run) voyageTuning(kind string, d float64) (tuning, float64) {
	challenge := r.Challenge
	e := bestiary[kind]
	major := e.elite || e.boss
	depth := max(0, d-46)
	swell := math.Pow(1+depth/24, 2.15)
	late := depth / (24 + depth)
	pace := interpolate(d, 3) + .15*late
	progress := clip(d/44, 0, 1)
	t := tuning{Tier: r.routeTier(d)}
	hull := 1 + 1.08*min(1, d/29)
	switch {
	case e.boss:
		hull = interpolate(d, 2)
	case e.elite:
		hull = interpolate(d, 1)
	case e.heavy:
		hull = 1 + .04*progress
	}
	bulk := 1.
	trained := t.Tier >= 3 && slices.Contains(drills, kind)
	if trained {
		bulk = choose(kind == "spinner", 1.85, 1.35)
	}
	hp := max(1, math.Round(e.hp*hull*bulk*swell))
	if challenge >= 2 {
		hp = math.Round(hp * choose(challenge >= 7, 1.3, 1.1))
	}
	if major {
		v := (pace - 1) / .68
		t.speed = pace
		t.reach = min(80, 66*v)
		t.cadence = max(.48, 1-.42*v)
		t.tell = max(.75, 1-.2*v)
		t.impact = 1 + .24*min(1, v) + .32*late
		t.recovery = max(.3, .7-.37*v)
	} else {
		t.speed = 1 + .17*progress + .09*late
		t.cadence = max(.68, 1-.15*progress-.12*late)
		t.tell = 1 - .06*progress - .09*late
		t.impact = 1 + .09*progress + .32*late
		t.recovery = .7 - .16*progress
		if trained {
			t.reach = 12
			if kind == "spinner" {
				t.speed *= 1.65
				t.reach = 36
			}
		}
	}
	t.speed *= speedFactor(challenge)
	return t, hp
}
func (r *Run) newFoe(kind string) *Foe {
	n := len(r.Foes)
	r.spawn(kind, r.random())
	if len(r.Foes) == n {
		return nil
	}
	return r.Foes[n]
}
func (r *Run) rushWave() {
	r.spawnIn = 2.6 + r.random()*1.2
	side := r.random()
	for i := 0; i < 2 && len(r.Foes)-len(r.majors) < 12; i++ {
		r.spawn([...]string{"token", "packet", "stack", "rate"}[int(r.random()*4)], math.Mod(side+.5*float64(i), 1))
	}
}
func (r *Run) majorWave() {
	if r.Mode != "bossrush" && r.Mode != "escort" && len(r.majors) == 0 && r.Time+timeEpsilon >= r.NextArrival {
		r.sendMajors()
	}
}
func (r *Run) drill(kind string, tier int) string {
	if !bestiary[kind].heavy && tier >= 3 && r.Time >= r.nextDrillAt {
		for i := range drills {
			idx := (r.drillTurn + i) % len(drills)
			k := drills[idx]
			if r.lightSlot(k) {
				r.drillTurn = (idx + 1) % len(drills)
				r.nextDrillAt = r.Time + choose(r.Mode == "express", 16., choose(tier >= 4, 19., 25.))
				return k
			}
		}
	}
	return kind
}
