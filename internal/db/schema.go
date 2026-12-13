// Package db owns the current SQLite schema and its validation.
package db

import (
	_ "embed"

	"github.com/waiting-here/NonbiriAPI/internal/db/creditretention"
	"github.com/waiting-here/NonbiriAPI/internal/db/donorreceipt"
)

//go:embed generation_two.sql
var generationTwoBaseSchema string

var generationTwoSchema = generationTwoBaseSchema + "\n" + donorreceipt.Table + donorreceipt.Indexes +
	donorreceipt.Guards + MaintenanceIndexes + creditretention.Schema() +
	CreditOperationAssetsTable + CreditOperationAssetsSearch + CreditWalletHistorySchema +
	DiscordAccessSchema + AudienceSchema + CreditFundSchema + ActivityLoanInsertGuard +
	RiskMinuteTable + RiskMinuteRetentionIndex + RiskMinuteCapacitySchema + DispatchRewardSchema + RequestReceiptSchema
