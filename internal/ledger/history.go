package ledger

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/requestkind"
)

var ErrInvalidHistory = errors.New("ledger: invalid history query")

type HistoryFilter struct {
	Asset                       string
	Page                        int64
	PageSize                    int
	From, To                    *int64
	Category, Direction, Anchor string
}

type HistoryEntry struct {
	Asset       Asset   `json:"asset_type"`
	OperationID string  `json:"operation_id"`
	Line        int     `json:"line"`
	Kind        Kind    `json:"kind"`
	Delta       string  `json:"delta"`
	CreatedAt   int64   `json:"created_at"`
	RequestID   *string `json:"request_id"`
}

type HistoryPage struct {
	GameBalance    string         `json:"game_balance"`
	Data           []HistoryEntry `json:"data"`
	Page           string         `json:"page"`
	PageSize       int            `json:"page_size"`
	Total          string         `json:"total"`
	TotalPages     string         `json:"total_pages"`
	Anchor         *string        `json:"anchor"`
	CurrentBalance string         `json:"current_balance"`
	ServerNow      int64          `json:"server_now"`
}

var historyCategories = map[string][]Kind{
	"checkin":      {KindCheckinAward},
	"onboarding":   {KindGameOnboardingReward},
	"loan":         {KindActivityLoan},
	"welfare":      {KindWelfareClaim},
	"thursday":     {KindThursdayContribution, KindThursdayPayout, KindThursdayFinalize},
	"fishing":      {KindFishingReserve, KindFishingSettle, KindFishingRelease},
	"linklink":     {KindLinkLinkEntry, KindLinkLinkRefund},
	"rps":          {KindRPSQueueReserve, KindRPSQueueRelease, KindRPSSessionStart, KindRPSRoundCut, KindRPSTerminal, KindRPSRefund},
	"api":          {KindForwardReserve, KindForwardSettle, KindForwardRelease},
	"charity":      {KindCharityReserve, KindCharitySettle, KindCharityRelease},
	"donation":     {KindDonorReward},
	"admin":        {KindAdminUserAdjustment, KindRewardGrant},
	"penalty":      {KindAntiAbusePenalty},
	"whale_haven":  {KindWhaleFeedPurchase, KindWhaleExchange},
	"lake_notes":   {KindLakeEntry, KindLakeExchange, KindLakeCollectionReward},
	"gacha":        {KindGachaTicketPurchase, KindGachaThemeReward},
	"picture_book": {KindActivityExchange, KindImageReserve, KindImageSettle, KindImageRefund, KindImageDeleteFinalize},
	"inactivity":   {KindInactivityDecay},
	"steadycatch":  {KindCatchTicket, KindCatchRefund, KindCatchReward},
	"bluewhale":    {KindBlueWhaleTicket, KindBlueWhaleRefund, KindBlueWhaleReward},
	"fat_fish":     {KindFatFishUnlock, KindFatFishTicket, KindFatFishReward, KindFatFishRefund},
}

func ValidateHistoryFilter(filter HistoryFilter) error {
	if (filter.Asset != "" && !Asset(filter.Asset).valid() && filter.Asset != "all") || filter.Page < 1 || (filter.PageSize != 10 && filter.PageSize != 20 && filter.PageSize != 50 && filter.PageSize != 100) ||
		(filter.From != nil && !validUnix(*filter.From)) || (filter.To != nil && !validUnix(*filter.To)) ||
		(filter.From != nil && filter.To != nil && *filter.From >= *filter.To) ||
		(filter.Direction != "" && filter.Direction != "income" && filter.Direction != "expense") ||
		(filter.Anchor != "" && !db.ValidateOpaqueID(filter.Anchor, "op_")) {
		return ErrInvalidHistory
	}
	if _, ok := historyCategories[filter.Category]; filter.Category != "" && !ok {
		return ErrInvalidHistory
	}
	return nil
}

