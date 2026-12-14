package creditfund

import (
	"context"
	"fmt"

	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

// Only site totals and published settings belong in the management history.
// The operator's free-form reason is already part of the ledger receipt.
func recordChange(ctx context.Context, action string, before Status, out Receipt) {
	item := managementlog.Item{
		Action: action, TargetKind: "credit_fund", TargetID: out.OperationID,
		Outcome: managementlog.Succeeded,
	}
	change := func(field, unit, from, to string) {
		if from != to {
			item.Changes = append(item.Changes, managementlog.Change{
				Field: field, Operation: "updated", Unit: unit, Before: &from, After: &to,
			})
		}
	}
	after := out.Status
	if action == "settings" {
		item.TargetID = "1"
		percent := func(bp int64) string { return fmt.Sprintf("%d.%02d", bp/100, bp%100) }
		change("retention_percent", "percent", percent(before.RetainBP), percent(after.RetainBP))
		change("cap_milli", "milli_credits", before.Cap, after.Cap)
	} else {
		change("platform_general_milli", "milli_credits", before.PlatformGeneral, after.PlatformGeneral)
		change("platform_game_milli", "milli_credits", before.PlatformGame, after.PlatformGame)
		change("fund_milli", "milli_credits", before.Fund, after.Fund)
		if action == "pool_transfer" {
			change("welfare_milli", "milli_credits", before.Welfare.BalanceMilli, after.Welfare.BalanceMilli)
			change("thursday_milli", "milli_credits", before.Thursday.BalanceMilli, after.Thursday.BalanceMilli)
		}
	}
	// These are values read back from the transaction, not form field names.
	item.Details = managementlog.Details{Version: 1, State: "updated"}
	if len(item.Changes) == 0 {
		item.Details.State, item.Outcome = "unchanged", managementlog.NoChange
	}
	managementlog.SetResult(ctx, managementlog.Result{Outcome: item.Outcome, Items: []managementlog.Item{item}})
}
