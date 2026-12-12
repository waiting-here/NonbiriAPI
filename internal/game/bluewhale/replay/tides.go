package replay

import "math"

const (
	tidePeriod      = 30
	tideWarning     = 5
	anchorLead      = 3
	steamDuration   = 5
	hatchRadius     = 148
	positionEpsilon = 1e-8
)

type cablePull struct {
	From         Point   `json:"from"`
	To           Point   `json:"to"`
	Start        float64 `json:"start"`
	Duration     float64 `json:"duration"`
	DodgeStarted bool    `json:"dodgeStarted,omitempty"`
}

func drawDistrict(seed uint32, cycle, current int) int {
	x := seed + uint32(cycle)*0x9e3779b9
	x = (x ^ (x >> 16)) * 0x21f0aaad
	x = (x ^ (x >> 15)) * 0x735a2d97
	roll := float64(x^(x>>15)) / 4294967296
	if current < 0 {
		return int(roll * 4)
	}
	return (current + 1 + int(roll*3)) % 4
}

func insideHatch(x, y float64) bool {
	const rim = hatchRadius + positionEpsilon
	return x*x+y*y <= rim*rim
}

func axisOffset(delta float64) float64 {
	if math.Abs(delta) <= positionEpsilon {
		return 0
	}
	return delta
}

func district(p Point) int {
	x, y := axisOffset(p.X-worldW/2), axisOffset(p.Y-worldH/2)
	if insideHatch(x, y) {
		return -1
	}
	return choose(x >= 0, 1, 0) + choose(y >= 0, 2, 0)
}

// Compute the exact fraction travelled inside the circular hatch. A stationary
// actor on the rim is inside, but a tangent contributes no time.
func hatchFraction(from, to Point) float64 {
	x, y := from.X-worldW/2, from.Y-worldH/2
	dx, dy := to.X-from.X, to.Y-from.Y
	if insideHatch(x, y) && insideHatch(x+dx, y+dy) {
		return 1
	}
	a := dx*dx + dy*dy
	if a == 0 {
		return 0
	}
	b := x*dx + y*dy
	det := b*b - a*(x*x+y*y-hatchRadius*hatchRadius)
	if det <= 0 {
		return 0
	}
	root := math.Sqrt(det)
	return max(0, min(1, (-b+root)/a)-max(0, (-b-root)/a))
}

func lerpPoint(from, to Point, t float64) Point {
	return Point{from.X + t*(to.X-from.X), from.Y + t*(to.Y-from.Y)}
}

// Clip to the red quadrant first. The round hatch never counts as red.
func districtFraction(from, to Point, zone int) float64 {
	if zone < 0 {
		return 0
	}
	enter, leave := 0., 1.
	for i, v := range [2][2]float64{{from.X - worldW/2, to.X - worldW/2}, {from.Y - worldH/2, to.Y - worldH/2}} {
		a, b := axisOffset(v[0]), axisOffset(v[1])
		positive := zone&(1<<i) != 0
		inside := (a >= 0) == positive
		if (b >= 0) == positive {
			if !inside {
				enter = max(enter, a/(a-b))
			}
		} else if inside {
			leave = min(leave, a/(a-b))
		} else {
			return 0
		}
	}
	if enter >= leave {
		return 0
	}
	if enter == 0 && leave == 1 {
		return 1 - hatchFraction(from, to)
	}
	return (leave - enter) * (1 - hatchFraction(lerpPoint(from, to, enter), lerpPoint(from, to, leave)))
}

func cycleAt(t float64) int    { return int((t + timeEpsilon) / tidePeriod) }
func (r *Run) tideIn() float64 { return float64((r.TideCycle+1)*tidePeriod) - r.Time }
func (r *Run) canCutCable() bool {
	return r.Anchor != nil && !r.CableCut && r.tideIn() <= 1+timeEpsilon && r.tideIn() > 0
}
func steamLeft(t float64) float64 {
	cycle := cycleAt(t)
	if cycle == 0 {
		return 0
	}
	left := float64(cycle*tidePeriod+steamDuration) - t
	if left <= timeEpsilon {
		return 0
	}
	return min(steamDuration, left)
}
func (r *Run) venting() float64 {
	if r.Challenge < 12 {
		return 0
	}
	return steamLeft(r.Time)
}
func (r *Run) untilTideEvent() float64 {
	if r.Challenge < 5 {
		return math.Inf(1)
	}
	if r.Challenge < 11 {
		return r.tideIn()
	}
	next := float64((cycleAt(r.Time) + 1) * tidePeriod)
	if steamLeft(r.Time) > timeEpsilon {
		return next - tidePeriod + steamDuration - r.Time
	}
	if r.Time < next-anchorLead-timeEpsilon {
		return next - anchorLead - r.Time
	}
	return next - r.Time
}

