package replay

import (
	"bytes"
	"encoding/json"
	"io"
	"maps"
	"math"
	"slices"
)

const MaxSnapshotBytes = 524288
const SnapshotVersion = 2

func snapshotVersion(v *VoyageState) int {
	if v == nil {
		return 1
	}
	return SnapshotVersion
}

type snapshotTuning struct {
	Tier     int     `json:"tier"`
	EliteHP  float64 `json:"elite_hp"`
	BossHP   float64 `json:"boss_hp"`
	Speed    float64 `json:"speed"`
	Reach    float64 `json:"reach"`
	Cadence  float64 `json:"cadence"`
	Tell     float64 `json:"tell"`
	Impact   float64 `json:"impact"`
	Recovery float64 `json:"recovery"`
}

type snapshotLunge struct {
	Point
	Remaining float64 `json:"remaining"`
	Damage    float64 `json:"damage"`
	Radius    float64 `json:"radius"`
}

type snapshotFoe struct {
	FoeState
	Point
	ID        int            `json:"id"`
	Kind      string         `json:"kind"`
	HP        float64        `json:"hp"`
	MaxHP     float64        `json:"max_hp"`
	Age       float64        `json:"age"`
	Seed      float64        `json:"seed"`
	Flash     float64        `json:"flash"`
	Next      float64        `json:"next"`
	Tuning    snapshotTuning `json:"tuning"`
	Arrived   bool           `json:"arrived"`
	RingHit   float64        `json:"ring_hit"`
	PagedHit  float64        `json:"paged_hit"`
	DashX     float64        `json:"dash_x"`
	DashY     float64        `json:"dash_y"`
	Committed float64        `json:"committed"`
	Pattern   int            `json:"pattern"`
	Lunge     *snapshotLunge `json:"lunge,omitempty"`
}

type snapshotShot struct {
	Point
	ID     int     `json:"id"`
	VX     float64 `json:"vx"`
	VY     float64 `json:"vy"`
	Whale  bool    `json:"whale,omitempty"`
	Life   float64 `json:"life"`
	Damage float64 `json:"damage"`
	Passes int     `json:"passes"`
	Hits   []int   `json:"hits,omitempty"`
}

type snapshotPickup struct {
	Point
	ID      int     `json:"id"`
	Kind    string  `json:"kind,omitempty"`
	Value   float64 `json:"value,omitempty"`
	Pulling bool    `json:"pulling,omitempty"`
	NetWait float64 `json:"net_wait,omitempty"`
}

type snapshotHazard struct {
	Cue *Cue `json:"cue,omitempty"`
	Point
	Shape   string   `json:"shape"`
	Ink     string   `json:"ink"`
	TX      float64  `json:"tx"`
	TY      float64  `json:"ty"`
	Radius  float64  `json:"radius"`
	Inner   float64  `json:"inner,omitempty"`
	Delay   float64  `json:"delay"`
	Warning float64  `json:"warning"`
	Fired   bool     `json:"fired,omitempty"`
	Gate    *Gate    `json:"gate,omitempty"`
	Owner   int      `json:"owner"`
	Damage  float64  `json:"damage"`
	Lead    *float64 `json:"lead,omitempty"`
}

type snapshotOrder struct {
	Kind  string  `json:"kind"`
	At    float64 `json:"at"`
	Watch int     `json:"watch"`
}

