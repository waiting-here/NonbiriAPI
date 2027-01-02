package logapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"strconv"
	"strings"
)

const maxExportBytes = 16 * 1024 * 1024

type AdminLogExport struct {
	Data []AdminLogRow `json:"data"`
}

// ExportAdmin returns the fixed Admin row projection in ascending
// (started_at,id) order. Cursor/limit are rejected; exceeding either export
// bound fails the whole operation without truncating a seemingly complete file.
func (repository *Repository) ExportAdmin(ctx context.Context, filter ListFilter) ([]AdminLogRow, error) {
	if repository == nil || ctx == nil {
		return nil, ErrInvalid
	}
	ctx = logReadContext(ctx, "admin")
	ctx, cancel := context.WithTimeout(ctx, logPageTimeout)
	defer cancel()
	tx, err := repository.beginPageRead(ctx, "admin", 0)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := repository.exportManagement(ctx, tx, logSearchScope{role: "admin"}, filter)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, translateReadError(ctx, err)
	}
	return rows, nil
}

// ExportSteward authorizes and reads the complete bounded file in one snapshot.
// It shares the management projection without sharing administrator authority.
func (repository *Repository) ExportSteward(ctx context.Context, userID int64, filter ListFilter, authorizer StewardAuthorizer) ([]AdminLogRow, error) {
	if repository == nil || ctx == nil || userID <= 0 || authorizer == nil {
		return nil, ErrInvalid
	}
	ctx = logReadContext(ctx, "steward")
	ctx, cancel := context.WithTimeout(ctx, logPageTimeout)
	defer cancel()
	tx, _, err := repository.beginStewardReadOn(ctx, repository.readDB, userID, authorizer)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := repository.exportManagement(ctx, tx, logSearchScope{role: "steward", actorID: userID, steward: authorizer}, filter)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, translateReadError(ctx, err)
	}
	return rows, nil
}

