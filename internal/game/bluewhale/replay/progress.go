package replay

import (
	"math"
	"slices"
)

func (r *Run) dropCrystal(p Point, value float64, pulling bool) {
	if len(r.Drops) >= 112 {
		old := r.Drops[0]
		r.Drops = slices.Delete(r.Drops, 0, 1)
		neighbor := r.Drops[0]
		for _, d := range r.Drops {
			if distance(old.Point, d.Point) < distance(old.Point, neighbor.Point) {
				neighbor = d
			}
		}
		neighbor.Value += old.Value
	}
	r.Drops = append(r.Drops, &Pickup{Point: p, ID: r.nextID(), Value: value, pulling: pulling})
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
	r.Cargo = append(r.Cargo, &Pickup{Point: onDeck(p.X+17, p.Y+8, 15), ID: r.nextID(), Kind: k})
	r.cargoIn = 9 + int(r.random()*7)
}
func (r *Run) collectCargo(k string) {
	effect := ""
	switch k {
	case "lunch":
		heal := r.repair(26, 0)
		if heal > 0 {
			effect = "爱你老己，热乎鱼排炫一口 +" + integer(heal)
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
	anchor, spanX, spanY, clearance := r.Player, 290., 240., 165.
	if r.VoyageState != nil {
		if r.Escort != nil {
			anchor = r.Escort.Boat.Point
			spanX = 210
		}
		spanY = spanX * .84
		clearance = 135
	}
	dx, dy := math.Cos(a)*spanX, math.Sin(a)*spanY
	q := onDeck(anchor.X+dx, anchor.Y+dy, 150)
	if distance(q, r.Player) < clearance {
		q = onDeck(anchor.X-dx, anchor.Y-dy, 150)
	}
	r.Contract = &Contract{Point: q, Kind: k, Radius: 68, Goal: choose(k == "shiprepair", 2.6, 2.8), TTL: choose(k == "shiprepair", 21., 19.)}
}
func (r *Run) tickContract() {
	c := r.Contract
	if c == nil {
		r.contractIn -= dt
		if r.contractIn <= 0 {
			r.spawnContract()
		}
		return
	}
	avail := min(dt, c.TTL)
	c.TTL = max(0, c.TTL-dt)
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
						r.dropCrystal(onDeck(v.X, v.Y, 18), 8, true)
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
		if id == "hull" && r.VoyageState != nil {
			t.cap = 4
		}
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
	if r.VoyageState != nil && r.SegmentTicks >= MaxTicks || r.Phase != "pick" || i < 0 || i >= len(r.Choices) {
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
			if r.VoyageState != nil {
				r.repair(40, 30)
				break
			}
			r.MaxHp += 22
			r.HP = min(r.MaxHp, r.HP+32)
		}
	}
	r.earn(80)
	r.Phase = "play"
	r.Choices = nil
	r.Pulse = .18
	if r.visual {
		rare := techs[id].rare
		r.effect("callout", r.Player, choose(rare, 1.08, .95), choose(rare, "#ffd970", "#ffe39c"), choose(rare, "★ 船新神装 · 战力 ↑ ", "战力 ↑ ")+r.powerText(), r.Player)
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
func (r *Run) collect(item *Pickup) bool {
	d := distance(item.Point, r.Player)
	cargo := item.Kind != ""
	if d < choose(cargo, 32., r.magnet()) {
		item.pulling = true
	}
	if !item.pulling {
		return false
	}
	if d < choose(cargo, 15., 13.) {
		if cargo {
			r.collectCargo(item.Kind)
		} else {
			r.XP += item.Value
			r.gainThink(min(5.5, item.Value*.42))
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
	legacy := r.VoyageState == nil
	if legacy && r.Mode != "endless" && r.ticks == MaxTicks || !legacy && r.SegmentTicks == MaxTicks {
		defer func() {
			if r.Phase == "play" || legacy && r.Phase == "pick" || r.Phase == "intermission" {
				r.Phase = "returned"
				r.Choices = nil
			}
		}()
	}
	r.crossed = r.DashLeft > 0
	r.Time += dt
	r.BannerTime -= dt
	r.barkLeft = max(0, r.barkLeft-dt)
	r.Hurt = max(0, r.Hurt-dt)
	r.ImpactLeft = max(0, r.ImpactLeft-dt)
	r.ChargeGlow = max(0, r.ChargeGlow-dt)
	r.Overdrive = max(0, r.Overdrive-dt)
	r.ThinkLeft = max(0, r.ThinkLeft-dt)
	r.LootTime = max(0, r.LootTime-dt)
	if r.DashCharges < r.maxCharges() {
		r.DashRecharge = max(0, r.DashRecharge-dt)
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
	if r.DashLeft > 0 {
		r.dashStep()
		if r.Phase != "play" {
			return true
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
			stride := (141 + r.Ranks["motor"]*12.7) * dt * r.inkPace() / max(1, n)
			r.Player = onDeck(r.Player.X+p.X*stride, r.Player.Y+p.Y*stride, 19)
		}
	}
	if r.VoyageState != nil {
		r.crossMarkers(beforeMove)
		r.tickInk()
		if r.Phase != "play" {
			return true
		}
		r.tickDanger()
		if r.Phase != "play" {
			return true
		}
		for len(r.Voices) > 0 && r.Voices[0].Until <= r.Time {
			r.Voices = r.Voices[1:]
		}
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
	if r.VoyageState != nil {
		r.majorWave()
		if r.Phase != "play" {
			return true
		}
	} else if r.Mode == "endless" && r.nextOrder >= len(r.orders) {
		r.extendEndlessOrders()
	}
	if r.nextOrder < len(r.orders) {
		o := r.orders[r.nextOrder]
		if r.Time >= o.at {
			r.nextOrder++
			r.spawn(o.kind, r.random(), o.watch)
			r.message(bestiary[o.kind].arrival)
			r.sound(choose(bestiary[o.kind].boss, "boss", "alarm"))
		}
	}
	r.spawnIn -= dt
	if r.spawnIn <= 0 {
		r.wave()
	}
	r.tickContract()
	if r.Phase != "play" {
		return true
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
		return true
	}
	r.tickFoes()
	if r.Phase != "play" {
		return true
	}
	r.tickHazards()
	if r.Phase != "play" {
		return true
	}
	r.shootStep()
	if r.Phase != "play" {
		return true
	}
	r.Cargo = slices.DeleteFunc(r.Cargo, r.collect)
	r.Drops = slices.DeleteFunc(r.Drops, r.collect)
	r.deal()
	return true
}
