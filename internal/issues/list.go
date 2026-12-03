package issues

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

func (service *Service) List(ctx context.Context, userID int64, query ListQuery) (Page, error) {
	empty := Page{Data: []Issue{}}
	if service == nil || service.repository == nil || userID <= 0 || !validLimit(query.Limit) ||
		(query.State != "current" && query.State != "closed") ||
		(query.Numbered != nil && (!query.Numbered.Valid() || query.Cursor != "" || query.Limit != 0)) {
		return empty, ErrInvalidRequest
	}
	if ctx == nil {
		return empty, ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	repository := service.repository
	now, err := repository.nowUnix()
	if err != nil {
		return empty, err
	}
	tx, err := repository.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	var userExists int
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND is_admin=0)`, userID).Scan(&userExists); err != nil {
		return empty, fmt.Errorf("issues: read list owner: %w", err)
	}
	if userExists != 1 {
		return empty, ErrUnauthorized
	}
	var incomplete int
	err = tx.QueryRowContext(ctx, `SELECT projection_incomplete FROM user_issue_projection_state WHERE user_id=?`, userID).Scan(&incomplete)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return empty, fmt.Errorf("issues: read projection state: %w", err)
	}
	if incomplete != 0 && incomplete != 1 {
		return empty, ErrUnavailable
	}
	empty.ProjectionIncomplete = incomplete == 1
	limit := normalizedLimit(query.Limit)
	args := []any{userID, query.State, now}
	const filtered = ` FROM user_issues i
WHERE i.user_id=? AND i.state=?
  AND (i.state<>'closed' OR i.retain_until>?)
  AND (i.state<>'current' OR i.resource_kind<>'endpoint_key' OR NOT EXISTS(
    SELECT 1 FROM endpoint_key_suspensions s
    WHERE CAST(s.endpoint_key_id AS TEXT)=i.resource_ref AND s.reason_type='report_case'
  ))`
	readLimit := limit + 1
	offset := int64(0)
	if query.Numbered != nil {
		var total int64
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*)`+filtered, args...).Scan(&total); err != nil {
			return empty, fmt.Errorf("issues: count projection: %w", err)
		}
		metadata, pageOffset, err := query.Numbered.Window(total)
		if err != nil {
			return empty, ErrUnavailable
		}
		empty.Pagination = &metadata
		limit, readLimit, offset = query.Numbered.Size, query.Numbered.Size, pageOffset
	}
	cursorPredicate := ""
	if query.Cursor != "" {
		payload, err := repository.cursors.decode(query.Cursor, "issues:"+query.State, issueCursorOwner(userID, query.State), now)
		if err != nil {
			return empty, ErrInvalidRequest
		}
		cursorPredicate = " AND (last_seen_at<? OR (last_seen_at=? AND id>?))"
		args = append(args, payload.LastSeen, payload.LastSeen, payload.ID)
	}
	args = append(args, readLimit, offset)
	rows, err := tx.QueryContext(ctx, db.MaterializePage(`SELECT `+issueSelectColumns+filtered+cursorPredicate+`
ORDER BY i.last_seen_at DESC,i.id ASC LIMIT ? OFFSET ?`, `ORDER BY last_seen_at DESC,id ASC`), args...)
	if err != nil {
		return empty, fmt.Errorf("issues: list projection: %w", err)
	}
	defer rows.Close()
	rawRows := make([]rawIssue, 0, readLimit)
	for rows.Next() {
		issue, err := scanIssue(rows)
		if err != nil {
			return empty, fmt.Errorf("issues: scan projection: %w", err)
		}
		rawRows = append(rawRows, issue)
	}
	if err := rows.Err(); err != nil {
		return empty, fmt.Errorf("issues: list projection: %w", err)
	}
	hasMore := len(rawRows) > limit
	if hasMore {
		rawRows = rawRows[:limit]
	}
	out := Page{Data: make([]Issue, 0, len(rawRows)), ProjectionIncomplete: incomplete == 1, Pagination: empty.Pagination}
	labels, err := resolveIssueLabelsTx(ctx, tx, userID, rawRows)
	if err != nil {
		return empty, err
	}
	for _, raw := range rawRows {
		value, err := issueDTO(raw)
		if err != nil {
			return empty, err
		}
		value.ResourceLabel = labels[raw.id]
		out.Data = append(out.Data, value)
	}
	if hasMore && len(rawRows) > 0 {
		last := rawRows[len(rawRows)-1]
		cursor, err := repository.cursors.encode(issueCursorPayload{
			Version: issueCursorVersion, Scope: "issues:" + query.State, Owner: issueCursorOwner(userID, query.State),
			Expiry: now + cursorLifetimeSeconds, LastSeen: last.lastSeen, ID: last.id,
		})
		if err != nil {
			return empty, err
		}
		out.NextCursor = &cursor
	}
	if err := tx.Commit(); err != nil {
		return empty, fmt.Errorf("issues: commit list read: %w", err)
	}
	return out, nil
}

