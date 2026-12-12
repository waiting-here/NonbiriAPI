package replay

import (
	"math"
	"slices"
	"strconv"
	"strings"
)

func (r *Run) gainThink(raw float64) {
	if r.Phase != "play" || r.ThinkLeft > 0 || raw <= 0 {
		return
	}
	r.ThinkMeter = min(100, r.ThinkMeter+raw*(1+.35*r.Ranks["offpeak"]))
	if r.ThinkMeter < 100 {
		return
	}
	r.ThinkMeter = 0
	r.ThinkLeft = 6 + 1.8*r.Ranks["offpeak"]
	r.Pulse = max(r.Pulse, .18)
	r.sound("think")
	r.bark(thinkBarks[r.Kills%len(thinkBarks)], "#ffe680", 1.05, true)
	if rank := r.Ranks["offpeak"]; rank > 0 {
		n := int(6 + 2*rank)
		for i := range n {
			r.addShot(float64(i)*tau/float64(n)+r.Angle, 410, 18, .95, 2+int(r.Ranks["pierce"]), false)
		}
	}
}
func (r *Run) dodge() {
	if r.dodged || r.Phase != "play" {
		return
	}
	r.dodged = true
	r.Dodges++
	r.DashRecharge = max(0, r.DashRecharge-1.05)
	r.ChargeGlow = .28
	r.earn(120)
	r.sound("dodge")
	prev := r.ThinkLeft
	r.gainThink(34)
	if prev == 0 && r.ThinkLeft == 0 {
		r.bark(dodgeBarks[r.Dodges%len(dodgeBarks)], "#8affef", .8, true)
	}
	r.milestones()
}
func (r *Run) beginDodge(from Point) {
	r.DashFrom = from
	clear(r.dashHits)
	r.dodged = false
	r.sound("dash")
}
func (r *Run) Dash(p Point) bool {
	if r.Phase != "play" || r.DashCharges == 0 || r.DashLeft > 0 || r.CablePull != nil {
		return false
	}
	if d := length(p); d > .05 {
		r.Heading = Point{p.X / d, p.Y / d}
	}
	r.dashDirection = r.Heading
	if math.Abs(r.Heading.X) > .08 {
		r.Facing = choose(r.Heading.X > 0, 1, -1)
	}
	r.beginDodge(r.Player)
	if r.canCutCable() {
		r.CableCut = true
	}
	r.DashLeft = .22
	if r.DashCharges == r.maxCharges() {
		r.DashRecharge = r.cooldown()
	}
	r.DashCharges--
	r.ChargeGlow = 0
	return true
}
func crosses(h *Hazard, from, to Point) bool {
	switch h.Shape {
	case "disc":
		return segment(h.Point, from, to) < h.Radius+8
	case "ring":
		return segment(h.Point, from, to) < h.Radius+8 && max(distance(from, h.Point), distance(to, h.Point)) > h.Inner-8
	}
	return segmentGap(from, to, h.Point, Point{h.TX, h.TY}) < h.Radius+choose(h.Shape == "lane", 7., 8.)
}
func segmentGap(from, to, a, b Point) float64 {
	dx, dy, sx, sy := to.X-from.X, to.Y-from.Y, b.X-a.X, b.Y-a.Y
	if det := dx*sy - dy*sx; det != 0 {
		ox, oy := a.X-from.X, a.Y-from.Y
		t, u := (ox*sy-oy*sx)/det, (ox*dy-oy*dx)/det
		if t >= 0 && t <= 1 && u >= 0 && u <= 1 {
			return 0
		}
	}
	return min(segment(from, a, b), segment(to, a, b), segment(a, from, to), segment(b, from, to))
}
func (r *Run) dashStep(dt float64) {
	from := r.Player
	travel := min(dt, r.DashLeft) * (138 + 24*r.Ranks["jets"]) / .22
	r.Player = onDeck(from.X+r.dashDirection.X*travel, from.Y+r.dashDirection.Y*travel, 19)
	r.DashLeft = tickDown(r.DashLeft, dt)
	r.Moving = true
	r.dodgeSegment(from, r.DashLeft <= 0)
}
func (r *Run) dodgeSegment(from Point, landed bool) {
	if r.Mode == "escort" && from != r.Player {
		r.intercept(from)
		if r.Phase != "play" {
			return
		}
	}
	if !r.dodged && from != r.Player {
		for _, h := range r.Hazards {
			if !h.Fired && h.Delay > 0 && h.Delay <= h.Warning && crosses(h, from, r.Player) {
				r.dodge()
				break
			}
		}
	}
	if fish := r.mailFish(); fish != nil && !fish.Mail.Provoked && from != r.Player && segment(fish.Point, from, r.Player) <= fish.data.radius+14 {
		r.provokeMail(fish, false)
	}
	if wing := r.Ranks["wake"]; wing > 0 {
		r.withDamageBatch(func() {
			for i := 0; i < len(r.Foes); i++ {
				f := r.Foes[i]
				if f.HP <= 0 || r.dashHits[f.ID] || segment(f.Point, from, r.Player) > f.data.radius+16 {
					continue
				}
				r.dashHits[f.ID] = true
				r.damage(f, (16+wing*16)*r.attack())
				if r.Phase != "play" {
					return
				}
			}
		})
		if r.Phase != "play" {
			return
		}
	}
	if !landed {
		return
	}
	r.effect("wake", r.DashFrom, .24, "#72f7ee", "", r.Player)
	if len(r.dashHits) > 1 {
		r.bark("一尾串 "+strconv.Itoa(len(r.dashHits))+" 只！省电！", "#96fff2", .72, false)
	}
	if r.Ranks["breaker"] > 0 {
		radius := 70 + 24*r.Ranks["breaker"] + r.extension(20)
		r.effect("shock", r.Player, .34, "#ffc75e", integer(radius), r.Player)
		r.withDamageBatch(func() {
			for i := 0; i < len(r.Foes); i++ {
				f := r.Foes[i]
				if f.HP > 0 && distance(f.Point, r.Player) < radius+f.data.radius {
					r.damage(f, (28+20*r.Ranks["breaker"])*r.attack())
					if r.Phase != "play" {
						return
					}
				}
			}
		})
		if r.Phase != "play" {
			return
		}
	}
	if r.Ranks["trawl"] > 0 {
		radius := 95 + 55*r.Ranks["trawl"] + r.extension(12)
		r.sound("trawl")
		r.effect("net", r.Player, .76, "#72f1df", integer(radius), r.Player)
		for _, group := range [][]*Pickup{r.Drops, r.Cargo} {
			for _, d := range group {
				gap := distance(d.Point, r.Player)
				if d.pulling || gap > radius {
					continue
				}
				d.pulling = true
				if gap > choose(d.Kind != "", 32., r.magnet()) {
					d.netWait = .76 * .29
				}
			}
		}
	}
}
func (r *Run) hurt(amount float64, source Point, graze bool, attacker ...string) {
	if r.Phase != "play" {
		return
	}
	dash := r.DashLeft > 0 || r.crossed
	guard := r.Hurt > 0 || dash
	if dash && graze {
		r.dodge()
	}
	if !guard || r.ImpactLeft <= 0 {
		if guard && !(dash && graze) {
			r.sound("guard")
		}
		if source == r.Player {
			r.ImpactAngle = math.Atan2(-r.Heading.Y, -r.Heading.X)
		} else {
			r.ImpactAngle = direction(r.Player, source)
		}
		r.ImpactGuarded = guard
		r.ImpactLeft = .34
	}
	if guard {
		return
	}
	before := r.HP
	r.loseHealth(amount)
	if len(attacker) > 0 && attacker[0] == "leakhare" && r.HP > 0 && r.HP < before {
		r.addInk(50)
	}
	r.HPLost = math.Round((before-r.HP)*10) / 10
	r.Hurt = .77
	r.Pulse = .15
	r.sound("hurt")
	if r.HP > 0 && amount >= 14 {
		r.bark(hurtBarks[r.hurtBarks%len(hurtBarks)], "#ffb8a4", .88, false)
		r.hurtBarks++
	}
	if r.HP == 0 {
		r.Phase = "lost"
	}
}
func (r *Run) damage(f *Foe, amount float64) { r.strike(f, amount, true) }