func (repository *Repository) exportManagement(ctx context.Context, reader logReadQueryer, scope logSearchScope, filter ListFilter) (result []AdminLogRow, resultErr error) {
	if filter.Cursor != "" || filter.Limit != 0 || filter.Model != nil || filter.Page != nil {
		return nil, ErrInvalid
	}
	filter.Limit = maximumLimit
	normalized, err := normalizeListFilter(filter, scope.role)
	if err != nil {
		return nil, err
	}
	now, err := repository.decisionNow()
	if err != nil {
		return nil, err
	}
	where, args, err := listPredicates(ctx, reader, scope, now, normalized, listCursor{})
	if err != nil {
		return nil, err
	}
	source, err := selectLogIDs(ctx, reader, where, args)
	if err != nil {
		return nil, err
	}
	query := logExportQuery(commonListColumns+`,`+callerIdentityColumns+`,l.user_id`, callerIdentityJoin, source)
	args = append(args, maxExportRows+1)
	finishRows := observeLogRead(ctx, "rows")
	defer func() { finishRows(resultErr) }()
	rows, err := reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, translateReadError(ctx, err)
	}
	defer rows.Close()
	result = make([]AdminLogRow, 0, 256)
	for rows.Next() {
		var userID sql.NullInt64
		record, identity, scanErr := scanManagementCommon(rows, &userID)
		if scanErr != nil {
			return nil, translateReadError(ctx, scanErr)
		}
		if len(result) >= maxExportRows {
			return nil, ErrCapacity
		}
		usage, usageErr := usageFromRecord(record)
		if usageErr != nil {
			return nil, usageErr
		}
		result = append(result, AdminLogRow{
			OriginIdentity:  record.origin,
			RejectionFields: rejectionFields(record), ID: record.id, RouteKind: RouteKind(record.routeKind),
			CallerResultClass: resultClassPointer(record.callerResultClass),
			CallerStatus:      intPointer(record.callerStatus), CallerErrorCode: textPointer(record.callerErrorCode),
			StartedAt: record.startedAt, CompletedAt: int64Pointer(record.completedAt), Usage: usage,
			UsageTotalMismatch: record.usageTotalMismatch == 1,
			UserID:             nullableDecimal(userID), AttemptCount: strconv.FormatInt(record.attemptCount, 10), CallerIdentity: identity, CharityModel: record.charityModel, CharityModelID: record.charityModelID,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, translateReadError(ctx, err)
	}
	return result, nil
}

// MarshalAdminJSON applies the 16 MiB all-or-error boundary.
func MarshalAdminJSON(rows []AdminLogRow) ([]byte, error) {
	if len(rows) > maxExportRows {
		return nil, ErrCapacity
	}
	encoded, err := json.Marshal(AdminLogExport{Data: rows})
	if err != nil {
		return nil, ErrInvariant
	}
	// The trailing newline is part of the response body and therefore part of
	// the frozen 16 MiB all-or-error boundary.
	if len(encoded)+1 > maxExportBytes {
		return nil, ErrCapacity
	}
	return append(encoded, '\n'), nil
}

func MarshalAdminCSV(rows []AdminLogRow) ([]byte, error) {
	if len(rows) > maxExportRows {
		return nil, ErrCapacity
	}
	var buffer bytes.Buffer
	writer := csv.NewWriter(&buffer)
	header := []string{
		"id", "route_kind", "caller_result_class", "caller_status", "caller_error_code",
		"started_at", "completed_at", "user_id", "attempt_count",
		"uncached_input_tokens", "cache_write_input_tokens", "cache_read_input_tokens",
		"output_tokens", "total_tokens", "usage_unknown", "usage_total_mismatch", "charge",
		"caller_discord_nickname", "caller_discord_id",
		"phase", "rejection_stage", "rejection_reason", "request_method", "request_path", "charity_model",
		"origin_user_id", "origin_discord_id", "origin_deleted", "origin_unknown", "history_record_id", "rejection_field", "rejection_detail", "requested_streaming", "automatic_actions",
		"charity_model_id", "search_units", "modalities", "pricing", "rejection_suggestion",
		"auto_ignore_unsupported_parameters", "ignored_parameter_count", "ignored_parameter_names",
	}
	if err := writer.Write(header); err != nil {
		return nil, ErrUnavailable
	}
	for _, row := range rows {
		var rejectionField, rejectionReason string
		if row.RejectionDetail != nil {
			rejectionField, rejectionReason = row.RejectionDetail.Field, row.RejectionDetail.Reason
		}
		var nickname, discordID *string
		if row.CallerIdentity != nil {
			nickname, discordID = row.CallerIdentity.DiscordNickname, row.CallerIdentity.DiscordID
		}
		record := []string{
			csvSafe(row.ID), csvSafe(string(row.RouteKind)), csvResultClass(row.CallerResultClass),
			csvInt(row.CallerStatus), csvString(row.CallerErrorCode), strconv.FormatInt(row.StartedAt, 10),
			csvInt64(row.CompletedAt), csvString(row.UserID), row.AttemptCount,
			row.Usage.UncachedInputTokens, row.Usage.CacheWriteInputTokens, row.Usage.CacheReadInputTokens,
			row.Usage.OutputTokens, row.Usage.TotalTokens, strconv.FormatBool(row.Usage.UsageUnknown),
			strconv.FormatBool(row.UsageTotalMismatch), row.Usage.Charge,
			csvString(nickname), csvString(discordID),
			csvSafe(row.Phase), csvString(row.RejectionStage), csvString(row.RejectionReason), csvString(row.RequestMethod), csvString(row.RequestPath), csvString(row.CharityModel),
			csvString(row.OriginIdentity.UserID), csvString(row.OriginIdentity.DiscordID), strconv.FormatBool(row.Deleted), strconv.FormatBool(row.Unknown), csvString(row.HistoryRecordID), csvSafe(rejectionField), csvSafe(rejectionReason), csvBool(row.RequestedStreaming), csvActions(row.AutomaticActions),
			csvString(row.CharityModelID),
		}
		record = append(record, usageCSV(row.Usage)...)
		record = append(record, rejectionCSV(row.RejectionDetail)[2])
		record = append(record, samplingCSV(row.RejectionFields)...)
		if err := writer.Write(record); err != nil {
			return nil, ErrUnavailable
		}
		writer.Flush()
		if writer.Error() != nil {
			return nil, ErrUnavailable
		}
		if buffer.Len() > maxExportBytes {
			return nil, ErrCapacity
		}
	}
	writer.Flush()
	if writer.Error() != nil {
		return nil, ErrUnavailable
	}
	return buffer.Bytes(), nil
}

func csvSafe(value string) string {
	if value == "" {
		return value
	}
	if strings.ContainsAny(value[:1], "=+-@\t\r\n") {
		return "'" + value
	}
	return value
}

func csvString(value *string) string {
	if value == nil {
		return ""
	}
	return csvSafe(*value)
}

func csvResultClass(value *ResultClass) string {
	if value == nil {
		return ""
	}
	return csvSafe(string(*value))
}

func csvInt(value *int) string {
	if value == nil {
		return ""
	}
	return strconv.Itoa(*value)
}

func csvInt64(value *int64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatInt(*value, 10)
}

func samplingCSV(row RejectionFields) []string {
	fields := []string{csvBool(row.AutoIgnoreUnsupportedParameters), "", ""}
	if ignored := row.IgnoredParameters; ignored != nil {
		fields[1] = strconv.Itoa(ignored.Count)
		fields[2] = csvActions(ignored.Names)
	}
	return fields
}

func csvBool(v *bool) string {
	if v == nil {
		return ""
	}
	return strconv.FormatBool(*v)
}
func csvActions(v []string) string {
	if v == nil {
		return ""
	}
	encoded, _ := json.Marshal(v)
	return string(encoded)
}
