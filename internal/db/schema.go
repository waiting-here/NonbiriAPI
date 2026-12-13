// Package db owns the current SQLite schema and its validation.
package db

import (
	_ "embed"

	"github.com/waiting-here/NonbiriAPI/internal/db/creditretention"
)

//go:embed generation_two.sql
var generationTwoBaseSchema string

var generationTwoSchema = generationTwoBaseSchema + "\n" + MaintenanceIndexes + creditretention.Schema() +
	CreditOperationAssetsTable + CreditOperationAssetsSearch + CreditWalletHistorySchema +
	DiscordAccessSchema + AudienceSchema + CreditFundSchema +
	RiskMinuteTable + RiskMinuteRetentionIndex + RiskMinuteCapacitySchema + DispatchRewardSchema + RequestReceiptSchema
