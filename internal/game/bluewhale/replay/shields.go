package replay

import (
	"math"
	"slices"
)

const (
	waveWarning = 1.2
	waveSpeed   = 250
)

type wavePush struct {
	DX        float64 `json:"dx"`
	DY        float64 `json:"dy"`
	Remaining float64 `json:"remaining"`
	Blocked   bool    `json:"blocked,omitempty"`
}
type shieldFront struct {
	Point
	Start    float64 `json:"start"`
	Upgraded bool    `json:"upgraded"`
}
type shieldWave struct {
	shieldFront
	HitPlayer bool  `json:"hitPlayer"`
	HitFoes   []int `json:"hitFoes,omitempty"`
}

// A18 awards shields only after all damage from one source has landed. A
// piercing shot includes its sparks, but the next shot starts a new batch.
func (r *Run) withDamageBatch(apply func()) {
	if r.Challenge < 18 || r.batching {
		apply()
		return
	}
	r.batching = true
	apply()
	r.batching = false
	if r.inheritPending {
		r.grantLegacyShields()
	}
}
func (r *Run) grantLegacyShields() {
	r.inheritPending = false
	for _, f := range r.majors {
		if f.HP <= 0 {
			continue
		}
		shield := max(0, f.MaxHp-f.HP)
		if shield > f.Shield {
			r.effect("callout", f.Point, 1, "#8af3ff", "队友的盾到账了！", f.Point)
		}
		f.Shield = shield
	}
}
func (r *Run) breakMajorShield(f *Foe, upgraded bool) {
	f.Frenzy = 12
	f.FlashShieldUntil = 0
	r.effect("callout", f.Point, 1, "#ff9874", "破盾 · 狂暴！", f.Point)
	if r.Challenge < 15 {
		return
	}
	r.ShieldWaves = append(r.ShieldWaves, &shieldWave{shieldFront: shieldFront{Point: f.Point, Start: r.Time, Upgraded: upgraded}})
	for _, other := range r.majors {
		if other != f && other.HP > 0 && other.Shield > 0 {
			other.FlashShieldUntil = r.Time + 5
		}
	}
}

// A15 doubles damage against a flashing shield, never its overflow. Tiny
// accumulated rounding errors must not postpone half-health or shield breaks.
func (r *Run) absorb(f *Foe, amount float64) (blocked, remaining float64, half bool) {
	before := f.HP
	major := f.data.boss || f.data.elite
	tolerance := clip(f.MaxHp*1e-13, 1e-9, 1e-5)
	remaining = amount
	if f.Shield > 0 {
		flashing := f.FlashShieldUntil > r.Time+timeEpsilon
		factor := choose(flashing, 2., 1.)
		overflow := amount - f.Shield/factor
		if overflow >= -tolerance {
			blocked = f.Shield
			remaining = choose(overflow > tolerance, overflow, 0.)
			f.Shield = 0
			if major {
				r.breakMajorShield(f, flashing)
			} else if f.Mail != nil && remaining < before-tolerance {
				r.provokeMail(f, true)
			}
		} else {
			blocked = amount * factor
			f.Shield -= blocked
			remaining = 0
		}
	}
	if remaining > 0 {
		f.HP -= remaining
		if f.HP <= tolerance {
			f.HP = 0
		} else if !f.HalfReached && before > f.MaxHp/2 && math.Abs(f.HP-f.MaxHp/2) <= tolerance {
			f.HP = f.MaxHp / 2
		}
	}
	half = major && !f.HalfReached && before > f.MaxHp/2 && f.HP > 0 && f.HP <= f.MaxHp/2
	if half {
		f.HalfReached = true
		if r.Challenge >= 8 {
			f.Shield = f.MaxHp - f.HP
			r.effect("callout", f.Point, 1, "#74f1ff", "半血护盾！", f.Point)
		}
	}
	return blocked, remaining, half
}

type wavePassage struct{ t0, t1, r0, r1 float64 }

func (w *shieldWave) duration() float64 { return choose(w.Upgraded, 3., 2.4) }

