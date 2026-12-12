package replay

import "math"

func (r *Run) extension(v float64) float64 {
	return v * r.Ranks["magnet"]
}
func (r *Run) earn(n int) {
	prior := r.Score / 20000
	r.Score += n
	if gain := (r.Score/20000 - prior) * 3; gain > 0 && r.HP > 0 {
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
	if r.Challenge >= 10 {
		// Carry hundredths between hits so splitting a hit cannot change wear.
		wear := r.WearRemainder + int(lost)*choose(r.Challenge >= 20, 2, 1)
		tenths := (wear + 5) / 10
		r.WearRemainder = wear - 10*tenths
		r.MaxHp = (math.Round(r.MaxHp*10) - float64(tenths)) / 10
	}
	if r.HP <= 0 {
		r.Phase = "lost"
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

func cellIndex(n float64) int { return int(math.Floor((n + positionEpsilon) / 14)) }
func cell(p Point) int        { return cellIndex(p.Y)*stride + cellIndex(p.X) }
func (r *Run) traceInk(a, b Point) {
	n := int(math.Ceil(distance(a, b) / 7))
	if n == 0 {
		return
	}
	for i := 0; i <= n; i++ {
		x, y := a.X+(b.X-a.X)*float64(i)/float64(n), a.Y+(b.Y-a.Y)*float64(i)/float64(n)
		col, row := cellIndex(x), cellIndex(y)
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
func (r *Run) tickInk(dt float64) {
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
