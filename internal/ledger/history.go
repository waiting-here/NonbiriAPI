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
	Asset, RequestID            string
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
	"blackjack":       {KindBlackjackReserve, KindBlackjackRelease, KindBlackjackSettle, KindBlackjackPayout},
	"duel":            {KindDuelQueueReserve, KindDuelQueueRelease, KindDuelSessionStart, KindDuelTerminal},
	"ai_match":        {KindAITicket, KindAITerminal},
	"checkin":         {KindCheckinAward},
	"onboarding":      {KindGameOnboardingReward},
	"loan":            {KindActivityLoan},
	"welfare":         {KindWelfareClaim},
	"thursday":        {KindThursdayContribution, KindThursdayPayout, KindThursdayFinalize},
	"fishing":         {KindFishingReserve, KindFishingSettle, KindFishingPayout, KindFishingRelease},
	"linklink":        {KindLinkLinkEntry, KindLinkLinkRefund},
	"rps":             {KindRPSQueueReserve, KindRPSQueueRelease, KindRPSSessionStart, KindRPSRoundCut, KindRPSTerminal, KindRPSRefund},
	"api":             {KindForwardReserve, KindForwardSettle, KindForwardRelease},
	"charity":         {KindCharityReserve, KindCharitySettle, KindCharityRelease},
	"donation":        {KindDonorReward},
	"admin":           {KindAdminUserAdjustment, KindRewardGrant},
	"site_reward":     {KindSiteReward, KindFundedSiteReward},
	"redemption_code": {KindRedemptionCode, KindFundedRedemptionCode},
	"attendance":      {KindAttendanceTier},
	"penalty":         {KindAntiAbusePenalty},
	"whale_haven":     {KindWhaleFeedPurchase, KindWhaleExchange},
	"lake_notes":      {KindLakeEntry, KindLakeExchange, KindLakeCollectionReward},
	"gacha":           {KindGachaTicketPurchase, KindGachaThemeReward},
	"picture_book":    {KindActivityExchange, KindImageReserve, KindImageSettle, KindImageRefund, KindImageDeleteFinalize},
	"inactivity":      {KindInactivityDecay},
	"steadycatch":     {KindCatchTicket, KindCatchRefund, KindCatchReward},
	"bluewhale":       {KindBlueWhaleTicket, KindBlueWhaleRefund, KindBlueWhaleReward},
	"fat_fish":        {KindFatFishUnlock, KindFatFishTicket, KindFatFishReward, KindFatFishRefund},
}

func ValidateHistoryFilter(filter HistoryFilter) error {
	if (filter.Asset != "" && !Asset(filter.Asset).valid() && filter.Asset != "all") || filter.Page < 1 || (filter.PageSize != 10 && filter.PageSize != 20 && filter.PageSize != 50 && filter.PageSize != 100) ||
		(filter.From != nil && !validUnix(*filter.From)) || (filter.To != nil && !validUnix(*filter.To)) ||
		(filter.From != nil && filter.To != nil && *filter.From >= *filter.To) ||
		(filter.Direction != "" && filter.Direction != "income" && filter.Direction != "expense") ||
		(filter.RequestID != "" && !db.ValidateOpaqueID(filter.RequestID, "req_")) ||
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
	page := HistoryPage{GameBalance: formatDisplayCredits(gameWallet.Balance.Big()), Data: []HistoryEntry{}, Page: "1", PageSize: filter.PageSize, Total: "0", TotalPages: "1",
		CurrentBalance: formatDisplayCredits(wallet.Balance.Big()), ServerNow: now}
	// Resolve wallets and their unfiltered heads in this same snapshot. A supplied
	// anchor must be present in at least one selected wallet, even on an empty page.
	wallets, anchor, head, err := historyWalletHeads(ctx, tx, userID, filter)
	if err != nil {
		return HistoryPage{}, err
	}
	if anchor == "" {
		return page, nil
	}
	page.Anchor = &anchor
	match := `ledger_seq<=? AND created_at>?`
	args := []any{head, now - DetailRetentionSeconds}
	if filter.RequestID != "" {
		match += historyRequestMatch
		args = append(args, filter.RequestID, "op_"+strings.TrimPrefix(filter.RequestID, "req_"))
		args = append(args, historyRequestArgs(userID, now)...)
		args = append(args, filter.RequestID)
	}
	if filter.From != nil {
		match += ` AND created_at>=?`
		args = append(args, *filter.From)
	}
	if filter.To != nil {
		match += ` AND created_at<?`
		args = append(args, *filter.To)
	}
	if filter.Direction != "" {
		sign := 1
		if filter.Direction == "expense" {
			sign = -1
		}
		match += ` AND delta_sign=?`
		args = append(args, sign)
	}
	if kinds := historyCategories[filter.Category]; len(kinds) != 0 {
		match += ` AND kind IN (` + strings.TrimRight(strings.Repeat("?,", len(kinds)), ",") + `)`
		for _, kind := range kinds {
			args = append(args, string(kind))
		}
	}
	var count int64
	query := `SELECT COUNT(*) FROM credit_wallet_history WHERE account_id IN (` + strings.TrimRight(strings.Repeat("?,", len(wallets)), ",") + `) AND ` + match
	if err := tx.QueryRowContext(ctx, query, append(wallets, args...)...).Scan(&count); err != nil {
		return HistoryPage{}, classifySQLError("history count", err)
	}
	if count == 0 {
		return page, nil
	}
	pages := (count-1)/int64(filter.PageSize) + 1
	current := min(filter.Page, pages)
	page.Page, page.Total, page.TotalPages = strconv.FormatInt(current, 10), strconv.FormatInt(count, 10), strconv.FormatInt(pages, 10)
	offset := (current - 1) * int64(filter.PageSize)
	limit := min(int64(filter.PageSize), count-offset)
	order := " ORDER BY ledger_seq DESC,line_no DESC"
	if tail := count - offset - limit; tail < offset {
		offset = tail
		order = " ORDER BY ledger_seq,line_no"
	}
	// Each branch streams one wallet in primary key order. SQLite merges the
	// branches for all assets and visits the ledger only for the selected keys.
	var selections []string
	var params []any
	for _, wallet := range wallets {
		selections = append(selections, `SELECT account_id,ledger_seq,line_no FROM credit_wallet_history WHERE account_id=? AND `+match)
		params = append(params, wallet)
		params = append(params, args...)
	}
	selection := strings.Join(selections, " UNION ALL ") + order + " LIMIT ? OFFSET ?"
	page.Data, err = readHistoryPage(ctx, tx, userID, now, selection, append(params, limit, offset))
	if err != nil {
		return HistoryPage{}, err
	}
	if int64(len(page.Data)) != limit {
		return HistoryPage{}, ErrInvariant
	}
	return page, nil
}

