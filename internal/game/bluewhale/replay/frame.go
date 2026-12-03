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

func (r *Run) Frame(dst []byte) []byte {
	header := struct {
		*Run
		NextOrder int     `json:"nextOrder"`
		Needed    float64 `json:"needed"`
		Power     float64 `json:"power"`
	}{r, r.nextOrder, r.needed(), r.power()}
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
		numbers(float64(f.ID), float64(enemyIndices[f.Kind]), f.X, f.Y, f.HP, f.MaxHp, f.Age, f.Seed, f.Flash, f.Next, float64(f.Tuning.Tier))
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Shots)))
	for _, s := range r.Shots {
		numbers(float64(s.ID), s.X, s.Y, s.VX, s.VY, choose(s.Whale, 1., 0.))
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Drops)))
	for _, d := range r.Drops {
		numbers(float64(d.ID), d.X, d.Y, d.Value)
	}
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(r.Cargo)))
	for _, d := range r.Cargo {
		numbers(float64(d.ID), d.X, d.Y, float64(slices.Index(cargoKinds, d.Kind)))
	}
	r.Sounds = r.Sounds[:0]
	return dst
}