// UserHistory reads a bounded owner projection in the caller's read transaction.
// The anchor belongs to this wallet; no global sequence or other account facts
// are returned. CurrentBalance is the current snapshot, not a historical balance.
func UserHistory(ctx context.Context, tx *sql.Tx, userID, now int64, filter HistoryFilter) (HistoryPage, error) {
	if ctx == nil || tx == nil || userID <= 0 || !validUnix(now) || ValidateHistoryFilter(filter) != nil {
		return HistoryPage{}, ErrInvalidHistory
	}
	wallet, err := UserAccount(ctx, tx, userID)
	if err != nil {
		return HistoryPage{}, err
	}
	gameWallet, err := UserAssetAccount(ctx, tx, userID, Game)
	if err != nil {
		return HistoryPage{}, err
	}
	walletWhere, walletArgs := "e.account_id=?", []any{wallet.ID}
	if filter.Asset == "game" {
		walletArgs = []any{gameWallet.ID}
	} else if filter.Asset == "all" {
		walletWhere, walletArgs = "e.account_id IN (SELECT id FROM credit_accounts WHERE kind='user' AND user_id=?)", []any{userID}
	} else if Asset(filter.Asset).IsActivity() {
		walletWhere, walletArgs = "e.account_id IN (SELECT id FROM credit_accounts WHERE kind='user' AND user_id=? AND asset_type=?)", []any{userID, filter.Asset}
	}
	page := HistoryPage{GameBalance: formatDisplayCredits(gameWallet.Balance.Big()), Data: []HistoryEntry{}, Page: "1", PageSize: filter.PageSize, Total: "0", TotalPages: "1",
		CurrentBalance: formatDisplayCredits(wallet.Balance.Big()), ServerNow: now}
	owner := walletWhere + ` AND e.account_kind_snapshot='user' AND e.delta_sign<>0`
	match := `o.created_at>?`
	args := []any{now - DetailRetentionSeconds}
	if filter.From != nil {
		match += ` AND o.created_at>=?`
		args = append(args, *filter.From)
	}
	if filter.To != nil {
		match += ` AND o.created_at<?`
		args = append(args, *filter.To)
	}
	if filter.Direction != "" {
		sign := 1
		if filter.Direction == "expense" {
			sign = -1
		}
		match += ` AND e.delta_sign=?`
		args = append(args, sign)
	}
	if kinds := historyCategories[filter.Category]; len(kinds) != 0 {
		match += ` AND o.kind IN (` + strings.TrimRight(strings.Repeat("?,", len(kinds)), ",") + `)`
		for _, kind := range kinds {
			args = append(args, string(kind))
		}
	}
	// Keep owner-first scans on the two covering indexes. The anchor includes
	// all nonzero lines in these wallets, even when no line matches the filters.
	from := ` FROM credit_entries e INDEXED BY idx_credit_entries_history
CROSS JOIN credit_operations o INDEXED BY idx_credit_operations_history ON o.id=e.operation_id WHERE ` + owner
	var lastMatch, count int64
	anchor := filter.Anchor
	if anchor == "" {
		query := `WITH lines AS (
SELECT o.ledger_seq,CASE WHEN ` + match + ` THEN o.ledger_seq END AS matched` + from + `
), summary AS (
SELECT MAX(ledger_seq) AS head,COUNT(matched) AS total,COALESCE(MAX(matched),0) AS last_match FROM lines
)
SELECT o.id,summary.last_match,summary.total FROM summary JOIN credit_operations o ON o.ledger_seq=summary.head`
		err = tx.QueryRowContext(ctx, query, append(args, walletArgs...)...).Scan(&anchor, &lastMatch, &count)
		if errors.Is(err, sql.ErrNoRows) {
			return page, nil
		}
		if err != nil {
			return HistoryPage{}, classifySQLError("history summary", err)
		}
	} else {
		var sequence int64
		query := `SELECT o.ledger_seq FROM credit_operations o CROSS JOIN credit_entries e ON e.operation_id=o.id WHERE o.id=? AND ` + owner + ` LIMIT 1`
		err = tx.QueryRowContext(ctx, query, append([]any{anchor}, walletArgs...)...).Scan(&sequence)
		if errors.Is(err, sql.ErrNoRows) {
			return HistoryPage{}, ErrInvalidHistory
		}
		if err != nil {
			return HistoryPage{}, classifySQLError("history anchor", err)
		}
		query = `SELECT COUNT(*),COALESCE(MAX(o.ledger_seq),0)` + from + ` AND ` + match + ` AND o.ledger_seq<=?`
		if err = tx.QueryRowContext(ctx, query, append(append(walletArgs, args...), sequence)...).Scan(&count, &lastMatch); err != nil {
			return HistoryPage{}, classifySQLError("history count", err)
		}
	}
	page.Anchor = &anchor
	if count == 0 {
		return page, nil
	}
	pages := (count-1)/int64(filter.PageSize) + 1
	current := min(filter.Page, pages)
	page.Page, page.Total, page.TotalPages = strconv.FormatInt(current, 10), strconv.FormatInt(count, 10), strconv.FormatInt(pages, 10)
	offset := (current - 1) * int64(filter.PageSize)
	limit := min(int64(filter.PageSize), count-offset)
	params := append(walletArgs, args...)

	// Limit by sequence before applying filters. Otherwise SQLite can choose
	// a global kind scan even with a narrow sequence range. Sparse results
	// fall back to the owner query, including any gaps and late events.
	const probeSize = 256
	if offset+limit <= probeSize {
		probe := ` FROM (
 SELECT id,ledger_seq,created_at,kind FROM credit_operations WHERE ledger_seq<=? ORDER BY ledger_seq DESC LIMIT ?
) o CROSS JOIN credit_entries e INDEXED BY idx_credit_entries_history ON e.operation_id=o.id
WHERE ` + owner + ` AND ` + match + ` ORDER BY o.ledger_seq DESC,e.line_no DESC`
		probeArgs := append([]any{lastMatch, probeSize}, params...)
		page.Data, err = readHistoryPage(ctx, tx, userID, now, probe, append(probeArgs, limit, offset))
		if err != nil {
			return HistoryPage{}, err
		}
		if int64(len(page.Data)) == limit {
			return page, nil
		}
	}

	// Start from the closer end so a request for the last page only keeps a
	// page of sort keys. The outer query always restores newest-first order.
	order := " ORDER BY o.ledger_seq DESC,e.line_no DESC"
	if tail := count - offset - limit; tail < offset {
		offset = tail
		order = " ORDER BY o.ledger_seq,e.line_no"
	}
	page.Data, err = readHistoryPage(ctx, tx, userID, now, from+` AND `+match+` AND o.ledger_seq<=?`+order, append(params, lastMatch, limit, offset))
	if err != nil {
		return HistoryPage{}, err
	}
	return page, nil
}

