package replay

import (
	"math"
	"slices"
	"strconv"
)

type boat struct {
	Point
	HP          float64 `json:"hp"`
	MaxHP       float64 `json:"maxHp"`
	Shield      float64 `json:"shield"`
	MaxShield   float64 `json:"maxShield"`
	Heading     float64 `json:"heading"`
	Flash       float64 `json:"flash"`
	Overload    float64 `json:"overload"`
	DisruptLeft float64 `json:"disruptLeft"`
}
type beacon struct {
	Point
	Index  int     `json:"index"`
	Name   string  `json:"name"`
	Radius float64 `json:"radius"`
	Status string  `json:"status"`
}
type boatThreat struct {
	ID      int     `json:"id"`
	Owner   int     `json:"owner"`
	From    Point   `json:"from"`
	Warning float64 `json:"warning"`
	Left    float64 `json:"left"`
	Kind    string  `json:"kind"`
}
type escortState struct {
	Boat            boat          `json:"boat"`
	Beacons         [3]beacon     `json:"beacons"`
	Pier            beacon        `json:"pier"`
	Leg             int           `json:"leg"`
	LegSpeed        float64       `json:"legSpeed"`
	Phase           string        `json:"phase"`
	WindowLeft      float64       `json:"windowLeft"`
	WindowMax       float64       `json:"windowMax"`
	Boarded         float64       `json:"boarded"`
	BoardGoal       float64       `json:"boardGoal"`
	Rescued         int           `json:"rescued"`
	Threats         []*boatThreat `json:"threats"`
	RamIn           float64       `json:"ramIn"`
	PatrolIn        float64       `json:"patrolIn"`
	BlockadeSpawned bool          `json:"blockadeSpawned"`
	FailReason      string        `json:"failReason,omitempty"`
}

