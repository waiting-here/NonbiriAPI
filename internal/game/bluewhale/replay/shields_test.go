package replay

import (
	"math"
	"testing"
)

func TestShieldBreakAndTimedFlash(t *testing.T) {
	r := quietDeck(15)
	for _, k := range []string{"elite", "cache", "retry"} {
		f := r.newFoe(k)
		f.HP, f.Shield, f.MaxHp, f.HalfReached = 80, 20, 100, true
	}
	a, b, c := r.majors[0], r.majors[1], r.majors[2]
	r.damage(a, 20-1e-10)
	if a.Frenzy != 12 || b.FlashShieldUntil != 5 || c.FlashShieldUntil != 5 || r.ThinkMeter != 0 || len(r.ShieldWaves) != 1 || r.ShieldWaves[0].Upgraded {
		t.Fatal("first break should flash other shields and emit one ordinary wave")
	}
	r.Time = 1
	r.damage(b, 15)
	if b.HP != 75 || b.Shield != 0 || b.FlashShieldUntil != 0 || c.FlashShieldUntil != 6 || r.ThinkMeter != .45 || len(r.ShieldWaves) != 2 || !r.ShieldWaves[1].Upgraded {
		t.Fatal("flashing multiplied hull damage or did not renew the other flash", b.HP, c.FlashShieldUntil)
	}
	r.Time = 6
	r.damage(c, 15)
	if c.Shield != 5 || c.HP != 80 {
		t.Fatal("double damage outlasted the flash")
	}
}

func TestPiercingShotSettlesAllKillsBeforeInheritance(t *testing.T) {
	r := quietDeck(18)
	for i, k := range []string{"elite", "cache", "retry"} {
		f := r.newFoe(k)
		f.Point = r.Player
		f.HP, f.MaxHp, f.HalfReached = []float64{10, 30, 70}[i], 100, true
	}
	r.Shots = []*Shot{{Point: r.Player, life: 1, damage: 40, passes: 2, hits: map[int]bool{}}}
	r.shootStep(tickDuration)
	if len(r.majors) != 1 || r.majors[0].HP != 70 || r.majors[0].Shield != 30 || r.Kills != 2 {
		t.Fatal("the second target inherited a shield during the same shot")
	}
	f := r.majors[0]
	r.damage(f, 30)
	if f.Frenzy != 12 || f.Shield != 0 || len(r.ShieldWaves) != 1 {
		t.Fatal("inherited shield did not trigger a fresh break")
	}
}

func TestWaveSweepAndDisplacedCharges(t *testing.T) {
	r := quietDeck(17)
	origin := Point{1000, 900}
	w := &shieldWave{shieldFront: shieldFront{Point: origin}}
	r.ShieldWaves = []*shieldWave{w}
	f := r.newFoe("rate")
	f.Point = Point{1249, 900}
	f.lunge = &lunge{Point: Point{1600, 900}, remaining: .17}
	f.committed = .7
	r.Hazards = []*Hazard{
		{Owner: f.ID, Shape: "lane", Delay: .5},
		{Owner: f.ID, Shape: "stripe", Delay: 1, Warning: 1},
		{Owner: f.ID, Shape: "lane", Fired: true},
	}
	r.spawnActor("packet", .5, true)
	fish := r.mailFish()
	fish.Point = f.Point
	r.Time = waveWarning
	r.tickShieldWaves(tickDuration, r.Player, nil)
	if len(w.HitFoes) > 0 {
		t.Fatal("warning hit before launch")
	}
	r.Time += 1
	r.Player = Point{1300, 900}
	r.crossed = true
	r.tickShieldWaves(tickDuration, Point{1180, 900}, nil)
	if !w.HitPlayer || r.Dodges != 1 || r.HP != 80 || len(w.HitFoes) != 2 || f.waveState() != 1 || fish.waveState() != 0 {
		t.Fatal("wave missed dash or pushed a shielded actor", w, r.Dodges)
	}
	if f.lunge != nil || f.committed != .7 || len(r.Hazards) != 2 || r.Hazards[0].Shape != "stripe" || !r.Hazards[1].Fired {
		t.Fatal("displacement must cancel only unfired charge lanes")
	}
	r = resumeDeck(t, r)
	fish = r.mailFish()
	fish.Shield = 0
	r.crossed = false
	r.Player = fish.Point
	r.Time += tickDuration
	r.tickShieldWaves(tickDuration, r.Player, nil)
	if r.HP != 80 || fish.waveState() != 0 || len(r.Foes[0].WavePushes) != 1 {
		t.Fatal("a restored wave hit the same target twice")
	}
}

func TestPushStopsHealingAtWallAndHoldsOnlyPendingAttacks(t *testing.T) {
	r := quietDeck(17)
	r.spawnActor("packet", .5, true)
	f := r.mailFish()
	f.Point = Point{worldW - 11, 500}
	f.HP, f.MaxHp, f.Shield = 500, 1000, 0
	f.Mail.UploadUntil = 4
	f.WavePushes = []wavePush{{DX: 1, Remaining: .4}, {DX: -1, Remaining: .6}}
	r.Hazards = []*Hazard{{Owner: f.ID, Shape: "stripe", Delay: 1, Warning: 1}, {Owner: f.ID, Fired: true}}
	r.tickFoes(.1, -1)
	r.tickHazards(.1)
	if f.HP != 540 || f.X != worldW-6 || f.waveState() != 2 || math.Abs(f.Mail.UploadUntil-4.08) > 1e-9 ||
		r.Hazards[0].Delay != 1 || r.Hazards[1].Delay != -.1 {
		t.Fatal("a wall must convert remaining travel into stun", f.HP, f.X, f.Mail.UploadUntil)
	}
	r = resumeDeck(t, r)
	f = r.mailFish()
	r.tickFoes(.4, -1)
	if math.Abs(f.HP-740) > 1e-8 || math.Abs(f.X-(worldW-31)) > 1e-8 || f.waveState() != 1 || math.Abs(f.Mail.UploadUntil-4.38) > 1e-8 {
		t.Fatal("the second wave should start moving after the first stun", f.HP, f.X, f.Mail.UploadUntil)
	}
}
