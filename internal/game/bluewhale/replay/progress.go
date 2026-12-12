package replay

import (
	"math"
	"slices"
)

const cargoLifetime = 18

func (d *Pickup) chipGroup() int {
	return d.Tier + choose(d.fromCrew, maxTier, 0) + choose(d.pulling, 2*maxTier, 0)
}
func (r *Run) dropCrystal(p Point, value float64, pulling bool, tier int, fromCrew bool) {
	if len(r.Drops) >= 112 {
		// There are only 24 groups. Merge the oldest eligible pile with
		// its nearest equivalent, preserving value, ownership and pull.
		var counts [4*maxTier + 1]int
		for _, d := range r.Drops {
			counts[d.chipGroup()]++
		}
		index := slices.IndexFunc(r.Drops, func(d *Pickup) bool { return counts[d.chipGroup()] > 1 })
		old := r.Drops[index]
		r.Drops = slices.Delete(r.Drops, index, index+1)
		var neighbor *Pickup
		best := math.Inf(1)
		for _, d := range r.Drops {
			if old.chipGroup() != d.chipGroup() {
				continue
			}
			if gap := distance(old.Point, d.Point); gap < best {
				best, neighbor = gap, d
			}
		}
		neighbor.Value += old.Value
	}
	r.Drops = append(r.Drops, &Pickup{Point: p, ID: r.nextID(), Value: value, Tier: tier, pulling: pulling, fromCrew: fromCrew && r.Challenge >= 17})
}
func (r *Run) dropCargo(p Point) {
	if len(r.cargoBag) == 0 {
		r.cargoBag = slices.Clone(cargoKinds)
	}
	i := int(r.random() * float64(len(r.cargoBag)))
	k := r.cargoBag[i]
	r.cargoBag = slices.Delete(r.cargoBag, i, i+1)
	if len(r.Cargo) >= 16 {
		far := 0
		for i, d := range r.Cargo {
			if distance(d.Point, r.Player) >= distance(r.Cargo[far].Point, r.Player) {
				far = i
			}
		}
		r.Cargo = slices.Delete(r.Cargo, far, far+1)
	}
	r.Cargo = append(r.Cargo, &Pickup{Point: onDeck(p.X+17, p.Y+8, 15), ID: r.nextID(), Kind: k, expiresAt: choose(r.Challenge >= 13, r.Time+cargoLifetime, 0.)})
	r.cargoIn = 9 + int(r.random()*7)
}
func (r *Run) collectCargo(k string) {
	effect := ""
	switch k {
	case "lunch":
		heal := r.repair(26, 0)
		if heal > 0 {
			effect = "爱你老己，热乎鱼排炫一口 +" + healthText(heal)
		} else {
			r.earn(150)
			effect = "吃饱啦，便当挂闲鱼折现 +150 分"
		}
	case "horseshoe":
		for _, d := range r.Drops {
			d.pulling = true
			d.netWait = 0
		}
		effect = "晶片收齐，今晚独占机房！"
	case "ticket":
		r.earn(650)
		effect = "刮出头奖 +650 分"
	case "fuel":
		r.Overdrive = 7
		effect = "风扇狂转，射速飙升 +45%"
	}
	info := cargoInfo[k]
	r.LootNotice = info.name + " · " + effect
	r.LootTime = 2.6
	r.effect("burst", r.Player, .36, info.color, "", r.Player)
	r.sound(k)
	r.milestones()
}
func (r *Run) spawnContract() {
	list := contractKinds
	if r.Mode == "escort" {
		list = []string{"shiprepair", "valley", "shiprepair", "blindbox"}
	}
	k := list[r.contractTurn%len(list)]
	r.contractTurn++
	a := r.random() * tau
	anchor, spanX := r.Player, 290.
	if r.Escort != nil {
		anchor = r.Escort.Boat.Point
		spanX = 210
	}
	spanY := spanX * .84
	dx, dy := math.Cos(a)*spanX, math.Sin(a)*spanY
	q := onDeck(anchor.X+dx, anchor.Y+dy, 150)
	if distance(q, r.Player) < 135 {
		q = onDeck(anchor.X-dx, anchor.Y-dy, 150)
	}
	r.Contract = &Contract{Point: q, Kind: k, Radius: 68, Goal: choose(k == "shiprepair", 2.6, 2.8), TTL: choose(k == "shiprepair", 21., 19.)}
}
func (r *Run) tickContract(dt float64) {
	c := r.Contract
	if c == nil {
		r.contractIn -= dt
		if r.contractIn <= timeEpsilon {
			r.spawnContract()
		}
		return
	}
	avail := min(dt, c.TTL)
	c.TTL = tickDown(c.TTL, dt)
	if distance(r.Player, c.Point) <= c.Radius+8 {
		c.Hold += avail
		if c.Hold+1e-8 >= c.Goal {
			r.Contract = nil
			r.contractIn = choose(r.Mode == "express", 46., 62.)
			if r.Mode == "escort" {
				r.contractIn = 26
			}
			switch c.Kind {
			case "valley":
				if r.DashCharges < r.maxCharges() {
					r.DashCharges++
					r.ChargeGlow = .35
				}
				r.earn(550)
				r.ThinkLeft = 0
				r.gainThink(100)
			case "blindbox":
				if r.Mode != "bossrush" {
					r.dropCargo(c.Point)
					for i := range 5 {
						v := ray(c.Point, float64(i)*tau/5, 28)
						r.dropCrystal(onDeck(v.X, v.Y, 18), 8, true, 1, false)
					}
				}
				r.earn(750)
				r.gainThink(28)
			case "bounty", "shiprepair":
				if c.Kind == "shiprepair" {
					r.healBoat(50, "抢修工单")
					r.repair(14, 0)
				} else {
					r.repair(20, 0)
				}
				r.earn(600)
				damage := 38 * r.attack()
				r.gainThink(24)
				for _, d := range r.Drops {
					if distance(d.Point, c.Point) < 520 {
						d.pulling = true
						d.netWait = 0
					}
				}
				r.effect("shock", c.Point, .38, choose(c.Kind == "shiprepair", "#7ef7b8", "#ffae84"), "115", c.Point)
				r.withDamageBatch(func() {
					for i := 0; i < len(r.Foes); i++ {
						f := r.Foes[i]
						if f.HP <= 0 || distance(f.Point, c.Point) >= 115+f.data.radius {
							continue
						}
						r.damage(f, damage)
						if r.Phase != "play" {
							return
						}
						if f.HP > 0 && !f.data.boss && !f.data.elite {
							a := direction(c.Point, f.Point)
							if f.Point == c.Point {
								a = f.Seed
							}
							q := ray(f.Point, a, 72)
							f.Point = onDeck(q.X, q.Y, 6)
							r.clearHazards(f.ID)
							f.lunge = nil
							f.committed = 0
							f.Next = max(.85, f.Next)
						}
					}
				})
				if r.Phase != "play" {
					return
				}
			}
			r.LootNotice = contractsDone[c.Kind]
			if c.Kind == "shiprepair" {
				r.LootNotice = "船壳抢修完毕！救援艇耐久 +20%，随船焊工顺手给你热了口汤！"
			}
			r.LootTime = 3.1
			r.sound("contract")
			r.milestones()
			return
		}
	} else {
		c.Hold = max(0, c.Hold-avail*.25)
	}
	if c.TTL == 0 {
		r.Contract = nil
		r.contractIn = choose(r.Mode == "escort", 24., choose(r.Mode == "express", 42., 56.))
	}
}
func (r *Run) deal() {
	if r.Mode == "bossrush" || r.Phase != "play" || r.XP < r.needed() {
		return
	}
	r.XP -= r.needed()
	r.rollHand()
}
func (r *Run) rollHand() {
	r.Level++
	var pool, options []string
	for _, id := range cards {
		t := techs[id]
		if r.Ranks[id] >= float64(t.cap) || r.Level < t.level {
			continue
		}
		if slices.ContainsFunc(t.parents, func(s string) bool { return r.Ranks[s] == 0 }) {
			continue
		}
		pool = append(pool, id)
	}
	if r.Level == 2 {
		options = slices.Clone(firstChoices)
	} else if r.Level == 3 || r.Level%4 == 0 {
		var dash []string
		for _, id := range dashCards {
			if slices.Contains(pool, id) {
				dash = append(dash, id)
			}
		}
		if len(dash) > 0 {
			if r.Level == 3 {
				options = append(options, "reflux")
			} else {
				options = append(options, dash[int(r.random()*float64(len(dash)))])
			}
		}
	}
	for len(options) < 3 {
		var remaining []string
		for _, id := range pool {
			if !slices.Contains(options, id) {
				remaining = append(remaining, id)
			}
		}
		if len(remaining) == 0 {
			break
		}
		options = append(options, remaining[int(r.random()*float64(len(remaining)))])
	}
	for _, fix := range []string{"repair", "boost", "haul"} {
		if len(options) < 3 {
			options = append(options, fix)
		}
	}
	r.Choices = options
	r.Phase = "pick"
	r.sound("level")
}
func (r *Run) Pick(i int) bool {
	if r.SegmentTicks >= MaxTicks || r.Phase != "pick" || i < 0 || i >= len(r.Choices) {
		return false
	}
	id := r.Choices[i]
	switch id {
	case "repair":
		r.repair(45, 0)
	case "haul":
		r.earn(600)
	case "boost":
		r.extraPower += .08
	default:
		old := r.cooldown()
		r.Ranks[id]++
		switch id {
		case "reflux":
			r.DashRecharge *= r.cooldown() / old
		case "twin":
			r.DashCharges++
		case "hull":
			r.repair(40, 30)
		}
	}
	r.earn(80)
	r.Phase = "play"
	r.Choices = nil
	r.Pulse = .18
	if r.visual {
		rare := techs[id].rare
		r.effect("bark", r.Player, choose(rare, 1.08, .95), choose(rare, "#ffd970", "#ffe39c"), choose(rare, "★ 船新神装 · 战力 ↑ ", "战力 ↑ ")+r.powerText(), r.Player)
	}
	r.milestones()
	if r.Mode == "bossrush" {
		if r.PendingUpgrades > 0 {
			r.PendingUpgrades--
			r.rollHand()
		} else {
			r.beginRound()
		}
		return true
	}
	r.deal()
	return true
}
func (r *Run) collect(item *Pickup, from Point, dt float64) bool {
	d := distance(item.Point, r.Player)
	gap := d
	if r.crossed {
		gap = segment(item.Point, from, r.Player)
	}
	cargo := item.Kind != ""
	if gap < choose(cargo, 32., r.magnet()) {
		item.pulling = true
	}
	if !item.pulling {
		return false
	}
	if gap < choose(cargo, 15., 13.) {
		if cargo {
			r.collectCargo(item.Kind)
		} else {
			r.XP += item.Value
			r.gainThink(min(5.5, item.Value/float64(item.Tier)*.42))
			r.sound("pickup")
		}
		return true
	}
	item.netWait = max(0, item.netWait-dt)
	if item.netWait > 0 {
		return false
	}
	if cargo {
		pull := min(1, 410*dt/d)
		item.X += (r.Player.X - item.X) * pull
		item.Y += (r.Player.Y - item.Y) * pull
		if distance(item.Point, r.Player) < 15 {
			r.collectCargo(item.Kind)
			return true
		}
	} else {
		pull := min(d, (215+min(180, d*.9))*dt)
		item.X += (r.Player.X - item.X) * pull / d
		item.Y += (r.Player.Y - item.Y) * pull / d
	}
	return false
}
func (r *Run) Step(p Point) bool {
	if r.Phase != "play" {
		return false
	}
	r.ticks++
	r.SegmentTicks++
	// Complete the final active tick before the harbor closes. A boss defeated
	// on that tick still counts, and pauses or card choices consume no time.
	if r.SegmentTicks == MaxTicks {
		defer func() {
			if r.Phase == "play" || r.Phase == "intermission" {
				r.Phase = "returned"
				r.Choices = nil
			}
		}()
	}
	// Replay commands advance by fixed ticks. Landings and tides can split
	// that tick, ending immunity at the same instant for all damage sources.
	for left := tickDuration; left > timeEpsilon && r.Phase == "play"; {
		until := r.untilTideEvent()
		if pull := r.CablePull; pull != nil {
			until = min(until, pull.Start+pull.Duration-r.Time)
		}
		if r.DashLeft > 0 {
			until = min(until, r.DashLeft)
		}
		elapsed := left
		if until > timeEpsilon && until < left-timeEpsilon {
			elapsed = until
		}
		r.stepSlice(elapsed, p)
		left -= elapsed
	}
	return true
}