func historyWalletHeads(ctx context.Context, tx *sql.Tx, userID int64, filter HistoryFilter) (wallets []any, anchor string, head int64, err error) {
	// An asset can lack its own line in a supplied anchor operation and still
	// contribute earlier lines. Keep its account ID through the left join.
	query := `SELECT a.id,COALESCE(o.id,''),COALESCE(o.ledger_seq,0)
FROM credit_accounts a LEFT JOIN credit_operations o ON o.ledger_seq=(
 SELECT h.ledger_seq FROM credit_wallet_history h WHERE h.account_id=a.id`
	var args []any
	if filter.Anchor != "" {
		query += ` AND h.ledger_seq=(SELECT ledger_seq FROM credit_operations WHERE id=?)`
		args = append(args, filter.Anchor)
	}
	query += ` ORDER BY h.ledger_seq DESC LIMIT 1)
WHERE a.kind='user' AND a.user_id=?`
	args = append(args, userID)
	if filter.Asset != "all" {
		asset := filter.Asset
		if asset == "" {
			asset = string(General)
		}
		query += ` AND a.asset_type=?`
		args = append(args, asset)
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, "", 0, classifySQLError("history wallets", err)
	}
	defer rows.Close()
	for rows.Next() {
		var account, seq int64
		var id string
		if err := rows.Scan(&account, &id, &seq); err != nil {
			return nil, "", 0, classifySQLError("history wallet head", err)
		}
		wallets = append(wallets, account)
		if seq > head {
			head, anchor = seq, id
		}
	}
	if err := rows.Err(); err != nil {
		return nil, "", 0, classifySQLError("history wallets", err)
	}
	if filter.Anchor != "" && head == 0 {
		return nil, "", 0, ErrInvalidHistory
	}
	return wallets, anchor, head, nil
}

// The request filter must match the links shown on the unfiltered page.
// Donor rewards never enter this projection, even for self-donations.
const historyRequestID = `CASE WHEN o.source_type='logical_request' AND o.kind IN ('forward_reserve','forward_settle','forward_release','charity_reserve','charity_settle','charity_release')
THEN (SELECT l.logical_request_id FROM request_logs l WHERE l.logical_request_id=o.source_id AND l.user_id=?
AND (l.completed_at IS NULL OR l.completed_at>?) AND (l.route_kind NOT IN ` + requestkind.CharityKindsSQL + ` OR l.completed_at IS NOT NULL) LIMIT 1)
WHEN o.source_type='operation' AND o.kind='anti_abuse_penalty'
THEN (SELECT l.logical_request_id FROM request_logs l WHERE l.logical_request_id='req_'||substr(o.id,4) AND l.user_id=?
AND l.route_kind='charity_chat_completions' AND l.caller_error_code='content_too_short' AND l.completed_at>? LIMIT 1)
ELSE NULL END`

func historyRequestArgs(userID, now int64) []any {
	cutoff := now - 30*24*60*60
	return []any{userID, cutoff, userID, cutoff}
}

// Look up this request's operations by source and its possible short-request
// penalty by operation ID before matching the owner's wallet lines.
const historyRequestMatch = ` AND ledger_seq IN (
SELECT o.ledger_seq FROM (
 SELECT id,ledger_seq,kind,source_type,source_id FROM credit_operations WHERE source_type='logical_request' AND source_id=?
 UNION ALL
 SELECT id,ledger_seq,kind,source_type,source_id FROM credit_operations WHERE id=? AND source_type='operation'
) AS o WHERE ` + historyRequestID + `=?)`

func readHistoryPage(ctx context.Context, tx *sql.Tx, userID, now int64, selection string, args []any) ([]HistoryEntry, error) {
	query := `WITH selected AS MATERIALIZED (` + selection + `)
SELECT o.id,e.line_no,o.kind,o.source_type,o.source_id,o.source_seq,o.created_at,e.asset_type,e.delta_sign,e.delta_mag,
` + historyRequestID + `
FROM selected
CROSS JOIN credit_operations o ON o.ledger_seq=selected.ledger_seq
CROSS JOIN credit_entries e ON e.operation_id=o.id AND e.line_no=selected.line_no AND e.account_id=selected.account_id
ORDER BY o.ledger_seq DESC,e.line_no DESC`
	queryArgs := append(args, historyRequestArgs(userID, now)...)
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
