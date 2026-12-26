package riskaudit

import (
	"context"
	"database/sql"
	"errors"
)

// Use the count already frozen at task creation only as a cost hint. It may
// be stale after source retirement and must never decide when a scan ends.
const scanGroupProbeSize = 512

type groupQueries struct {
	full, boundary, prefix, tail string
}

const (
	groupJoin    = "request_source_facts s JOIN request_logs l ON l.id=s.request_log_id"
	groupWindow  = " AND s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND l.origin_user_id IS NOT NULL"
	groupQuality = " AND s.kind IN ('self','charity','unclassified') AND (?='total' OR s.kind=?) AND s.ip_quality IN ('direct_peer','trusted_forwarded')"

	discordSelect  = "SELECT l.origin_discord_id,s.request_log_id FROM "
	discordOrdered = discordSelect + "request_logs l INDEXED BY idx_request_logs_origin_discord CROSS JOIN request_source_facts s ON s.request_log_id=l.id"
	discordFilter  = " WHERE l.origin_discord_id>?" + groupWindow + groupQuality
	discordOrder   = " ORDER BY l.origin_discord_id,s.occurred_at,s.request_log_id LIMIT 1"

	ipSelect  = "SELECT s.effective_ip,s.request_log_id FROM "
	ipOrdered = ipSelect + "request_source_facts s INDEXED BY idx_request_sources_ip_time JOIN request_logs l ON l.id=s.request_log_id"
	ipFilter  = " WHERE s.effective_ip>?" + groupWindow + " AND ((?=0 AND l.origin_discord_id IS NOT NULL) OR l.origin_user_id=?)" + groupQuality
	ipOrder   = " ORDER BY s.effective_ip,s.occurred_at,s.request_log_id LIMIT 1"
)

var discordGroups = groupQueries{
	full:     discordSelect + groupJoin + discordFilter + discordOrder,
	boundary: "SELECT origin_discord_id FROM request_logs INDEXED BY idx_request_logs_origin_discord WHERE origin_discord_id>? ORDER BY origin_discord_id,started_at,id LIMIT 1 OFFSET ?",
	prefix:   discordOrdered + discordFilter + " AND l.origin_discord_id<?" + discordOrder,
	tail:     discordOrdered + discordFilter + discordOrder,
}

var ipGroups = groupQueries{
	full:     ipSelect + groupJoin + ipFilter + ipOrder,
	boundary: "SELECT effective_ip FROM request_source_facts INDEXED BY idx_request_sources_ip_time WHERE effective_ip>? ORDER BY effective_ip,occurred_at,source_id LIMIT 1 OFFSET ?",
	prefix:   ipOrdered + ipFilter + " AND s.effective_ip<?" + ipOrder,
	tail:     ipOrdered + ipFilter + ipOrder,
}

func (s *ClientScan) groupByDiscord() bool {
	return s.ScanKind == "user_ips" && s.UserID == 0
}

// Only whole groups strictly before the boundary can be decided locally.
// The first qualifying source may be late in a group, and ties use request
// log ID, not source ID. All reads share the checkpoint transaction.
func (scan *ClientScan) nextSourceGroup(ctx context.Context, tx *sql.Tx, after string, from int64) (string, int64, error) {
	q := discordGroups
	args := []any{after, from, scan.To, scan.upperSource}
	if !scan.groupByDiscord() {
		q = ipGroups
		args = append(args, scan.UserID, scan.UserID)
	}
	args = append(args, scan.Kind, scan.Kind)
	find := func(query string, args []any) (string, int64, error) {
		var key string
		var root int64
		err := tx.QueryRowContext(ctx, query, args...).Scan(&key, &root)
		return key, root, err
	}
	if scan.UserID != 0 || scan.Candidates < scanGroupProbeSize {
		return find(q.full, args)
	}
	var boundary string
	err := tx.QueryRowContext(ctx, q.boundary, after, scanGroupProbeSize-1).Scan(&boundary)
	if errors.Is(err, sql.ErrNoRows) {
		// The remaining index entries fit in the probe.
		return find(q.tail, args)
	}
	if err != nil {
		return "", 0, err
	}
	key, root, err := find(q.prefix, append(args, boundary))
	if !errors.Is(err, sql.ErrNoRows) {
		return key, root, err
	}
	// A large first group or a sparse prefix says nothing about later keys.
	return find(q.full, args)
}