func issueDTO(raw rawIssue) (Issue, error) {
	value := Issue{
		ID: raw.id, State: raw.state, Source: raw.source, ResourceKind: raw.resourceKind,
		SummaryCode: raw.summaryCode, SafeDetail: raw.safeDetail, FirstSeenAt: raw.firstSeen,
		LastSeenAt: raw.lastSeen, Count: strconv.FormatInt(raw.count, 10), ClosedAt: nullableInt64(raw.closedAt),
	}
	if raw.deepLinkKind.Valid {
		resourceID := raw.deepLinkRef.String
		link := &DeepLink{ResourceID: &resourceID}
		switch ResourceKind(raw.deepLinkKind.String) {
		case ResourceEndpoint, ResourceEndpointKey:
			link.RouteID = "endpoint-detail"
			if raw.resourceKind == ResourceEndpointKey && raw.state == "current" && validDecimalResource(raw.resourceRef) {
				link.KeyID = raw.resourceRef
			}
		case ResourceModel:
			link.RouteID = "models"
		default:
			return Issue{}, ErrUnavailable
		}
		value.DeepLink = link
	}
	return value, nil
}

func resolveIssueLabelsTx(ctx context.Context, tx *sql.Tx, userID int64, rawRows []rawIssue) (map[string]string, error) {
	out := make(map[string]string, len(rawRows))
	if len(rawRows) == 0 {
		return out, nil
	}
	var endpointIDs, currentKeyIDs, modelIDs []int64
	seenEndpoints := make(map[int64]struct{})
	seenKeys := make(map[int64]struct{})
	seenModels := make(map[int64]struct{})
	for _, raw := range rawRows {
		if !raw.deepLinkKind.Valid || !raw.deepLinkRef.Valid {
			continue
		}
		switch raw.resourceKind {
		case ResourceEndpoint:
			if id, err := strconv.ParseInt(raw.deepLinkRef.String, 10, 64); err == nil && id > 0 {
				if _, ok := seenEndpoints[id]; !ok {
					seenEndpoints[id] = struct{}{}
					endpointIDs = append(endpointIDs, id)
				}
			}
		case ResourceEndpointKey:
			if raw.state == "current" {
				if id, err := strconv.ParseInt(raw.resourceRef, 10, 64); err == nil && id > 0 {
					if _, ok := seenKeys[id]; !ok {
						seenKeys[id] = struct{}{}
						currentKeyIDs = append(currentKeyIDs, id)
					}
				}
			} else if id, err := strconv.ParseInt(raw.deepLinkRef.String, 10, 64); err == nil && id > 0 {
				if _, ok := seenEndpoints[id]; !ok {
					seenEndpoints[id] = struct{}{}
					endpointIDs = append(endpointIDs, id)
				}
			}
		case ResourceModel:
			if id, err := strconv.ParseInt(raw.deepLinkRef.String, 10, 64); err == nil && id > 0 {
				if _, ok := seenModels[id]; !ok {
					seenModels[id] = struct{}{}
					modelIDs = append(modelIDs, id)
				}
			}
		}
	}

	endpointLabels := make(map[string]string, len(endpointIDs))
	if len(endpointIDs) > 0 {
		placeholders, args := idInClause(userID, endpointIDs)
		rows, err := tx.QueryContext(ctx, `
SELECT CAST(e.id AS TEXT), COALESCE(sc.name, ''), e.note, COALESCE(e.mainstream_channel_name, ''), e.base_url
FROM endpoints e
LEFT JOIN service_connections sc ON sc.id=e.connection_id AND sc.user_id=e.user_id
WHERE e.user_id=? AND e.id IN (`+placeholders+`)`, args...)
		if err != nil {
			return nil, fmt.Errorf("issues: read endpoint labels: %w", err)
		}
		for rows.Next() {
			var id, connName, note, mainstreamName, baseURL string
			if err := rows.Scan(&id, &connName, &note, &mainstreamName, &baseURL); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("issues: scan endpoint label: %w", err)
			}
			endpointLabels[id] = sanitizeResourceLabel(formatEndpointLabel(connName, note, mainstreamName, baseURL))
		}
		if err := rows.Close(); err != nil {
			return nil, fmt.Errorf("issues: close endpoint labels: %w", err)
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("issues: read endpoint labels: %w", err)
		}
	}

	keyLabels := make(map[string]string, len(currentKeyIDs))
	if len(currentKeyIDs) > 0 {
		placeholders, args := idInClause(userID, currentKeyIDs)
		rows, err := tx.QueryContext(ctx, `
SELECT CAST(k.id AS TEXT), COALESCE(sc.name, ''), e.note, COALESCE(e.mainstream_channel_name, ''), e.base_url,
       k.note, COALESCE(c.note, ''), COALESCE(cv.display_head, ''), COALESCE(cv.display_tail, '')
FROM endpoint_keys k
JOIN endpoints e ON e.id=k.endpoint_id AND e.user_id=?
LEFT JOIN service_connections sc ON sc.id=e.connection_id AND sc.user_id=e.user_id
JOIN endpoint_key_grant_revisions gr ON gr.endpoint_key_id=k.id AND gr.id=k.current_grant_revision_id
LEFT JOIN credentials c ON c.id=gr.credential_id AND c.user_id=e.user_id AND c.deleted_at IS NULL
LEFT JOIN credential_versions cv ON cv.credential_id=gr.credential_id AND cv.id=gr.credential_version_id
WHERE k.id IN (`+placeholders+`)
  AND NOT EXISTS(
    SELECT 1 FROM endpoint_key_suspensions s
    WHERE s.endpoint_key_id=k.id AND s.reason_type='report_case'
  )`, args...)
		if err != nil {
			return nil, fmt.Errorf("issues: read endpoint key labels: %w", err)
		}
		for rows.Next() {
			var id, connName, epNote, mainstreamName, baseURL, keyNote, credNote, head, tail string
			if err := rows.Scan(&id, &connName, &epNote, &mainstreamName, &baseURL, &keyNote, &credNote, &head, &tail); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("issues: scan endpoint key label: %w", err)
			}
			keyLabels[id] = sanitizeResourceLabel(formatEndpointKeyLabel(connName, epNote, mainstreamName, baseURL, keyNote, credNote, head, tail))
		}
		if err := rows.Close(); err != nil {
			return nil, fmt.Errorf("issues: close endpoint key labels: %w", err)
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("issues: read endpoint key labels: %w", err)
		}
	}

	modelLabels := make(map[string]string, len(modelIDs))
	if len(modelIDs) > 0 {
		placeholders, args := idInClause(userID, modelIDs)
		rows, err := tx.QueryContext(ctx, `
SELECT CAST(id AS TEXT), full_name FROM models
WHERE user_id=? AND id IN (`+placeholders+`)`, args...)
		if err != nil {
			return nil, fmt.Errorf("issues: read model labels: %w", err)
		}
		for rows.Next() {
			var id, fullName string
			if err := rows.Scan(&id, &fullName); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("issues: scan model label: %w", err)
			}
			modelLabels[id] = sanitizeResourceLabel(fullName)
		}
		if err := rows.Close(); err != nil {
			return nil, fmt.Errorf("issues: close model labels: %w", err)
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("issues: read model labels: %w", err)
		}
	}

	for _, raw := range rawRows {
		if !raw.deepLinkKind.Valid || !raw.deepLinkRef.Valid {
			continue
		}
		switch raw.resourceKind {
		case ResourceEndpoint:
			out[raw.id] = endpointLabels[raw.deepLinkRef.String]
		case ResourceEndpointKey:
			if raw.state == "current" {
				out[raw.id] = keyLabels[raw.resourceRef]
			} else {
				out[raw.id] = endpointLabels[raw.deepLinkRef.String]
			}
		case ResourceModel:
			out[raw.id] = modelLabels[raw.deepLinkRef.String]
		}
	}
	return out, nil
}

