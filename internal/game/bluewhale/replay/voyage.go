package replay

import (
	"math"
	"slices"
	"strconv"
)

// MaxChallenge is shared by the simulator, game settings and settlement.
const MaxChallenge = 20

type Milestone struct {
	Progress int `json:"progress"`
	Score    int `json:"score"`
	Ticks    int `json:"ticks"`
	Centis   int `json:"centis"`
}
type rival struct {
	ID   int    `json:"id"`
	Kind string `json:"kind"`
}
type voice struct {
	rival
	Text  string  `json:"text"`
	Until float64 `json:"until"`
}
type scoreReward struct {
	Gain  int     `json:"gain"`
	Until float64 `json:"until"`
}
type FoeState struct {
	FlashShieldUntil float64    `json:"flashShieldUntil,omitempty"`
	WavePushes       []wavePush `json:"wavePushes,omitempty"`
	Mail             *mailbag   `json:"mail,omitempty"`
	Difficulty       float64    `json:"difficulty,omitempty"`
	Exposed          float64    `json:"exposed,omitempty"`
	Shield           float64    `json:"shield,omitempty"`
	Frenzy           float64    `json:"frenzy,omitempty"`
	HalfReached      bool       `json:"halfReached,omitempty"`
	EscortRole       string     `json:"escortRole,omitempty"`
	BoatStrikeIn     float64    `json:"boatStrikeIn,omitempty"`
}

// VoyageState travels with a saved run. The standalone upgrader closes
// unfinished tickets before a change to the combat rules.
type VoyageState struct {
	Anchor          *Point              `json:"anchor"`
	CablePull       *cablePull          `json:"cablePull"`
	CableCut        bool                `json:"cableCut"`
	SteamExposure   float64             `json:"steamExposure,omitempty"`
	SteamBarkUntil  float64             `json:"steamBarkUntil"`
	SteamBarkCount  int                 `json:"steamBarkCount,omitempty"`
	WearRemainder   int                 `json:"wearRemainder,omitempty"`
	NextMailAt      float64             `json:"nextMailAt"`
	ShieldWaves     []*shieldWave       `json:"shieldWaves"`
	Seed            uint32              `json:"seed"`
	Challenge       int                 `json:"challenge"`
	NextRole        string              `json:"nextRole"`
	NextArrival     float64             `json:"nextArrival"`
	Bags            map[string][]string `json:"bags"`
	LastDraw        map[string]string   `json:"lastDraw"`
	Lineup          []rival             `json:"lineup"`
	Voices          []voice             `json:"voices"`
	BossOrder       []string            `json:"bossOrder,omitempty"`
	StarterBuild    string              `json:"build"`
	PendingUpgrades int                 `json:"pendingUpgrades"`
	Progress        *Milestone          `json:"milestone"`
	Standard        *Milestone          `json:"standard,omitempty"`
	ScoreReward     *scoreReward        `json:"scoreReward,omitempty"`
	Escort          *escortState        `json:"escort,omitempty"`
	BoatOverloads   int                 `json:"boatOverloads"`
	BoatLoss        float64             `json:"boatLoss"`
	TideCycle       int                 `json:"tideMinute"`
	DangerZone      int                 `json:"dangerZone"`
	NextZone        int                 `json:"nextZone"`
	TideDamage      float64             `json:"tideDamage"`
	InkPools        []inkPool           `json:"inkPools"`
	InkLoad         float64             `json:"inkLoad"`
	InkDamage       float64             `json:"inkDamage"`
	FreshInk        int                 `json:"freshInk"`
	InkCells        map[int]byte        `json:"inkCells"`
}

func NewVoyage(mode string, seed uint32, w, h, challenge int, visual bool) *Run {
	v := VoyageState{Seed: seed, Challenge: challenge, NextRole: "elite", NextArrival: 75, NextMailAt: mailInterval, LastDraw: map[string]string{}, DangerZone: -1, FreshInk: -1, InkCells: make(map[int]byte)}
	if _, ok := routes[mode]; !ok || mode == "endless" || challenge < 0 || challenge > MaxChallenge || (challenge != 0 && mode != "express" && mode != "voyage") || !validView(w, h) {
		return nil
	}
	if challenge >= 5 {
		v.DangerZone = drawDistrict(seed, 0, -1)
	}
	v.NextZone = drawDistrict(seed, 1, v.DangerZone)
	return newRun(mode, seed, w, h, visual, v)
}

