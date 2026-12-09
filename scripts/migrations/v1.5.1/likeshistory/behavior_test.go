package likeshistory

import (
	"github.com/waiting-here/NonbiriAPI/internal/game/likes/engine"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory/presets"
	"testing"
)

func TestPriorBalanceKeepsHostileAttemptVersionAndNoHarnessLike(t *testing.T) {
	harness := "H02"
	e, err := engine.NewWithCatalog("standard", presets.PriorBalance.Load)
	if err != nil {
		t.Fatal(err)
	}
	s, err := e.Create([2]engine.Selection{{Role: "Claude", Harness: &harness, Skills: []string{"CLA01", "CLA23"}}, {Role: "ChatGPT", Skills: []string{"PUB01"}}})
	if err != nil {
		t.Fatal(err)
	}
	plans := [2]engine.Plan{engine.EmptyPlan(), engine.EmptyPlan()}
	plans[0].Main = &engine.Choice{SkillID: "CLA23"}
	next, record, err := e.Resolve(s, plans, nil)
	if err != nil || next.Players[0].Likes != 0 {
		t.Fatal("prior score reinterpreted", next.Players[0].Likes, err)
	}
	attempts := 0
	for _, event := range record.Events {
		if event.Kind == "harness-like" {
			t.Fatal("new reward added to prior rules")
		}
		if event.Kind == "effect-attempt" {
			attempts++
			if event.Data["rules_version"] != 2 {
				t.Fatal("old effect version changed", event.Data)
			}
		}
	}
	if attempts != 3 {
		t.Fatal("old attempt sequence changed", attempts)
	}
}
