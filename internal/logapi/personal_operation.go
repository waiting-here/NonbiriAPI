package logapi

import (
	"context"
	"database/sql"
	"strings"
)

// The same ordered selection supplies page IDs, background searches and
// exports. It only needs the identity, start and completion of each request.
type logIDRange struct {
	from, count, newest, oldest string
}

const logExportOrder = ` ORDER BY l.started_at ASC,l.id ASC`

// Compare bounded index prefixes without fetching request payloads or
// returning counts. One fixed cutoff could make a rare operation suddenly
// scan a much larger account when just one more request arrived.
var logRangeProbe = `SELECT CASE
	WHEN NOT EXISTS(SELECT 1 FROM request_logs INDEXED BY idx_request_logs_user_started
		WHERE user_id=?1 LIMIT 1 OFFSET ?3) THEN 1
	WHEN NOT EXISTS(SELECT 1 FROM request_logs l INDEXED BY idx_request_logs_operation_started
		WHERE ` + logOperationSQL + `=?2 LIMIT 1 OFFSET ?3) THEN 0
	END`

func preferOwnerRange(ctx context.Context, reader logReadQueryer, owner, operation any) (bool, error) {
	// These limits only choose the scan direction. In a tie prefer the
	// owner's range, which also covers the optional outcome filter.
	for _, offset := range [...]int{256, 2048, 16384, 131072} {
		// CASE stops at a small owner without walking an unrelated service
		// range. NULL means both ranges extend past this offset.
		var ownerFirst sql.NullBool
		if err := reader.QueryRowContext(ctx, logRangeProbe, owner, operation, offset).Scan(&ownerFirst); err != nil {
			return false, translateReadError(ctx, err)
		}
		if ownerFirst.Valid {
			return ownerFirst.Bool, nil
		}
	}
	return true, nil
}

func selectLogIDs(ctx context.Context, reader logReadQueryer, where string, args []any) (logIDRange, error) {
	// Only these exact predicates fit both covering indexes. Further filters
	// and cursors keep their own selection and parameter order.
	switch where {
	case personalLogs + logOperationClause,
		personalLogs + logOperationClause + outcomeFilter("success"),
		personalLogs + logOperationClause + outcomeFilter("failed"),
		personalLogs + logOperationClause + outcomeFilter("cancelled"):
	default:
		return logIDRange{" FROM request_logs l " + where, logListCountSQL(where), logListOrder, logExportOrder}, nil
	}
	if len(args) != 3 {
		return logIDRange{}, ErrInvariant
	}
	ownerFirst, err := preferOwnerRange(ctx, reader, args[0], args[2])
	if err != nil {
		return logIDRange{}, err
	}

	// Keep the original owner, retention and result tests on l. Only the
	// operation is tested on the other index, for the very same row. CROSS
	// JOIN preserves the chosen outer range and its (started_at, id) order.
	const owner = "request_logs l INDEXED BY idx_request_logs_user_started"
	const operation = "request_logs o INDEXED BY idx_request_logs_operation_started"
	const same = " ON o.started_at=l.started_at AND o.id=l.id "
	opClause := strings.ReplaceAll(logOperationClause, "l.route_kind", "o.route_kind")
	where = strings.Replace(where, logOperationClause, opClause, 1)
	from := " FROM " + owner + " CROSS JOIN " + operation + same + where
	newest, oldest := logListOrder, logExportOrder
	if !ownerFirst {
		from = " FROM " + operation + " CROSS JOIN " + owner + same + where
		newest = " ORDER BY o.started_at DESC,o.id DESC"
		oldest = " ORDER BY o.started_at ASC,o.id ASC"
	}
	return logIDRange{from, "SELECT COUNT(*)" + from, newest, oldest}, nil
}