func (r *Run) strike(f *Foe, amount float64, player bool) {
	if f.HP <= 0 || amount <= 0 {
		return
	}
	if player && f.Exposed > 0 {
		amount *= 1.25
	}
	before := f.HP
	blocked, remaining, half := r.absorb(f, amount)
	major := f.data.boss || f.data.elite
	// Steam can break shields, kill and drop loot. It cannot trigger the
	// pilot's critical hits, recharge computing power or advance hit RNG.
	if player {
		f.Flash = .105
		r.sound("hit")
		crit := r.ThinkLeft > 0
		if major && f.HP < before {
			r.gainThink(.45)
		}
		if (major || crit || r.random() < .18) && r.visual {
			label := integer(math.Ceil(amount))
			if blocked > 0 {
				label = "盾 " + integer(math.Ceil(blocked))
				if remaining > 0 {
					label += " · 血 " + integer(math.Ceil(min(before, remaining)))
				}
			}
			r.effect("text", f.Point, choose(crit, .48, .42), choose(crit, "#ffd859", "#ffe898"), choose(crit && major, "✦", "")+label, f.Point)
		}
	}
	if f.data.boss && half {
		r.speak(f, f.data.half)
		r.sound("phase")
		if f.Kind == "boss" {
			r.spawn("rate", r.random())
			r.spawn("stack", r.random())
			if f.Tuning.Tier < 5 {
				f.pattern = 1
			}
		}
		f.Next = min(f.Next, max(.5, f.committed+f.Tuning.recovery))
	}
	if f.HP > 0 {
		return
	}
	if f.Mail != nil {
		r.returnMail(f)
	}
	r.Kills++
	r.earn(int(f.data.score))
	r.effect("burst", f.Point, .28, choose(f.Kind == "rate", "#ff9678", "#77f5ea"), "", f.Point)
	if f.committed > 0 || major {
		r.clearHazards(f.ID)
	}
	if major {
		r.majors = slices.DeleteFunc(r.majors, func(v *Foe) bool { return v == f })
		if r.Challenge >= 18 {
			if r.batching {
				r.inheritPending = true
			} else {
				r.grantLegacyShields()
			}
		}
		r.sound("boom")
	}
	if r.defeated(f) {
		return
	}
	r.milestones()
	count := max(1, math.Round(f.data.xp*r.route.xp))
	r.dropCrystal(f.Point, count*float64(f.Tuning.Tier), major, f.Tuning.Tier, !major)
	r.cargoIn--
	if r.cargoIn <= 0 || major {
		r.dropCargo(f.Point)
	}
	r.sinceRepair++
	if r.sinceRepair >= 32 {
		r.sinceRepair = 0
		if heal := r.repair(7, 0); heal > 0 {
			r.effect("text", r.Player, .8, "#91ffc9", "维修 +"+healthText(heal), r.Player)
		}
	}
	// A scheduled repair on the winning hit counts towards the hull bonus.
	if r.canDive() {
		r.Standard = r.record(4)
	}
}
func (r *Run) clearHazards(id int) {
	r.Hazards = slices.DeleteFunc(r.Hazards, func(h *Hazard) bool { return h.Owner == id })
}
func (r *Run) nearest(p Point, radius float64, skip map[int]bool) *Foe {
	best := radius * radius
	var found *Foe
	for _, f := range r.Foes {
		if !f.arrived || f.HP <= 0 || skip[f.ID] {
			continue
		}
		dx, dy := f.X-p.X, f.Y-p.Y
		if d := dx*dx + dy*dy; d < best {
			best = d
			found = f
		}
	}
	return found
}
func (r *Run) addShot(a, speed, power, life float64, passes int, whale bool) {
	r.Shots = append(r.Shots, &Shot{
		Point:  r.Player,
		ID:     r.nextID(),
		VX:     math.Cos(a) * speed,
		VY:     math.Sin(a) * speed,
		damage: power * r.attack(),
		life:   life,
		passes: passes,
		hits:   map[int]bool{},
		Whale:  whale,
	})
}
func (r *Run) tempo(clock float64) float64 {
	return (1 + clock*r.Ranks["clock"]) * choose(r.Overdrive > 0, 1.45, 1.) * choose(r.ThinkLeft > 0, 1.26, 1.)
}
func (r *Run) launch() {
	target := r.nearest(r.Player, 410, nil)
	if target == nil {
		r.fireIn = .12
		return
	}
	a := direction(r.Player, target.Point)
	salvo := func(n int, spread, power float64) {
		for i := range n {
			angle := a + (float64(i)-float64(n-1)/2)*spread
			r.addShot(angle, 390, power, 1.05, int(r.Ranks["pierce"])+1, false)
		}
	}
	salvo(1+int(r.Ranks["volley"]), .096, 14)
	r.shotsFired++
	if r.Ranks["echo"] > 0 && r.shotsFired%4 == 0 {
		salvo(int(r.Ranks["echo"])*2, .043, 17)
	}
	whale := r.Ranks["openweight"] > 0 && r.shotsFired%choose(r.ThinkLeft > 0, 3, 4) == 0
	if whale {
		r.addShot(a, 435, 34, 1.15, 8, true)
	}
	r.fireIn = .62 / r.tempo(.17)
	r.sound(choose(whale, "cannon", "shot"))
}
func (r *Run) lightning() { r.withDamageBatch(r.castLightning) }
func (r *Run) castLightning() {
	rank := r.Ranks["chain"]
	if rank == 0 {
		return
	}
	origin := r.Player
	struck := map[int]bool{}
	for i := range int(rank) + 1 + choose(r.ThinkLeft > 0, 2, 0) {
		f := r.nearest(origin, choose(i == 0, 250., 108+rank*9), struck)
		if f == nil {
			break
		}
		struck[f.ID] = true
		r.effect("arc", origin, .18, choose(r.ThinkLeft > 0, "#ffe57f", "#87fff1"), "", f.Point)
		r.damage(f, (12+rank*3)*r.attack())
		if r.Phase != "play" {
			break
		}
		origin = f.Point
	}
	if len(struck) > 0 {
		r.sound("arc")
		if k := r.Ranks["route"]; k > 0 && r.Phase == "play" {
			r.effect("burst", origin, .35, "#f5c2fb", "", origin)
			for i := 0; i < len(r.Foes); i++ {
				f := r.Foes[i]
				if f.HP > 0 && distance(f.Point, origin) < 70 {
					r.damage(f, 12*k*r.attack())
					if r.Phase != "play" {
						break
					}
				}
			}
		}
	}
	r.chainIn = choose(len(struck) > 0, 1.62, .2) / r.tempo(.16)
}
func (r *Run) shootStep(dt float64) {
	for i := 0; i < len(r.Shots); i++ {
		s := r.Shots[i]
		s.X += s.VX * dt
		s.Y += s.VY * dt
		s.life -= dt
		pad := choose(s.Whale, 18., 4.)
		r.withDamageBatch(func() {
			for j := 0; j < len(r.Foes); j++ {
				f := r.Foes[j]
				if s.passes <= 0 {
					break
				}
				if f.HP <= 0 || s.hits[f.ID] || math.Abs(s.X-f.X) > f.data.radius+pad || distance(s.Point, f.Point) >= f.data.radius+pad {
					continue
				}
				s.hits[f.ID] = true
				s.passes--
				r.damage(f, s.damage)
				if r.Phase != "play" {
					return
				}
				if s.Whale && len(s.hits) <= 2 {
					if spark := r.nearest(f.Point, 130, s.hits); spark != nil {
						r.effect("arc", f.Point, .22, "#ffd868", "", spark.Point)
						r.damage(spark, 15*r.attack())
						if r.Phase != "play" {
							return
						}
					}
				}
			}
		})
		if r.Phase != "play" {
			return
		}
	}
	r.Shots = slices.DeleteFunc(r.Shots, func(s *Shot) bool { return s.life <= 0 || s.passes <= 0 })
	r.Foes = slices.DeleteFunc(r.Foes, func(f *Foe) bool { return f.HP <= 0 })
}
func grouped(n float64) string {
	s := integer(n)
	var result strings.Builder
	for i, c := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			result.WriteByte(',')
		}
		result.WriteRune(c)
	}
	return result.String()
}

func (r *Run) powerText() string {
	value := r.power()
	if value < 1e12 {
		return grouped(value)
	}
	if value < math.MaxFloat64 {
		return strconv.FormatFloat(value, 'e', 2, 64)
	}
	k := r.Ranks
	rares := k["echo"] + k["route"] + k["paged"] + k["offpeak"] + k["openweight"]*2
	log := math.Log10(96+float64(r.Kills)*.8+float64(r.Score)*.012+float64(r.Dodges)*18) + float64(r.Level-1)*math.Log10(1.39) + math.Log10(1+.15*rares)
	return strconv.FormatFloat(math.Pow(10, log-math.Floor(log)), 'f', 2, 64) + "e+" + integer(math.Floor(log))
}
