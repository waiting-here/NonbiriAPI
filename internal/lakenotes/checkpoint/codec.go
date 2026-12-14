// Package checkpoint stores the fixed-shape state of a lake encounter.
// This format is internal to the database. HTTP, export and replays keep JSON.
package checkpoint

import (
	"encoding/binary"
	"hash/crc32"
	"math"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

const (
	Version = 3
	maxSize = 65536
)

// The outer row stores the full rules identity and version. Bind both to the
// checksum so a snapshot cannot silently acquire the rules of a different row.
var crcTable = crc32.MakeTable(crc32.Castagnoli)
var formatCRC = crc32.Update(crc32.Checksum([]byte(rules.RulesID), crcTable), crcTable, []byte{Version})

func Encode(c rules.Cast) ([]byte, error) {
	if err := rules.ValidateCast(c); err != nil {
		return nil, err
	}
	w := wire{data: make([]byte, 0, 448)}
	w.cast(&c)
	if w.bad || len(w.data) > maxSize-4 {
		return nil, rules.ErrInvalid
	}
	return binary.LittleEndian.AppendUint32(w.data, crc32.Update(formatCRC, crcTable, w.data)), nil
}

func Decode(raw []byte) (rules.Cast, error) {
	if len(raw) < 4 || len(raw) > maxSize {
		return rules.Cast{}, rules.ErrInvalid
	}
	data := raw[:len(raw)-4]
	if crc32.Update(formatCRC, crcTable, data) != binary.LittleEndian.Uint32(raw[len(data):]) {
		return rules.Cast{}, rules.ErrInvalid
	}
	r := wire{data: data, reading: true}
	c := rules.Cast{RulesID: rules.RulesID}
	r.cast(&c)
	if r.bad || len(r.data) != 0 {
		return rules.Cast{}, rules.ErrInvalid
	}
	if err := rules.ValidateCast(c); err != nil {
		return rules.Cast{}, err
	}
	return c, nil
}

// One field order for both directions, independent of Go layout and JSON tags.
// A change to this order requires an offline conversion, even if an old field
// is unused. Floating-point values must round-trip bit for bit for simulation.
type wire struct {
	data         []byte
	reading, bad bool
}

func (w *wire) cast(c *rules.Cast) {
	s := &c.Snapshot
	w.integer(&s.FollowHooks)
	w.text(&s.First, &s.Second, &s.Third, &s.Fourth)
	w.integer(&s.Level)
	w.flag(&s.HadCaught)
	w.text(&s.Rod, &s.Bait, &s.Location)
	e := &s.Effects
	w.floats(&e.BarHeight, &e.Acceleration, &e.ProgressGain, &e.ProgressLoss, &e.RareWeight, &e.LegendWeight, &e.BottomBounce)
	w.integer(&e.BarbedCount)
	w.integer(&e.QualityBonus)
	w.floats(&e.SpinnerSeconds)
	w.flag(&e.Sonar)
	w.floats(&e.BiteDelay, &e.EpicWeight, &e.FishSpeed, &s.BarHeight)

	p := &c.Plan
	w.floats(&p.WaitSeconds)
	w.natural(&p.BiteTick)
	w.natural(&p.BiteDay)
	w.floats(&p.BiteClockMinutes)
	w.text(&p.Debris, &p.FishKind)
	w.integer(&p.Length)
	ch := &p.Challenge
	w.floats(&p.SizeFactor, &ch.Difficulty, &ch.FishSpeed, &ch.Tempo, &ch.Gain, &ch.Loss)
	if present(w, &p.TreasureY) {
		w.floats(p.TreasureY)
	}

	w.text(&c.Phase)
	w.flag(&c.Paused)
	w.natural(&c.Tick)
	w.flag(&c.Held)
	w.floats(&c.BitePreparationRemaining, &c.WaitRemaining, &c.BarY, &c.BarVelocity, &c.Progress)
	w.flag(&c.WasHit)
	w.floats(&c.Elapsed, &c.HitTime, &c.EffectiveTime, &c.CurrentMissTime, &c.LongestMissTime)
	if present(w, &c.Fish) {
		f := c.Fish
		w.integer(&f.DartDirection)
		w.floats(&f.ReverseRemaining, &f.Position, &f.Y, &f.Speed, &f.Target, &f.Drift)
	}
	if present(w, &c.Treasure) {
		w.floats(&c.Treasure.Y, &c.Treasure.Progress)
		w.flag(&c.Treasure.Secured)
	}
	state := uint64(c.Motion.State)
	w.natural(&state)
	if state > math.MaxUint32 {
		w.bad = true
	}
	c.Motion.State = uint32(state)
	w.natural(&c.Motion.DrawCount)
	if present(w, &c.Result) {
		r := c.Result
		w.flag(&r.Success)
		w.flag(&r.Perfect)
		w.integer(&r.Quality)
		w.integer(&r.XP)
		w.flag(&r.Overflow)
		w.integer(&r.CatchValue)
		w.text(&r.Debris)
	}
	if present(w, &c.Reward) {
		w.integer(&c.Reward.Coins)
		w.text(&c.Reward.Bait)
		w.integer(&c.Reward.Count)
	}
}

func present[T any](w *wire, v **T) bool {
	has := *v != nil
	w.flag(&has)
	if w.reading && has {
		*v = new(T)
	}
	return has
}

func (w *wire) flag(v *bool) {
	if w.reading {
		if len(w.data) == 0 || w.data[0] > 1 {
			w.bad = true
			return
		}
		*v = w.data[0] == 1
		w.data = w.data[1:]
	} else if *v {
		w.data = append(w.data, 1)
	} else {
		w.data = append(w.data, 0)
	}
}

func (w *wire) natural(v *uint64) {
	if !w.reading {
		w.data = binary.AppendUvarint(w.data, *v)
		return
	}
	n, size := binary.Uvarint(w.data)
	if size <= 0 || (size > 1 && w.data[size-1] == 0) {
		w.bad = true
		return
	}
	*v = n
	w.data = w.data[size:]
}

func (w *wire) integer(v *int) {
	if !w.reading {
		w.data = binary.AppendVarint(w.data, int64(*v))
		return
	}
	n, size := binary.Varint(w.data)
	if size <= 0 || (size > 1 && w.data[size-1] == 0) || int64(int(n)) != n {
		w.bad = true
		return
	}
	*v = int(n)
	w.data = w.data[size:]
}

func (w *wire) text(values ...*string) {
	for _, v := range values {
		n := uint64(len(*v))
		w.natural(&n)
		if w.reading {
			if n > uint64(len(w.data)) || !utf8.Valid(w.data[:n]) {
				w.bad = true
				return
			}
			*v = string(w.data[:n])
			w.data = w.data[n:]
		} else {
			if !utf8.ValidString(*v) || n > maxSize {
				w.bad = true
				return
			}
			w.data = append(w.data, (*v)...)
		}
	}
}

func (w *wire) floats(values ...*float64) {
	for _, v := range values {
		if w.reading {
			if len(w.data) < 8 {
				w.bad = true
				return
			}
			*v = math.Float64frombits(binary.LittleEndian.Uint64(w.data))
			w.data = w.data[8:]
		} else {
			w.data = binary.LittleEndian.AppendUint64(w.data, math.Float64bits(*v))
		}
		if math.IsNaN(*v) || math.IsInf(*v, 0) {
			w.bad = true
			return
		}
	}
}
