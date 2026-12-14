package replay

import (
	"math"
	"slices"
)

type Cue struct {
	Kind           string  `json:"kind"`
	At             Point   `json:"at"`
	Radius         float64 `json:"radius"`
	Ghosts         []Point `json:"ghosts,omitempty"`
	Pool           bool    `json:"pool,omitempty"`
	WarningStarted bool    `json:"warningStarted,omitempty"`
	Locked         bool    `json:"locked,omitempty"`
	Loaded         bool    `json:"loaded,omitempty"`
	Baited         bool    `json:"baited,omitempty"`
	Pivot          *Point  `json:"pivot,omitempty"`
	Axis           float64 `json:"axis"`
	Side           float64 `json:"side"`
	Reach          float64 `json:"reach,omitempty"`
}

func (r *Run) breakCast(f *Foe) {
	if f == nil || f.Exposed > 0 {
		return
	}
	f.Exposed = choose(f.data.boss || f.data.elite, 2.4, 1.15)
	f.committed = f.Exposed
	f.lunge = nil
	f.Next = f.Exposed + f.Tuning.recovery
	for _, h := range r.Hazards {
		if h.Owner == f.ID {
			h.Fired = true
			h.Delay = -1
		}
	}
	r.effect("callout", f.Point, 1.1, "#a6ffe0", "破绽！", f.Point)
	r.sound("phase")
}
func (r *Run) crossMarkers(from Point) {
	if len(r.InkPools) > 0 {
		p := r.InkPools[0]
		if p.Pump != nil && segment(*p.Pump, from, r.Player) <= 24 {
			r.drainInk()
			r.breakCast(r.foe(p.Owner))
		}
	}
	if from == r.Player {
		return
	}
	for _, h := range r.Hazards {
		c := h.Cue
		if c == nil || h.Fired || h.Delay > h.Warning || h.Delay <= 0 || segment(c.At, from, r.Player) > c.Radius {
			continue
		}
		switch c.Kind {
		case "basket":
			c.Baited = true
			continue
		case "rod", "pump":
			continue
		case "crate":
			if !r.crossed {
				continue
			}
		case "fin":
			if h.Delay > h.Warning*.5 || segment(c.At, from, r.Player) < h.Radius+8 {
				continue
			}
		}
		f := r.foe(h.Owner)
		if f == nil {
			continue
		}
		if c.Kind == "fin" {
			f.Point = h.Point
		}
		r.breakCast(f)
	}
}
func point(p Point, along, across, angle float64) Point {
	c, s := math.Cos(angle), math.Sin(angle)
	return Point{p.X + along*c - across*s, p.Y + along*s + across*c}
}
func safe(p Point, pad ...float64) Point {
	margin := 24.
	if len(pad) > 0 {
		margin = pad[0]
	}
	return onDeck(p.X, p.Y, margin)
}
func (r *Run) weigh(p Point, a, side float64) (Point, bool) {
	pans := [2]Point{point(p, 0, -50, a), point(p, 0, 50, a)}
	var loads [2]int
	for i, q := range pans {
		for _, f := range r.Foes {
			if f.HP > 0 && !f.data.boss && !f.data.elite && distance(q, f.Point) < 49 {
				loads[i]++
			}
		}
	}
	return choose(loads[1] < loads[0] || loads[0] == loads[1] && side > 0, pans[1], pans[0]), loads[0] != loads[1]
}
func (r *Run) warn(h *Hazard) {
	c := h.Cue
	if c.Kind == "basket" && !c.WarningStarted {
		c.At, c.Loaded = r.weigh(*c.Pivot, c.Axis, c.Side)
		h.Point = c.At
		h.TX = h.X
		h.TY = h.Y
		c.Baited = distance(r.Player, c.At) < c.Radius
	}
	c.WarningStarted = true
	if c.Kind == "rod" && !c.Locked {
		a := direction(h.Point, r.Player)
		d := max(0, min(c.Reach, rail(h.X, math.Cos(a), worldW), rail(h.Y, math.Sin(a), worldH)))
		end := ray(h.Point, a, d)
		h.TX = end.X
		h.TY = end.Y
		if h.Delay <= max(.68, h.Warning*.7) {
			c.Locked = true
		}
	}
}
func (r *Run) cueFired(h *Hazard, f *Foe, dt float64) bool {
	c := h.Cue
	switch c.Kind {
	case "fin":
		f.Point = h.Point
	case "pump":
		pool := inkPool{Owner: f.ID, From: h.Point, To: Point{h.TX, h.TY}, Radius: h.Radius}
		if len(r.InkPools) == 0 {
			pool.Pump = &c.At
		}
		r.InkPools = append(r.InkPools, pool)
	case "basket":
		if c.Loaded && c.Baited && distance(r.Player, h.Point) >= h.Radius+8 {
			r.breakCast(f)
			return true
		}
	case "rod":
		if segment(c.At, h.Point, Point{h.TX, h.TY}) <= c.Radius {
			r.breakCast(f)
			return true
		}
		if f.Tuning.Tier >= 3 {
			tell := max(.68, 1.08*f.Tuning.tell)
			r.Hazards = append(r.Hazards, &Hazard{Shape: "ring", Ink: "ping", Point: Point{h.TX, h.TY}, TX: h.TX, TY: h.TY, Radius: 62, Inner: 31, Delay: tell + dt, Warning: tell, Owner: f.ID, damage: math.Round(18 * f.Tuning.impact)})
			f.committed = max(f.committed, tell)
			f.Next = max(f.Next, tell+f.Tuning.recovery)
		}
	}
	return false
}