func (r *Run) initVoyage() bool {
	r.nextDrillAt = r.route.drillAt
	r.Bags = map[string][]string{"elite": r.shuffle(voyageElites), "boss": r.shuffle(voyageBosses)}
	switch r.Mode {
	case "bossrush":
		r.BossOrder = r.shuffle(voyageBosses)
		r.Phase = "loadout"
		return true
	case "escort":
		r.contractIn = 22
		r.initEscort()
	}
	return false
}
func (r *Run) canDive() bool {
	return r.VoyageState != nil && r.Mode == "voyage" && r.Phase == "won" && r.BossesDown == 4
}
func (r *Run) Dive() bool {
	if !r.canDive() {
		return false
	}
	r.SegmentTicks = 0
	r.Mode = "endless"
	r.route = routes["endless"]
	r.Winner = ""
	r.Phase = "play"
	if r.Challenge >= 5 {
		r.advanceTide()
	}
	r.Voices = nil
	r.message("无尽深潜 · 第五班开工！")
	r.BannerTime = 2.5
	return true
}

func (r *Run) Build(index int) bool {
	if r.Mode != "bossrush" || r.Phase != "loadout" || index < 0 || index > 2 {
		return false
	}
	r.StarterBuild = [...]string{"salvo", "circuit", "wake"}[index]
	starters := [...][11]string{
		{"chain", "volley", "volley", "pierce", "volley", "fp8", "fp8", "clock", "volley", "fp8", "clock"},
		{"orbit", "orbit", "chain", "orbit", "volley", "radius", "chain", "radius", "fp8", "chain", "fp8"},
		{"jets", "reflux", "wake", "jets", "wake", "breaker", "reflux", "trawl", "volley", "volley", "hull"},
	}
	for _, card := range starters[index] {
		r.Ranks[card]++
	}
	r.Level = 12
	r.MaxHp = 80 + 30*r.Ranks["hull"]
	r.HP = r.MaxHp
	r.DashCharges = r.maxCharges()
	r.beginRound()
	return true
}
func (r *Run) beginRound() {
	r.contractIn = 28
	r.spawnIn = 1.6
	r.Player = Point{clip(r.Player.X, 420, worldW-420), clip(r.Player.Y, 340, worldH-340)}
	r.DashFrom = r.Player
	f := r.newFoe(r.BossOrder[r.BossesDown])
	angle := choose(r.BossesDown%2 == 0, 0., math.Pi) + float64(r.BossesDown%3-1)*.24
	f.Point = onDeck(r.Player.X+math.Cos(angle)*250, r.Player.Y+math.Sin(angle)*250, 180)
	f.arrived = true
	f.Next = 1.35
	r.Phase = "play"
	r.sound("boss")
	r.message("第 " + strconv.Itoa(r.BossesDown+1) + " / 10 战 · " + f.data.arrival)
	r.BannerTime = 3.6
}
func (r *Run) Intermission(index int) bool {
	if r.Mode != "bossrush" || r.Phase != "intermission" || index < 0 || index > 1 {
		return false
	}
	if index == 0 {
		r.PendingUpgrades = 1
		r.rollHand()
		return true
	}
	gain := r.repair(math.Round(r.MaxHp*.45), 0)
	r.DashCharges = r.maxCharges()
	r.DashRecharge = 0
	r.ChargeGlow = .35
	r.sound("lunch")
	r.beginRound()
	r.effect("bark", r.Player, 1.1, "#91ffc9", "船坞抢修 +"+healthText(gain)+" HP · 冲刺满仓！", r.Player)
	return true
}
func (r *Run) speak(f *Foe, text string) {
	until := r.Time
	if n := len(r.Voices); n > 0 {
		until = max(until, r.Voices[n-1].Until)
	}
	r.Voices = append(r.Voices, voice{rival{f.ID, f.Kind}, text, until + 3.2})
}
func (r *Run) drawMajor(role string) string {
	bag := r.Bags[role]
	if len(bag) == 0 {
		bag = r.shuffle(choose(role == "boss", voyageBosses, voyageElites))
		if bag[0] == r.LastDraw[role] {
			bag[0], bag[1] = bag[1], bag[0]
		}
	}
	i := slices.IndexFunc(bag, func(k string) bool { return !slices.ContainsFunc(r.majors, func(f *Foe) bool { return f.Kind == k }) })
	k := bag[i]
	r.Bags[role] = slices.Delete(bag, i, i+1)
	r.LastDraw[role] = k
	return k
}
func (r *Run) sendMajors() {
	n := choose(r.Challenge >= 9, 3, choose(r.Challenge >= 4, 2, 1))
	side := 0.
	if n > 1 {
		side = r.random()
	}
	for i := range n {
		k := r.drawMajor(r.NextRole)
		if n == 1 {
			side = r.random()
		}
		r.spawn(k, math.Mod(side+float64(i)/float64(n), 1))
		f := r.majors[i]
		f.Next += float64(i) * .65
		r.speak(f, f.data.arrival)
		r.Lineup = append(r.Lineup, rival{f.ID, k})
	}
	r.sound(choose(r.NextRole == "boss", "boss", "alarm"))
}

