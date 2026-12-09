package replay

import (
	"math"
	"slices"
	"strconv"
)

const dt = 1.0 / 60
const tau = 2 * math.Pi
const worldW = 3000
const worldH = 1960
const crewLimit = 112

type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}
type View struct {
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

func fieldOfView(w, h int) View {
	width, height := float64(w), float64(h)
	zoom := max(min(width/750, height/470), width/(worldW-440), height/(worldH-440))
	return View{width / zoom, height / zoom}
}
func clip(v, a, b float64) float64 { return max(a, min(b, v)) }
func onDeck(x, y, pad float64) Point {
	return Point{clip(x, pad, worldW-pad), clip(y, pad, worldH-pad)}
}
func (r *Run) bounds() (float64, float64, float64, float64) {
	v, p := r.Viewport, r.Player
	x := clip(p.X-v.Width/2, -13, worldW-v.Width+13)
	y := clip(p.Y-v.Height/2, -13, worldH-v.Height+13)
	return x, y, x + v.Width, y + v.Height
}
func (r *Run) entry(margin, side, spread float64) Point {
	l, t, rr, b := r.bounds()
	x := clip(r.Player.X+spread*min(210, r.Viewport.Width*.37), 13, worldW-13)
	y := clip(r.Player.Y+spread*min(170, r.Viewport.Height*.37), 13, worldH-13)
	var options [4]Point
	n := 0
	for _, p := range []Point{{x, t - margin}, {rr + margin, y}, {x, b + margin}, {l - margin, y}} {
		if p.X >= 12 && p.Y >= 12 && p.X <= worldW-12 && p.Y <= worldH-12 {
			options[n] = p
			n++
		}
	}
	return options[int(side*float64(n))]
}
func distance(p, q Point) float64     { x, y := p.X-q.X, p.Y-q.Y; return math.Sqrt(x*x + y*y) }
func length(p Point) float64          { return distance(p, Point{}) }
func direction(a, b Point) float64    { return math.Atan2(b.Y-a.Y, b.X-a.X) }
func ray(p Point, a, d float64) Point { return Point{p.X + math.Cos(a)*d, p.Y + math.Sin(a)*d} }
func segment(p, a, b Point) float64 {
	dx, dy := b.X-a.X, b.Y-a.Y
	v := dx*dx + dy*dy
	if v == 0 {
		return distance(p, a)
	}
	t := clip(((p.X-a.X)*dx+(p.Y-a.Y)*dy)/v, 0, 1)
	return distance(p, Point{a.X + t*dx, a.Y + t*dy})
}
func choose[T any](ok bool, a, b T) T {
	if ok {
		return a
	}
	return b
}

type tuning struct {
	Tier                                                           int
	eliteHp, bossHp, speed, reach, cadence, tell, impact, recovery float64
}

var watches = []tuning{
	{1, 1.02, .76, 1, 0, 1, 1, 1, .7},
	{2, 2.2, 1.58, 1.2, 20, .82, .94, 1.06, .55},
	{3, 4.65, 2.65, 1.43, 43, .69, .87, 1.14, .44},
	{4, 7, 3.35, 1.67, 66, .58, .8, 1.24, .33},
}

func assigned(kind, mode string, watch int) tuning {
	e := bestiary[kind]
	if e.elite || e.boss {
		v := watches[watch-1]
		if mode == "express" {
			v = watches[1]
			v.eliteHp = 2.12
			v.bossHp = 2.08
		}
		return v
	}
	v := watches[0]
	if watch < 3 || kind != "pressure" && !slices.Contains(lightKinds, kind) {
		return v
	}
	v.Tier = watch
	v.speed = 1.04
	v.reach = 8
	v.cadence = .94
	v.impact = 1.04
	v.recovery = .65
	if watch == 4 {
		v.speed = 1.1
		v.reach = 14
		v.cadence = .84
		v.tell = .94
		v.impact = 1.1
		v.recovery = .54
	}
	if kind == "spinner" {
		v.speed = choose(watch == 4, 1.84, 1.7)
		v.reach = choose(watch == 4, 42., 36.)
	}
	return v
}

type order struct {
	kind  string
	at    float64
	watch int
}
type lunge struct {
	Point
	remaining, damage, radius float64
}
type Foe struct {
	FoeState
	Point
	ID                                         int
	Kind                                       string
	HP, MaxHp, Age, Seed, Flash, Next          float64
	Tuning                                     tuning
	arrived                                    bool
	ringHit, pagedHit, dashX, dashY, committed float64
	pattern                                    int
	lunge                                      *lunge
	data                                       enemyType
}
type Shot struct {
	Point
	ID           int
	VX, VY       float64
	Whale        bool
	life, damage float64
	passes       int
	hits         map[int]bool
}
type Pickup struct {
	Point
	ID      int
	Kind    string
	Value   float64
	pulling bool
	netWait float64
}
type Gate struct {
	Point
	Angle *float64 `json:"angle,omitempty"`
}
type Hazard struct {
	Cue *Cue `json:"cue,omitempty"`
	Point
	Shape   string  `json:"shape"`
	Ink     string  `json:"ink"`
	TX      float64 `json:"tx"`
	TY      float64 `json:"ty"`
	Radius  float64 `json:"radius"`
	Inner   float64 `json:"inner"`
	Delay   float64 `json:"delay"`
	Warning float64 `json:"warning"`
	Fired   bool    `json:"fired"`
	Gate    *Gate   `json:"gate,omitempty"`
	Owner   int     `json:"owner"`
	damage  float64
	lead    *float64
}
type Contract struct {
	Point
	Kind   string  `json:"kind"`
	Radius float64 `json:"radius"`
	Hold   float64 `json:"hold"`
	Goal   float64 `json:"goal"`
	TTL    float64 `json:"ttl"`
}
type Effect struct {
	Point
	Kind   string  `json:"kind"`
	Color  string  `json:"color"`
	Text   string  `json:"text"`
	TX     float64 `json:"tx"`
	TY     float64 `json:"ty"`
	Life   float64 `json:"life"`
	Length float64 `json:"length"`
}
type Run struct {
	*VoyageState
	ticks int
	// The replay budget resets on a verified save or a dive, not on a pause.
	SegmentTicks int `json:"segmentTicks"`

	Mode     string `json:"mode"`
	Phase    string `json:"phase"`
	Player   Point  `json:"player"`
	Heading  Point  `json:"heading"`
	DashFrom Point  `json:"dashFrom"`

	Viewport View               `json:"viewport"`
	Ranks    map[string]float64 `json:"ranks"`

	Foes     []*Foe    `json:"-"`
	Shots    []*Shot   `json:"-"`
	Drops    []*Pickup `json:"-"`
	Cargo    []*Pickup `json:"-"`
	Hazards  []*Hazard `json:"hazards"`
	Effects  []Effect  `json:"effects"`
	Contract *Contract `json:"contract"`

	BossesDown int     `json:"bossesDown"`
	ElitesDown int     `json:"elitesDown"`
	Dodges     int     `json:"dodges"`
	Winner     string  `json:"winner"`
	HP         float64 `json:"hp"`
	MaxHp      float64 `json:"maxHp"`
	Time       float64 `json:"time"`
	XP         float64 `json:"xp"`
	Level      int     `json:"level"`
	Kills      int     `json:"kills"`
	Score      int     `json:"score"`
	Facing     int     `json:"facing"`
	Moving     bool    `json:"moving"`

	Hurt         float64 `json:"hurt"`
	ImpactLeft   float64 `json:"impactLeft"`
	ImpactAngle  float64 `json:"impactAngle"`
	HPLost       float64 `json:"hpLost"`
	ChargeGlow   float64 `json:"chargeGlow"`
	Pulse        float64 `json:"pulse"`
	Angle        float64 `json:"angle"`
	DashLeft     float64 `json:"dashLeft"`
	DashRecharge float64 `json:"dashRecharge"`
	Overdrive    float64 `json:"overdrive"`
	ThinkMeter   float64 `json:"thinkMeter"`
	ThinkLeft    float64 `json:"thinkLeft"`
	LootTime     float64 `json:"lootTime"`
	BannerTime   float64 `json:"bannerTime"`

	ImpactGuarded bool   `json:"impactGuarded"`
	DashCharges   int    `json:"dashCharges"`
	LootNotice    string `json:"lootNotice"`
	Banner        string `json:"banner"`

	Choices []string `json:"choices"`
	Sounds  []string `json:"sounds"`

	route     route
	orders    []order
	nextOrder int
	majors    []*Foe

	footsteps                                                                              []Point
	sampleIn, strideFraction                                                               float64
	spawnIn, escortFraction, heavyAt, nextDrillAt                                          float64
	drillTurn                                                                              int
	nextHeavy                                                                              string
	fireIn, chainIn, extraPower, contractIn, barkLeft                                      float64
	shotsFired, serial, visualID, cargoIn, sinceRepair, contractTurn, milestone, hurtBarks int

	cargoBag                []string
	dashHits                map[int]bool
	dashDirection           Point
	crossed, dodged, visual bool
	rng                     uint32
}

func (r *Run) random() float64 {
	if r.VoyageState != nil {
		r.rng = r.rng*1664525 + 1013904223
		return float64(r.rng) / 4294967296
	}
	r.rng += 0x6d2b79f5
	t := r.rng
	t = (t ^ (t >> 15)) * (t | 1)
	t ^= t + (t^(t>>7))*(t|61)
	return float64(t^(t>>14)) / 4294967296
}
func (r *Run) shuffle(values []string) []string {
	v := slices.Clone(values)
	for i := len(v) - 1; i > 0; i-- {
		j := int(r.random() * float64(i+1))
		v[i], v[j] = v[j], v[i]
	}
	return v
}
func NewRun(mode string, seed uint32, w, h int, visual bool) *Run {
	return NewVoyage(mode, seed, w, h, 0, visual)
}
func newRun(mode string, seed uint32, w, h int, visual bool, v *VoyageState) *Run {
	r := &Run{
		VoyageState:    v,
		Mode:           mode,
		route:          routes[mode],
		rng:            seed,
		visual:         visual,
		Phase:          "play",
		Player:         Point{worldW / 2, worldH / 2},
		Heading:        Point{1, 0},
		dashDirection:  Point{1, 0},
		Viewport:       fieldOfView(w, h),
		HP:             80,
		MaxHp:          80,
		Level:          1,
		Facing:         1,
		DashCharges:    1,
		strideFraction: 1,
		spawnIn:        1.2,
		heavyAt:        315,
		nextHeavy:      "pressure",
		fireIn:         .15,
		chainIn:        1,
		cargoIn:        4,
		contractIn:     choose(mode == "express", 30., 40.),
		Ranks:          map[string]float64{},
		dashHits:       map[int]bool{},
	}
	r.DashFrom = r.Player
	r.nextDrillAt = r.route.drillAt
	if v != nil {
		if r.initVoyage() {
			return r
		}
	} else if r.route.watches > 0 {
		elite, boss := r.shuffle(eliteKinds), r.shuffle(bossKinds)
		for i := 0; i < r.route.watches; i++ {
			r.orders = append(r.orders, order{elite[i], float64(150*i + 96), i + 1}, order{boss[i], float64(150 * (i + 1)), i + 1})
		}
	} else {
		r.extendEndlessOrders()
	}
	for i := range 6 {
		r.spawn("token", (float64(i)+.5)/6, 1)
	}
	for i := range 4 {
		r.dropCrystal(ray(r.Player, float64(i)*math.Pi/2+.16, 103), 2, false)
	}
	return r
}
func (r *Run) Resize(w, h int) { r.Viewport = fieldOfView(w, h) }
func (r *Run) needed() float64 {
	n := float64(r.Level - 1)
	return 6 + max(0, 6-n) + n*4 + math.Floor(math.Pow(n, 1.55)*.52)
}
func (r *Run) power() float64 {
	k := r.Ranks
	rares := k["echo"] + k["route"] + k["paged"] + k["offpeak"] + k["openweight"]*2
	return min(math.MaxFloat64, math.Round((96+float64(r.Kills)*.8+float64(r.Score)*.012+float64(r.Dodges)*18)*math.Pow(1.39, float64(r.Level-1))*(1+.15*rares)))
}
func (r *Run) attack() float64 {
	return (1 + r.Ranks["fp8"]*.22 + r.extraPower) * choose(r.ThinkLeft > 0, 1.28, 1.)
}
func (r *Run) magnet() float64   { return 62 + r.Ranks["magnet"]*28 }
func (r *Run) cooldown() float64 { return 4.2 - .6*r.Ranks["reflux"] }
func (r *Run) maxCharges() int   { return 1 + int(r.Ranks["twin"]) }
func (r *Run) extendEndlessOrders() {
	elite, boss := r.shuffle(eliteKinds), r.shuffle(bossKinds)
	base := len(r.orders) / 2
	for i := range elite {
		w := base + i
		tier := min(4, w+1)
		r.orders = append(r.orders, order{elite[i], float64(150*w + 96), tier}, order{boss[i], float64(150 * (w + 1)), tier})
	}
}
func (r *Run) finale() float64 {
	if r.route.watches <= 0 {
		return 600
	}
	return float64(r.route.watches * 150)
}
func (r *Run) pressure() float64 { return clip((r.Time/r.finale()-.55)/.45, 0, 1) }
func (r *Run) speed() float64 {
	if !r.Moving {
		return 0
	}
	return (141 + r.Ranks["motor"]*12.7) * r.strideFraction * r.inkPace()
}
func (r *Run) hasBoss() bool {
	return slices.ContainsFunc(r.majors, func(f *Foe) bool { return f.data.boss })
}
func (r *Run) sound(s string) {
	if r.visual && !slices.Contains(r.Sounds, s) {
		r.Sounds = append(r.Sounds, s)
	}
}
func (r *Run) effect(kind string, p Point, life float64, color, text string, to Point) {
	if !r.visual {
		return
	}
	if len(r.Effects) >= 120 {
		r.Effects = slices.Delete(r.Effects, 0, 1)
	}
	r.Effects = append(r.Effects, Effect{p, kind, color, text, to.X, to.Y, life, life})
}
func (r *Run) bark(s, color string, life float64, force bool) {
	if !force && r.barkLeft > 0 {
		return
	}
	r.barkLeft = 1.15
	r.effect("callout", r.Player, life, color, s, r.Player)
}
func (r *Run) milestones() {
	for r.milestone < len(milestones) && r.power() >= milestones[r.milestone].at {
		r.LootNotice = milestones[r.milestone].label
		r.LootTime = 3.1
		r.milestone++
	}
}
func (r *Run) message(s string) { r.Banner = s; r.BannerTime = 3 }
func (r *Run) nextID() int      { r.visualID++; return r.visualID }
func integer(x float64) string  { return strconv.FormatFloat(x, 'f', 0, 64) }