func kitFor(f *Foe) (kit, bool) {
	if k, ok := kits[f.Kind]; ok {
		return k, true
	}
	if f.Tuning.Tier >= 3 {
		switch f.Kind {
		case "token":
			return kit{145, 5.8}, true
		case "rate":
			return kit{170, 5.8}, true
		case "stack":
			return kit{140, 6.5}, true
		case "packet":
			return kit{176, 5.3}, true
		}
	}
	return kit{}, false
}
func timeToLand(wave []*Hazard) float64 {
	left := 0.
	for _, h := range wave {
		left = max(left, h.Delay+choose(h.Shape == "lane", .3, 0.))
	}
	return left
}
func canChain(wave []*Hazard) bool {
	return len(wave) > 0 && !slices.ContainsFunc(wave, func(h *Hazard) bool {
		return h.Delay > .5 || h.Shape == "lane" || h.Gate != nil || h.Cue != nil && h.Cue.Kind != "pump"
	})
}
func castPace(f *Foe, wave []*Hazard) float64 {
	for _, h := range wave {
		if h.Shape == "lane" && (f.Kind != "rag" || h.Delay <= h.Warning) {
			return 0
		}
		if f.Kind == "probe" && h.Point == f.Point {
			return 0
		}
		if c := h.Cue; c != nil && (c.Kind == "rod" && !c.Locked || c.Kind == "crate") {
			return 0
		}
	}
	switch f.Kind {
	case "spinner", "tabskipper", "vibe":
		return 0
	case "probe", "token", "packet":
		return .25
	case "batchmanatee", "balancecrane", "deadlock", "rollouteels", "rag", "temp", "pressure":
		return 1
	case "leakhare", "retry", "inject", "benchmark", "quant", "conflict":
		return .45
	}
	return .7
}
func (r *Run) frontFull(f *Foe) bool {
	if f.data.elite || f.data.boss || f.data.heavy {
		return false
	}
	n := 0
	for _, other := range r.Foes {
		if f != other && other.committed > 0 && other.HP > 0 && !other.data.elite && !other.data.boss && !other.data.heavy {
			n++
		}
	}
	return n >= choose(r.hasBoss(), 2, 3)
}

// Bonus time only advances unannounced beats. A visible marker always gets
// its full warning, and a committed charge keeps its original path.
func (r *Run) pursuit(f *Foe, wave []*Hazard, d, dt float64, revealed, collecting bool) (float64, bool, []*Hazard) {
	elapsed := dt*choose(r.Challenge >= 3, 1.1, 1.) + .5*min(dt, f.Frenzy)
	rage := .12 * min(1, f.Frenzy/dt) / speedFactor(r.Challenge)
	bee := f.Kind == "rate" && f.Tuning.Tier < 3
	windup := bee && (f.Next < .68 || f.Next > 2.77 && (f.dashX != 0 || f.dashY != 0))
	held := f.committed > 0 && len(wave) == 0 && f.lunge == nil
	f.Next = tickDown(f.Next, choose(windup || held, dt, elapsed))
	f.Frenzy = choose(f.Frenzy <= dt+1e-8, 0., f.Frenzy-dt)
	f.Exposed = max(0, f.Exposed-dt)
	f.committed = tickDown(f.committed, dt)
	if len(wave) > 0 {
		f.committed = timeToLand(wave)
	}
	speed := f.data.speed * f.Tuning.speed * (1 + rage)
	if f.Mail != nil {
		speed *= choose(f.Mail.Provoked, 1.6, 1.4)
	}
	if k, ok := kitFor(f); ok && !collecting {
		for _, h := range wave {
			if wait := h.Delay - h.Warning; wait > 0 {
				h.Delay -= (elapsed - dt) * min(1, wait/elapsed)
			}
		}
		special := f.data.elite || f.data.boss
		reach := (k.reach + f.Tuning.reach) * choose(special && f.pattern > 0, .8, 1.)
		if !revealed && f.Next <= 0 && f.arrived && f.lunge == nil && d <= reach && (f.committed <= 0 || canChain(wave)) {
			if r.frontFull(f) {
				f.Next = .25
			} else {
				prior := len(r.Hazards)
				r.cast(f)
				for _, mark := range r.Hazards[prior:] {
					mark.fresh = true
				}
				wave = append(wave, r.Hazards[prior:]...)
			}
		}
		if len(wave) > 0 {
			hold := reach
			if special || f.data.heavy {
				hold = max(f.data.radius+44, reach*.55)
			}
			if d > hold {
				speed *= castPace(f, wave)
			} else {
				speed = 0
			}
		}
	}
	if f.committed > 0 && len(wave) == 0 {
		speed = 0
	}
	return speed, bee && !revealed && f.committed <= 0, wave
}
