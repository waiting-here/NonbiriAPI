package replay

import "math"

// Every third cast in deep water replaces the normal pattern. Each major has
// its own counter or escape lane, with an additional constraint at tier six.
func (r *Run) deepAttack(f *Foe, v Point, mark marker) {
	six, late := f.Tuning.Tier == 6, f.HP <= f.MaxHp*.5
	p := r.Player
	angle := direction(f.Point, p)
	side := choose(f.pattern%2 != 0, -1., 1.)
	line, disc := mark.line, mark.disc
	hub := safe(p, 124)
	q := func(x, y float64) Point { return point(hub, x, side*y, angle) }
	spoke := func(i, n, radius float64) Point { return point(hub, radius, 0, angle+side*i*tau/n) }
	size := choose(six, 4., 0.)
	signs := [...]float64{-1, 1}
	switch f.Kind {
	case "elite":
		blocks := []Point{q(-58, -34), q(22, -51), q(40, 35), q(-50, 55)}
		for i, at := range blocks[:choose(six, 4, 3)] {
			disc("heat", at, 35+size, 1.23, 16)
			if i > 0 {
				line("heat", blocks[i-1], at, 11+size, 1.23, 15)
			}
		}
	case "cache":
		relay, origin := safe(q(22, 51)), safe(q(58, -48))
		mark("lane", "post", f.Point, relay, 18+size, 1.17, 15)
		mark("lane", "post", relay, origin, 18+size, 1.12, 15, 1.48)
		mark("lane", "post", origin, f.Point, 18+size, 1.04, 16, 2.96)
		disc("post", relay, 46+size, 1.04, 15, 2.96)
		if six {
			disc("post", origin, 44, 1.04, 16, 2.96)
		}
	case "retry":
		for i := range choose(six, 4, 3) {
			disc("echo", spoke(float64(i), 4, 65), 35+size, 1.15, 15)
		}
		disc("echo", hub, 53+size, 1.12, 16, 1.32)
	case "conflict":
		fork := q(15, 0)
		for _, s := range signs {
			line("merge", q(-129, s*108), fork, 27+size, 1.24, 16)
		}
		line("merge", fork, q(145, 0), 27+size, 1.2, 17, 1.06)
		for _, s := range signs {
			line("merge", q(90, s*102), q(145, 0), 18+size, 1.2, 16, 1.06)
		}
		if six {
			line("merge", q(-9, 129), fork, 20, 1.2, 16, 1.06)
		}
	case "inject":
		lure := forecast(hub, v, .21)
		mark("ring", "bait", lure, lure, 104+size, 1.24, 16, 0, 71)
		disc("bait", lure, 54+size, 1.26, 16, .64)
		for _, at := range []Point{q(-44, -78), q(-44, 78), q(91, 0)}[:choose(six, 3, 2)] {
			line("bait", lure, at, 15+size, 1.18, 15, .97)
			disc("bait", at, 37+size, 1.18, 16, .97)
		}
	case "temp":
		for i := 0.; i < choose(six, 6., 5.); i++ {
			disc("fever", spoke(i, 3.6, 25+i*18), 39+size, 1.19, 15, choose(i < 3, 0., 1.04))
		}
	case "quant":
		for i := range choose(six, 6, 5) {
			x, s := float64(i-2)*48, choose(i%2 == 1, -1., 1.)
			line("slice", q(x, s*126), q(x, -s*choose(six, 44., 28.)), 18+size, 1.21, 16, choose(i == 1, 1.06, 0.))
		}
	case "deadlock":
		corners := []Point{q(-79, -79), q(79, -79), q(79, 79), q(-79, 79)}
		for i := range 4 {
			h := line("merge", corners[i], corners[(i+1)%4], 17+size, 1.32, 16, choose(i < 2, 0., 1.45))
			if i == 2 {
				cue(h, "chain", q(0, -79), 23)
			}
		}
		if six {
			line("merge", corners[0], corners[2], 14, 1.32, 16, 1.45)
		}
	case "balancecrane":
		for _, s := range signs {
			disc("heat", q(s*79, 0), 39+size, 1.28, 16)
		}
		to := q(0, 50)
		c := cue(disc("heat", to, 47+size, 1.35, 17, 1.51), "basket", to, 62)
		c.Pivot = &hub
		c.Axis = angle
		c.Side = side
		if six {
			line("heat", q(-63, -60), q(63, -60), 20, 1.35, 16, 1.51)
		}
	case "batchmanatee":
		for _, s := range signs {
			start := q(-121, s*48)
			cue(line("post", start, q(121, s*48), 17+size, 1.36, 15), "crate", start, 24)
			line("post", q(s*60, -125), q(s*60, 125), 16+size, 1.24, 15, 1.45)
		}
		if six {
			line("post", q(-121, 107), q(121, 107), 18, 1.21, 15, 2.48)
		}
	case "boss":
		for i := 0.; i < choose(six, 3., 2.); i++ {
			line("heat", q(-106, i*56-56), q(92, i*56-56), 15+size, 1.2, 20)
		}
		disc("heat", q(75, 40), 43+size, 1.14, 21, 1.53)
		if late {
			disc("heat", q(-56, 78), 41+size, 1.14, 21, 1.91)
		}
	case "timeout":
		for i := 0.; i < choose(six, 3., 2.); i++ {
			line("clock", hub, spoke(i, 3, 143), 15+size, 1.28, 20, i*.38)
		}
		mark("ring", "clock", hub, hub, 115+size, 1.38, 22, 1.25, 57-size)
		if late {
			disc("clock", hub, 51+size, 1.13, 19, 2.4)
		}
	case "overfit":
		a := angle
		for _, step := range r.footsteps {
			if distance(p, step) > 35 {
				a = direction(step, p)
				break
			}
		}
		for _, s := range signs {
			disc("chalk", point(hub, s*82, 0, a), 37+size, 1.23, 18)
			disc("chalk", point(hub, s*31, 0, a), 32+size, 1.23, 18, .94)
		}
		if six {
			line("chalk", point(hub, -136, 0, a), point(hub, 136, 0, a), 28, 1.23, 19, .94)
		}
		if late {
			disc("chalk", point(hub, 0, 68*side, a), 38+size, 1.23, 19, .94)
		}
	case "benchmark":
		for i, n := range []float64{0, -1, 1} {
			line("race", q(-122, n*78), q([...]float64{123, 81, 48}[i], n*78), 26+size, 1.36, 20)
		}
		if six {
			line("race", q(109, -138), q(109, 138), 19, 1.26, 20, 1.68)
		}
		if late {
			line("race", q(-70, -133), q(-70, 133), 19+size, 1.26, 20, 2.16)
		}
	case "vibe":
		for i := 0.; i < 5; i++ {
			line("vibe", spoke(i, 5, 129), spoke(i+2, 5, 129), 16+size, 1.42, 19, math.Floor(i/2)*.57)
		}
		if six {
			mark("ring", "vibe", hub, hub, 144, 1.23, 20, 2, 122)
		}
		if late {
			mark("ring", "vibe", hub, hub, 117+size, 1.16, 20, 1.55, 81)
		}
	case "rag":
		chin := q(-99, 0)
		for i := choose(six, -2., -1.); i <= choose(six, 2., 1.); i++ {
			at := q(102-math.Abs(i)*16, i*65)
			disc("pouch", at, 44+size, 1.22, 18, .16*math.Abs(i))
			line("pouch", at, chin, 24+size, 1.28, 21, 1.21)
		}
		disc("pouch", chin, 47+size, 1.14, 21, 1.95)
		if late {
			mark("lane", "pouch", f.Point, safe(q(135, 0)), 22+size, 1.15, 22, 2.41)
		}
	case "paywall":
		for i, n := range []float64{0, 2, 3, 5, 1, 4}[:choose(six, 6, 4)] {
			coin := spoke(n, 6, 111)
			disc("toll", coin, 28+size, 1.24, 19, float64(i%2)*.45)
			line("toll", coin, hub, 16+size, 1.2, 19, 1.09)
		}
		disc("toll", hub, 57+size, 1.22, 21, 2.03)
		if late {
			disc("toll", q(0, 94), 40+size, 1.19, 20, 2.57)
		}
	case "rollouteels":
		for wave := range choose(late, 3, 2) {
			for i := -2; i <= 2; i++ {
				for j := -1; j <= 1; j++ {
					if (i == 2 || i == -2) && !six || (i+j+wave)%2 != 0 || wave == 2 && j != 0 {
						continue
					}
					h := disc("race", q(float64(i*62), float64(j*67)), 29+size, 1.4, 20, float64(wave)*1.5+choose(i == -1 || i == 2, .57, 0.))
					if i == 0 && j == -1 {
						cue(h, "flag", hub, 22)
					}
				}
			}
		}
	case "leakhare":
		pump := safe(point(f.Point, 12, -side*63, angle))
		root := q(-47, 0)
		cue(disc("pouch", root, 39+size, 1.32, 18), "pump", pump, 25)
		for _, end := range []Point{q(64, -68), q(64, 68), q(-111, 80)}[:choose(six, 3, 2)] {
			cue(line("pouch", root, end, 16+size, 1.22, 16, 1.12), "pump", pump, 25)
		}
		if late {
			cue(disc("pouch", q(80, 0), 42+size, 1.23, 18, 2.2), "pump", pump, 25)
		}
	case "gradientbarge":
		reach := distance(p, f.Point) + 72
		rod := safe(point(f.Point, min(123, reach*.4), side*40, angle))
		chain := []Point{q(74, 0), q(0, 85), q(-80, -15), q(-23, -104)}
		cue(line("ping", f.Point, chain[0], 21+size, 1.4, 22), "rod", rod, 19).Reach = reach
		for i := 1; i < choose(six, 4, 3); i++ {
			line("ping", chain[i-1], chain[i], 14+size, 1.18, 19, float64(i)*.64+.47)
		}
		if late {
			line("ping", chain[2], q(104, -82), 17+size, 1.17, 20, 2.74)
		}
	}
}