// Clip the actor's path and the front to the same part of this step. This
// catches a fast dash even when both endpoints miss the visible band.
func (w *shieldWave) passage(now, dt float64) (wavePassage, bool) {
	launch := w.Start + waveWarning
	from, to := max(launch, now-dt), min(launch+w.duration(), now)
	if to <= from {
		return wavePassage{}, false
	}
	radius := func(t float64) float64 { return clip((t-w.Start-waveWarning)*waveSpeed, 0, waveSpeed*w.duration()) }
	return wavePassage{1 - (now-from)/dt, 1 - (now-to)/dt, radius(from), radius(to)}, true
}
func (w *shieldWave) crosses(p wavePassage, before, after Point, pad float64) bool {
	dx, dy := after.X-before.X, after.Y-before.Y
	x, y := before.X-w.X+p.t0*dx, before.Y-w.Y+p.t0*dy
	vx, vy := (p.t1-p.t0)*dx, (p.t1-p.t0)*dy
	radius, growth := p.r0+pad, p.r1-p.r0
	inner := choose(w.Upgraded, 30., 24.) + pad
	if math.Hypot(x, y) < p.r0-inner && math.Hypot(x+vx, y+vy) < p.r1-inner {
		return false
	}
	// Squared distance minus squared radius is quadratic. Test both endpoints
	// and the interior minimum, if any.
	a := vx*vx + vy*vy - growth*growth
	b := 2 * (x*vx + y*vy - radius*growth)
	c := x*x + y*y - radius*radius
	if c <= 0 || a+b+c <= 0 {
		return true
	}
	if a <= 0 {
		return false
	}
	t := -b / (2 * a)
	return t > 0 && t < 1 && (a*t+b)*t+c <= 0
}

func (r *Run) tickShieldWaves(dt float64, from Point, starts []Point) {
	for _, w := range r.ShieldWaves {
		p, ok := w.passage(r.Time, dt)
		if !ok {
			continue
		}
		if !w.HitPlayer && w.crosses(p, from, r.Player, 8) {
			w.HitPlayer = true
			r.hurt(16, w.Point, true)
			if r.Phase != "play" {
				return
			}
		}
		for i, f := range r.Foes {
			if f.HP <= 0 || f.data.boss || f.data.elite || slices.Contains(w.HitFoes, f.ID) {
				continue
			}
			start := f.Point
			if i < len(starts) {
				start = starts[i]
			}
			if !w.crosses(p, start, f.Point, f.data.radius) {
				continue
			}
			w.HitFoes = append(w.HitFoes, f.ID)
			if f.Shield > 0 {
				continue
			}
			dx, dy := f.X-w.X, f.Y-w.Y
			if d := math.Hypot(dx, dy); d > 0 {
				dx /= d
				dy /= d
			} else {
				dx, dy = math.Cos(f.Seed), math.Sin(f.Seed)
			}
			f.WavePushes = append(f.WavePushes, wavePush{DX: dx, DY: dy, Remaining: choose(w.Upgraded, 150., 100.) / waveSpeed})
			// Keep independent casts and their recovery, but cancel a charge
			// that would otherwise lunge outside the painted lane.
			f.lunge = nil
			r.Hazards = slices.DeleteFunc(r.Hazards, func(h *Hazard) bool { return h.Owner == f.ID && !h.Fired && h.Shape == "lane" })
		}
	}
	r.ShieldWaves = slices.DeleteFunc(r.ShieldWaves, func(w *shieldWave) bool { return r.Time >= w.Start+waveWarning+w.duration() })
}
func (f *Foe) waveState() float64 {
	if len(f.WavePushes) == 0 {
		return 0
	}
	return choose(f.WavePushes[0].Blocked, 2., 1.)
}
func distanceToEdge(pos, dir, size float64) float64 {
	if dir > 1e-12 {
		return (size - 6 - pos) / dir
	}
	if dir < -1e-12 {
		return (6 - pos) / dir
	}
	return math.Inf(1)
}

// Resolve overlapping waves in arrival order. Time left after hitting a
// wall stuns the foe and stops healing until this push expires.
func (f *Foe) advanceWavePush(dt float64) (free, stunned, moving float64) {
	free = dt
	for free > 1e-10 && len(f.WavePushes) > 0 {
		p := &f.WavePushes[0]
		elapsed := min(free, p.Remaining)
		if p.Blocked {
			stunned += elapsed
		} else {
			room := max(0, min(distanceToEdge(f.X, p.DX, worldW), distanceToEdge(f.Y, p.DY, worldH)))
			travel := min(room, waveSpeed*elapsed)
			moving += travel / waveSpeed
			f.X += travel * p.DX
			f.Y += travel * p.DY
			if room <= waveSpeed*elapsed+1e-9 {
				p.Blocked = true
				stunned += max(0, elapsed-travel/waveSpeed)
			}
		}
		free -= elapsed
		p.Remaining -= elapsed
		if p.Remaining <= 1e-9 {
			f.WavePushes = f.WavePushes[1:]
		}
	}
	return free, stunned, moving
}