type runSnapshot struct {
	Voyage  *VoyageState `json:"voyage,omitempty"`
	Version int          `json:"version"`
	Ticks   int          `json:"ticks"`

	Mode          string `json:"mode"`
	Phase         string `json:"phase"`
	Player        Point  `json:"player"`
	Heading       Point  `json:"heading"`
	DashFrom      Point  `json:"dash_from"`
	DashDirection Point  `json:"dash_direction"`

	Viewport View               `json:"viewport"`
	Ranks    map[string]float64 `json:"ranks"`

	Foes     []snapshotFoe    `json:"foes"`
	Majors   []int            `json:"majors,omitempty"`
	Shots    []snapshotShot   `json:"shots,omitempty"`
	Drops    []snapshotPickup `json:"drops,omitempty"`
	Cargo    []snapshotPickup `json:"cargo,omitempty"`
	Hazards  []snapshotHazard `json:"hazards,omitempty"`
	Contract *Contract        `json:"contract,omitempty"`

	BossesDown int     `json:"bosses_down"`
	ElitesDown int     `json:"elites_down"`
	Dodges     int     `json:"dodges"`
	Winner     string  `json:"winner,omitempty"`
	HP         float64 `json:"hp"`
	MaxHP      float64 `json:"max_hp"`
	Time       float64 `json:"time"`
	XP         float64 `json:"xp"`
	Level      int     `json:"level"`
	Kills      int     `json:"kills"`
	Score      int     `json:"score"`
	Facing     int     `json:"facing"`
	Moving     bool    `json:"moving"`

	Hurt          float64 `json:"hurt"`
	ImpactLeft    float64 `json:"impact_left"`
	ImpactAngle   float64 `json:"impact_angle"`
	HPLost        float64 `json:"hp_lost"`
	ChargeGlow    float64 `json:"charge_glow"`
	Pulse         float64 `json:"pulse"`
	Angle         float64 `json:"angle"`
	DashLeft      float64 `json:"dash_left"`
	DashRecharge  float64 `json:"dash_recharge"`
	Overdrive     float64 `json:"overdrive"`
	ThinkMeter    float64 `json:"think_meter"`
	ThinkLeft     float64 `json:"think_left"`
	LootTime      float64 `json:"loot_time"`
	BannerTime    float64 `json:"banner_time"`
	ImpactGuarded bool    `json:"impact_guarded"`
	DashCharges   int     `json:"dash_charges"`
	LootNotice    string  `json:"loot_notice,omitempty"`
	Banner        string  `json:"banner,omitempty"`

	Choices []string `json:"choices,omitempty"`

	Orders    []snapshotOrder `json:"orders"`
	NextOrder int             `json:"next_order"`

	Footsteps      []Point `json:"footsteps,omitempty"`
	SampleIn       float64 `json:"sample_in"`
	StrideFraction float64 `json:"stride_fraction"`
	SpawnIn        float64 `json:"spawn_in"`
	EscortFraction float64 `json:"escort_fraction"`
	HeavyAt        float64 `json:"heavy_at"`
	NextDrillAt    float64 `json:"next_drill_at"`
	DrillTurn      int     `json:"drill_turn"`
	NextHeavy      string  `json:"next_heavy"`
	FireIn         float64 `json:"fire_in"`
	ChainIn        float64 `json:"chain_in"`
	ExtraPower     float64 `json:"extra_power"`
	ContractIn     float64 `json:"contract_in"`
	BarkLeft       float64 `json:"bark_left"`
	ShotsFired     int     `json:"shots_fired"`
	Serial         int     `json:"serial"`
	VisualID       int     `json:"visual_id"`
	CargoIn        int     `json:"cargo_in"`
	SinceRepair    int     `json:"since_repair"`
	ContractTurn   int     `json:"contract_turn"`
	Milestone      int     `json:"milestone"`
	HurtBarks      int     `json:"hurt_barks"`

	CargoBag []string `json:"cargo_bag,omitempty"`
	DashHits []int    `json:"dash_hits,omitempty"`
	Crossed  bool     `json:"crossed,omitempty"`
	Dodged   bool     `json:"dodged,omitempty"`
	RNG      uint32   `json:"rng"`
}

func sortedHitIDs(m map[int]bool) []int {
	if len(m) == 0 {
		return nil
	}
	out := make([]int, 0, len(m))
	for id, hit := range m {
		if hit {
			out = append(out, id)
		}
	}
	slices.Sort(out)
	return out
}

