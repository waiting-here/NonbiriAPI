package duel

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/game/randomness"
)

type likesRoundAudit interface {
	SameStoredState(json.RawMessage, json.RawMessage) bool
	SameStartEvents(json.RawMessage, json.RawMessage) bool
	ReplayStoredRound(string, CompletedRound, [2]json.RawMessage, []byte, bool) error
}
type likesReplay struct {
	verifier likesRoundAudit
	last     json.RawMessage
	round    int
	// nil for records created before the verifiable-randomness release.
	streams map[int][]byte
}

func beginLikesReplay(ctx context.Context, tx *sql.Tx, v sessionRecord) (*likesReplay, error) {
	verify, ok := v.rules.(likesRoundAudit)
	if !ok {
		return nil, ErrInvariant
	}
	// Match creation binds the ordered pair of saved loadouts to the initial state.
	initial, err := v.rules.Create(v.Mode, [2]json.RawMessage{v.Seats[0].Loadout, v.Seats[1].Loadout})
	if err != nil || !verify.SameStoredState(initial, v.Initial) {
		return nil, ErrInvariant
	}
	replay := &likesReplay{verifier: verify, last: v.Initial}
	proof, err := randomness.PublicTx(ctx, tx, "likes", v.ID, true)
	if err != nil {
		return nil, err
	}
	if proof == nil {
		return replay, nil
	}
	if proof.Rules != v.Mode+"/"+v.Terms.ContentHash {
		return nil, ErrInvariant
	}
	replay.streams = map[int][]byte{}
	hasSeats := false
	for _, stream := range proof.Streams {
		raw, err := base64.StdEncoding.Strict().DecodeString(stream.Samples)
		if err != nil {
			return nil, ErrInvariant
		}
		if stream.Label == "seat-order" {
			if len(raw) != 16 || binary.BigEndian.Uint64(raw) != 2 {
				return nil, ErrInvariant
			}
			hasSeats = true
			continue
		}
		label, ok := strings.CutPrefix(stream.Label, "round/")
		n, err := strconv.Atoi(label)
		if !ok || err != nil || n < 1 || strconv.Itoa(n) != label {
			return nil, ErrInvariant
		}
		replay.streams[n] = raw
	}
	if !hasSeats {
		return nil, ErrInvariant
	}
	return replay, nil
}
func (r *likesReplay) checkBefore(v sessionRecord, n int, before, start json.RawMessage) error {
	if r.round == 0 {
		if n != 1 || !r.verifier.SameStoredState(r.last, before) || len(start) > 0 && string(start) != "null" {
			return ErrInvariant
		}
		return nil
	}
	state, events, err := v.rules.Begin(v.Mode, r.last)
	if err != nil || n != r.round+1 || !r.verifier.SameStoredState(state, before) || !r.verifier.SameStartEvents(events, start) {
		return ErrInvariant
	}
	return nil
}
func (r *likesReplay) checkRound(v sessionRecord, row roundRecord) error {
	if err := r.checkBefore(v, row.Round, row.Before, row.StartEvents); err != nil {
		return err
	}
	samples, exists := r.streams[row.Round]
	if r.streams != nil && !exists {
		return ErrInvariant
	}
	if err := r.verifier.ReplayStoredRound(v.Mode, CompletedRound{Round: row.Round, Before: row.Before, After: row.After, Facts: row.Facts}, row.Actions, samples, r.streams != nil); err != nil {
		return err
	}
	delete(r.streams, row.Round)
	r.round = row.Round
	r.last = row.After
	return nil
}
func (r *likesReplay) finish(v sessionRecord) error {
	if len(r.streams) != 0 {
		return ErrInvariant
	}
	if r.round == v.Round {
		if !r.verifier.SameStoredState(r.last, v.Payload.Rules) {
			return ErrInvariant
		}
		return nil
	}
	return r.checkBefore(v, v.Round, v.Payload.Rules, v.Payload.RoundStartEvents)
}
