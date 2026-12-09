package adapters

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
)

func TestBlueWhaleAccountExportKeepsProgressAfterVoyageHistoryExpires(t *testing.T) {
	v := bluewhale.Export{VoyageFirstCleared: true, Progress: config.Progress{Clears: map[string][]int{"voyage": {0, 1}, "endless": {1}}, Badges: []string{"escort_3"}}}
	out, err := mapBlueWhaleExport(v)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{`"sessions":[]`, `"bests":[]`, `"voyage_first_cleared":true`, `"endless":[1]`, `"voyage":[0,1]`, `"badges":["escort_3"]`} {
		if !strings.Contains(string(body), expected) {
			t.Fatalf("missing %q in %s", expected, body)
		}
	}
}