func idInClause(userID int64, ids []int64) (string, []any) {
	args := make([]any, 0, len(ids)+1)
	args = append(args, userID)
	var b strings.Builder
	for i, id := range ids {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteByte('?')
		args = append(args, id)
	}
	return b.String(), args
}

func formatEndpointLabel(connName, note, mainstreamName, baseURL string) string {
	for _, candidate := range []string{note, connName, mainstreamName, baseURL} {
		if trimmed := strings.TrimSpace(candidate); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func formatEndpointKeyLabel(connName, epNote, mainstreamName, baseURL, keyNote, credNote, head, tail string) string {
	epLabel := formatEndpointLabel(connName, epNote, mainstreamName, baseURL)
	note := strings.TrimSpace(credNote)
	if note == "" {
		note = strings.TrimSpace(keyNote)
	}
	mask := ""
	if head != "" || tail != "" {
		mask = head + "…" + tail
	}
	keyPart := mask
	if note != "" && mask != "" {
		keyPart = note + " (" + mask + ")"
	} else if note != "" {
		keyPart = note
	}
	if epLabel != "" && keyPart != "" {
		return epLabel + " · " + keyPart
	}
	if epLabel != "" {
		return epLabel
	}
	return keyPart
}

func sanitizeResourceLabel(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	count := 0
	for _, r := range trimmed {
		if unicode.IsControl(r) || r == 0x7f {
			continue
		}
		if count >= 200 {
			b.WriteRune('…')
			break
		}
		b.WriteRune(r)
		count++
	}
	return b.String()
}
