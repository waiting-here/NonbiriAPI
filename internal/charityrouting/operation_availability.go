package charityrouting

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
)

// Use individual logical bits, never a native service mask. A conversion
// counts only if the structural selector offers that particular operation.
// The upper bound applies to bindings for one operation, just as at dispatch.
var allOperationBits = func() string {
	bits := make([]string, len(contract.AllOperations()))
	for i := range bits {
		bits[i] = strconv.FormatInt(1<<i, 10)
	}
	return "[" + strings.Join(bits, ",") + "]"
}()

func operationAvailableSQL(caller bool) string {
	return "(op.value & cm.model_types)<>0 AND (" + candidateThresholdSQL("", caller, "op.value") + " BETWEEN 1 AND " + strconv.Itoa(MaxRuntimeCandidates) + ")"
}

// Build the count/page filter from the same test as the page details. EXISTS
// can stop after a single available operation on an unfiltered directory.
func anyOperationSQL(caller bool) string {
	return "EXISTS(SELECT 1 FROM json_each(cx.operations) op WHERE " + operationAvailableSQL(caller) + ")"
}

// Each logical bit occurs once. Sum the available bits on the same row
// as the model, without issuing queries per model, binding or operation.
var siteOperationsSQL = `(SELECT COALESCE(sum(op.value),0) FROM json_each('` + allOperationBits + `') op WHERE ` + operationAvailableSQL(false) + `) `

var callerOperationsSQL = `SELECT cm.id,op.key
FROM charity_models cm
CROSS JOIN (SELECT ? AS decision_now,1 AS charity_enabled,? AS caller_id,? AS caller_level,
 (SELECT value FROM site_config WHERE key='charity_token_reserve_milli') AS token_reserve) cx
CROSS JOIN json_each(?) op
WHERE cm.id IN (SELECT value FROM json_each(?)) AND ` + operationAvailableSQL(true) + `
ORDER BY cm.id,op.key`

// Read the caller-specific subset for all donors on this page in one pass.
func availableOperationsTx(ctx context.Context, tx *sql.Tx, ids []int64, now, userID int64, level int) (map[int64]modeltype.Set, error) {
	result := make(map[int64]modeltype.Set, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	selected, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, callerOperationsSQL, now, userID, level, allOperationBits, string(selected))
	if err != nil {
		return nil, fmt.Errorf("charity routing: read available operations: %w", err)
	}
	defer rows.Close()
	operations := contract.AllOperations()
	for rows.Next() {
		var id int64
		var index int
		if err := rows.Scan(&id, &index); err != nil {
			return nil, err
		}
		if index < 0 || index >= len(operations) {
			return nil, ErrInvariant
		}
		result[id] = append(result[id], operations[index])
	}
	return result, rows.Err()
}
