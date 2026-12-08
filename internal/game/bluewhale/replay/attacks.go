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
	late, advanced := f.HP < f.MaxHp*.52, f.Tuning.Tier >= 3
	pattern := float64(f.pattern)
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
		q := ray(p, f.Seed+pattern*1.7, 47)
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
	if r.VoyageState != nil {
		late = f.HP <= f.MaxHp*.5
		r.planAttack(f, velocity, mark, ahead, charge, stripe)
		f.committed = timeToLand(r.Hazards[start:])
		r.finishCast(f, late)
		return
	}
	// Existing tickets use the original attack geometry and recovery windows.
	switch f.Kind {
	case "probe":
		end := ray(f.Point, direction(f.Point, p), 240)
		mark("stripe", "ping", f.Point, end, 9, 1.12, 12)
		if advanced {
			mark("stripe", "ping", end, f.Point, 11, .96, 12, 1.16)
		}
	case "wrap":
		horizontal := math.Abs(f.X-p.X) >= math.Abs(f.Y-p.Y)
		along, across, limit := p.X, p.Y, float64(worldH)
		if !horizontal {
			along, across, limit = p.Y, p.X, worldW
		}
		row := func(x, y float64) Point {
			if horizontal {
				return onDeck(x, y, 19)
			}
			return onDeck(y, x, 19)
		}
		line := func(offset, after float64) {
			mark("stripe", "paper", row(along-94, offset), row(along+94, offset), 12, 1.18, 13, after)
		}
		line(across, 0)
		if advanced {
			feed := 1.
			if across >= 96 && (across > limit-96 || f.pattern%2 == 1) {
				feed = -1
			}
			line(across+feed*70, 1.22)
		}
	case "spinner":
		mark("disc", "spin", f.Point, f.Point, 54, 1.15, 13)
		if advanced {
			mark("ring", "spin", f.Point, f.Point, 104, 1.07, 14, 1.2, 62)
		}
	case "pressure":
		end := charge("press", 221, 23, 1.08, 17, p, 0)
		if advanced {
			stripe("press", end, direction(f.Point, end)+math.Pi/2, 77, 14, 1.04, 17, 1.42)
		}
	case "gc":
		q := ahead(.56)
		mark("disc", "pause", p, p, 38, 1.12, 16)
		mark("disc", "pause", q, q, 42, 1.04, 16, .78)
	case "elite":
		mark("disc", "heat", p, p, 57, 1.6, 16)
		if advanced {
			q := ahead(.72)
			h := mark("disc", "heat", q, q, 47, 1.22, 16, .87)
			if f.pattern%2 == 0 {
				lead(h, .62)
			}
		}
	case "boss":
		if f.pattern%3 == 1 {
			end := charge("heat", 310+f.Tuning.reach, 19, 1.15, 24, p, 0)
			if advanced && f.pattern%6 == 1 {
				mark("disc", "heat", end, end, 53, 1.12, 22, 1.2)
			}
		} else {
			for i := range choose(late, 3, 2) {
				a := f.Seed + pattern + float64(i)*math.Pi
				tell := 1.4 + float64(i)*.16
				q := p
				if i == 2 && length(velocity) > 0 {
					s := min(tell*choose(advanced, f.Tuning.tell, 1.)*.84, 205/length(velocity))
					q = Point{p.X + velocity.X*s, p.Y + velocity.Y*s}
				} else if i != 0 {
					q = ray(p, a, 64)
				}
				q = onDeck(q.X, q.Y, 19)
				mark("disc", "heat", q, q, 45, tell, 21)
			}
		}
	case "cache":
		shift := .95 * f.Tuning.tell
		end := charge("post", 280+f.Tuning.reach, 19, 1.15, 15, onDeck(p.X+velocity.X*shift, p.Y+velocity.Y*shift, 19), 0)
		mark("lane", "post", end, f.Point, 19, .85, 16, 1.5)
		if advanced {
			lead(mark("disc", "post", p, p, 44, 1.17, 16, 1.55), choose(f.pattern%2 == 0, .56, 0.))
		}
	case "retry":
		for i := range 3 {
			mark("disc", "echo", p, p, 45+7*float64(i), choose(i == 0, 1.25, .7), 15, choose(i == 0, 0., 1.25+float64(i-1)*.75))
		}
		if advanced {
			lead(mark("disc", "echo", p, p, 50, 1.12, 16, 1.96), .69)
		}
	case "conflict":
		a := float64(f.pattern%2) * math.Pi / 4
		for i := range choose(advanced, 3, 2) {
			q := p
			angle := a + float64(i)*math.Pi/2
			if i == 2 {
				q = ahead(1.16)
				angle = a + math.Pi/4
			}
			stripe("merge", q, angle, 135, 17, 1.2, 16, .48*float64(i))
		}
	case "inject":
		q := ahead(.45)
		a := direction(f.Point, q)
		for _, side := range []float64{-1, 1} {
			mark("stripe", "bait", ray(q, a+side*.54, -195), q, 16, 1.2, 15)
		}
		mark("disc", "bait", q, q, 45, 1.05, 16, .55)
		if advanced {
			lead(mark("ring", "bait", p, p, 94, 1.18, 16, 1.32, 46), .52)
		}
	case "temp":
		q := ahead(.32)
		spin := f.Seed + pattern*1.1
		for i := range 3 {
			v := ray(q, spin+float64(i)*tau/3, 58)
			v = onDeck(v.X, v.Y, 19)
			mark("disc", "fever", v, v, 40, 1.18, 15, float64(i)*.24)
		}
		if advanced {
			stripe("fever", ahead(.84), spin+math.Pi/6, 128, 17, 1.12, 19, 1.12)
		}
	case "quant":
		a := direction(f.Point, p)
		for _, side := range []float64{-1, 1} {
			q := Point{p.X - math.Sin(a)*side*46, p.Y + math.Cos(a)*side*46}
			stripe("slice", q, a, 126, 18, 1.22, 16, 0)
		}
		if advanced {
			stripe("slice", p, a, 126*1.05, 19, 1.12, 17, 1.05)
		}
	case "timeout":
		mark("ring", "clock", p, p, 102, 1.45, 22, 0, 48)
		if late || f.pattern%2 == 1 {
			mark("disc", "clock", p, p, 42, .95, 19, 1.5)
		}
		if advanced {
			q := ahead(.65)
			mark("ring", "clock", q, q, 98, 1.38, 21, 1.62, 53)
		}
	case "overfit":
		var marks []Point
		for _, q := range append(r.footsteps[:len(r.footsteps):len(r.footsteps)], p) {
			clear := true
			for _, old := range marks {
				if distance(old, q) <= 34 {
					clear = false
					break
				}
			}
			if clear {
				marks = append(marks, q)
			}
		}
		for i, q := range marks {
			mark("disc", "chalk", q, q, 34, 1.22, 18, float64(i)*.12)
		}
		if first := marks[0]; late && distance(first, p) > 45 {
			mark("stripe", "chalk", first, p, 16, 1.05, 19, .85)
		}
		if advanced {
			for i := len(r.footsteps) - 1; i >= 0; i-- {
				q := r.footsteps[i]
				if d := distance(p, q); d > 22 {
					shift := clip(length(velocity)*1.04, 48, 169) / d
					v := onDeck(p.X+(p.X-q.X)*shift, p.Y+(p.Y-q.Y)*shift, 19)
					mark("disc", "chalk", v, v, 42, 1.2, 20, .32)
					break
				}
			}
		}
	case "benchmark":
		horizontal := f.pattern%2 == 0
		reach := choose(advanced, 137., 118.)
		center := onDeck(p.X, p.Y, reach+12)
		first := (f.pattern + int(f.Seed)) % 4
		for wave := range choose(late || advanced && f.pattern%2 == 1, 2, 1) {
			alongX := horizontal
			if advanced && wave == 1 {
				alongX = !alongX
			}
			pos := func(along, across float64) Point {
				if alongX {
					return Point{center.X + along, center.Y + across}
				}
				return Point{center.X + across, center.Y + along}
			}
			gap := first
			if wave > 0 {
				gap = choose(first == 3, 2, first+1)
			}
			marked := false
			for i := range 4 {
				if i == gap {
					continue
				}
				off := (float64(i) - 1.5) * 47
				h := mark("stripe", "race", pos(-reach, off), pos(reach, off), choose(advanced, 21., 19.), 1.5, 20, float64(wave)*1.75)
				if !marked {
					h.Gate = &Gate{Point: pos(0, (float64(gap)-1.5)*47)}
					marked = true
				}
			}
		}
	case "vibe":
		aim := direction(f.Point, p) + choose(f.pattern%2 == 1, math.Pi/5, 0.)
		reach := 235 + f.Tuning.reach
		for i := range 5 {
			a := aim + float64(i)*tau/5
			mark("stripe", "vibe", ray(f.Point, a, 24), ray(f.Point, a, reach), 16, 1.34, 19)
		}
		if late {
			mark("ring", "vibe", p, p, 102, 1.14, 20, 1.18, 48)
		}
		if advanced {
			for i := range 3 {
				a := aim + math.Pi/5 + float64(i-1)*tau/5
				mark("stripe", "vibe", ray(f.Point, a, 28), ray(f.Point, a, reach-18), 16, 1.15, 19, 1.42)
			}
		}
	case "rag":
		mark("ring", "pouch", p, p, 110, 1.44, 21, 0, 56)
		count := choose(late, 3, 2)
		for i := range count {
			q := ray(p, f.Seed+pattern*1.3+float64(i)*tau/float64(count), 44)
			q = onDeck(q.X, q.Y, 19)
			mark("disc", "pouch", q, q, 34, 1.24, 18, .32+float64(i)*.18)
		}
		if late {
			charge("pouch", 292+f.Tuning.reach, 20, 1.12, 22, ahead(.35), 1.48)
		}
		if advanced {
			lead(mark("disc", "pouch", p, p, 46, 1.15, 19, 1.62), .54)
		}
	case "paywall":
		c := onDeck(p.X, p.Y, 94)
		open := (f.pattern + int(f.Seed)) % 4
		corners := []Point{{c.X - 66, c.Y - 66}, {c.X + 66, c.Y - 66}, {c.X + 66, c.Y + 66}, {c.X - 66, c.Y + 66}}
		a, b := corners[open], corners[(open+1)%4]
		mid := Point{(a.X + b.X) / 2, (a.Y + b.Y) / 2}
		angle := direction(a, b)
		marked := false
		for i := range 4 {
			if i == open {
				continue
			}
			h := mark("stripe", "toll", corners[i], corners[(i+1)%4], 15, 1.36, 19)
			if !marked {
				h.Gate = &Gate{mid, &angle}
				marked = true
			}
		}
		mark("disc", "toll", c, c, 46, 1.32, 21, .22)
		if late {
			q := ray(c, direction(c, mid), 92)
			q = onDeck(q.X, q.Y, 19)
			mark("disc", "toll", q, q, 44, 1.12, 20, 1.24)
		}
		if advanced {
			stripe("toll", ahead(.72), f.Seed+pattern*.9, 124, 17, 1.16, 19, 1.52)
		}
	}
	r.finishCast(f, late)
}
func (r *Run) finishCast(f *Foe, late bool) {
	if f.Kind == "boss" && late && f.pattern%4 == 2 {
		r.spawn("rate", r.random(), 1)
		r.spawn("token", r.random(), 1)
	}
	f.pattern++
	k, _ := kitFor(f)
	f.Next = max(f.committed+f.Tuning.recovery, k.cycle*f.Tuning.cadence*choose(f.data.boss && late, .8, 1.))
}
