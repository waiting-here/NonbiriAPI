package replay

import "math"

type kit struct{ reach, cycle float64 }

var kits = map[string]kit{
	"gradientbarge": {318, 3.7},
	"leakhare":      {300, 3.66},
	"rollouteels":   {312, 3.6},
	"batchmanatee":  {292, 4.18},
	"balancecrane":  {304, 4.3},
	"deadlock":      {298, 4.22},
	"tabskipper":    {180, 5.55},
	"elite":         {305, 4.05},
	"cache":         {250, 4.25},
	"retry":         {310, 4.25},
	"conflict":      {305, 4.15},
	"inject":        {298, 4.18},
	"temp":          {312, 4.1},
	"quant":         {296, 4.2},
	"boss":          {292, 3.68},
	"timeout":       {312, 3.52},
	"overfit":       {322, 3.4},
	"benchmark":     {308, 3.55},
	"vibe":          {306, 3.62},
	"rag":           {312, 3.65},
	"paywall":       {308, 3.58},
	"probe":         {210, 5.6},
	"wrap":          {206, 5.9},
	"spinner":       {60, 5.2},
	"pressure":      {203, 4.65},
	"gc":            {230, 4.95},
}

func billboard(p Point, a, half float64) (Point, Point) { return ray(p, a, -half), ray(p, a, half) }
func lead(h *Hazard, s float64)                         { h.lead = &s }
func rail(origin, delta, size float64) float64 {
	if delta > 0 {
		return (size - 6 - origin) / delta
	}
	if delta < 0 {
		return (6 - origin) / delta
	}
	return math.Inf(1)
}
func (r *Run) cast(f *Foe) {
	start := len(r.Hazards)
	p := r.Player
	velocity := Point{r.Heading.X * r.speed(), r.Heading.Y * r.speed()}
	mark := func(shape, ink string, a, b Point, radius, warning, damage float64, delays ...float64) *Hazard {
		after, inner := 0., 0.
		if len(delays) > 0 {
			after = delays[0]
		}
		if len(delays) > 1 {
			inner = delays[1]
		}
		tell := max(.68, warning*f.Tuning.tell)
		h := &Hazard{
			Point:   a,
			Shape:   shape,
			Ink:     ink,
			TX:      b.X,
			TY:      b.Y,
			Radius:  radius,
			Inner:   inner,
			Warning: tell,
			Delay:   tell + after*f.Tuning.tell,
			damage:  math.Round(damage * f.Tuning.impact),
			Owner:   f.ID,
		}
		r.Hazards = append(r.Hazards, h)
		f.committed = max(f.committed, h.Delay+choose(shape == "lane", .48, 0.))
		return h
	}
	ahead := func(seconds float64) Point {
		if length(velocity) > 1 {
			return onDeck(p.X+velocity.X*seconds, p.Y+velocity.Y*seconds, 19)
		}
		q := ray(p, f.Seed+float64(f.pattern)*1.7, 47)
		return onDeck(q.X, q.Y, 19)
	}
	charge := func(ink string, reach, width, tell, damage float64, aim Point, after float64) Point {
		a := direction(f.Point, aim)
		d := max(0, min(reach, rail(f.X, math.Cos(a), worldW), rail(f.Y, math.Sin(a), worldH)))
		end := ray(f.Point, a, d)
		mark("lane", ink, f.Point, end, width, tell, damage, after)
		return end
	}
	stripe := func(ink string, center Point, angle, half, width, tell, damage, after float64) {
		a, b := billboard(center, angle, half)
		mark("stripe", ink, a, b, width, tell, damage, after)
	}
	late := f.HP <= f.MaxHp*.5
	r.planAttack(f, velocity, mark, ahead, charge, stripe)
	f.committed = timeToLand(r.Hazards[start:])
	r.finishCast(f, late)
}

func (r *Run) finishCast(f *Foe, late bool) {
	if f.Kind == "boss" && late && f.pattern%4 == 2 {
		r.spawn("rate", r.random())
		r.spawn("token", r.random())
	}
	f.pattern++
	k, _ := kitFor(f)
	f.Next = max(f.committed+f.Tuning.recovery, k.cycle*f.Tuning.cadence*choose(f.data.boss && late, .8, 1.))
}
