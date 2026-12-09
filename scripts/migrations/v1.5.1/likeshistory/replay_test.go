package likeshistory

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/internal/game/likes/engine"
	"github.com/waiting-here/NonbiriAPI/internal/game/randomness"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory/presets"
	"testing"
)

func TestReplayStoredLikesConsumesExactlyAuthenticatedRandomDraws(t *testing.T) {
	reg, err := NewRules()
	if err != nil {
		t.Fatal(err)
	}
	c, err := presets.PriorBalance.Public("standard")
	if err != nil {
		t.Fatal(err)
	}
	r := reg.history[c.ContentHash]
	mode := "standard"
	h := "H02"
	enc := func(value any) json.RawMessage {
		t.Helper()
		b, err := duel.Encode(value)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	before, err := r.Create(mode, [2]json.RawMessage{enc(engine.Selection{Role: "Claude", Harness: &h, Skills: []string{"CLA01", "CLA23"}}), enc(engine.Selection{Role: "GLM", Skills: []string{"PUB01"}})})
	if err != nil {
		t.Fatal(err)
	}
	a, b := engine.EmptyPlan(), engine.EmptyPlan()
	a.Main = &engine.Choice{SkillID: "CLA23"}
	b.Main = &engine.Choice{SkillID: "PUB01"}
	actions := [2]json.RawMessage{enc(map[string]any{"kind": "plan", "plan": a}), enc(map[string]any{"kind": "plan", "plan": b})}
	proof, err := randomness.New("likes", "synthetic-retired-round", mode+"/"+c.ContentHash, bytes.NewReader(bytes.Repeat([]byte{42}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	stream, err := proof.Stream("round/1")
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := r.ResolveWithRandom(mode, before, actions, func(n int) (int, error) { x, err := stream.Uint64n(uint64(n)); return int(x), err })
	if err != nil {
		t.Fatal(err)
	}
	p := proof.Public(true)
	samples, err := base64.StdEncoding.DecodeString(p.Streams[0].Samples)
	if err != nil || len(samples) == 0 {
		t.Fatal("expected sampled effect", err)
	}
	row := duel.CompletedRound{Round: 1, Before: before, After: resolved.State, Facts: resolved.Record}
	if err := r.ReplayStoredRound(mode, row, actions, samples, true); err != nil {
		t.Fatal(err)
	}
	// The oldest layout retained normalized round plans and draw ordinals alone.
	if err := r.ReplayStoredRound(mode, row, [2]json.RawMessage{}, nil, false); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]byte{samples[:len(samples)-16], append(bytes.Clone(samples), samples[:16]...)} {
		if r.ReplayStoredRound(mode, row, actions, bad, true) == nil {
			t.Fatal("incorrect proof length accepted")
		}
	}
	bad := bytes.Clone(samples)
	bad[15] ^= 1
	if r.ReplayStoredRound(mode, row, actions, bad, true) == nil {
		t.Fatal("different authenticated draw accepted")
	}
}
