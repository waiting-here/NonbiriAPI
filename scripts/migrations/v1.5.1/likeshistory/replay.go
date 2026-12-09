package likeshistory

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"reflect"

	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/internal/game/likes/engine"
)

func (*selectedRules) SameStoredState(a, b json.RawMessage) bool {
	if bytes.Equal(a, b) {
		return true
	}
	var x, y engine.State
	return duel.Decode(a, &x) == nil && duel.Decode(b, &y) == nil && reflect.DeepEqual(x, y)
}

func (*selectedRules) SameStartEvents(a, b json.RawMessage) bool {
	if bytes.Equal(a, b) {
		return true
	}
	var x, y []engine.Event
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}

// ReplayStoredRound consumes the historical draw tape. No entropy is generated.
// Seeded sessions additionally require exactly the authenticated draws in their round stream.
func (r *selectedRules) ReplayStoredRound(mode string, row duel.CompletedRound, actions [2]json.RawMessage, samples []byte, seeded bool) error {
	var saved engine.RoundRecord
	if duel.Decode(row.Facts, &saved) != nil || saved.Round != int64(row.Round) {
		return duel.ErrInvariant
	}
	absent := func(raw json.RawMessage) bool { return len(raw) == 0 || string(raw) == "null" }
	if absent(actions[0]) != absent(actions[1]) {
		return duel.ErrInvariant
	}
	for seat := range 2 {
		type action struct {
			Kind string       `json:"kind"`
			Plan *engine.Plan `json:"plan"`
		}
		if absent(actions[seat]) {
			var err error
			actions[seat], err = duel.Encode(action{Kind: "plan", Plan: &saved.Plans[seat]})
			if err != nil {
				return err
			}
		} else {
			var a action
			if duel.Decode(actions[seat], &a) != nil || a.Kind != "plan" || a.Plan == nil || !reflect.DeepEqual(*a.Plan, saved.Plans[seat]) {
				return duel.ErrInvariant
			}
		}
	}
	if seeded && len(samples) != 16*len(saved.Draws) {
		return duel.ErrInvariant
	}
	count := 0
	pick := func(bound int) (int, error) {
		if count >= len(saved.Draws) {
			return 0, duel.ErrInvariant
		}
		d := saved.Draws[count]
		if d.CandidateCount != bound || d.Index < 0 || d.Index >= bound {
			return 0, duel.ErrInvariant
		}
		if seeded && (binary.BigEndian.Uint64(samples[16*count:]) != uint64(bound) || binary.BigEndian.Uint64(samples[16*count+8:]) != uint64(d.Index)) {
			return 0, duel.ErrInvariant
		}
		count++
		return d.Index, nil
	}
	next, err := r.ResolveWithRandom(mode, row.Before, actions, pick)
	if err != nil || next.Round != row.Round || count != len(saved.Draws) || !r.SameStoredState(next.State, row.After) {
		return duel.ErrInvariant
	}
	var got engine.RoundRecord
	if duel.Decode(next.Record, &got) != nil {
		return duel.ErrInvariant
	}
	if !reflect.DeepEqual(got, saved) {
		return duel.ErrInvariant
	}
	return nil
}
