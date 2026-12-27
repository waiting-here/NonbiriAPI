package logapi

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

const logPageTimeout = 5 * time.Second

type logReadQueryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// The route establishes the session identity; page reads repeat its current
// account check in the same snapshot as the authorized count and rows.
func (r *Repository) beginPageRead(ctx context.Context, role string, actorID int64) (*sql.Tx, error) {
	acquired := observeLogRead(ctx, "acquire")
	tx, err := r.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	acquired(err)
	if err != nil {
		return nil, translateReadError(ctx, err)
	}
	authorized := observeLogRead(ctx, "authorize")
	err = r.authorizeRead(ctx, tx, role, actorID)
	authorized(err)
	if err != nil {
		_ = tx.Rollback()
		return nil, err
	}
	return tx, nil
}

func (r *Repository) authorizeRead(ctx context.Context, tx *sql.Tx, role string, actorID int64) error {
	if err := r.readAuth.AuthorizeLogRead(ctx, tx, role, actorID); err != nil {
		if ctx.Err() == nil && (errors.Is(err, authz.ErrUnauthorized) || errors.Is(err, authz.ErrForbidden)) {
			return ErrForbidden
		}
		return translateReadError(ctx, err)
	}
	return nil
}

func logPageQuery(ctx context.Context, reader logReadQueryer, selection, countSelection, order string, args []any, requested *pagination.Request, limit int) (string, []any, *pagination.Metadata, error) {
	if requested == nil {
		return selection + order + ` LIMIT ?`, append(args, limit+1), nil, nil
	}
	var total int64
	counted := observeLogRead(ctx, "count")
	err := reader.QueryRowContext(ctx, countSelection, args...).Scan(&total)
	counted(err)
	if err != nil {
		return "", nil, nil, translateReadError(ctx, err)
	}
	metadata, offset, err := requested.Window(total)
	if err != nil {
		return "", nil, nil, ErrInvalid
	}
	// Count and rows share the authorized snapshot. LIMIT 0 keeps the
	// existing projection and empty-array envelope without scanning it again.
	if total == 0 {
		return selection + order + ` LIMIT 0`, args, &metadata, nil
	}
	return selection + order + ` LIMIT ? OFFSET ?`, append(args, requested.Size, offset), &metadata, nil
}

const logListOrder = ` ORDER BY l.started_at DESC,l.id DESC`

// Use only exact management predicates. Owner, cursor and other filter
// conditions always stay on the same WHERE clause as their page of IDs.
func logListCountSQL(where string) string {
	switch where {
	case managementLogs:
		// If the expiry backlog is small, SQLite can count the whole tree
		// and subtract the expired prefix. Bound that shortcut to 1023 rows.
		// Either branch includes pending rows and excludes the cutoff itself.
		return `SELECT CASE WHEN EXISTS(
			SELECT 1 FROM request_logs WHERE completed_at<=?1 LIMIT 1 OFFSET 1023
		) THEN
			(SELECT COUNT(*) FROM request_logs WHERE completed_at IS NULL) +
			(SELECT COUNT(*) FROM request_logs WHERE completed_at>?1)
		ELSE
			(SELECT COUNT(*) FROM request_logs) -
			(SELECT COUNT(*) FROM request_logs WHERE completed_at<=?1)
		END`
	case managementLogs + logOperationClause + outcomeFilter("failed"):
		return logOperationResultCountSQL("r.caller_result_class='failed'")
	case managementLogs + logOperationClause + outcomeFilter("success"):
		return logOperationResultCountSQL("r.caller_result_class='success'")
	case managementLogs + logOperationClause + outcomeFilter("cancelled"):
		return logOperationResultCountSQL("r.caller_result_class='cancelled'")
	case managementLogs + logOperationClause:
		return logRangeCountSQL(logOperationSQL)
	case managementLogs + logOriginUserClause:
		return logRangeCountSQL(logOriginUserSQL)
	case managementLogs + logOriginDiscordClause:
		return logRangeCountSQL(logOriginDiscordSQL)
	default:
		return "SELECT COUNT(*) FROM request_logs l " + where
	}
}

// The schema enforces completed_at >= started_at for terminal requests.
// Count recent starts directly in the matching index. Only older starts
// need a retention check, including requests that are still running.
func logRangeCountSQL(field string) string {
	return `SELECT
		(SELECT COUNT(*) FROM request_logs l WHERE ` + field + `=?2 AND l.started_at>?1) +
		(SELECT COUNT(*) FROM request_logs l WHERE ` + field + `=?2 AND l.started_at<=?1
		 AND (l.completed_at<=?1) IS NOT TRUE)`
}

// The operation index has retention and ordering, but not the result.
// Look up the same row by (started_at, id) in the covering time index.
// This avoids reading diagnostics for every matching operation or scanning
// unrelated operations for a rare or absent service.
func logOperationResultCountSQL(resultPredicate string) string {
	return `SELECT COUNT(*) FROM request_logs l INDEXED BY idx_request_logs_operation_started
		WHERE ` + logOperationSQL + `=?2 AND (l.completed_at<=?1) IS NOT TRUE
		AND EXISTS (
			SELECT 1 FROM request_logs r INDEXED BY idx_request_logs_started
			WHERE r.started_at=l.started_at AND r.id=l.id AND ` + resultPredicate + `
		)`
}

func logIDPageQuery(ctx context.Context, reader logReadQueryer, where string, args []any, requested *pagination.Request, limit int) (string, []any, *pagination.Metadata, error) {
	source, err := selectLogIDs(ctx, reader, where, args)
	if err != nil {
		return "", nil, nil, err
	}
	return logPageQuery(ctx, reader, "SELECT l.id,l.started_at"+source.from, source.count, source.newest, args, requested, limit)
}

// Export selection has the same narrow-page boundary as interactive lists.
// In particular, an attempt filter must not project every matching row's
// charges and caller history before applying the export capacity window.
func logExportQuery(columns, join string, source logIDRange) string {
	return `WITH log_page AS MATERIALIZED (SELECT l.id` + source.from + source.oldest +
		` LIMIT ?) SELECT ` + columns + ` FROM log_page p JOIN request_logs l ON l.id=p.id` + join + logExportOrder
}

func parseLogPage(values url.Values, prefix string) (*pagination.Request, error) {
	pageValues := url.Values{}
	for _, name := range []string{"page", "page_size", "cursor", "limit"} {
		if entries, exists := values[prefix+name]; exists {
			pageValues[name] = entries
		}
	}
	page, selected, err := pagination.Parse(pageValues)
	if err != nil {
		return nil, ErrInvalid
	}
	if !selected {
		return nil, nil
	}
	return &page, nil
}
