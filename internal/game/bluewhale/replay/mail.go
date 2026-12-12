package replay

import (
	"cmp"
	"math"
	"slices"
)

const (
	mailInterval     = 25
	mailPickupRadius = 15
	mailUploadTime   = 4
)

type mailPile struct {
	Tier  int     `json:"tier"`
	Value float64 `json:"value"` // Total XP, not chip count.
}
type mailbag struct {
	Piles       []mailPile `json:"piles"`
	MaxShield   float64    `json:"maxShield"`
	UploadUntil float64    `json:"uploadUntil,omitempty"`
	FacingLeft  bool       `json:"facingLeft,omitempty"`
	Provoked    bool       `json:"provoked,omitempty"`
}

func (bag *mailbag) count() float64 {
	count := 0.
	for _, pile := range bag.Piles {
		count += pile.Value / float64(pile.Tier)
	}
	return count
}
func (bag *mailbag) summary() string {
	xp := 0.
	for _, pile := range bag.Piles {
		xp += pile.Value
	}
	return integer(bag.count()) + " 枚晶片，共 " + integer(xp) + " 经验"
}
func mailCapacity(tier int) float64 {
	return 10 + 5*clip(float64(tier-1), 0, maxTier-1)
}
func (r *Run) mailFish() *Foe {
	if r.Challenge >= 17 {
		for _, f := range r.Foes {
			if f.HP > 0 && f.Mail != nil {
				return f
			}
		}
	}
	return nil
}
func (r *Run) scheduleMail() {
	if r.Challenge < 17 || r.Time+timeEpsilon < r.NextMailAt {
		return
	}
	r.NextMailAt += mailInterval * (1 + math.Floor(max(0, r.Time-r.NextMailAt)/mailInterval))
	if r.mailFish() == nil {
		r.spawnActor("packet", r.random(), true)
	}
}
func (r *Run) provokeMail(f *Foe, shield bool) {
	bag := f.Mail
	if bag == nil || bag.Provoked {
		return
	}
	interrupted := bag.UploadUntil > 0
	f.arrived = true
	bag.Provoked = true
	bag.UploadUntil = 0
	line := choose(shield, "我的六元首充盾！你赔！", "别碰我的包！")
	notice := "飞鱼转身追你了 · 击破才能夺回晶片"
	if interrupted {
		line = "谁拔我网线？出来对线！"
		notice = "上传中断 · 飞鱼转身追你了"
	}
	r.effect("mailSpeech", f.Point, 1, "#ffb399", line, f.Point)
	r.LootNotice = choose(shield, "飞鱼破盾 · ", "") + notice
	r.LootTime = 2
}

func (r *Run) returnMail(f *Foe) {
	bag := f.Mail
	f.Mail = nil
	if len(bag.Piles) == 0 {
		return
	}
	for i, pile := range bag.Piles {
		p := ray(f.Point, float64(i)*tau/float64(len(bag.Piles)), 10)
		r.dropCrystal(onDeck(p.X, p.Y, 6), pile.Value, false, pile.Tier, true)
	}
	r.effect("callout", f.Point, .9, "#ffe0a4", "夺回 "+integer(bag.count())+" 枚晶片", f.Point)
	r.LootNotice = "邮袋掉落 · " + bag.summary()
	r.LootTime = 2.2
}
func (r *Run) nearestMailChip(from Point) *Pickup {
	var best *Pickup
	closest := math.Inf(1)
	for _, chip := range r.Drops {
		if !chip.fromCrew || chip.pulling {
			continue
		}
		dx, dy := chip.X-from.X, chip.Y-from.Y
		if d := dx*dx + dy*dy; d < closest {
			best, closest = chip, d
		}
	}
	return best
}

// Resolve player pickups first. An angry courier only takes chips crossed on
// its own path, in order. A collecting one can search the entire deck.
func (r *Run) settleMail(from Point) {
	f := r.mailFish()
	if f == nil || !f.arrived {
		return
	}
	bag := f.Mail
	if bag.UploadUntil > 0 {
		if r.Time+timeEpsilon < bag.UploadUntil {
			return
		}
		r.effect("mailSpeech", f.Point, 1, "#ffca8b", "亲，五星好评我替您点啦！", f.Point)
		r.LootNotice = "飞鱼空着邮袋溜了"
		if len(bag.Piles) > 0 {
			r.LootNotice = "飞鱼溜了 · 带走 " + bag.summary()
		}
		r.LootTime = 2.2
		idx := slices.Index(r.Foes, f)
		r.Foes = slices.Delete(r.Foes, idx, idx+1)
		return
	}
	if len(f.WavePushes) > 0 && f.WavePushes[0].Blocked {
		return
	}
	room := mailCapacity(f.Tuning.Tier) - bag.count()
	take := func(chip *Pickup) {
		tier := float64(chip.Tier)
		units := min(room, chip.Value/tier)
		value := units * tier
		room -= units
		chip.Value -= value
		if chip.Value == 0 {
			idx := slices.Index(r.Drops, chip)
			r.Drops = slices.Delete(r.Drops, idx, idx+1)
		}
		bag.Piles = append(bag.Piles, mailPile{Tier: chip.Tier, Value: value})
		r.effect("arc", chip.Point, .16, "#ffca75", "", f.Point)
	}
	if bag.Provoked {
		if room <= 0 {
			return
		}
		var path []*Pickup
		for _, chip := range r.Drops {
			if chip.fromCrew && !chip.pulling && segment(chip.Point, from, f.Point) <= mailPickupRadius {
				path = append(path, chip)
			}
		}
		slices.SortStableFunc(path, func(a, b *Pickup) int { return cmp.Compare(distance(from, a.Point), distance(from, b.Point)) })
		for _, chip := range path {
			take(chip)
			if room <= 0 {
				break
			}
		}
		return
	}
	for room > 0 {
		chip := r.nearestMailChip(f.Point)
		if chip == nil {
			break
		}
		if distance(f.Point, chip.Point) > mailPickupRadius {
			return
		}
		take(chip)
	}
	bag.UploadUntil = r.Time + mailUploadTime
	r.effect("mailSpeech", f.Point, .9, "#ffe5a6", "文件传输助手，接货！", f.Point)
}
