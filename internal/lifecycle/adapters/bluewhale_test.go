package adapters

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
)

func TestBlueWhaleAccountExportKeepsProgressAfterVoyageHistoryExpires(t *testing.T) {
	levels := make([]int, 21)
	for i := range levels {
		levels[i] = i
	}
	v := bluewhale.Export{VoyageFirstCleared: true, Progress: config.Progress{
		Clears:        map[string][]int{"voyage": levels, "endless": {1, 20}},
		Badges:        []string{"voyage_a10", "escort_3", "voyage_a20"},
		ClaimedBadges: []string{"escort_3"},
	}}
	out, err := mapBlueWhaleExport(v)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{`"sessions":[]`, `"bests":[]`, `"voyage_first_cleared":true`, `"endless":[1,20]`, `"voyage":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20]`, `"badges":["voyage_a10","escort_3","voyage_a20"]`, `"claimed_badges":["escort_3"]`} {
		if !strings.Contains(string(body), expected) {
			t.Fatalf("missing %q in %s", expected, body)
		}
	}
}