func readHistoryPage(ctx context.Context, tx *sql.Tx, userID, now int64, selection string, args []any) ([]HistoryEntry, error) {
	// A donor reward never enters the request lookup, even for a self-donation.
	query := `WITH selected AS MATERIALIZED (SELECT e.operation_id,e.line_no` + selection + ` LIMIT ? OFFSET ?)
SELECT o.id,e.line_no,o.kind,o.source_type,o.source_id,o.source_seq,o.created_at,e.asset_type,e.delta_sign,e.delta_mag,
CASE WHEN o.source_type='logical_request' AND o.kind IN ('forward_reserve','forward_settle','forward_release','charity_reserve','charity_settle','charity_release')
THEN (SELECT l.logical_request_id FROM request_logs l WHERE l.logical_request_id=o.source_id AND l.user_id=?
AND (l.completed_at IS NULL OR l.completed_at>?) AND (l.route_kind NOT IN ` + requestkind.CharityKindsSQL + ` OR l.completed_at IS NOT NULL) LIMIT 1)
WHEN o.source_type='operation' AND o.kind='anti_abuse_penalty'
THEN (SELECT l.logical_request_id FROM request_logs l WHERE l.logical_request_id='req_'||substr(o.id,4) AND l.user_id=?
AND l.route_kind='charity_chat_completions' AND l.caller_error_code='content_too_short' AND l.completed_at>? LIMIT 1)
ELSE NULL END
FROM selected
JOIN credit_entries e ON e.operation_id=selected.operation_id AND e.line_no=selected.line_no
JOIN credit_operations o ON o.id=e.operation_id
ORDER BY o.ledger_seq DESC,e.line_no DESC`
	queryArgs := append(args, userID, now-30*24*60*60, userID, now-30*24*60*60)
	rows, err := tx.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		return nil, classifySQLError("history entries", err)
	}
	defer rows.Close()
	var entries []HistoryEntry
	for rows.Next() {
		var entry HistoryEntry
		var sourceType, sourceID string
		var sourceSeq, magnitude []byte
		var sign int
		var requestID sql.NullString
		if err := rows.Scan(&entry.OperationID, &entry.Line, &entry.Kind, &sourceType, &sourceID, &sourceSeq,
			&entry.CreatedAt, &entry.Asset, &sign, &magnitude, &requestID); err != nil {
			return nil, classifySQLError("history row", err)
		}
		valid := validExportOperation(UserExportEntry{OperationID: entry.OperationID, Kind: entry.Kind,
			SourceType: sourceType, SourceID: sourceID, CreatedAt: entry.CreatedAt}, sourceSeq)
		amount, amountErr := amountFromParts(sign, magnitude)
		clear(sourceSeq)
		clear(magnitude)
		if !valid || !entry.Asset.valid() || amountErr != nil || !validAssetAmount(entry.Asset, amount) || entry.Line < 0 || entry.Line > 255 {
			return nil, ErrInvariant
		}
		entry.Delta = formatDisplayCredits(amount.Big())
		if requestID.Valid {
			if !db.ValidateOpaqueID(requestID.String, "req_") {
				return nil, ErrInvariant
			}
			entry.RequestID = &requestID.String
		}
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, classifySQLError("history rows", err)
	}
	return entries, nil
}