func restoreHitMap(ids []int) map[int]bool {
	out := make(map[int]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out
}

func cloneGate(g *Gate) *Gate {
	if g == nil {
		return nil
	}
	cp := *g
	if g.Angle != nil {
		v := *g.Angle
		cp.Angle = &v
	}
	return &cp
}

func (r *Run) Ticks() int { return r.ticks }

func (r *Run) MarshalSnapshot() ([]byte, error) {
	if r == nil {
		return nil, ErrInvalid
	}
	if _, ok := routeFor(r.Mode, r.VoyageState); !ok || (r.Phase != "play" && r.Phase != "pick" && !r.canDive()) {
		return nil, ErrInvalid
	}
	foes := make([]snapshotFoe, len(r.Foes))
	for i, f := range r.Foes {
		var lg *snapshotLunge
		if f.lunge != nil {
			lg = &snapshotLunge{Point: f.lunge.Point, Remaining: f.lunge.remaining, Damage: f.lunge.damage, Radius: f.lunge.radius}
		}
		foes[i] = snapshotFoe{
			FoeState: f.FoeState, Point: f.Point,
			ID:        f.ID,
			Kind:      f.Kind,
			HP:        f.HP,
			MaxHP:     f.MaxHp,
			Age:       f.Age,
			Seed:      f.Seed,
			Flash:     f.Flash,
			Next:      f.Next,
			Tuning:    snapshotTuning{Tier: f.Tuning.Tier, EliteHP: f.Tuning.eliteHp, BossHP: f.Tuning.bossHp, Speed: f.Tuning.speed, Reach: f.Tuning.reach, Cadence: f.Tuning.cadence, Tell: f.Tuning.tell, Impact: f.Tuning.impact, Recovery: f.Tuning.recovery},
			Arrived:   f.arrived,
			RingHit:   f.ringHit,
			PagedHit:  f.pagedHit,
			DashX:     f.dashX,
			DashY:     f.dashY,
			Committed: f.committed,
			Pattern:   f.pattern,
			Lunge:     lg,
		}
	}
	majors := make([]int, 0, len(r.majors))
	for _, m := range r.majors {
		majors = append(majors, m.ID)
	}
	shots := make([]snapshotShot, len(r.Shots))
	for i, s := range r.Shots {
		shots[i] = snapshotShot{
			Point:  s.Point,
			ID:     s.ID,
			VX:     s.VX,
			VY:     s.VY,
			Whale:  s.Whale,
			Life:   s.life,
			Damage: s.damage,
			Passes: s.passes,
			Hits:   sortedHitIDs(s.hits),
		}
	}
	drops := make([]snapshotPickup, len(r.Drops))
	for i, d := range r.Drops {
		drops[i] = snapshotPickup{Point: d.Point, ID: d.ID, Kind: d.Kind, Value: d.Value, Pulling: d.pulling, NetWait: d.netWait}
	}
	cargo := make([]snapshotPickup, len(r.Cargo))
	for i, d := range r.Cargo {
		cargo[i] = snapshotPickup{Point: d.Point, ID: d.ID, Kind: d.Kind, Value: d.Value, Pulling: d.pulling, NetWait: d.netWait}
	}
	hazards := make([]snapshotHazard, len(r.Hazards))
	for i, h := range r.Hazards {
		var ld *float64
		if h.lead != nil {
			v := *h.lead
			ld = &v
		}
		hazards[i] = snapshotHazard{
			Cue: h.Cue, Point: h.Point,
			Shape:   h.Shape,
			Ink:     h.Ink,
			TX:      h.TX,
			TY:      h.TY,
			Radius:  h.Radius,
			Inner:   h.Inner,
			Delay:   h.Delay,
			Warning: h.Warning,
			Fired:   h.Fired,
			Gate:    cloneGate(h.Gate),
			Owner:   h.Owner,
			Damage:  h.damage,
			Lead:    ld,
		}
	}
	var contractCopy *Contract
	if r.Contract != nil {
		cp := *r.Contract
		contractCopy = &cp
	}
	orders := make([]snapshotOrder, len(r.orders))
	for i, o := range r.orders {
		orders[i] = snapshotOrder{Kind: o.kind, At: o.at, Watch: o.watch}
	}
	ranks := map[string]float64{}
	maps.Copy(ranks, r.Ranks)
	snap := runSnapshot{
		Voyage:         r.VoyageState,
		Version:        snapshotVersion(r.VoyageState),
		Ticks:          r.ticks,
		Mode:           r.Mode,
		Phase:          r.Phase,
		Player:         r.Player,
		Heading:        r.Heading,
		DashFrom:       r.DashFrom,
		DashDirection:  r.dashDirection,
		Viewport:       r.Viewport,
		Ranks:          ranks,
		Foes:           foes,
		Majors:         majors,
		Shots:          shots,
		Drops:          drops,
		Cargo:          cargo,
		Hazards:        hazards,
		Contract:       contractCopy,
		BossesDown:     r.BossesDown,
		ElitesDown:     r.ElitesDown,
		Dodges:         r.Dodges,
		Winner:         r.Winner,
		HP:             r.HP,
		MaxHP:          r.MaxHp,
		Time:           r.Time,
		XP:             r.XP,
		Level:          r.Level,
		Kills:          r.Kills,
		Score:          r.Score,
		Facing:         r.Facing,
		Moving:         r.Moving,
		Hurt:           r.Hurt,
		ImpactLeft:     r.ImpactLeft,
		ImpactAngle:    r.ImpactAngle,
		HPLost:         r.HPLost,
		ChargeGlow:     r.ChargeGlow,
		Pulse:          r.Pulse,
		Angle:          r.Angle,
		DashLeft:       r.DashLeft,
		DashRecharge:   r.DashRecharge,
		Overdrive:      r.Overdrive,
		ThinkMeter:     r.ThinkMeter,
		ThinkLeft:      r.ThinkLeft,
		LootTime:       r.LootTime,
		BannerTime:     r.BannerTime,
		ImpactGuarded:  r.ImpactGuarded,
		DashCharges:    r.DashCharges,
		LootNotice:     r.LootNotice,
		Banner:         r.Banner,
		Choices:        slices.Clone(r.Choices),
		Orders:         orders,
		NextOrder:      r.nextOrder,
		Footsteps:      slices.Clone(r.footsteps),
		SampleIn:       r.sampleIn,
		StrideFraction: r.strideFraction,
		SpawnIn:        r.spawnIn,
		EscortFraction: r.escortFraction,
		HeavyAt:        r.heavyAt,
		NextDrillAt:    r.nextDrillAt,
		DrillTurn:      r.drillTurn,
		NextHeavy:      r.nextHeavy,
		FireIn:         r.fireIn,
		ChainIn:        r.chainIn,
		ExtraPower:     r.extraPower,
		ContractIn:     r.contractIn,
		BarkLeft:       r.barkLeft,
		ShotsFired:     r.shotsFired,
		Serial:         r.serial,
		VisualID:       r.visualID,
		CargoIn:        r.cargoIn,
		SinceRepair:    r.sinceRepair,
		ContractTurn:   r.contractTurn,
		Milestone:      r.milestone,
		HurtBarks:      r.hurtBarks,
		CargoBag:       slices.Clone(r.cargoBag),
		DashHits:       sortedHitIDs(r.dashHits),
		Crossed:        r.crossed,
		Dodged:         r.dodged,
		RNG:            r.rng,
	}
	data, err := json.Marshal(snap)
	if err != nil || len(data) > MaxSnapshotBytes {
		return nil, ErrInvalid
	}
	return data, nil
}

func validChoiceID(id string) bool {
	return id == "repair" || id == "boost" || id == "haul" || slices.Contains(cards, id)
}

func RestoreSnapshot(data []byte) (*Run, error) {
	if len(data) == 0 || len(data) > MaxSnapshotBytes {
		return nil, ErrInvalid
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var snap runSnapshot
	if err := dec.Decode(&snap); err != nil {
		return nil, ErrInvalid
	}
	if dec.Decode(&struct{}{}) != io.EOF {
		return nil, ErrInvalid
	}
	rt, ok := routeFor(snap.Mode, snap.Voyage)
	if !ok || snap.Version != snapshotVersion(snap.Voyage) || (snap.Phase != "play" && snap.Phase != "pick" && !(snap.Voyage != nil && snap.Phase == "won" && snap.Mode == "voyage" && snap.BossesDown == 4)) {
		return nil, ErrInvalid
	}
	if v := snap.Voyage; v != nil {
		// These are the state containers and indexes needed by the next step.
		// No client-supplied state is accepted as proof of a result.
		if v.InkCells == nil || v.Bags == nil || v.LastDraw == nil || snap.BossesDown < 0 || v.Challenge < 0 || v.Challenge > 10 {
			return nil, ErrInvalid
		}
		if snap.Mode == "bossrush" && (len(v.BossOrder) != len(voyageBosses) || snap.BossesDown >= len(v.BossOrder)) {
			return nil, ErrInvalid
		}
		if (v.Escort != nil) != (snap.Mode == "escort") {
			return nil, ErrInvalid
		}
		if e := v.Escort; e != nil {
			if e.Leg < 0 || e.Leg > 3 || e.Leg == 3 && e.Phase == "docking" || slices.Contains(e.Threats, nil) {
				return nil, ErrInvalid
			}
		}
	}
	if snap.Ticks < 0 || snap.Level < 1 || snap.Score < 0 || snap.HP <= 0 || snap.MaxHP <= 0 ||
		snap.Viewport.Width <= 0 || snap.Viewport.Height <= 0 || math.IsNaN(snap.Time) || math.IsInf(snap.Time, 0) ||
		snap.NextOrder < 0 || snap.NextOrder > len(snap.Orders) || snap.DrillTurn < 0 || snap.ContractTurn < 0 || snap.HurtBarks < 0 || snap.Milestone < 0 {
		return nil, ErrInvalid
	}
	if snap.Phase == "pick" && (len(snap.Choices) == 0 || len(snap.Choices) > 3) {
		return nil, ErrInvalid
	}
	for _, c := range snap.Choices {
		if !validChoiceID(c) {
			return nil, ErrInvalid
		}
	}
	ranks := map[string]float64{}
	for k, v := range snap.Ranks {
		if _, known := techs[k]; !known || v < 0 {
			return nil, ErrInvalid
		}
		ranks[k] = v
	}
	foes := make([]*Foe, len(snap.Foes))
	foeByID := make(map[int]*Foe, len(snap.Foes))
	for i, sf := range snap.Foes {
		et, known := bestiary[sf.Kind]
		if !known {
			return nil, ErrInvalid
		}
		var lg *lunge
		if sf.Lunge != nil {
			if sf.Lunge.Remaining <= 0 {
				return nil, ErrInvalid
			}
			lg = &lunge{Point: sf.Lunge.Point, remaining: sf.Lunge.Remaining, damage: sf.Lunge.Damage, radius: sf.Lunge.Radius}
		}
		f := &Foe{
			FoeState:  sf.FoeState,
			Point:     sf.Point,
			ID:        sf.ID,
			Kind:      sf.Kind,
			HP:        sf.HP,
			MaxHp:     sf.MaxHP,
			Age:       sf.Age,
			Seed:      sf.Seed,
			Flash:     sf.Flash,
			Next:      sf.Next,
			Tuning:    tuning{Tier: sf.Tuning.Tier, eliteHp: sf.Tuning.EliteHP, bossHp: sf.Tuning.BossHP, speed: sf.Tuning.Speed, reach: sf.Tuning.Reach, cadence: sf.Tuning.Cadence, tell: sf.Tuning.Tell, impact: sf.Tuning.Impact, recovery: sf.Tuning.Recovery},
			arrived:   sf.Arrived,
			ringHit:   sf.RingHit,
			pagedHit:  sf.PagedHit,
			dashX:     sf.DashX,
			dashY:     sf.DashY,
			committed: sf.Committed,
			pattern:   sf.Pattern,
			lunge:     lg,
			data:      et,
		}
		foes[i] = f
		foeByID[f.ID] = f
	}
	majors := make([]*Foe, 0, len(snap.Majors))
	for _, id := range snap.Majors {
		f, exists := foeByID[id]
		if !exists {
			return nil, ErrInvalid
		}
		majors = append(majors, f)
	}
	shots := make([]*Shot, len(snap.Shots))
	for i, ss := range snap.Shots {
		shots[i] = &Shot{
			Point:  ss.Point,
			ID:     ss.ID,
			VX:     ss.VX,
			VY:     ss.VY,
			Whale:  ss.Whale,
			life:   ss.Life,
			damage: ss.Damage,
			passes: ss.Passes,
			hits:   restoreHitMap(ss.Hits),
		}
	}
	drops := make([]*Pickup, len(snap.Drops))
	for i, sd := range snap.Drops {
		drops[i] = &Pickup{Point: sd.Point, ID: sd.ID, Kind: sd.Kind, Value: sd.Value, pulling: sd.Pulling, netWait: sd.NetWait}
	}
	cargo := make([]*Pickup, len(snap.Cargo))
	for i, sc := range snap.Cargo {
		if !slices.Contains(cargoKinds, sc.Kind) {
			return nil, ErrInvalid
		}
		cargo[i] = &Pickup{Point: sc.Point, ID: sc.ID, Kind: sc.Kind, Value: sc.Value, pulling: sc.Pulling, netWait: sc.NetWait}
	}
	hazards := make([]*Hazard, len(snap.Hazards))
	for i, sh := range snap.Hazards {
		if c := sh.Cue; c != nil && c.Kind == "basket" && c.Pivot == nil {
			return nil, ErrInvalid
		}
		var ld *float64
		if sh.Lead != nil {
			v := *sh.Lead
			ld = &v
		}
		hazards[i] = &Hazard{
			Cue:     sh.Cue,
			Point:   sh.Point,
			Shape:   sh.Shape,
			Ink:     sh.Ink,
			TX:      sh.TX,
			TY:      sh.TY,
			Radius:  sh.Radius,
			Inner:   sh.Inner,
			Delay:   sh.Delay,
			Warning: sh.Warning,
			Fired:   sh.Fired,
			Gate:    cloneGate(sh.Gate),
			Owner:   sh.Owner,
			damage:  sh.Damage,
			lead:    ld,
		}
	}
	var contractCopy *Contract
	if snap.Contract != nil {
		if !slices.Contains(contractKinds, snap.Contract.Kind) && !(snap.Mode == "escort" && snap.Contract.Kind == "shiprepair") {
			return nil, ErrInvalid
		}
		cp := *snap.Contract
		contractCopy = &cp
	}
	orders := make([]order, len(snap.Orders))
	for i, so := range snap.Orders {
		if _, known := bestiary[so.Kind]; !known || so.Watch < 1 {
			return nil, ErrInvalid
		}
		orders[i] = order{kind: so.Kind, at: so.At, watch: so.Watch}
	}
	for _, k := range snap.CargoBag {
		if !slices.Contains(cargoKinds, k) {
			return nil, ErrInvalid
		}
	}
	return &Run{
		VoyageState:    snap.Voyage,
		ticks:          snap.Ticks,
		Mode:           snap.Mode,
		Phase:          snap.Phase,
		Player:         snap.Player,
		Heading:        snap.Heading,
		DashFrom:       snap.DashFrom,
		dashDirection:  snap.DashDirection,
		Viewport:       snap.Viewport,
		Ranks:          ranks,
		Foes:           foes,
		majors:         majors,
		Shots:          shots,
		Drops:          drops,
		Cargo:          cargo,
		Hazards:        hazards,
		Contract:       contractCopy,
		BossesDown:     snap.BossesDown,
		ElitesDown:     snap.ElitesDown,
		Dodges:         snap.Dodges,
		Winner:         snap.Winner,
		HP:             snap.HP,
		MaxHp:          snap.MaxHP,
		Time:           snap.Time,
		XP:             snap.XP,
		Level:          snap.Level,
		Kills:          snap.Kills,
		Score:          snap.Score,
		Facing:         snap.Facing,
		Moving:         snap.Moving,
		Hurt:           snap.Hurt,
		ImpactLeft:     snap.ImpactLeft,
		ImpactAngle:    snap.ImpactAngle,
		HPLost:         snap.HPLost,
		ChargeGlow:     snap.ChargeGlow,
		Pulse:          snap.Pulse,
		Angle:          snap.Angle,
		DashLeft:       snap.DashLeft,
		DashRecharge:   snap.DashRecharge,
		Overdrive:      snap.Overdrive,
		ThinkMeter:     snap.ThinkMeter,
		ThinkLeft:      snap.ThinkLeft,
		LootTime:       snap.LootTime,
		BannerTime:     snap.BannerTime,
		ImpactGuarded:  snap.ImpactGuarded,
		DashCharges:    snap.DashCharges,
		LootNotice:     snap.LootNotice,
		Banner:         snap.Banner,
		Choices:        slices.Clone(snap.Choices),
		route:          rt,
		orders:         orders,
		nextOrder:      snap.NextOrder,
		footsteps:      slices.Clone(snap.Footsteps),
		sampleIn:       snap.SampleIn,
		strideFraction: snap.StrideFraction,
		spawnIn:        snap.SpawnIn,
		escortFraction: snap.EscortFraction,
		heavyAt:        snap.HeavyAt,
		nextDrillAt:    snap.NextDrillAt,
		drillTurn:      snap.DrillTurn,
		nextHeavy:      snap.NextHeavy,
		fireIn:         snap.FireIn,
		chainIn:        snap.ChainIn,
		extraPower:     snap.ExtraPower,
		contractIn:     snap.ContractIn,
		barkLeft:       snap.BarkLeft,
		shotsFired:     snap.ShotsFired,
		serial:         snap.Serial,
		visualID:       snap.VisualID,
		cargoIn:        snap.CargoIn,
		sinceRepair:    snap.SinceRepair,
		contractTurn:   snap.ContractTurn,
		milestone:      snap.Milestone,
		hurtBarks:      snap.HurtBarks,
		cargoBag:       slices.Clone(snap.CargoBag),
		dashHits:       restoreHitMap(snap.DashHits),
		crossed:        snap.Crossed,
		dodged:         snap.Dodged,
		rng:            snap.RNG,
	}, nil
}
