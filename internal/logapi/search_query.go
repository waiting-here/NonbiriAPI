package logapi

import (
	"context"
	"database/sql"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

var ErrSearchExpired = errors.New("logapi: search expired")

type logSearchScope struct {
	role    string
	actorID int64
	steward StewardAuthorizer
}

func (s logSearchScope) valid() bool {
	switch s.role {
	case "user":
		return s.actorID > 0
	case "admin":
		return s.actorID >= 0
	case "steward":
		return s.actorID > 0 && s.steward != nil
	default:
		return false
	}
}

// A single predicate keeps paged IDs on their ordered index, even for a
// short time range. Requests without a completion time are always visible.
const retainedLog = "COALESCE(l.completed_at>?,1)"
const personalLogs = "WHERE l.user_id=? AND " + retainedLog
const managementLogs = "WHERE " + retainedLog
const logOriginUserSQL = "l.origin_user_id"
const logOriginDiscordSQL = "l.origin_discord_id"
const logOriginUserClause = " AND " + logOriginUserSQL + "=?"
const logOriginDiscordClause = " AND " + logOriginDiscordSQL + "=?"

var logOperationClause = " AND " + logOperationSQL + "=?"

func (s logSearchScope) visibleLogs(now int64) (string, []any) {
	if s.role == "user" {
		return personalLogs, []any{s.actorID, now - requestLogRetentionSeconds}
	}
	return managementLogs, []any{now - requestLogRetentionSeconds}
}

// Count, ID discovery and synchronous cursor reads use the same normalized
// predicates. Historical charity names are resolved in the selection snapshot.
func listPredicates(ctx context.Context, reader logReadQueryer, scope logSearchScope, now int64, filter ListFilter, cursor listCursor) (string, []any, error) {
	query, args := scope.visibleLogs(now)
	if useOperationRange(filter) {
		query += logOperationClause
		args = append(args, filter.Operation)
	}
	query += phaseFilter(filter.Phase) + outcomeFilter(filter.Outcome)
	query, args = diagnosisFilter(query, args, filter)
	if filter.Model != nil {
		query += ` AND l.model=?`
		args = append(args, *filter.Model)
	}
	if filter.UserID != nil {
		query += logOriginUserClause
		args = append(args, *filter.UserID)
	}
	if filter.DiscordID != nil {
		query += logOriginDiscordClause
		args = append(args, *filter.DiscordID)
	}
	attempts, values, err := attemptMatches(ctx, reader, filter)
	if err != nil {
		return "", nil, err
	}
	query += attempts
	args = append(args, values...)
	if filter.ErrorCode != nil {
		query += ` AND l.caller_error_code=?`
		args = append(args, *filter.ErrorCode)
	}
	if filter.Status != nil {
		query += ` AND l.caller_status=?`
		// Let SQLite use the partial index for uncommon status codes.
		if *filter.Status != 200 {
			query += " AND l.caller_status<>200"
		}
		args = append(args, *filter.Status)
	}
	if filter.UsageTotalMismatch != nil {
		query += ` AND l.usage_total_mismatch=?`
		args = append(args, *filter.UsageTotalMismatch)
	}
	if filter.From != nil {
		query += ` AND l.started_at>=?`
		args = append(args, *filter.From)
	}
	if filter.To != nil {
		query += ` AND l.started_at<?`
		args = append(args, *filter.To)
	}
	modelPredicate, modelArgs, err := charityModelFilter(ctx, reader, filter)
	if err != nil {
		return "", nil, err
	}
	query += modelPredicate
	args = append(args, modelArgs...)
	if cursor.rowID != 0 {
		query += ` AND (l.started_at<? OR (l.started_at=? AND l.id<?))`
		args = append(args, cursor.startedAt, cursor.startedAt, cursor.rowID)
	}
	return query, args, nil
}

func (r *Repository) beginSearchRead(ctx context.Context, scope logSearchScope) (*sql.Tx, error) {
	if scope.role == "steward" {
		tx, _, err := r.beginStewardReadOn(ctx, r.readDB, scope.actorID, scope.steward)
		return tx, err
	}
	return r.beginPageRead(ctx, scope.role, scope.actorID)
}

func (r *Repository) authorizeSearch(ctx context.Context, scope logSearchScope) error {
	if ctx == nil || r == nil || !scope.valid() {
		return ErrInvalid
	}
	ctx = logReadContext(ctx, scope.role)
	tx, err := r.beginSearchRead(ctx, scope)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return translateReadError(ctx, tx.Commit())
}

// Stream the ordered membership and its retention boundaries. The worker owns
// its budget. No page count, joins for display, or DTOs enter this read.
func (r *Repository) collectSearchIDs(ctx context.Context, scope logSearchScope, filter ListFilter, add func(id, expiresAt int64) error) (err error) {
	if ctx == nil || r == nil || !scope.valid() || add == nil || filter.Cursor != "" {
		return ErrInvalid
	}
	filter, err = normalizeListFilter(filter, scope.role)
	if err != nil {
		return err
	}
	ctx = logListContext(ctx, scope.role, filter)
	tx, err := r.beginSearchRead(ctx, scope)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now, err := r.decisionNow()
	if err != nil {
		return err
	}
	where, args, err := listPredicates(ctx, tx, scope, now, filter, listCursor{})
	if err != nil {
		return err
	}
	finish := observeLogRead(ctx, "ids")
	defer func() { finish(err) }()
	source, err := selectLogIDs(ctx, tx, where, args)
	if err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, "SELECT l.id,l.completed_at"+source.from+source.newest, args...)
	if err != nil {
		return translateReadError(ctx, err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var completed sql.NullInt64
		if err := rows.Scan(&id, &completed); err != nil {
			return translateReadError(ctx, err)
		}
		var expiresAt int64
		if completed.Valid {
			if completed.Int64 < 0 || completed.Int64 > maxUnixSecond {
				return ErrInvariant
			}
			expiresAt = completed.Int64 + requestLogRetentionSeconds
		}
		if err := add(id, expiresAt); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return translateReadError(ctx, err)
	}
	if err := rows.Close(); err != nil {
		return translateReadError(ctx, err)
	}
	finish(nil)
	return translateReadError(ctx, tx.Commit())
}

func (r *Repository) readSearchPage(ctx context.Context, scope logSearchScope, window func(now int64) ([]int64, pagination.Metadata, error)) (any, error) {
	if ctx == nil || r == nil || !scope.valid() || window == nil {
		return nil, ErrInvalid
	}
	ctx = logReadContext(ctx, scope.role)
	tx, err := r.beginSearchRead(ctx, scope)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// Waiting for the authorized snapshot may cross a retention boundary.
	// Count, choose the window and project using one decision time.
	now, err := r.decisionNow()
	if err != nil {
		return nil, err
	}
	ids, metadata, err := window(now)
	if err != nil {
		return nil, err
	}
	if len(ids) > maximumLimit {
		return nil, ErrInvalid
	}
	var page any
	switch scope.role {
	case "user":
		page, err = projectLogPage(ctx, tx, scope, ids, &metadata, now, userProjection)
	case "steward":
		page, err = projectLogPage(ctx, tx, scope, ids, &metadata, now, managementProjection[StewardLogRow]())
	case "admin":
		page, err = projectLogPage(ctx, tx, scope, ids, &metadata, now, managementProjection[AdminLogRow]())
	}
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, translateReadError(ctx, err)
	}
	return page, nil
}
