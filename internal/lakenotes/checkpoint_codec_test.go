package lakenotes

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"

	storedcheckpoint "github.com/waiting-here/NonbiriAPI/internal/lakenotes/checkpoint"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.0/migration"
)

func storedPlayingCast(t testing.TB) rules.Cast {
	t.Helper()
	raw, err := os.ReadFile("testdata/barbed-cast.json")
	if err != nil {
		t.Fatal(err)
	}
	var saved struct{ Cast json.RawMessage }
	if err = json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	c, err := decodeFixtureCast(2, barbedPriorRulesID, saved.Cast)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestCompactCheckpointsPreserveReleasedState(t *testing.T) {
	c := storedPlayingCast(t)
	c.Snapshot.Fourth = "quote\" and backslash\\ <>& 湖\u2028\u2029\x00"
	c.CurrentMissTime = math.Copysign(0, -1)
	for _, phase := range []string{"playing", "waiting", "failed"} {
		item := c
		item.Phase = phase
		switch phase {
		case "waiting":
			item.Tick = 0
			item.WaitRemaining = item.Plan.WaitSeconds
			item.Fish, item.Treasure = nil, nil
		case "failed":
			item.Held = false
			item.Result = &rules.TerminalResult{}
		}
		want, err := rules.EncodeCast(item)
		if err != nil {
			t.Fatal(phase, err)
		}
		got, err := storedcheckpoint.Encode(item)
		if err != nil || len(got)*2 >= len(want) {
			t.Fatalf("%s: stored %d of %d bytes: %v", phase, len(got), len(want), err)
		}
		back, err := decodeStoredCast(castStorageVersion, rules.RulesID, got)
		if err != nil || !reflect.DeepEqual(back, item) || !math.Signbit(back.CurrentMissTime) {
			t.Fatal(phase, err, back)
		}
	}
	c.Snapshot.Effects.EpicWeight = math.NaN()
	if _, err := storedcheckpoint.Encode(c); err == nil {
		t.Fatal("nonfinite effect reached storage")
	}
}

func TestCheckpointPreservesExactMachineIntegers(t *testing.T) {
	c := storedPlayingCast(t)
	c.Phase, c.Tick, c.WaitRemaining = "waiting", 0, c.Plan.WaitSeconds
	c.Fish, c.Treasure, c.Plan.TreasureY = nil, nil, nil
	c.Snapshot.HadCaught = true
	c.Plan.FishKind, c.Plan.Debris = "", "driftwood"
	for _, length := range []int{math.MaxInt, math.MinInt} {
		c.Plan.Length = length // Unused for debris encounters.
		got, err := storedcheckpoint.Encode(c)
		if err != nil {
			t.Fatal(err)
		}
		back, err := storedcheckpoint.Decode(got)
		if err != nil || back.Plan.Length != length {
			t.Fatal("lost exact integer", length, back.Plan.Length, err)
		}
	}
}

func BenchmarkPlayingCheckpoint(b *testing.B) {
	c := storedPlayingCast(b)
	raw, err := storedcheckpoint.Encode(c)
	if err != nil {
		b.Fatal(err)
	}
	b.Run("encode", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := storedcheckpoint.Encode(c); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("decode", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := decodeStoredCast(castStorageVersion, rules.RulesID, raw); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func TestOfflineCancelledCastProjection(t *testing.T) {
	c := storedPlayingCast(t)
	c.Paused, c.Held = true, false
	for _, phase := range []string{"playing", "waiting"} {
		if phase == "waiting" {
			c.Phase, c.Tick, c.WaitRemaining = phase, 0, c.Plan.WaitSeconds
			c.Fish, c.Treasure = nil, nil
		}
		raw, err := rules.EncodeCast(c)
		if err != nil {
			t.Fatal(err)
		}
		prior := bytes.Replace(raw, []byte(rules.RulesID), []byte(barbedPriorRulesID), 1)
		marker := []byte(`"phase":"` + phase + `"`)
		for _, b := range [][]byte{prior, bytes.Replace(prior, marker, []byte(`"phase":"cancelled"`), 1)} {
			got, err := migration.DecodeSourceLakeCast(2, barbedPriorRulesID, "cancelled", c.Tick, b)
			want := c
			want.Snapshot.FollowHooks = want.Snapshot.Effects.BarbedCount
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatal("archived encounter changed", phase, err)
			}
		}
		escaped := bytes.Replace(prior, marker, []byte(`"phase":"cancel\u006ced"`), 1)
		if _, err := migration.DecodeSourceLakeCast(2, barbedPriorRulesID, "cancelled", c.Tick, escaped); err == nil {
			t.Fatal("accepted a cancellation marker the released converter rejects")
		}
		if _, err := migration.DecodeSourceLakeCast(2, barbedPriorRulesID, "cancelled", c.Tick+1, prior); err == nil {
			t.Fatal("accepted a different archived tick")
		}
	}
}

func TestOfflineConversionNormalizesAcceptedCheckpointVariants(t *testing.T) {
	c := storedPlayingCast(t)
	raw, err := rules.EncodeCast(c)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	longString := func(ch byte) []byte {
		const marker = "projection-test-marker"
		item := c
		item.Snapshot.Fourth = marker
		b, err := rules.EncodeCast(item)
		if err != nil {
			t.Fatal(err)
		}
		return bytes.Replace(b, []byte(marker), bytes.Repeat([]byte{ch}, 12000), 1)
	}
	alter := func(key, newKey, value string) []byte {
		t.Helper()
		changed := make(map[string]json.RawMessage, len(fields))
		for k, v := range fields {
			changed[k] = v
		}
		delete(changed, key)
		changed[newKey] = json.RawMessage(value)
		b, err := json.Marshal(changed)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	for _, tc := range []struct {
		name  string
		input []byte
		valid bool
	}{
		{"escaped field and prefix", bytes.Replace(raw, []byte(`"barY":"f64:`), []byte(`"bar\u0059":"\u006664:`), 1), true},
		{"escaped nonnumeric tag", alter("", "future", `{"progress":"\u006664:0000000000000000"}`), true},
		{"unknown invalid nested float", alter("", "future", `[{"progress":0}]`), false},
		{"case folded old number", alter("barY", "BarY", "0.5"), true},
		{"case folded binary string", alter("barY", "BarY", `"f64:000000000000e03f"`), false},
		{"negative zero tick", alter("tick", "tick", "-0"), false},
		{"null float", alter("progress", "progress", "null"), false},
		{"nonfinite", alter("progress", "progress", `"f64:000000000000f87f"`), false},
		{"uppercase", alter("progress", "progress", `"f64:000000000000E03F"`), false},
		{"case folded identity", alter("rules_id", "Rules_ID", string(fields["rules_id"])), false},
		{"large projection fits", longString('x'), true},
		{"HTML escaping exceeds projection limit", longString('<'), false},
		{"too large", append(bytes.Repeat([]byte{' '}, 65536), raw...), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want, sourceErr := decodeFixtureCast(2, rules.RulesID, tc.input)
			if (sourceErr == nil) != tc.valid {
				t.Fatalf("unexpected migration result: %v", sourceErr)
			}
			if sourceErr != nil {
				return
			}
			raw, err := storedcheckpoint.Encode(want)
			if err != nil {
				t.Fatal(err)
			}
			got, err := decodeStoredCast(castStorageVersion, rules.RulesID, raw)
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("converted checkpoint did not round trip: %v", err)
			}
		})
	}
}

func TestCheckpointRejectsDamageAndTrailingData(t *testing.T) {
	raw, err := storedcheckpoint.Encode(storedPlayingCast(t))
	if err != nil {
		t.Fatal(err)
	}
	for i := range raw {
		if _, err := storedcheckpoint.Decode(raw[:i]); err == nil {
			t.Fatal("truncated at", i)
		}
		raw[i] ^= 1
		if _, err := storedcheckpoint.Decode(raw); err == nil {
			t.Fatal("corrupt byte", i)
		}
		raw[i] ^= 1
	}
	if _, err := storedcheckpoint.Decode(append(raw, 0)); err == nil {
		t.Fatal("trailing data")
	}
}
