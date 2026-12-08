package config

import (
	"encoding/json"
	"testing"
)

func TestRewardBands(t *testing.T) {
	s, err := Compile(nil)
	if err != nil {
		t.Fatal(err)
	}
	var total int64
	for mode, want := range map[string][]int64{
		"express": {1000, 200, 200, 200, 600, 600, 600, 600, 1000, 1000, 1000},
		"voyage":  {5000, 1000, 1000, 1000, 3000, 3000, 3000, 3000, 5000, 5000, 5000},
		"endless": {1000, 200, 200, 200, 600, 600, 600, 600, 1000, 1000, 1000},
		"escort":  {1500}, "bossrush": {500},
	} {
		for level, amount := range want {
			got := s.Reward(mode, level)
			if got != amount*1000 {
				t.Errorf("%s A%d: got %d milli, want %d", mode, level, got, amount*1000)
			}
			total += got
		}
	}
	if total != 51_000_000 {
		t.Fatal(total)
	}
}
func TestRewardConfigMergeAndRoundTrip(t *testing.T) {
	codec := Codec{}
	defaults, err := codec.Compile(DefaultAmounts())
	if err != nil {
		t.Fatal(err)
	}
	changed, err := codec.Merge(defaults, json.RawMessage(`{"express_first_clear_reward":"0","voyage_first_clear_reward_a4":"0.001","endless_first_clear_reward_a8":"88.125","escort_first_clear_reward":"0"}`), true)
	if err != nil {
		t.Fatal(err)
	}
	next, err := Compile(changed.Raw())
	if err != nil || next.Reward("express", 0) != 0 || next.Reward("express", 4) != 600000 || next.Reward("voyage", 7) != 1 || next.Reward("endless", 8) != 88125 || next.Reward("escort", 0) != 0 || next.Reward("voyage", 8) != 5000000 || next.Reward("bossrush", 0) != 500000 {
		t.Fatal(next, err)
	}
	original, err := Compile(defaults.Raw())
	if err != nil || original.Reward("express", 0) != 1000000 {
		t.Fatal(original, err)
	}
	for _, patch := range []string{`{"express_first_clear_reward_a2":"1"}`, `{"escort_first_clear_reward":"-1"}`, `{"voyage_first_clear_reward_a8":"0.0001"}`} {
		if _, err = codec.Merge(changed, json.RawMessage(patch), true); err == nil {
			t.Errorf("accepted %s", patch)
		}
	}
}
