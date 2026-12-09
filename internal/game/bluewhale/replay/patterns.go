package replay

import "math"

type marker func(shape, ink string, a, b Point, radius, warning, damage float64, delays ...float64) *Hazard

func (m marker) disc(ink string, p Point, radius, tell, damage float64, delay ...float64) *Hazard {
	return m("disc", ink, p, p, radius, tell, damage, delay...)
}
func (m marker) line(ink string, a, b Point, radius, tell, damage float64, delay ...float64) *Hazard {
	return m("stripe", ink, a, b, radius, tell, damage, delay...)
}
func cue(h *Hazard, kind string, at Point, radius float64) *Cue {
	h.Cue = &Cue{Kind: kind, At: at, Radius: radius, Pool: kind == "pump"}
	return h.Cue
}
func forecast(p, v Point, t float64) Point { return safe(Point{p.X + v.X*t, p.Y + v.Y*t}) }
func grade(t int) float64                  { return choose(t < 3, 0., choose(t < 5, 1., float64(t-3))) }
func (r *Run) planAttack(f *Foe, velocity Point, mark marker, ahead func(float64) Point, charge func(string, float64, float64, float64, float64, Point, float64) Point, stripe func(string, Point, float64, float64, float64, float64, float64, float64)) {
	if f.Tuning.Tier >= 5 && f.pattern%3 == 2 && (f.data.elite || f.data.boss) {
		r.deepAttack(f, velocity, mark)
		return
	}
	p := r.Player
	g := grade(f.Tuning.Tier)
	late, advanced := f.HP <= f.MaxHp*.5, g > 0
	pattern := float64(f.pattern)
	bearing := direction(f.Point, p)
	side := choose(f.pattern%2 == 1, -1., 1.)
	here := func(x, y float64) Point { return point(p, x, y, bearing) }
	wings := func(draw func(float64)) {
		if g >= 2 {
			draw(side)
		}
		if g >= 3 {
			draw(-side)
		}
	}
	line, disc := mark.line, mark.disc

	switch f.Kind {
	case "probe":
		end := ray(f.Point, direction(f.Point, p), 240)
		mark("stripe", "ping", f.Point, end, 9+2*g, 1.12, 12)
		if advanced {
			mark("stripe", "ping", end, f.Point, 11+2*g, .96, 12, 1.16)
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
			mark("stripe", "paper", row(along-94, offset), row(along+94, offset), 11+2*g, 1.18, 13, after)
		}
		line(across, 0)
		if advanced {
			feed := 1.
			if across >= 96 && (across > limit-96 || f.pattern%2 == 1) {
				feed = -1
			}
			line(across+feed*73, 1.22)
		}
	case "spinner":
		mark("disc", "spin", f.Point, f.Point, 51+g*5, 1.15, 13)
		if advanced {
			mark("ring", "spin", f.Point, f.Point, 95+g*7, 1.07, 14, 1.2, 62)
		}
	case "pressure":
		end := charge("press", 221, 21+4*g, 1.08, 17, p, 0)
		if advanced {
			stripe("press", end, direction(f.Point, end)+math.Pi/2, 77, 13+3*g, 1.04, 17, 1.42)
		}
	case "gc":
		q := ahead(.56)
		mark("disc", "pause", p, p, 36+5*g, 1.12, 16)
		mark("disc", "pause", q, q, 40+5*g, 1.04, 16, .78)
	case "elite":
		mark("disc", "heat", p, p, 54+5*g, 1.6, 16)
		if advanced {
			q := ahead(.72)
			h := mark("disc", "heat", q, q, 43+4*g, 1.22, 16, .87)
			if f.pattern%2 == 0 {
				lead(h, .62)
			}
		}
	case "boss":
		if f.pattern%3 == 1 {
			end := charge("heat", 310+f.Tuning.reach, 17+4*g, 1.15, 24, p, 0)
			if advanced {
				mark("disc", "heat", end, end, 49+4*g, 1.12, 22, 1.2)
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
				mark("disc", "heat", q, q, 42+5*g, tell, 21)
			}
		}
	case "cache":
		shift := .79
		end := charge("post", 280+f.Tuning.reach, 17+3*g, 1.15, 15, onDeck(p.X+velocity.X*shift, p.Y+velocity.Y*shift, 19), 0)
		mark("lane", "post", end, f.Point, 17+3*g, .85, 16, 1.5)
		if advanced {
			lead(mark("disc", "post", p, p, 41+3*g, 1.17, 16, 1.55), choose(f.pattern%2 == 0, .56, 0.))
		}
	case "retry":
		for i := range 3 {
			mark("disc", "echo", p, p, 42+7*float64(i)+5*g, choose(i == 0, 1.25, .7), 15, choose(i == 0, 0., 1.25+float64(i-1)*.75))
		}
		if advanced {
			lead(mark("disc", "echo", p, p, 47+3*g, 1.12, 16, 1.96), .69)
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
			stripe("merge", q, angle, 135, 15+3*g, 1.2, 16, .48*float64(i))
		}
	case "inject":
		q := ahead(.45)
		a := direction(f.Point, q)
		for _, side := range []float64{-1, 1} {
			mark("stripe", "bait", ray(q, a+side*.54, -195), q, 14+3*g, 1.2, 15)
		}
		mark("disc", "bait", q, q, 42+4*g, 1.05, 16, .55)
		if advanced {
			lead(mark("ring", "bait", p, p, 86+6*g, 1.18, 16, 1.32, 46), .52)
		}
	case "temp":
		q := ahead(.32)
		spin := f.Seed + pattern*1.1
		for i := range 3 {
			v := ray(q, spin+float64(i)*tau/3, 58)
			v = onDeck(v.X, v.Y, 19)
			mark("disc", "fever", v, v, 37+4*g, 1.18, 15, float64(i)*.24)
		}
		if advanced {
			stripe("fever", ahead(.84), spin+math.Pi/6, 128, 15+2*g, 1.12, 16, 1.12)
		}
	case "quant":
		a := direction(f.Point, p)
		for _, side := range []float64{-1, 1} {
			q := Point{p.X - math.Sin(a)*side*46, p.Y + math.Cos(a)*side*46}
			stripe("slice", q, a, 126, 16+3*g, 1.22, 16, 0)
		}
		if advanced {
			stripe("slice", p, a, 126*1.05, 16+3*g, 1.12, 17, 1.05)
		}
	case "timeout":
		mark("ring", "clock", p, p, 98+6*g, 1.45, 22, 0, 51-3*g)
		if late || f.pattern%2 == 1 {
			mark("disc", "clock", p, p, 40+3*g, .95, 19, 1.5)
		}
		if advanced {
			q := ahead(.65)
			mark("ring", "clock", q, q, 91+6*g, 1.38, 21, 1.62, 53)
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
			mark("disc", "chalk", q, q, 32+4*g, 1.22, 18, float64(i)*.12)
		}
		if first := marks[0]; late && distance(first, p) > 45 {
			mark("stripe", "chalk", first, p, 15+3*g, 1.05, 19, .85)
		}
		if advanced {
			prediction := ahead(.58)
			for i := len(r.footsteps) - 1; i >= 0; i-- {
				q := r.footsteps[i]
				if d := distance(p, q); d > 22 {
					shift := clip(length(velocity)*1.04, 48, 169) / d
					v := onDeck(p.X+(p.X-q.X)*shift, p.Y+(p.Y-q.Y)*shift, 19)
					prediction = v
					break
				}
			}
			disc("chalk", prediction, 38+4*g, 1.2, 20, .32)
		}
	case "benchmark":
		horizontal := f.pattern%2 == 0
		reach := choose(advanced, 113+g*9, 96.)
		spacing := choose(advanced, 47., 42.)
		center := onDeck(p.X, p.Y, 107)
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
			shift := choose(alongX, p.Y-center.Y, p.X-center.X)
			if shift < -24 {
				gap = wave
			} else if shift > 24 {
				gap = 3 - wave
			}
			marked := false
			for i := range 4 {
				if i == gap {
					continue
				}
				off := (float64(i) - 1.5) * spacing
				h := mark("stripe", "race", pos(-reach, off), pos(reach, off), choose(advanced, 16+g*2, 14.), 1.5, 20, float64(wave)*1.75)
				if !marked {
					h.Gate = &Gate{Point: pos(0, (float64(gap)-1.5)*spacing)}
					marked = true
					wings(func(s float64) {
						line("race", pos(-reach, s*121), pos(reach, s*121), 10+g*2, 1.5, 20, float64(wave)*1.75)
					})
				}
			}
		}
	case "vibe":
		aim := direction(f.Point, p) + choose(f.pattern%2 == 1, math.Pi/5, 0.)
		reach := 235 + f.Tuning.reach
		for i := range 5 {
			a := aim + float64(i)*tau/5
			mark("stripe", "vibe", ray(f.Point, a, 24), ray(f.Point, a, reach), 14+3*g, 1.34, 19)
		}
		if late {
			mark("ring", "vibe", p, p, 98+5*g, 1.14, 20, 1.18, 50-g)
		}
		if advanced {
			for i := range 3 {
				a := aim + math.Pi/5 + float64(i-1)*tau/5
				mark("stripe", "vibe", ray(f.Point, a, 28), ray(f.Point, a, reach-18), 14+3*g, 1.15, 19, 1.42)
			}
		}
	case "rag":
		mark("ring", "pouch", p, p, 104+6*g, 1.44, 21, 0, 56)
		count := choose(late, 3, 2)
		for i := range count {
			q := ray(p, f.Seed+pattern*1.3+float64(i)*tau/float64(count), 44)
			q = onDeck(q.X, q.Y, 19)
			mark("disc", "pouch", q, q, 31+3*g, 1.24, 18, .32+float64(i)*.18)
		}
		if late {
			charge("pouch", 292+f.Tuning.reach, 20, 1.12, 22, ahead(.35), 1.48)
		}
		if advanced {
			lead(mark("disc", "pouch", p, p, 42+4*g, 1.15, 19, 1.62), .54)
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
			h := mark("stripe", "toll", corners[i], corners[(i+1)%4], 13+3*g, 1.36, 19)
			if !marked {
				h.Gate = &Gate{mid, &angle}
				marked = true
			}
		}
		mark("disc", "toll", c, c, 41+4*g, 1.32, 21, .22)
		if late {
			q := ray(c, direction(c, mid), 92)
			q = onDeck(q.X, q.Y, 19)
			mark("disc", "toll", q, q, 44, 1.12, 20, 1.24)
		}
		if advanced {
			stripe("toll", ahead(.72), f.Seed+pattern*.9, 124, 14+3*g, 1.16, 19, 1.52)
		}
	}

	switch f.Kind {
	case "probe":
		end := ray(f.Point, bearing, 240)
		wings(func(s float64) { line("ping", end, here(-84, s*85), 11+g, .96, 12, 1.16) })
	case "wrap":
		if g >= 2 {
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
			feed := choose(across < 96, 1., choose(across > limit-96, -1., side))
			line("paper", row(along-94, across-feed*73), row(along+94, across-feed*73), 11+2*g, 1.18, 13, 1.22)
			if g == 3 {
				line("paper", row(along+90, across-87), row(along+90, across+87), 13, 1.18, 13, 1.22)
			}
		}
	case "spinner":
		if g >= 2 {
			disc("spin", point(f.Point, 98, side*60, bearing), 28+4*g, 1.15, 13)
		}
		if g == 3 {
			mark("ring", "spin", f.Point, f.Point, 148, 1.07, 14, 2.47, 109)
		}
	case "pressure":
		if g >= 2 {
			line("press", here(-56, side*72), here(42, side*72), 13+2*g, 1.08, 16)
		}
		if g == 3 {
			line("press", here(-58, -97), here(-58, 97), 15, 1.04, 17, 1.42)
		}
	case "gc":
		if advanced {
			line("pause", here(-67, 0), here(67, 0), 12+g*2, 1.12, 15)
		}
		q := ahead(.56)
		wings(func(s float64) { line("pause", q, point(q, 0, s*106, bearing), 13+2*g, 1.04, 16, .78) })
	case "elite":
		if g >= 2 {
			disc("heat", here(-9, side*78), 29+3*g, 1.6, 16)
		}
		if g == 3 {
			line("heat", here(-61, -side*98), here(64, -side*72), 20, 1.22, 16, .87)
		}
	case "boss":
		if f.pattern%3 == 1 {
			wings(func(s float64) { line("heat", here(-65, s*62), here(64, s*62), 13+g, 1.15, 20) })
		} else {
			if advanced {
				line("heat", here(-83, 0), here(83, 0), 12+g*2, 1.4, 19)
			}
			wings(func(s float64) { disc("heat", here(12, s*92), 32+g*2, 1.56, 20) })
		}
	case "cache":
		route := direction(f.Point, onDeck(p.X+velocity.X*.79, p.Y+velocity.Y*.79, 19))
		wings(func(s float64) { disc("post", point(f.Point, distance(p, f.Point), s*65, route), 30+g*3, .85, 15, 1.5) })
	case "retry":
		if g >= 2 {
			disc("echo", here(0, side*86), 34+g*3, .7, 15, 2)
		}
		if g == 3 {
			q := here(0, -side*68)
			mark("ring", "echo", q, q, 49, 1.12, 16, 1.96, 25)
		}
	case "conflict":
		a := float64(f.pattern%2) * math.Pi / 4
		if g >= 2 {
			line("merge", point(p, -113, side*78, a), point(p, 113, side*78, a), 14+g, 1.2, 16, .48)
		}
		if g == 3 {
			line("merge", point(p, -93, 93, a), point(p, 93, -93, a), 19, 1.2, 16, .96)
		}
	case "inject":
		q := ahead(.45)
		wings(func(s float64) { line("bait", q, point(q, 90, s*83, direction(f.Point, q)), 11+2*g, 1.05, 16, .55) })
	case "temp":
		q := ahead(.32)
		spin := f.Seed + pattern*1.1
		if g >= 2 {
			disc("fever", point(q, 105, 0, spin+side*math.Pi/3), 32+g*3, 1.18, 15, .48)
		}
		if g == 3 {
			line("fever", point(q, -124, 0, spin-math.Pi/3), point(q, 124, 0, spin-math.Pi/3), 20, 1.12, 16, 1.12)
		}
	case "quant":
		wings(func(s float64) { line("slice", here(-104, s*106), here(104, s*106), 12+g*2, 1.22, 16) })
	case "timeout":
		wings(func(s float64) { line("clock", here(0, s*30), here(0, s*155), 13+g*2, 1.45, 20) })
	case "overfit":
		if g >= 2 {
			disc("chalk", here(15, side*78), 32+3*g, 1.2, 18, .32)
		}
		if g == 3 {
			first := p
			if len(r.footsteps) > 0 {
				first = r.footsteps[0]
			}
			line("chalk", first, here(57, -side*98), 18, 1.2, 19, .32)
		}
	case "vibe":
		wings(func(s float64) { disc("vibe", here(0, s*87), 31+g*3, 1.34, 19) })
	case "rag":
		if g >= 2 {
			disc("pouch", here(0, side*124), 30+3*g, 1.24, 18, .32)
		}
		if g == 3 {
			line("pouch", here(-96, -side*106), here(96, -side*106), 22, 1.15, 19, 1.62)
		}
	case "paywall":
		center := safe(p, 94)
		outward := float64((f.pattern+int(f.Seed))%4-1) * math.Pi / 2
		if g >= 2 {
			disc("toll", point(center, -23, side*107, outward), 26+3*g, 1.36, 19)
		}
		if g == 3 {
			line("toll", point(center, -96, -side*111, outward), point(center, 47, -side*111, outward), 17, 1.36, 19)
		}
	default:
		r.extraAttack(f, velocity, mark)
	}
}
