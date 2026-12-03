package lakenotes

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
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
	c, err := decodeFixtureCast(castStorageVersion, barbedPriorRulesID, saved.Cast)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestCheckpointEncodePreservesReleasedBytes(t *testing.T) {
	c := storedPlayingCast(t)
	c.Snapshot.Fourth = `quote" and backslash\ <>&`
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
		got, err := encodeStoredCast(item)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("%s: encoding differs from released format: %v", phase, err)
		}
		back, err := decodeStoredCast(castStorageVersion, rules.RulesID, got)
		if err != nil || !reflect.DeepEqual(back, item) || !math.Signbit(back.CurrentMissTime) {
			t.Fatal(phase, err, back)
		}
	}
	c.Snapshot.Effects.EpicWeight = math.NaN()
	if _, err := encodeStoredCast(c); err == nil {
		t.Fatal("nonfinite effect reached storage")
	}
}

func BenchmarkPlayingCheckpoint(b *testing.B) {
	c := storedPlayingCast(b)
	raw, err := rules.EncodeCast(c)
	if err != nil {
		b.Fatal(err)
	}
	b.Run("encode", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := encodeStoredCast(c); err != nil {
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
		{"too large", append(bytes.Repeat([]byte{' '}, 65536), raw...), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want, sourceErr := decodeFixtureCast(castStorageVersion, rules.RulesID, tc.input)
			if (sourceErr == nil) != tc.valid {
				t.Fatalf("unexpected migration result: %v", sourceErr)
			}
			if sourceErr != nil {
				return
			}
			raw, err := rules.EncodeCast(want)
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