func (r *Run) initEscort() {
	e := &escortState{
		Boat:      boat{Point: Point{360, 1540}, HP: 250, MaxHP: 250, Shield: 5000, MaxShield: 5000},
		Beacons:   [3]beacon{{Point{960, 500}, 0, "一号浅滩航标", 96, "pending"}, {Point{2020, 1460}, 1, "二号涡流航标", 96, "pending"}, {Point{2560, 460}, 2, "三号暗礁航标", 96, "pending"}},
		Pier:      beacon{Point: Point{worldW / 2, worldH / 2}, Name: "溢出港内湾码头", Radius: 112},
		WindowMax: 28, BoardGoal: 18, RamIn: 9.5, PatrolIn: 1.8, Threats: []*boatThreat{}}
	r.Escort = e
	r.Player = Point{424, 1578}
	r.DashFrom = r.Player
	e.sail()
}
func (e *escortState) dest() *beacon {
	if e.Leg == 3 {
		return &e.Pier
	}
	return &e.Beacons[e.Leg]
}
func (e *escortState) sail() {
	e.Phase = "sailing"
	e.Boarded = 0
	e.WindowLeft = 0
	dest := e.dest()
	e.LegSpeed = distance(e.Boat.Point, dest.Point) / choose(e.Leg == 3, 44., 38.)
	e.Boat.Heading = direction(e.Boat.Point, dest.Point)
}
func (r *Run) healBoat(n float64, label string) {
	b := &r.Escort.Boat
	if b.HP <= 0 {
		return
	}
	gain := min(b.MaxHP-b.HP, n)
	b.HP += gain
	r.effect("burst", b.Point, .34, "#7ef7b8", "", b.Point)
	r.effect("callout", b.Point, 1.15, "#8dffbd", label+choose(gain > 0, " +"+integer(math.Round(gain))+" 船血！", " · 船壳满状态！"), b.Point)
}
func (r *Run) sink() { r.Escort.Boat.HP = 0; r.Escort.FailReason = "sunk"; r.Phase = "lost" }
func (r *Run) ramBoat() {
	e := r.Escort
	b := &e.Boat
	if b.Overload > 0 {
		r.sink()
		return
	}
	r.BoatOverloads++
	b.Shield = 0
	b.Overload = 5
	b.Flash = .38
	if e.Phase == "docking" {
		b.DisruptLeft = 3.8
	}
	r.Hazards = slices.DeleteFunc(r.Hazards, func(h *Hazard) bool { return !h.Fired })
	for _, f := range r.Foes {
		if e.incoming(f) {
			continue
		}
		f.committed = 0
		f.lunge = nil
		f.dashX = 0
		f.dashY = 0
	}
	r.Pulse = max(r.Pulse, .16)
	r.sound("hurt")
	r.effect("callout", b.Point, 1.25, "#ff8e7a", "迷彩失效！再撞就沉！", b.Point)
}
func (r *Run) tickHull(dt float64) {
	b := &r.Escort.Boat
	contacts := 0.
	c, s := math.Cos(b.Heading), math.Sin(b.Heading)
	for _, f := range r.Foes {
		if f.HP <= 0 {
			continue
		}
		x, y := f.X-b.X, f.Y-b.Y
		if length(Point{max(0, math.Abs(x*c+y*s)-17), y*c - x*s}) <= 17+f.data.radius {
			contacts++
		}
	}
	active := dt - min(dt, b.Overload)
	b.Overload = max(0, b.Overload-dt)
	if b.Overload < 1e-8 {
		b.Overload = 0
	}
	net := 12 * (5 - contacts)
	covered := active
	if net < 0 {
		covered = min(active, b.Shield/-net)
	} else if net == 0 && b.Shield <= 0 {
		covered = 0
	}
	b.Shield = clip(b.Shield+net*active, 0, b.MaxShield)
	loss := 2 * contacts * (dt - covered)
	r.BoatLoss += min(b.HP+1.5*covered, loss)
	b.HP = min(b.MaxHP, b.HP+1.5*covered-loss)
	if b.HP <= 0 {
		r.sink()
	}
}
func (r *Run) foe(id int) *Foe {
	for _, f := range r.Foes {
		if f.ID == id && f.HP > 0 {
			return f
		}
	}
	return nil
}
func (r *Run) intercept(from Point) {
	e := r.Escort
	if len(e.Threats) == 0 {
		return
	}
	incoming := e.Threats
	e.Threats = []*boatThreat{}
	intercepted := false
	for _, t := range incoming {
		f := r.foe(t.Owner)
		if (f == nil || segment(f.Point, from, r.Player) > f.data.radius+26) && segmentGap(from, r.Player, t.From, e.Boat.Point) > 26 {
			e.Threats = append(e.Threats, t)
			continue
		}
		intercepted = true
		if f != nil {
			f.Exposed = max(f.Exposed, 2.4)
			f.committed = max(f.committed, 1.5)
			f.lunge = nil
			if !r.dashHits[f.ID] {
				r.dashHits[f.ID] = true
				r.damage(f, (24+16*r.Ranks["wake"])*r.attack())
			}
		}
	}
	if intercepted {
		r.dodge()
		r.earn(180)
		r.bark("⚡ 穿浪截停！休想撞船！", "#8affef", .95, true)
		r.effect("shock", r.Player, .3, "#7ef7e4", "64", r.Player)
	}
}
func (r *Run) positionPatrol(f *Foe, near Point) {
	roll, spread := r.random(), r.random()
	margin := choose(f.data.boss || f.data.elite, 128., f.data.size+10)
	l, t, right, b := r.bounds()
	for d := 290 + spread*120; d < max(r.Viewport.Width, r.Viewport.Height)+560; d += 90 {
		for i := range 16 {
			p := ray(near, roll*tau+float64(i)*math.Pi/8, d)
			if p.X < 14 || p.Y < 14 || p.X > worldW-14 || p.Y > worldH-14 {
				continue
			}
			if p.X <= l-margin || p.X >= right+margin || p.Y <= t-margin || p.Y >= b+margin {
				f.Point = p
				return
			}
		}
	}
	f.Point = r.entry(margin, roll, spread*2-1)
}
func (r *Run) escortMajor(role string, near Point) {
	f := r.newFoe(r.drawMajor(role))
	r.positionPatrol(f, near)
	f.EscortRole = role
	f.BoatStrikeIn = choose(role == "boss", 3.6, 3.4)
}
func (r *Run) patrol(ram bool) *Foe {
	e := r.Escort
	roll := r.random()
	kind := choose(e.Leg >= 2, "pressure", "stack")
	if ram {
		if e.Leg < 2 {
			kind = choose(roll < .5, "rate", "packet")
		}
	} else if roll < .35 {
		kind = "packet"
	} else if roll < .65 {
		kind = "token"
	} else if roll < .86 {
		kind = "rate"
	}
	f := r.newFoe(kind)
	if f != nil {
		r.positionPatrol(f, e.Boat.Point)
	}
	return f
}
func (e *escortState) incoming(f *Foe) bool {
	return slices.ContainsFunc(e.Threats, func(t *boatThreat) bool { return t.Owner == f.ID })
}
func (e *escortState) canLock(f *Foe) bool {
	return f != nil && f.HP > 0 && f.lunge == nil && f.committed <= 0 && distance(f.Point, e.Boat.Point) >= 220 && !e.incoming(f)
}
func (r *Run) lockBoat(f *Foe, kind string) bool {
	e := r.Escort
	if !e.canLock(f) {
		return false
	}
	f.committed = 3.8
	f.Next = max(f.Next, 4.5)
	r.serial++
	e.Threats = append(e.Threats, &boatThreat{r.serial, f.ID, f.Point, 3.8, 3.8, kind})
	r.sound("alarm")
	return true
}
func (r *Run) rammer() {
	e := r.Escort
	if len(e.Threats) >= 2 {
		return
	}
	var eligible []*Foe
	for _, f := range r.Foes {
		if (f.Kind == "rate" || f.Kind == "packet" || f.Kind == "pressure") && e.canLock(f) && distance(f.Point, e.Boat.Point) < 600 {
			eligible = append(eligible, f)
		}
	}
	idx := int(r.random() * float64(len(eligible)))
	var f *Foe
	if len(eligible) == 0 {
		f = r.patrol(true)
	} else {
		f = eligible[idx]
	}
	if r.lockBoat(f, "ram") {
		f.EscortRole = "rammer"
	}
}
func (r *Run) tickEscort(dt float64) {
	e := r.Escort
	b := &e.Boat
	b.Flash = max(0, b.Flash-dt)
	r.tickHull(dt)
	if r.Phase != "play" {
		return
	}
	b.DisruptLeft = max(0, b.DisruptLeft-dt)
	e.PatrolIn -= dt
	if e.PatrolIn <= 0 {
		r.patrol(false)
		e.PatrolIn = 2.2 + 1.6*r.random()
	}
	e.RamIn -= dt
	if e.RamIn <= 0 {
		r.rammer()
		if e.Phase == "docking" {
			e.RamIn = 7.8 + r.random()*2.2
		} else {
			e.RamIn = 12.5 + r.random()*3
		}
	}
	for _, f := range r.Foes {
		if f.HP <= 0 || f.EscortRole != "elite" && f.EscortRole != "boss" {
			continue
		}
		f.BoatStrikeIn -= dt
		if f.BoatStrikeIn <= 0 && len(e.Threats) < 2 && r.lockBoat(f, f.EscortRole) {
			f.BoatStrikeIn = choose(f.EscortRole == "boss", 9.2, 10.4)
			r.effect("callout", f.Point, 1.1, "#ff9d85", choose(f.EscortRole == "boss", "首领蓄力撞船！", "精英蓄力撞船！"), f.Point)
		}
	}
	active := e.Threats[:0]
	for _, t := range e.Threats {
		f := r.foe(t.Owner)
		if f == nil {
			continue
		}
		f.committed = max(f.committed, t.Left+.08)
		dash := min(.34, t.Left)
		t.Left -= dt
		if t.Left < .34 {
			ratio := clip((dash-max(0, t.Left))/dash, 0, 1)
			from := f.Point
			f.X += (b.X - f.X) * ratio
			f.Y += (b.Y - f.Y) * ratio
			if f.Kind == "leakhare" {
				r.traceInk(from, f.Point)
			}
		}
		t.From = f.Point
		if t.Left <= 1e-8 {
			f.committed = .6
			r.effect("burst", b.Point, .35, "#ff7a66", "", b.Point)
			r.ramBoat()
			if r.Phase != "play" {
				return
			}
		} else {
			active = append(active, t)
		}
	}
	e.Threats = active
	if e.Phase == "sailing" {
		r.sailStep(dt)
		return
	}
	avail := min(dt, e.WindowLeft)
	e.WindowLeft = max(0, e.WindowLeft-dt)
	if b.DisruptLeft <= 0 {
		e.Boarded += avail
	}
	success := e.Boarded+1e-8 >= e.BoardGoal
	if !success && e.WindowLeft > 0 {
		return
	}
	beacon := e.dest()
	if success {
		beacon.Status = "rescued"
		e.Rescued++
		r.healBoat(math.Round(b.MaxHP*.15), "人员登船加固")
		r.repair(20, 0)
		for _, d := range r.Drops {
			if distance(d.Point, beacon.Point) < 440 {
				d.pulling = true
				d.netWait = 0
			}
		}
		r.earn(2400)
		r.sound("contract")
	} else {
		beacon.Status = "missed"
		r.sound("alarm")
		r.effect("callout", b.Point, 1.3, "#ffbe7b", "超时未接满 · 起锚离站！", b.Point)
	}
	e.Leg++
	e.sail()
	n := strconv.Itoa(e.Rescued)
	r.message(choose(success, "第 "+n+"/3 批遇险者全员登船！应急加固 +15% 船血，起锚驶向"+e.dest().Name+"！", "停靠 28 秒耗尽仍未接满 18 秒！救援艇被迫起锚驶向"+e.dest().Name+"（当前已救 "+n+"/3 批）！"))
	r.BannerTime = 3.8
}
func (r *Run) sailStep(dt float64) {
	e := r.Escort
	b := &e.Boat
	dest := e.dest()
	dx, dy := dest.X-b.X, dest.Y-b.Y
	dist := distance(dest.Point, b.Point)
	if e.Leg == 3 && !e.BlockadeSpawned && dist <= 790 {
		e.BlockadeSpawned = true
		r.escortMajor("boss", Point{b.X + dx*.48, b.Y + dy*.48})
		r.sound("boss")
		r.message("终点码头就在眼前！拦路首领横船堵门，护住救援艇冲进内湾！")
		r.BannerTime = 4.2
	}
	if dist <= 10 {
		b.Point = dest.Point
		if e.Leg < 3 {
			dest.Status = "docking"
			e.Phase = "docking"
			e.WindowLeft = 28
			e.Boarded = 0
			b.DisruptLeft = 0
			e.RamIn = min(e.RamIn, 4.2)
			r.escortMajor("elite", dest.Point)
			r.sound("alarm")
			r.effect("callout", b.Point, 1.3, "#8affef", "停靠接人 · 守满 18s！", b.Point)
			r.message("抵达" + dest.Name + "！28 秒停靠窗口开启，护船守满 18 秒接本批遇险者登船！")
			r.BannerTime = 3.8
		} else {
			e.Phase = "arrived"
			if e.Rescued > 0 && b.HP > 0 && r.HP > 0 {
				r.Phase = "won"
				r.Score += e.Rescued*3200 + int(math.Round(b.HP*10)) + choose(e.Rescued == 3, 4000, 0)
			} else {
				e.FailReason = "empty"
				r.Phase = "lost"
			}
		}
		return
	}
	b.Heading = direction(b.Point, dest.Point)
	blocked := slices.ContainsFunc(r.Foes, func(f *Foe) bool { return f.HP > 0 && f.EscortRole == "boss" && distance(f.Point, b.Point) < 320 })
	step := min(dist, e.LegSpeed*choose(blocked, .3, 1.)*dt)
	b.X += dx / dist * step
	b.Y += dy / dist * step
}
