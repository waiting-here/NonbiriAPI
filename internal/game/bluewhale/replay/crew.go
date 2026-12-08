package replay

import (
	"math"
	"slices"
)

func (r *Run) spawn(kind string, side float64, watch int) {
	e := bestiary[kind]
	major := e.boss || e.elite
	if len(r.Foes) >= crewLimit && !major {
		return
	}
	margin := choose(major, 128., e.size+10)
	at := r.entry(margin, side, r.random()*2-1)
	var t tuning
	var hp float64
	difficulty := 0.
	if r.VoyageState != nil {
		difficulty = r.difficulty()
		t, hp = voyageTuning(kind, difficulty, r.Challenge)
	} else {
		t, hp = r.legacyTuning(kind, watch)
	}
	r.serial++
	f := &Foe{Point: at, ID: r.serial, Kind: kind, HP: hp, MaxHp: hp, Seed: r.random() * tau, ringHit: -1, pagedHit: -1, Tuning: t, Next: 1.4, data: e}
	f.Difficulty = difficulty
	if !major {
		f.Next = 1.2 + r.random()*2
	}
	r.Foes = append(r.Foes, f)
	if major {
		r.majors = append(r.majors, f)
	}
}
func (r *Run) legacyTuning(kind string, watch int) (tuning, float64) {
	e := bestiary[kind]
	major := e.elite || e.boss
	t := assigned(kind, r.Mode, watch)
	strength := 1 + .82*min(1, r.Time/r.finale()) + .25*r.pressure()
	switch {
	case e.boss:
		strength = t.bossHp
	case e.elite:
		strength = t.eliteHp
	case e.heavy:
		strength = 1 + .04*r.pressure()
	}
	endurance, hull := 1., 1.
	if !major && !e.heavy && t.Tier >= 3 {
		endurance = choose(kind == "spinner", 1.85, 1.35)
	}
	if major {
		hull += clip(float64(r.Level)-5, 0, 48) * .016
	}
	hp := math.Round(e.hp * strength * endurance * hull)
	return t, hp
}
func (r *Run) lightSlot(kind string) bool {
	n := 0
	for _, f := range r.Foes {
		if f.Kind == kind && f.HP > 0 {
			n++
		}
	}
	return n < choose(kind == "wrap", 2, 3)
}
func (r *Run) deckhand(roll float64) string {
	allowHeavy := r.Mode == "voyage" || r.Mode == "endless"
	fourth := r.Time >= 465
	if r.VoyageState != nil {
		d := r.difficulty()
		allowHeavy = r.Mode != "express" && d >= 30
		fourth = d >= 41
	}
	if allowHeavy && r.Time >= r.heavyAt && len(r.Foes) < crewLimit {

		n := 0
		for _, f := range r.Foes {
			if f.data.heavy && f.HP > 0 {
				n++
			}
		}
		if n < choose(fourth, 2, 1) {
			k := choose(fourth, r.nextHeavy, "pressure")
			r.nextHeavy = choose(k == "pressure", "gc", "pressure")
			r.heavyAt = choose(fourth, r.Time+22, min(r.Time+32, 465))
			if r.VoyageState != nil && !fourth {
				r.heavyAt = r.Time + 32
			}
			return k
		}
		r.heavyAt = r.Time + 2
	}
	switch {
	case r.VoyageState != nil && roll >= .89 && roll < .95 && (r.cleared() > 0 || r.Level >= 4) && r.lightSlot("tabskipper"):
		return "tabskipper"
	case roll < .17 && r.Time >= r.route.normal3:
		return "stack"
	case roll >= .17 && roll < .3 && r.Time >= r.route.probeAt && r.lightSlot("probe"):
		return "probe"
	case roll >= .3 && roll < .48 && r.Time >= r.route.packetAt:
		return "packet"
	case roll >= .68 && roll < .76 && r.Time >= r.route.wrapAt && r.lightSlot("wrap"):
		return "wrap"
	case roll >= .48 && roll < .76 && r.Time >= r.route.normal2:
		return "rate"
	case roll >= .76 && roll < .89 && r.Time >= r.route.spinnerAt && r.lightSlot("spinner"):
		return "spinner"
	}
	return "token"
}
func (r *Run) spawnDeckhand(roll float64) {
	if len(r.Foes) >= crewLimit {
		return
	}
	basic := r.deckhand(roll)
	if r.VoyageState != nil {
		r.newFoe(r.drill(basic, r.difficulty()))
		return
	}
	fourth := (r.Mode == "voyage" || r.Mode == "endless") && r.Time >= 450
	if bestiary[basic].heavy {
		trained := basic == "pressure" && fourth && !slices.ContainsFunc(r.Foes, func(f *Foe) bool { return f.Kind == "pressure" && f.Tuning.Tier >= 3 && f.HP > 0 })
		r.spawn(basic, r.random(), choose(trained, 4, 1))
		return
	}
	if r.Time >= r.nextDrillAt && !slices.ContainsFunc(r.Foes, func(f *Foe) bool {
		return f.HP > 0 && f.Tuning.Tier >= 3 && !f.data.elite && !f.data.boss && !f.data.heavy
	}) {
		for i := range lightKinds {
			idx := (r.drillTurn + i) % len(lightKinds)
			k := lightKinds[idx]
			if !r.lightSlot(k) {
				continue
			}
			r.drillTurn = (idx + 1) % len(lightKinds)
			r.nextDrillAt = r.Time + choose(r.Mode == "express", 16., choose(fourth, 19., 25.))
			r.spawn(k, r.random(), choose(fourth, 4, 3))
			return
		}
	}
	r.spawn(basic, r.random(), 1)
}
func (r *Run) wave() {
	progress := min(1, r.Time/r.finale())
	levels := clip(float64(r.Level-4), 0, 48)
	if r.Mode == "bossrush" {
		r.rushWave()
		return
	}
	if r.VoyageState != nil {
		progress = min(1, r.difficulty()/choose(r.Mode == "express", 26., 44.))
		levels = min(levels, 35)
	}
	room := clip((12+12*progress+.8*levels-float64(len(r.Foes)))/12, 0, 1)
	boss := r.hasBoss()
	relief := 0.
	share := choose(len(r.majors) > 1, .4, choose(boss, .67, 1.))
	if r.VoyageState != nil {
		if len(r.majors) > 0 {
			relief = clip((r.majors[0].Difficulty-52)/24, 0, 1)
		}
		share = choose(boss, .35, choose(len(r.majors) > 0, .48, choose(r.Mode == "escort", .68, .87)))
	}
	r.escortFraction += (.05 + .19*progress + levels*(.014+.082*progress*progress)) * room * share * (1 - .8*relief)
	escorts := int(r.escortFraction)
	r.escortFraction -= float64(escorts)
	r.spawnDeckhand(r.random())
	if escorts > 0 && len(r.Foes) < crewLimit {
		side := r.random()
		for i := 0; i < escorts && len(r.Foes) < crewLimit; i++ {
			roll := r.random()
			k := "token"
			switch {
			case roll < .12 && r.Time >= r.route.normal3:
				k = "stack"
			case roll < .34 && r.Time >= r.route.packetAt:
				k = "packet"
			case roll < .56 && r.Time >= r.route.normal2:
				k = "rate"
			}
			r.spawn(k, side, 1)
		}
	}
	if r.VoyageState != nil {
		r.spawnIn = (1.05 - .53*progress) * choose(boss, 1.31, 1.) * (1 + 2.5*relief)
		return
	}
	r.spawnIn = (1.05 - .56*progress) * choose(boss, 1.1, 1.)
}
func (r *Run) ringPositions(inner bool) []Point {
	n := int(r.Ranks["orbit"])
	a := r.Angle
	radius := 44 + r.Ranks["radius"]*12 + r.extension(6)
	if inner {
		if r.Ranks["paged"] == 0 || n == 0 {
			return nil
		}
		n = max(2, n)
		radius *= .56
		a *= -1.45
	}
	out := make([]Point, n)
	for i := range out {
		out[i] = ray(r.Player, a+tau*float64(i)/float64(n), radius)
	}
	return out
}
func (r *Run) tickFoes() {
	rings, inner := r.ringPositions(false), r.ringPositions(true)
	cooldown := choose(r.Ranks["paged"] > 0, max(.18, .34-.08*r.Ranks["paged"]), .4)
	pace := 1 + .17*r.pressure()
	pending := map[int][]*Hazard{}
	revealed := r.Mode == "escort" && r.Escort.Boat.Overload > 0
	if r.VoyageState != nil {
		for _, h := range r.Hazards {
			if !h.Fired {
				pending[h.Owner] = append(pending[h.Owner], h)
			}
		}
	}
	left, top, right, bottom := r.bounds()
	for i := 0; i < len(r.Foes); i++ {
		f := r.Foes[i]
		if f.HP <= 0 {
			continue
		}
		f.Age += dt
		if r.VoyageState == nil {
			f.Next -= dt
			f.committed = max(0, f.committed-dt)
		}
		f.Flash = max(0, f.Flash-dt)
		if f.X >= left && f.X <= right && f.Y >= top && f.Y <= bottom {
			f.arrived = true
		}
		target := r.Player
		if revealed {
			target = r.Escort.Boat.Point
		}
		dx, dy := target.X-f.X, target.Y-f.Y
		d := length(Point{dx, dy})
		if d == 0 {
			d = 1
		}
		dx /= d
		dy /= d
		major := f.data.elite || f.data.boss
		speed := f.data.speed * f.Tuning.speed * choose(major, 1., pace)
		charging := false
		bee := f.Kind == "rate"
		factor, brake := 1., .4
		var wave []*Hazard
		if r.VoyageState != nil {
			speed, bee, wave = r.pursuit(f, pending[f.ID], d, revealed)
			factor = speedFactor(r.Challenge)
			brake = .68
		}
		if bee {
			if f.Next <= 0 {
				f.dashX = dx
				f.dashY = dy
				f.Next = 3.1
			}
			charging = f.Next > 2.77 && (f.dashX != 0 || f.dashY != 0)
			if charging {
				dx, dy = f.dashX, f.dashY
				speed = 180 * factor
			} else if f.Next < brake {
				speed = 9 * factor
			}
		}
		if kit, ok := kits[f.Kind]; ok && r.VoyageState == nil {
			if f.Next <= 0 && f.arrived && f.lunge == nil && d <= (kit.reach+f.Tuning.reach)*choose(major && f.pattern > 0, .8, 1.) {
				r.cast(f)
			}
			if f.committed > 0 {
				speed = 0
			}
		}
		drift := 0.
		switch f.Kind {
		case "packet":
			drift = math.Sin(f.Age*3.4+f.Seed) * .93
		case "token":
			drift = math.Sin(f.Age*2.2+f.Seed) * .19
		}
		if revealed {
			drift = 0
		}
		trail := f.Point
		chasing := f.committed <= 0 && f.lunge == nil
		if l := f.lunge; l != nil {
			from := f.Point
			portion := min(1, dt/l.remaining)
			f.X += (l.X - f.X) * portion
			f.Y += (l.Y - f.Y) * portion
			l.remaining -= dt
			if segment(r.Player, from, f.Point) < l.radius {
				r.hurt(l.damage, f.Point, true, f.Kind)
			}
			if portion == 1 {
				f.lunge = nil
			}
		} else {
			f.Point = onDeck(f.X+(dx-dy*drift)*speed*dt, f.Y+(dy+dx*drift)*speed*dt, 6)
		}
		if f.Kind == "rag" {
			for _, h := range wave {
				if h.Shape == "lane" && h.Delay > h.Warning {
					h.Point = f.Point
				}
			}
		}
		if chasing && distance(f.Point, r.Player) < 13+f.data.radius {
			r.hurt(math.Round(f.data.damage*f.Tuning.impact), f.Point, charging, f.Kind)
			f.X -= dx * 1.3
			f.Y -= dy * 1.3
		}
		if f.Kind == "leakhare" {
			r.traceInk(trail, f.Point)
		}
		if r.Phase != "play" {
			return
		}
		if r.Time-f.ringHit > cooldown && slices.ContainsFunc(rings, func(q Point) bool { return distance(q, f.Point) < f.data.radius+12 }) {
			f.ringHit = r.Time
			r.damage(f, (13+r.Ranks["orbit"]*3+r.Ranks["radius"]*3)*r.attack())
			if r.Phase != "play" {
				return
			}
		}
		if r.Time-f.pagedHit > .28 && slices.ContainsFunc(inner, func(q Point) bool { return distance(q, f.Point) < f.data.radius+10 }) {
			f.pagedHit = r.Time
			r.damage(f, (11+r.Ranks["paged"]*5)*r.attack())
			if r.Phase != "play" {
				return
			}
		}
	}
}
func (r *Run) tickHazards() {
	for i := 0; i < len(r.Hazards); i++ {
		h := r.Hazards[i]
		h.Delay -= dt
		if !h.Fired && h.Cue != nil && h.Delay <= h.Warning {
			r.warn(h)
		}
		if h.lead != nil && h.Delay <= h.Warning {
			l := *h.lead * r.speed()
			h.Point = onDeck(r.Player.X+r.Heading.X*l, r.Player.Y+r.Heading.Y*l, 19)
			h.TX, h.TY = h.X, h.Y
			h.lead = nil
		}
		if h.Delay > 0 || h.Fired {
			continue
		}
		h.Fired = true
		owner := r.foe(h.Owner)
		if owner != nil && h.Cue != nil && r.cueFired(h, owner) {
			continue
		}
		if h.Shape == "lane" {
			idx := slices.IndexFunc(r.Foes, func(f *Foe) bool { return f.ID == h.Owner && f.HP > 0 })
			if idx < 0 {
				continue
			}
			r.Foes[idx].lunge = &lunge{Point{h.TX, h.TY}, .3, h.damage, h.Radius + 7}
		} else {
			d := distance(r.Player, h.Point)
			if h.Shape == "stripe" {
				d = segment(r.Player, h.Point, Point{h.TX, h.TY})
			}
			if d < h.Radius+8 && (h.Shape != "ring" || d > h.Inner-8) {
				attacker := ""
				if owner != nil {
					attacker = owner.Kind
				}
				r.hurt(h.damage, h.Point, true, attacker)
			}
		}
		r.effect("burst", h.Point, .32, "#ff886a", "", h.Point)
	}
	r.Hazards = slices.DeleteFunc(r.Hazards, func(h *Hazard) bool { return h.Delay <= -.3 })
}
