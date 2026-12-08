package replay

import "math"

func (r *Run) extraAttack(f *Foe, v Point, mark marker) {
	p := r.Player
	a := direction(f.Point, p)
	side := choose(f.pattern%2 == 1, -1., 1.)
	g := grade(f.Tuning.Tier)
	late := f.HP <= f.MaxHp*.5
	spin := float64(f.pattern%2) * math.Pi / 2
	line, disc := mark.line, mark.disc
	offset := func(x, y float64) Point { return safe(point(p, x, y, a)) }
	switch f.Kind {
	case "token":
		for i := 0.; i < g; i++ {
			disc("spin", offset(12*i-24, choose(i == 2, -1., i)*side*58), 32+4*g, 1.14, 9, i*.16)
		}
	case "stack":
		for i := 0.; i < g; i++ {
			w, x := 49+8*g, choose(i == 2, -1., i)*56-30
			line("paper", offset(x, -w), offset(x, w), 17+2*g, 1.27, 13, i*.32)
		}
	case "packet":
		for i := 0.; g > 0 && i <= g; i++ {
			q := offset((i-1)*47, choose(int(i)%2 == 1, 1., -1.)*side*26)
			disc("post", q, 22+3*g, 1.01, 10, math.Floor(i/2)*.32)
		}
	case "rate":
		end := safe(point(f.Point, 142+14*g, 0, a), 6)
		mark("lane", "press", f.Point, end, 18+3*g, .92, 11)
		for i := 1.; i < g; i++ {
			disc("press", point(end, -26, choose(i == 1, side, -side)*54, a), 21+2*g, 1.06, 10, .43)
		}
	case "tabskipper":
		jump := func(q Point, after float64) {
			axis, dist, radius := direction(f.Point, q), distance(f.Point, q), 29+3*g
			cue(disc("paper", q, radius, 1.14, 11, after), "fin", q, radius+16).Ghosts = []Point{point(f.Point, dist*.3, 15*side, axis), point(f.Point, dist*.64, -15*side, axis)}
		}
		jump(safe(p), 0)
		if g > 0 {
			jump(safe(point(forecast(p, v, .4), 0, 30*side, a)), 1.65)
		}
		for i := 1.; i < g; i++ {
			dy := choose(i == 1, -side, side) * 64
			line("paper", offset(-37, dy), offset(43, dy), 10+g, 1.14, 11)
		}
	case "deadlock":
		base := safe(point(f.Point, min(85, distance(p, f.Point)*.5), 0, a), 90)
		arm := func(s, after float64) *Hazard {
			return line("merge", point(base, -54, s*36, a), point(base, 191, s*36, a), 12+3*g, 1.32, 16, after)
		}
		arm(side, 0)
		cue(arm(-side, 1.48), "chain", safe(point(base, 0, side*36, a)), 23)
		if g > 0 {
			arm(side, 2.85)
		}
		for i := 1.; i < g; i++ {
			x := choose(i == 1, 76., -76.)
			line("merge", offset(x, -86), offset(x, 86), 13+g, 1.32, 16, 2.85)
		}
	case "balancecrane":
		cast := func(at Point, after float64) {
			pivot := safe(at, 84)
			to, _ := r.weigh(pivot, a, side)
			radius := 42 + 5*g
			c := cue(disc("heat", to, radius, 1.35, 17, after), "basket", to, radius+11)
			c.Pivot = &pivot
			c.Axis = a
			c.Side = side
		}
		cast(p, 0)
		if g > 0 {
			cast(forecast(p, v, .45), 1.58)
		}
		for i := 1.; i < g; i++ {
			x := choose(i == 1, 73., -73.)
			line("heat", offset(x, -65), offset(x, 65), 13+g, 1.35, 16, 1.58)
		}
	case "batchmanatee":
		start := safe(f.Point, 91)
		d := distance(f.Point, p) + 86
		for n := -1.; n <= 1; n++ {
			q := point(start, 0, 72*n, a)
			h := line("post", q, point(start, d, 72*n, a), 12+2*g, 1.26, 15)
			if n != 0 {
				cue(h, "crate", q, 24)
				if g > 0 {
					line("post", point(start, 44, n*54, a), point(start, d, n*54, a), 12+2*g, 1.12, 15, 1.57)
				}
			}
		}
		for i := 1.; i < g; i++ {
			y := choose(i == 1, side, -side) * 117
			line("post", offset(-86, y), offset(85, y), 12+2*g, 1.12, 15, 1.57)
		}
	case "rollouteels":
		c := safe(p, 127)
		gap := float64((f.pattern+int(f.Seed))%3 - 1)
		row := func(i, after float64) {
			y := (i - 1) * 68
			for col := -1.; col <= 1; col++ {
				if col == gap {
					continue
				}
				h := disc("race", point(c, col*68, y, spin), 24+4*g, 1.42, 20, after)
				if i == 1 && col == choose(gap == -1, 0., -1.) {
					cue(h, "flag", point(c, gap*68, 0, spin), 22)
				}
			}
			for j := 1.; j <= g; j++ {
				if j == 1 && i != 1 || j == 2 && i == 1 {
					continue
				}
				disc("race", point(c, choose(j == 3, -side, side)*126, y, spin), 22+3*g, 1.42, 20, after)
			}
		}
		row(0, 0)
		row(1, 1.55)
		row(2, 2.7)
		if late {
			row(0, 4)
		}
	case "leakhare":
		spill := func(s, after float64) {
			at := point(safe(p, 75), 0, s*choose(late, 34., 0.), a)
			pump := safe(point(f.Point, 15, -s*67, a))
			cue(disc("pouch", at, 39+5*g, 1.38, 18, after), "pump", pump, 25)
			if g > 0 {
				cue(line("pouch", at, safe(point(at, 86, 0, spin)), 10+3*g, 1.02, 12, after+1.55), "pump", pump, 25)
			}
			for i := 1.; i < g; i++ {
				end := safe(point(at, -53, choose(i == 1, s, -s)*90, spin))
				cue(line("pouch", at, end, 14+3*g, 1.02, 15, after+1.55), "pump", pump, 25)
			}
		}
		spill(side, 0)
		if late {
			spill(-side, 2.1)
		}
	case "gradientbarge":
		reach := distance(p, f.Point) + 94
		rod := safe(point(f.Point, min(123, reach*.4), side*40, a))
		fire := func(s, after float64) {
			mast := point(f.Point, 6, s*16, a)
			cue(line("ping", mast, point(mast, reach, 0, a), 14+4*g, 1.4, 22, after), "rod", rod, 19).Reach = reach
			for i := 1.; i < g; i++ {
				y := choose(i == 1, s, -s) * 92
				line("ping", offset(-48, 0), offset(64, y), 11+2*g, 1.23, 18, after+.61)
			}
		}
		fire(side, 0)
		if late {
			fire(-side, 2.5)
		}
	}
}
