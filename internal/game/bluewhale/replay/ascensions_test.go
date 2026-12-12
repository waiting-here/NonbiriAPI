package replay

import (
	"math"
	"slices"
	"testing"
)

func TestSuppliesExpireBeforePickupButChipsKeepTheirValue(t *testing.T) {
	for _, kind := range cargoKinds {
		for _, challenge := range []int{12, 13} {
			r := quietDeck(challenge)
			r.cargoBag = []string{kind}
			r.dropCargo(r.Player)
			r.Cargo[0].Point, r.Cargo[0].pulling = r.Player, true
			r.dropCrystal(r.Player, 12, false, 4, true)
			r.Time = 18 - tickDuration
			r = resumeDeck(t, r)
			r.Step(Point{})
			if len(r.Cargo) > 0 || slices.Contains(r.Sounds, kind) != (challenge == 12) {
				t.Fatal("expired cargo reached the magnet", kind, challenge, r.Sounds)
			}
			if r.Level != 2 || r.XP != 0 || r.ThinkMeter != 1.26 {
				t.Fatal("the chip pile is worth 12 XP but contains three chips", r.Level, r.XP, r.ThinkMeter)
			}
		}
	}
	r := quietDeck(13)
	r.dropCargo(r.Player)
	r.Cargo[0].X = r.Player.X + 16
	r.Cargo[0].Y = r.Player.Y
	r.Time = 18 - 2*tickDuration
	r.Step(Point{})
	if len(r.Cargo) != 0 || r.LootNotice == "" {
		t.Fatal("the last live pickup missed the pilot")
	}
}

func TestMoveTiersAndLevelPrices(t *testing.T) {
	for _, tc := range []struct {
		rank  int
		tiers [4]int
	}{
		{14, [4]int{2, 3, 4, 5}},
		{19, [4]int{3, 4, 5, 6}},
	} {
		r := quietDeck(tc.rank)
		for watch, tier := range tc.tiers {
			r.BossesDown = watch
			if r.routeTier(0) != tier || r.routeTier(100) != tier {
				t.Fatal("standard watch", tc.rank, watch)
			}
		}
		r.Mode = "express"
		if r.routeTier(100) != tc.tiers[0] {
			t.Fatal("express advanced past its only watch")
		}
		r.Mode = "endless"
		if r.routeTier(52) != 6 {
			t.Fatal("endless capped below tier six")
		}
	}
	r := quietDeck(20)
	for _, tc := range []struct {
		level      int
		fast, long float64
	}{
		{1, 12, 12}, {13, 78, 78}, {20, 262, 262}, {33, 490, 735}, {54, 924, 1848}, {86, 1708, 5124},
	} {
		r.Level = tc.level
		for _, mode := range []string{"express", "voyage", "endless"} {
			r.Mode = mode
			if got := r.needed(); got != choose(mode == "express", tc.fast, tc.long) {
				t.Fatal(mode, tc.level, got)
			}
		}
	}
	r = quietDeck(14)
	foe := r.newFoe("token")
	r.BossesDown = 3
	r.damage(foe, foe.HP)
	if d := r.Drops[0]; d.Tier != 2 || d.Value != 2*math.Max(1, math.Round(foe.data.xp*r.route.xp)) {
		t.Fatal("chip denomination changed after spawn", d)
	}
}

func TestCrewCapAndCourierSlot(t *testing.T) {
	for _, tc := range []struct {
		challenge int
		mode      string
		limit     int
		interval  float64
	}{
		{15, "voyage", 112, 1.31 * 3.5}, {16, "voyage", 120, 1}, {17, "express", 120, 1.10},
	} {
		r := NewVoyage(tc.mode, 42, 1280, 720, tc.challenge, false)
		boss := r.newFoe("boss")
		boss.Difficulty = 76
		r.wave()
		if math.Abs(r.spawnIn-1.05*tc.interval) > 1e-9 {
			t.Fatal("deep boss slowed the wrong watch", tc, r.spawnIn)
		}
		for range 130 {
			r.spawn("token", .5)
		}
		r.Time = 25
		r.scheduleMail()
		r.Time = 50
		r.scheduleMail()
		if r.crewCount() != tc.limit || len(r.Foes) != tc.limit+choose(tc.challenge == 17, 1, 0) {
			t.Fatal("crew count", tc, len(r.Foes))
		}
		r.Foes[0].HP = 0
		r.spawn("token", .5)
		if r.crewCount() != tc.limit {
			t.Fatal("dead foe still took a slot")
		}
	}
}