func (r *Run) stepSlice(dt float64, p Point) {
	steamDt := min(r.venting(), dt)
	r.crossed = r.CablePull != nil || r.DashLeft > 0
	r.Time += dt
	if r.Challenge >= 13 {
		r.Cargo = slices.DeleteFunc(r.Cargo, func(c *Pickup) bool { return c.expiresAt > 0 && r.Time+timeEpsilon >= c.expiresAt })
	}
	r.BannerTime -= dt
	for len(r.Voices) > 0 && r.Voices[0].Until <= r.Time {
		r.Voices = r.Voices[1:]
	}
	r.barkLeft = max(0, r.barkLeft-dt)
	r.Hurt = tickDown(r.Hurt, dt)
	r.ImpactLeft = max(0, r.ImpactLeft-dt)
	r.ChargeGlow = max(0, r.ChargeGlow-dt)
	r.Overdrive = tickDown(r.Overdrive, dt)
	r.ThinkLeft = tickDown(r.ThinkLeft, dt)
	r.LootTime = max(0, r.LootTime-dt)
	if r.DashCharges < r.maxCharges() {
		r.DashRecharge = tickDown(r.DashRecharge, dt)
		if r.DashRecharge <= 0 {
			if r.DashCharges == 0 {
				r.sound("ready")
			}
			r.DashCharges++
			r.ChargeGlow = .32
			if r.DashCharges < r.maxCharges() {
				r.DashRecharge = r.cooldown()
			}
		}
	}
	r.Pulse = max(0, r.Pulse-dt)
	for i := range r.Effects {
		r.Effects[i].Life -= dt
	}
	r.Effects = slices.DeleteFunc(r.Effects, func(e Effect) bool { return e.Life <= 0 })
	beforeMove := r.Player
	if r.CablePull != nil {
		r.reelCable(r.CablePull)
		if r.Phase != "play" {
			return
		}
	} else if r.DashLeft > 0 {
		r.dashStep(dt)
		if r.Phase != "play" {
			return
		}
	} else {
		n := length(p)
		r.Moving = n > .05
		r.strideFraction = min(1, n)
		if r.Moving {
			r.Heading = Point{p.X / n, p.Y / n}
			if math.Abs(p.X) > .08 {
				r.Facing = choose(p.X < 0, -1, 1)
			}
			stride := r.walkSpeed() * dt / max(1, n)
			r.Player = onDeck(r.Player.X+p.X*stride, r.Player.Y+p.Y*stride, 19)
		}
	}
	r.crossMarkers(beforeMove)
	r.tickInk(dt)
	if r.Phase != "play" {
		return
	}
	if steamDt > timeEpsilon {
		r.tickSteamPilot(steamDt, beforeMove)
		if r.Phase != "play" {
			return
		}
	}
	zone := r.DangerZone
	r.tickDanger(dt, beforeMove)
	if r.Phase != "play" {
		return
	}

	r.Angle += dt * (2.7 + .42*r.Ranks["radius"] + choose(r.Ranks["paged"] > 0, .45, 0.))
	r.sampleIn -= dt
	if r.sampleIn <= 0 {
		r.footsteps = append(r.footsteps, r.Player)
		if len(r.footsteps) > 5 {
			r.footsteps = slices.Delete(r.footsteps, 0, 1)
		}
		r.sampleIn += .45
	}
	r.majorWave()
	if r.Mode == "escort" {
		r.tickEscort(dt)
	}
	if r.Phase != "play" {
		return
	}
	r.spawnIn -= dt
	if r.spawnIn <= 0 {
		r.wave()
	}
	r.scheduleMail()
	r.tickContract(dt)
	if r.Phase != "play" {
		return
	}
	r.fireIn -= dt
	if r.fireIn <= 0 {
		r.launch()
	}
	r.chainIn -= dt
	if r.chainIn <= 0 {
		r.lightning()
	}
	if r.Phase != "play" {
		return
	}
	// Foes can be appended during damage, but removals wait until all
	// shots resolve. The original prefix is the set whose paths we swept.
	var starts []Point
	if steamDt > timeEpsilon || len(r.ShieldWaves) > 0 {
		starts = make([]Point, len(r.Foes))
		for i, f := range r.Foes {
			starts[i] = f.Point
		}
	}
	courier := r.mailFish()
	var mailStart Point
	if courier != nil {
		mailStart = courier.Point
	}
	r.tickFoes(dt, choose(steamDt > timeEpsilon, -1, zone))
	if r.Phase != "play" {
		return
	}
	if steamDt > timeEpsilon {
		r.withDamageBatch(func() {
			for i, from := range starts {
				f := r.Foes[i]
				if f.HP > 0 {
					r.tickEnemyTide(f, from, zone, dt, steamDt)
				}
			}
		})
		if r.Phase != "play" {
			return
		}
	}
	if len(r.ShieldWaves) > 0 {
		r.tickShieldWaves(dt, beforeMove, starts)
		if r.Phase != "play" {
			return
		}
	}
	r.tickHazards(dt)
	if r.Phase != "play" {
		return
	}
	r.shootStep(dt)
	if r.Phase != "play" {
		return
	}
	collect := func(item *Pickup) bool { return r.collect(item, beforeMove, dt) }
	r.Cargo = slices.DeleteFunc(r.Cargo, collect)
	r.Drops = slices.DeleteFunc(r.Drops, collect)
	if courier != nil {
		r.settleMail(mailStart)
	}
	r.deal()
}