func (r *Run) advanceTide() {
	if cycle := cycleAt(r.Time); cycle > r.TideCycle {
		r.TideCycle = cycle
		r.DangerZone = r.NextZone
		r.NextZone = drawDistrict(r.Seed, cycle+1, r.DangerZone)
		if r.Anchor != nil && !r.CableCut && r.Phase == "play" {
			walk := distance(r.Player, *r.Anchor) / r.walkSpeed()
			if duration := min(walk, clip(walk/8, .12, .48)); duration > timeEpsilon {
				r.CablePull = &cablePull{From: r.Player, To: *r.Anchor, Start: r.Time, Duration: duration}
			}
		}
		r.Anchor = nil
		r.CableCut = false
	} else if r.Challenge >= 11 && r.Anchor == nil && r.tideIn() <= anchorLead+timeEpsilon {
		p := r.Player
		r.Anchor = &p
	}
}

func (r *Run) reelCable(p *cablePull) {
	if !p.DodgeStarted {
		r.beginDodge(p.From)
		p.DodgeStarted = true
	}
	from := r.Player
	r.Moving = false
	elapsed := r.Time - p.Start
	landed := elapsed >= p.Duration-timeEpsilon
	if landed {
		r.Player = p.To
		r.CablePull = nil
		if r.Ranks["breaker"] == 0 {
			r.effect("shock", r.Player, .3, "#ffe48d", "44", r.Player)
		}
	} else {
		t := elapsed / p.Duration
		r.Player = lerpPoint(p.From, p.To, t*t*(3-2*t))
	}
	r.dodgeSegment(from, landed)
}

func (r *Run) tickDanger(dt float64, from Point) {
	if r.Challenge < 5 {
		return
	}
	if !r.crossed {
		r.TideDamage += 2 * dt * districtFraction(from, r.Player, r.DangerZone)
		if damage := math.Floor(r.TideDamage + 1e-8); damage > 0 {
			r.TideDamage = max(0, r.TideDamage-damage)
			r.loseHealth(damage)
		}
	}
	r.advanceTide()
}

func (r *Run) tickSteamPilot(dt float64, from Point) {
	if r.crossed {
		return
	}
	r.SteamExposure += dt * hatchFraction(from, r.Player)
	hits := math.Floor((r.SteamExposure + 1e-8) * 4)
	if hits == 0 {
		return
	}
	r.SteamExposure = max(0, r.SteamExposure-hits*.25)
	r.loseHealth(hits)
	if r.SteamBarkUntil <= r.Time+timeEpsilon {
		r.bark(steamBarks[r.SteamBarkCount%len(steamBarks)], "#ffd499", 1, true)
		r.SteamBarkCount++
		r.SteamBarkUntil = r.Time + 1
	}
}

func (f *Foe) heal(amount float64) {
	if f.Shield > 0 && (f.data.boss || f.Mail != nil) {
		limit := f.MaxHp - f.HP
		if f.Mail != nil {
			limit = min(limit, f.Mail.MaxShield)
		}
		before := f.Shield
		f.Shield = min(limit, before+amount)
		if f.Mail == nil {
			return
		}
		amount -= f.Shield - before
	}
	f.HP = min(f.MaxHp-f.Shield, f.HP+amount)
}

func (r *Run) tickEnemyTide(f *Foe, from Point, zone int, dt, steamDt float64) {
	healing := f.MaxHp * .0025 * dt * districtFraction(from, f.Point, zone)
	steam := 0.
	if steamDt > 0 {
		steam = f.MaxHp * .005 * steamDt * hatchFraction(from, f.Point)
	}
	// A crossing can heal and burn in the same tick. Respect travel order
	// so a fatal crossing cannot be reversed by a later heal.
	healFirst := healing > 0 && (steam == 0 || district(from) == zone)
	if healFirst {
		f.heal(healing)
	}
	if steam > 0 {
		r.strike(f, steam, false)
	}
	if healing > 0 && !healFirst && f.HP > 0 {
		f.heal(healing)
	}
}