func (r *Run) resultScore() int {
	if r.Phase == "won" && (r.Mode == "voyage" || r.Mode == "express") {
		return r.Score + int(math.Round(r.HP*12))
	}
	return r.Score
}
func (r *Run) record(progress int) *Milestone {
	return &Milestone{Progress: progress, Score: r.resultScore(), Ticks: r.ticks, Centis: (r.ticks*100 + 30) / 60}
}
func (r *Run) lossTenths() int { return int(math.Round(r.BoatLoss * 10)) }
func (r *Run) defeated(f *Foe) bool {
	if f.Kind == "leakhare" {
		r.drainInk()
	}
	if r.Escort != nil {
		r.Escort.Threats = slices.DeleteFunc(r.Escort.Threats, func(t *boatThreat) bool { return t.Owner == f.ID })
	}
	major := f.data.boss || f.data.elite
	last := len(r.majors) == 0
	if major && last {
		r.Lineup = nil
		if r.Mode != "bossrush" && r.Mode != "escort" {
			r.NextArrival = r.Time + 75
			r.NextRole = choose(f.data.elite, "boss", "elite")
		}
	}
	if r.Mode == "bossrush" {
		if f.data.boss {
			r.BossesDown++
			r.Foes = nil
			r.majors = nil
			r.Hazards = nil
			r.Shots = nil
			r.Drops = nil
			r.Cargo = nil
			r.Contract = nil
			r.drainInk()
			if r.BossesDown == 10 {
				r.Winner = f.Kind
				r.Phase = "won"
				r.Score += int(math.Round(r.HP*18)) + 8000
			} else {
				r.Phase = "intermission"
				r.sound("level")
				r.message(f.data.clear)
				r.BannerTime = 2.6
			}
			r.Progress = r.record(r.BossesDown)
		}
		r.milestones()
		return true
	}
	if !major {
		return false
	}
	if f.data.boss {
		if last || r.Mode == "escort" {
			r.BossesDown++
		}
		if r.Mode == "escort" {
			r.healBoat(50, "击破拦路首领修船")
			r.repair(30, 0)
			r.message(f.data.clear + "　航道畅通，救援艇耐久 +20%！")
			r.BannerTime = 3.6
		} else {
			r.speak(f, f.data.clear)
			if last {
				if r.Mode == "endless" {
					r.Progress = r.record(r.BossesDown * 2)
				}
				if r.BossesDown == r.route.watches {
					r.Winner = f.Kind
					r.Phase = "won"
				} else {
					r.message("已完成 " + strconv.Itoa(r.BossesDown) + " 班")
				}
			}
		}
	} else {
		if last || r.Mode == "escort" {
			r.ElitesDown++
			if r.Mode == "endless" {
				r.Progress = r.record(r.BossesDown*2 + 1)
			}
			r.repair(choose(r.Mode == "express", 38., 28.), 0)
		}
		for _, d := range r.Drops {
			d.pulling = true
			d.netWait = 0
		}
		if r.Mode == "escort" {
			r.healBoat(50, "击破截击精英修船")
			r.message("击破截击精英！抢修队当场为救援艇恢复 20% 耐久！")
			r.BannerTime = 3.4
		} else {
			r.speak(f, f.data.clear)
		}
	}
	return false
}