func TestMailCollectUploadAndRecovery(t *testing.T) {
	for i, capacity := range []float64{10, 15, 20, 25, 30, 35} {
		if mailCapacity(i+1) != capacity {
			t.Fatal("capacity", i+1)
		}
	}
	r := quietDeck(17)
	r.Time = 25
	r.scheduleMail()
	f := r.mailFish()
	if f == nil || f.Tuning.Tier != 2 || f.HP != 36 || f.Shield != 9 || f.MaxHp != 45 {
		t.Fatal("courier vitals", f)
	}
	f.Point, f.arrived = Point{1000, 900}, true
	r.dropCrystal(f.Point, 8, false, 1, false)
	r.dropCrystal(f.Point, 12, true, 2, true)
	r.dropCrystal(Point{1001, 900}, 16, false, 2, true)
	r.dropCrystal(Point{1003, 900}, 40, false, 4, true)
	r.BossesDown = 3
	r.settleMail(f.Point)
	if f.Mail.count() != 15 || f.Mail.UploadUntil != 29 || len(r.Drops) != 3 || r.Drops[2].Value != 12 {
		t.Fatal("mail claimed a reserved stack or used XP as capacity", f.Mail, r.Drops)
	}
	r = resumeDeck(t, r)
	f = r.mailFish()
	f.Shield = 6
	f.heal(8)
	if f.Shield != 9 || f.HP != 36 {
		t.Fatal("red zone overfilled the mail shield")
	}
	r.damage(f, 9)
	if !f.Mail.Provoked || f.Mail.UploadUntil != 0 || f.Frenzy > 0 || len(r.ShieldWaves) > 0 {
		t.Fatal("shield break did not interrupt upload")
	}
	f.heal(12)
	if f.HP != 45 || f.Shield != 0 {
		t.Fatal("broken mail shield was restored")
	}
	r.damage(f, 45)
	if r.mailFish() != nil || len(r.Drops) != 6 {
		t.Fatal("lost cargo on courier defeat")
	}
	for i, p := range []mailPile{{2, 16}, {4, 28}} {
		if d := r.Drops[3+i]; d.Tier != p.Tier || d.Value != p.Value || !d.fromCrew || d.pulling {
			t.Fatal("returned stack", d)
		}
	}
}

func TestMailPursuitAndEscape(t *testing.T) {
	r := quietDeck(20)
	r.spawnActor("packet", .5, true)
	f := r.mailFish()
	f.Point, f.arrived = Point{1000, 980}, true
	r.dropCrystal(Point{1100, 980}, 15, false, 3, true)
	speed := f.data.speed * f.Tuning.speed
	r.tickFoes(.1, -1)
	if math.Abs(f.X-1000-speed*.14) > 1e-9 {
		t.Fatal("collection speed", f.X)
	}
	r.dodgeSegment(Point{900, 980}, false)
	if !f.Mail.Provoked {
		t.Fatal("crossing the fish did not interrupt collection")
	}
	f.X = 1150
	r.dropCrystal(Point{1110, 980}, 8, false, 4, true)
	r.dropCrystal(Point{1110, 996}, 16, false, 4, true)
	r.settleMail(Point{1050, 980})
	if !slices.Equal(f.Mail.Piles, []mailPile{{3, 15}, {4, 8}}) || len(r.Drops) != 1 {
		t.Fatal("pursuit detour", f.Mail.Piles)
	}
	r.tickFoes(.1, -1)
	if math.Abs(f.X-1150-speed*.16) > 1e-9 {
		t.Fatal("pursuit speed", f.X)
	}
	r = quietDeck(17)
	r.spawnActor("packet", .5, true)
	f = r.mailFish()
	f.arrived = true
	r.settleMail(f.Point)
	r.Time = 4
	r.settleMail(f.Point)
	if r.mailFish() != nil || r.Kills != 0 || r.Score != 0 || len(r.Drops) != 0 {
		t.Fatal("upload paid a kill reward")
	}
}

func TestChipLimitPreservesFaceValueAndClaims(t *testing.T) {
	r := quietDeck(17)
	r.dropCrystal(Point{1, 2}, 1, false, 1, false)
	r.dropCrystal(Point{2, 2}, 2, true, 2, true)
	r.dropCrystal(Point{3, 2}, 2, false, 2, true)
	for i := range 110 {
		r.dropCrystal(Point{float64(9 + i), 3}, 6, false, 6, true)
	}
	xp := 0.
	for _, d := range r.Drops {
		xp += d.Value
	}
	if len(r.Drops) != 112 || xp != 665 || r.Drops[0].fromCrew || !r.Drops[1].pulling || r.Drops[2].pulling || r.Drops[3].Value != 12 {
		t.Fatal("merging mixed a reserved or differently priced stack", len(r.Drops), xp)
	}
}

func TestIncrementalHullWearSurvivesSave(t *testing.T) {
	for _, rank := range []int{9, 10, 20} {
		r := quietDeck(rank)
		for i := range 10 {
			r.loseHealth(.1)
			if i == 2 {
				r = resumeDeck(t, r)
			}
		}
		if r.HP != 79 || r.MaxHp != map[int]float64{9: 80, 10: 79.9, 20: 79.8}[rank] || r.WearRemainder != 0 {
			t.Fatal("fractional hits changed hull wear", rank, r.HP, r.MaxHp, r.WearRemainder)
		}
	}
}
