package replay

import (
	"math"
	"slices"
)

func (r *Run) crewCount() int {
	count := 0
	for _, f := range r.Foes {
		if f.HP > 0 && f.Mail == nil {
			count++
		}
	}
	return count
}
func (r *Run) crewLimit() int                  { return choose(r.Challenge >= 16, 120, 112) }
func (r *Run) spawn(kind string, side float64) { r.spawnActor(kind, side, false) }
func (r *Run) spawnActor(kind string, side float64, courier bool) {
	e := bestiary[kind]
	major := e.boss || e.elite
	if !major && !courier && r.crewCount() >= r.crewLimit() {
		return
	}
	margin := choose(major, 128., e.size+10)
	at := r.entry(margin, side, r.random()*2-1)
	difficulty := r.difficulty()
	t, hp := r.voyageTuning(kind, difficulty)
	r.serial++
	f := &Foe{Point: at, ID: r.serial, Kind: kind, HP: hp, MaxHp: hp, Seed: r.random() * tau, ringHit: -1, pagedHit: -1, Tuning: t, Next: 1.4, data: e}
	f.Difficulty = difficulty
	if !major {
		f.Next = 1.2 + r.random()*2
	}
	if courier {
		f.HP, f.Shield, f.MaxHp = hp*6/5, hp*3/10, hp*3/2
		f.Mail = &mailbag{Piles: []mailPile{}, MaxShield: f.Shield}
	}
	r.Foes = append(r.Foes, f)
	if major {
		r.majors = append(r.majors, f)
	}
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
	tier := r.routeTier(r.difficulty())
	if r.Mode != "express" && tier >= 3 && r.Time >= r.heavyAt {
		fourth := tier >= 4
		n := 0
		for _, f := range r.Foes {
			if f.data.heavy && f.HP > 0 {
				n++
			}
		}
		if n < choose(fourth, 2, 1) {
			k := choose(fourth, r.nextHeavy, "pressure")
			r.nextHeavy = choose(k == "pressure", "gc", "pressure")
			r.heavyAt = choose(fourth, r.Time+22, r.Time+32)
			return k
		}
		r.heavyAt = r.Time + 2
	}
	switch {
	case roll >= .89 && roll < .95 && (r.cleared() > 0 || r.Level >= 4) && r.lightSlot("tabskipper"):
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
	if r.crewCount() >= r.crewLimit() {
		return
	}
	basic := r.deckhand(roll)
	r.newFoe(r.drill(basic, r.routeTier(r.difficulty())))
}
func (r *Run) wave() {
	if r.Mode == "bossrush" {
		r.rushWave()
		return
	}
	progress := min(1, r.difficulty()/choose(r.Mode == "express", 26., 44.))
	levels := clip(float64(r.Level-4), 0, 35)
	expanded := r.Challenge >= 16
	target := 12 + choose(expanded, 18., 12.)*progress + .8*levels
	room := clip((target-float64(r.crewCount()))/12, 0, 1)
	boss := r.hasBoss()
	relief := 0.
	if len(r.majors) > 0 {
		relief = clip((r.majors[0].Difficulty-52)/24, 0, 1)
	}
	share := choose(boss, .35, choose(len(r.majors) > 0, .48, choose(r.Mode == "escort", .68, .87)))
	r.escortFraction += (.05 + .19*progress + levels*(.014+.082*progress*progress)) * room * share * (1 - .8*relief)
	escorts := int(r.escortFraction)
	r.escortFraction -= float64(escorts)
	r.spawnDeckhand(r.random())
	if escorts > 0 && r.crewCount() < r.crewLimit() {
		side := r.random()
		for i := 0; i < escorts && r.crewCount() < r.crewLimit(); i++ {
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
			r.spawn(k, side)
		}
	}
	interval := 1.
	if boss {
		if !expanded {
			interval = 1.31
		} else if r.Mode == "express" {
			interval = 1.1
		}
	}
	r.spawnIn = (1.05 - .53*progress) * interval * choose(expanded, 1., 1+2.5*relief)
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
func (r *Run) orbitHit(f *Foe, inner bool) {
	if inner {
		r.damage(f, (11+r.Ranks["paged"]*5)*r.attack())
	} else {
		r.damage(f, (13+r.Ranks["orbit"]*3+r.Ranks["radius"]*3)*r.attack())
	}
}
func (r *Run) tickFoes(frameDt float64, healingZone int) {
	rings, inner := r.ringPositions(false), r.ringPositions(true)
	cooldown := choose(r.Ranks["paged"] > 0, max(.18, .34-.08*r.Ranks["paged"]), .4)
	batchOrbits := r.Challenge >= 18 && len(rings) > 0
	var hits [2][]*Foe
	pending := map[int][]*Hazard{}
	revealed := r.Mode == "escort" && r.Escort.Boat.Overload > 0
	for _, h := range r.Hazards {
		h.held, h.fresh = 0, false
		if !h.Fired {
			pending[h.Owner] = append(pending[h.Owner], h)
		}
	}
	left, top, right, bottom := r.bounds()
	for i := 0; i < len(r.Foes); i++ {
		f := r.Foes[i]
		if f.HP <= 0 {
			continue
		}
		from := f.Point
		wounded := healingZone >= 0 && f.HP+f.Shield < f.MaxHp
		f.Age += frameDt
		f.Flash = max(0, f.Flash-frameDt)
		dt := frameDt
		if f.Shield > 0 {
			f.WavePushes = nil
		}
		if len(f.WavePushes) > 0 {
			free, stunned, moving := f.advanceWavePush(frameDt)
			if moving > 0 {
				f.heal(f.MaxHp * 2 * moving)
			}
			dt = free
			for _, h := range pending[f.ID] {
				h.held = frameDt - free
			}
			if f.Mail != nil && f.Mail.UploadUntil > 0 {
				f.Mail.UploadUntil += stunned
			}
		}
		if dt > 1e-9 {
			if f.X >= left && f.X <= right && f.Y >= top && f.Y <= bottom {
				f.arrived = true
			}
			r.actFoe(f, dt, pending[f.ID], revealed)
		}
		if r.Phase != "play" {
			return
		}
		if wounded {
			r.tickEnemyTide(f, from, healingZone, frameDt, 0)
		}
		if r.Time-f.ringHit > cooldown && slices.ContainsFunc(rings, func(q Point) bool { return distance(q, f.Point) < f.data.radius+12 }) {
			f.ringHit = r.Time
			if batchOrbits {
				hits[0] = append(hits[0], f)
			} else {
				r.orbitHit(f, false)
			}
			if r.Phase != "play" {
				return
			}
		}
		if r.Time-f.pagedHit > .28 && slices.ContainsFunc(inner, func(q Point) bool { return distance(q, f.Point) < f.data.radius+10 }) {
			f.pagedHit = r.Time
			if batchOrbits {
				hits[1] = append(hits[1], f)
			} else {
				r.orbitHit(f, true)
			}
			if r.Phase != "play" {
				return
			}
		}
	}
	for layer, targets := range hits {
		if len(targets) == 0 {
			continue
		}
		r.withDamageBatch(func() {
			for _, f := range targets {
				r.orbitHit(f, layer == 1)
				if r.Phase != "play" {
					return
				}
			}
		})
		if r.Phase != "play" {
			return
		}
	}
}
func (r *Run) actFoe(f *Foe, dt float64, pending []*Hazard, revealed bool) {
	target := r.Player
	if revealed {
		target = r.Escort.Boat.Point
	}
	collecting := f.Mail != nil && !f.Mail.Provoked
	var chip *Pickup
	if collecting && f.arrived && f.Mail.UploadUntil == 0 && f.Mail.count() < mailCapacity(f.Tuning.Tier) {
		chip = r.nearestMailChip(f.Point)
		if chip != nil {
			target = chip.Point
		}
	}
	dx, dy := target.X-f.X, target.Y-f.Y
	d := length(Point{dx, dy})
	if d == 0 {
		d = 1
	}
	dx /= d
	dy /= d
	speed, bee, wave := r.pursuit(f, pending, d, dt, revealed, collecting)
	factor := speedFactor(r.Challenge)
	charging := false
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
		} else if f.Next < .68 {
			speed = 9 * factor
		}
	}
	if f.Mail != nil {
		if collecting && f.arrived && chip == nil {
			speed = 0
		} else if chip != nil {
			speed = min(speed, d/dt)
		}
		if speed > 0 && math.Abs(dx) > .05 {
			f.Mail.FacingLeft = dx < 0
		}
	}
	drift := 0.
	switch f.Kind {
	case "packet":
		drift = math.Sin(f.Age*3.4+f.Seed) * .93
	case "token":
		drift = math.Sin(f.Age*2.2+f.Seed) * .19
	}
	if revealed || f.Mail != nil {
		drift = 0
	}
	trail := f.Point
	chasing := !collecting && f.committed <= 0 && f.lunge == nil
	if l := f.lunge; l != nil {
		from := f.Point
		portion := choose(dt+timeEpsilon >= l.remaining, 1., dt/l.remaining)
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

}

func (r *Run) tickHazards(dt float64) {
	for i := 0; i < len(r.Hazards); i++ {
		h := r.Hazards[i]
		active := dt
		if !h.Fired {
			active -= h.held
		}
		if active <= 1e-9 {
			continue
		}
		// A fresh or newly revealed marker always has its full warning.
		if h.fresh {
			h.fresh = false
		} else {
			hidden := h.Delay > h.Warning
			h.Delay -= active
			if hidden && h.Delay <= h.Warning+timeEpsilon {
				h.Delay = h.Warning
			}
			if math.Abs(h.Delay) <= timeEpsilon {
				h.Delay = 0
			}
		}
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
		if owner != nil && h.Cue != nil && r.cueFired(h, owner, dt) {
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
