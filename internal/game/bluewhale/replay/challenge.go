package replay

import "math"

func (r *Run) extension(v float64) float64 {
	if r.VoyageState == nil {
		return 0
	}
	return v * r.Ranks["magnet"]
}
func (r *Run) earn(n int) {
	prior := r.Score / 20000
	r.Score += n
	if gain := (r.Score/20000 - prior) * 3; r.VoyageState != nil && gain > 0 && r.HP > 0 {
		r.repair(float64(gain), float64(gain))
		r.ScoreReward = &scoreReward{gain, r.Time + 2}
	}
}
func (r *Run) repair(n, capacity float64) float64 {
	before := math.Round(r.HP * 10)
	limit := math.Round(r.MaxHp*10) + math.Round(capacity*10)
	restored := min(limit-before, math.Round(n*10))
	r.MaxHp = limit / 10
	r.HP = (before + restored) / 10
	return restored / 10
}
func (r *Run) loseHealth(damage float64) {
	hp := math.Round(r.HP * 10)
	lost := min(hp, math.Round(damage*10))
	r.HP = (hp - lost) / 10
	if r.VoyageState != nil && r.Challenge >= 10 {
		r.MaxHp = (math.Round(r.MaxHp*10) - math.Round(lost/10)) / 10
	}
	if r.HP <= 0 {
		r.Phase = "lost"
	}
}
func (r *Run) absorb(f *Foe, amount float64) (float64, bool) {
	if f.Exposed > 0 {
		amount *= 1.25
	}
	before := f.HP
	blocked := min(amount, f.Shield)
	if blocked > 0 {
		f.Shield -= blocked
		if f.Shield <= 0 {
			f.Frenzy = 12
			r.effect("callout", f.Point, 1, "#ff9874", "破盾 · 狂暴！", f.Point)
		}
	}
	f.HP -= amount - blocked
	half := !f.HalfReached && (f.data.boss || f.data.elite) && before > f.MaxHp*.5 && f.HP > 0 && f.HP <= f.MaxHp*.5
	if half {
		f.HalfReached = true
		if r.Challenge >= 8 {
			f.Shield = f.MaxHp - f.HP
			r.effect("callout", f.Point, 1, "#74f1ff", "半血护盾！", f.Point)
		}
	}
	return amount, half
}
func drawDistrict(seed uint32, minute, current int) int {
	x := seed + uint32(minute)*0x9e3779b9
	x = (x ^ (x >> 16)) * 0x21f0aaad
	x = (x ^ (x >> 15)) * 0x735a2d97
	roll := float64(x^(x>>15)) / 4294967296
	if current < 0 {
		return int(roll * 4)
	}
	return (current + 1 + int(roll*3)) % 4
}
func district(p Point) int {
	x, y := p.X-worldW/2, p.Y-worldH/2
	if x*x+y*y <= 148*148 {
		return -1
	}
	return choose(x >= 0, 1, 0) + choose(y >= 0, 2, 0)
}
func (r *Run) tickDanger() {
	if r.Challenge < 5 {
		return
	}
	zone := r.DangerZone
	if minute := r.ticks / 3600; minute > r.TideMinute {
		r.TideMinute = minute
		r.DangerZone = r.NextZone
		r.NextZone = drawDistrict(r.Seed, minute+1, r.DangerZone)
	}
	if zone < 0 {
		return
	}
	if !r.crossed && district(r.Player) == zone {
		r.TideDamage += 2 * dt
		if damage := math.Floor(r.TideDamage + 1e-8); damage > 0 {
			r.TideDamage -= damage
			r.loseHealth(damage)
		}
	}
	for _, f := range r.Foes {
		if f.HP <= 0 || district(f.Point) != zone {
			continue
		}
		heal := f.MaxHp * .0025 * dt
		if f.data.boss && f.Shield > 0 {
			f.Shield = min(f.MaxHp-f.HP, f.Shield+heal)
		} else {
			f.HP = min(f.MaxHp-f.Shield, f.HP+heal)
		}
	}
}

type inkPool struct {
	Owner  int     `json:"owner"`
	From   Point   `json:"from"`
	To     Point   `json:"to"`
	Radius float64 `json:"radius"`
	Pump   *Point  `json:"pump,omitempty"`
}

const stride = (worldW + 13) / 14

func cell(p Point) int { return int(p.Y/14)*stride + int(p.X/14) }
func (r *Run) traceInk(a, b Point) {
	n := int(math.Ceil(distance(a, b) / 7))
	if n == 0 {
		return
	}
	for i := 0; i <= n; i++ {
		x, y := a.X+(b.X-a.X)*float64(i)/float64(n), a.Y+(b.Y-a.Y)*float64(i)/float64(n)
		col, row := int(x/14), int(y/14)
		for j := max(0, row-1); j <= row+1 && j*14 < worldH; j++ {
			for k := max(0, col-1); k <= col+1 && k < stride; k++ {
				dx, dy := float64(k*14+7)-x, float64(j*14+7)-y
				if dx*dx+dy*dy <= 324 {
					r.InkCells[j*stride+k] = 2
				}
			}
		}
	}
}
func (r *Run) inkPace() float64 {
	if r.VoyageState == nil {
		return 1
	}
	return 1 - r.InkLoad*.005
}
func (r *Run) drainInk() {
	r.InkPools = nil
	r.InkLoad = 0
	r.InkDamage = 0
	r.FreshInk = -1
	clear(r.InkCells)
}
func (r *Run) ground() byte {
	for _, pool := range r.InkPools {
		if segment(r.Player, pool.From, pool.To) < pool.Radius+7 {
			return 2
		}
	}
	c := cell(r.Player)
	if r.InkCells[c] == 1 && r.FreshInk == c && !r.crossed {
		return 0
	}
	return r.InkCells[c]
}
func (r *Run) addInk(n float64) {
	total := r.InkLoad + n
	r.InkLoad = min(100, total)
	r.InkDamage += max(0, total-100) * (8. / 25)
	if damage := math.Floor(r.InkDamage + 1e-8); damage > 0 {
		r.InkDamage -= damage
		r.loseHealth(damage)
	}
}
func (r *Run) tickInk() {
	if len(r.InkCells) == 0 && len(r.InkPools) == 0 && r.InkLoad == 0 {
		return
	}
	ground := r.ground()
	if ground == 2 {
		r.FreshInk = -1
		if !r.crossed {
			r.addInk(25 * dt)
		}
		return
	}
	c := cell(r.Player)
	if r.FreshInk != c {
		r.FreshInk = -1
	}
	if ground == 1 || r.InkLoad == 0 {
		return
	}
	if !r.crossed {
		r.InkCells[c] = 1
		r.FreshInk = c
	}
	r.InkLoad = max(0, r.InkLoad-20*dt)
	if r.InkLoad < 1e-8 {
		r.InkLoad = 0
		r.InkDamage = 0
	}
}
