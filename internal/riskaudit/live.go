package riskaudit

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"strconv"
	"time"
)

// A live review uses short read snapshots, never the write queue for saved
// scans. Limit is the number of matches. HasMore only means that unexamined
// candidates remain; the caller checks for a hit before offering another page.
const (
	liveUserBatch   = 4000
	liveSourceBatch = 40000
	liveReadSlice   = 450 * time.Millisecond
)

func (r *Repository) liveMatches(ctx context.Context, actor Actor, w Window, signal string, afterAt int64) (any, error) {
	if signal != "client" && !validUserSignal(signal) {
		return nil, ErrInvalid
	}
	if signal == "client" && w.After != 0 && (afterAt < w.From || afterAt >= w.To) {
		return nil, ErrInvalid
	}
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// A later insert can have an old observation time. Use the same source
	// ceiling for every continuation, even when its value is zero.
	if !w.WatermarkSet {
		if err = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(source_id),0) FROM request_source_facts").Scan(&w.Watermark); err != nil {
			return nil, ErrUnavailable
		}
	}
	until := time.Now().Add(liveReadSlice)
	if signal == "client" {
		return liveClients(ctx, tx, w, afterAt, until)
	}
	config, err := readConfig(ctx, tx)
	if err != nil {
		return nil, err
	}
	gaps, err := readGaps(ctx, tx, w.From, w.To)
	if err != nil {
		return nil, err
	}
	page, err := liveUsers(ctx, tx, w, signal, config, gaps, maxReadMinutes, until)
	if err != nil {
		return nil, err
	}
	addReviewNames(ctx, tx, actor, page.Items)
	return page, nil
}

func liveUsers(ctx context.Context, tx *sql.Tx, w Window, signal string, config Config, gaps map[int64]bool, budget int, until time.Time) (Page[UserSummary], error) {
	page := Page[UserSummary]{Items: []UserSummary{}, From: w.From, To: w.To, Coverage: "observed_minutes", Watermark: strconv.FormatInt(w.Watermark, 10), Revision: strconv.FormatInt(config.Revision, 10)}
	limit := w.Limit
	w.Limit = MaxPage
	if signal == "" {
		w.Limit = limit
	}
	for {
		if ctx.Err() != nil {
			return page, ErrUnavailable
		}
		users, err := candidateUserIDs(ctx, tx, w, w.Watermark)
		if err != nil {
			return page, err
		}
		page.HasMore = len(users) > w.Limit
		if page.HasMore {
			users = users[:w.Limit]
		}
		// Never summarize half an account. The first observation outside the
		// budget identifies the group to reread in the next snapshot.
		minutes, _, err := readMinutePage(ctx, tx, users, w, budget+1)
		if err != nil {
			return page, err
		}
		if len(minutes) > budget {
			pending := minutes[budget].UserID
			minutes = minutes[:budget]
			for len(users) > 0 && users[len(users)-1] >= pending {
				users = users[:len(users)-1]
			}
			if len(users) == 0 && page.Scanned == 0 {
				page.Coverage = "bounded_scan"
				page.HasMore = false
				return page, nil
			}
			page.HasMore = true
		}
		budget -= len(minutes)
		for i, item := range summarizeUserMinutes(users, minutes, gaps, config, w.To, w.Kind) {
			page.Scanned++
			page.Next = item.UserID
			if item.matchesSignal(signal) {
				page.Items = append(page.Items, item)
				if len(page.Items) == limit {
					page.HasMore = page.HasMore || i+1 < len(users)
					return page, nil
				}
			}
		}
		if !page.HasMore || budget == 0 || page.Scanned >= liveUserBatch || time.Now().After(until) {
			return page, nil
		}
		w.After = page.Next
	}
}

// Source position is the pair (time, source ID). Log IDs can arrive
// out of order and do not let the time index seek past a busy second.
func liveClients(ctx context.Context, tx *sql.Tx, w Window, afterAt int64, until time.Time) (Page[SourceRequest], error) {
	page := Page[SourceRequest]{Items: []SourceRequest{}, From: w.From, To: w.To, Coverage: "source_page", Watermark: strconv.FormatInt(w.Watermark, 10)}
	rules, err := rulesTx(ctx, tx)
	if err != nil {
		return page, err
	}
	h := sha256.New()
	active := rules[:0]
	for _, rule := range rules {
		if rule.Enabled {
			fmt.Fprintf(h, "%s/%d\n", rule.ID, rule.Revision)
			active = append(active, rule)
		}
	}
	page.Revision = hex.EncodeToString(h.Sum(nil))
	if len(active) == 0 {
		page.Coverage = "no_rules"
		return page, nil
	}
	cursor := ClientScan{To: w.To, afterAt: max(w.From, afterAt), afterSource: w.After, upperSource: w.Watermark}
	ids := make([]int64, 0, w.Limit)
	for {
		candidates, err := readScanCandidates(ctx, tx, cursor)
		if err != nil {
			return page, ErrUnavailable
		}
		page.HasMore = len(candidates) == clientScanBatchSize
		for i, item := range candidates {
			if ctx.Err() != nil {
				return page, ErrUnavailable
			}
			page.Scanned++
			page.NextAt, page.Next = item.at, item.sourceID
			if (w.Kind != "" && w.Kind != "total" && w.Kind != item.kind) || (w.Model != "" && w.Model != item.model) {
				continue
			}
			if item.invalid {
				page.Coverage = "invalid_source"
			}
			if len(matchRules(item.source, active, false)) == 0 {
				continue
			}
			ids = append(ids, item.id)
			if len(ids) == w.Limit {
				page.HasMore = page.HasMore || i+1 < len(candidates)
				break
			}
		}
		if !page.HasMore || len(ids) == w.Limit || page.Scanned >= liveSourceBatch || time.Now().After(until) {
			break
		}
		cursor.afterAt, cursor.afterSource = page.NextAt, page.Next
	}
	if len(ids) > 0 {
		page.Items, err = matchedSources(ctx, tx, ids, active)
		if err != nil {
			return page, ErrUnavailable
		}
	}
	return page, nil
}
