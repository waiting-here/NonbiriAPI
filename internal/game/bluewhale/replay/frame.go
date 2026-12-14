//go:build wasip1

package replay

import (
	"encoding/binary"
	"encoding/json"
	"maps"
	"math"
	"slices"
)

// The renderer reads entity coordinates at display precision. Simulation always
// keeps float64 positions. Stable IDs preserve interpolation across frames.
var enemyIndices = func() map[string]int {
	m := map[string]int{}
	for i, k := range slices.Sorted(maps.Keys(bestiary)) {
		m[k] = i
	}
	return m
}()

type mailView struct {
	ID   int      `json:"id"`
	Mail *mailbag `json:"mail"`
}

func (r *Run) EnableVisuals() { r.visual = true }
func (r *Run) Frame(dst []byte) []byte {
	header := struct {
		*Run
		CanCutCable bool          `json:"canCutCable"`
		Venting     float64       `json:"venting"`
		ShieldWaves []shieldFront `json:"shieldWaves"`
		MailFish    *mailView     `json:"mailFish"`
		Needed      float64       `json:"needed"`
		Power       float64       `json:"power"`
		Difficulty  float64       `json:"difficulty"`
		ResultScore int           `json:"resultScore"`
		NextBoss    string        `json:"nextBoss"`
		WarningZone int           `json:"warningZone"`
		InkStatus   string        `json:"inkStatus"`
		DarkInk     []int         `json:"darkInk"`
		LightInk    []int         `json:"lightInk"`
		InkCells    bool          `json:"inkCells,omitempty"`
	}{Run: r, CanCutCable: r.canCutCable(), Venting: r.venting(), Needed: r.needed(), Power: r.power(), WarningZone: -1, ResultScore: r.resultScore(), DarkInk: []int{}, LightInk: []int{}}
	header.Difficulty = r.difficulty()
	if r.Mode == "bossrush" && r.BossesDown < len(r.BossOrder) {
		header.NextBoss = r.BossOrder[r.BossesDown]
	}
	if r.Challenge >= 5 && cycleAt(r.Time+tideWarning) > r.TideCycle {
		header.WarningZone = r.NextZone
	}
	for _, w := range r.ShieldWaves {
		header.ShieldWaves = append(header.ShieldWaves, w.shieldFront)
	}
	if f := r.mailFish(); f != nil {
		header.MailFish = &mailView{ID: f.ID, Mail: f.Mail}
	}
	for k, c := range r.InkCells {
		if c == 2 {
			header.DarkInk = append(header.DarkInk, k)
		} else {
			header.LightInk = append(header.LightInk, k)
		}
	}
	switch r.ground() {
	case 1:
		header.InkStatus = "锁定"
	case 0:
		if r.InkLoad > 0 {
			header.InkStatus = "排墨"
		}
	case 2:
		if !r.crossed && r.InkLoad >= 100 {
			header.InkStatus = "掉血"
		}
	}
	meta, err := json.Marshal(header)
	if err != nil {
		panic(err)
	}
	dst = binary.LittleEndian.AppendUint32(dst[:0], uint32(len(meta)))
	dst = append(dst, meta...)
	numbers := func(values ...float64) {
		for _, v := range values {
			dst = binary.LittleEndian.AppendUint32(dst, math.Float32bits(float32(v)))
		}
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Foes)))
	for _, f := range r.Foes {
		numbers(float64(f.ID), float64(enemyIndices[f.Kind]), f.X, f.Y, f.HP, f.MaxHp, f.Age, f.Seed, f.Flash, f.Next, float64(f.Tuning.Tier), f.Exposed, f.Shield, f.Frenzy, f.committed, choose(f.lunge != nil, 1., 0.), choose(f.EscortRole != "", 1., 0.), tickDown(f.FlashShieldUntil, r.Time), f.waveState())
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Shots)))
	for _, s := range r.Shots {
		numbers(float64(s.ID), s.X, s.Y, s.VX, s.VY, choose(s.Whale, 1., 0.))
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Drops)))
	for _, d := range r.Drops {
		numbers(float64(d.ID), d.X, d.Y, d.Value, float64(d.Tier))
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Cargo)))
	for _, d := range r.Cargo {
		numbers(float64(d.ID), d.X, d.Y, float64(slices.Index(cargoKinds, d.Kind)), tickDown(d.expiresAt, r.Time))
	}
	r.Sounds = r.Sounds[:0]
	return dst
}
