package riskaudit

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	sqlite "github.com/waiting-here/NonbiriAPI/internal/sqliteadapter"
)

const (
	ScanLifetime        = 24 * time.Hour
	ScanBatchSize       = 500
	clientScanBatchSize = 100
	MaxScanResults      = 100000
	MaxScanCandidates   = 1000000
	MaxRetainedScans    = 200
	MaxRunningScans     = 20
	MaxActorScans       = 2
)

var scanTokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

// ScanUserID rejects a supplied empty or zero target instead of widening it to
// the whole-site scan. An omitted field retains the existing scan behavior.
type ScanUserID int64

func (id ScanUserID) MarshalJSON() ([]byte, error) {
	return json.Marshal(strconv.FormatInt(int64(id), 10))
}

func (id *ScanUserID) UnmarshalJSON(raw []byte) error {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ErrInvalid
	}
	parsed, err := strconv.ParseInt(value, 10, 64)
	if err != nil || parsed <= 0 || strconv.FormatInt(parsed, 10) != value {
		return ErrInvalid
	}
	*id = ScanUserID(parsed)
	return nil
}

// A request token makes a repeated creation safe after a lost HTTP response.
// Relative windows resolve once, when the first creation commits.
type ScanInput struct {
	RequestToken  string     `json:"request_token"`
	From          int64      `json:"from,omitempty"`
	To            int64      `json:"to,omitempty"`
	LookbackHours int64      `json:"lookback_hours,omitempty"`
	Kind          string     `json:"kind,omitempty"`
	Model         string     `json:"model,omitempty"`
	ScanKind      string     `json:"scan_kind,omitempty"`
	Signal        string     `json:"signal,omitempty"`
	UserID        ScanUserID `json:"user_id,omitempty"`
}

type ClientScan struct {
	ID              string `json:"id"`
	State           string `json:"state"`
	Reason          string `json:"reason"`
	From            int64  `json:"from"`
	To              int64  `json:"to"`
	Kind            string `json:"kind"`
	Model           string `json:"model"`
	Candidates      int64  `json:"candidates,string"`
	Scanned         int64  `json:"scanned,string"`
	Matched         int    `json:"matched"`
	CreatedAt       int64  `json:"created_at"`
	UpdatedAt       int64  `json:"updated_at"`
	ExpiresAt       int64  `json:"expires_at"`
	RuleCount       int    `json:"rule_count"`
	ScanKind        string `json:"scan_kind"`
	Signal          string `json:"signal,omitempty"`
	UserID          int64  `json:"user_id,omitempty,string"`
	FilterRevision  int64  `json:"filter_revision"`
	Changed         bool   `json:"changed"`
	Coverage        string `json:"coverage"`
	TruncatedReason string `json:"truncated_reason,omitempty"`
	SourceWatermark string `json:"source_watermark"`
	LastSourceAt    *int64 `json:"last_source_at,omitempty"`
	LastSourceID    string `json:"last_source_id,omitempty"`
	owner           int64
	admin           bool
	upper           int64
	upperSource     int64
	afterSource     int64
	afterAt         int64
	afterID         int64
	rules           []Rule
	checkpoint      string
	config          Config
}

type scanCheckpoint struct {
	PendingDiscord string    `json:"pending_discord,omitempty"`
	AfterDiscord   string    `json:"after_discord,omitempty"`
	UserIPSummary  *UserIPs  `json:"user_ip_summary,omitempty"`
	Signal         string    `json:"signal,omitempty"`
	Config         Config    `json:"config"`
	PendingUser    int64     `json:"pending_user,omitempty"`
	AfterUser      int64     `json:"after_user,omitempty"`
	PendingIP      string    `json:"pending_ip,omitempty"`
	AfterIP        string    `json:"after_ip,omitempty"`
	SourceAt       int64     `json:"source_at,omitempty"`
	SourceID       int64     `json:"source_id,omitempty"`
	IPSummary      *SharedIP `json:"ip_summary,omitempty"`
}

const scanCommonColumns = `id,user_id,admin,state,reason,from_at,to_at,call_kind,model,upper_log_id,after_at,after_log_id,candidates,scanned,matched,created_at,updated_at,expires_at,kind,filter_revision,checkpoint_json,coverage_json,changed,upper_source_id,after_source_id,query_json`
const scanColumns = scanCommonColumns + `,rules_json`
const scanMetaColumns = scanCommonColumns + `,json_array_length(rules_json)`

// Completed, cancelled, and failed scans never resume. Retain only the
// non-identity configuration in their checkpoint during the 24-hour result TTL.
const scanCheckpointWithoutIdentitySQL = `json_remove(checkpoint_json,'$.pending_user','$.after_user','$.pending_ip','$.after_ip','$.source_at','$.source_id','$.ip_summary','$.pending_discord','$.after_discord','$.user_ip_summary')`

func readScan(row scanner) (ClientScan, error) {
	return readScanRow(row, true)
}
func readScanRow(row scanner, hydrate bool) (ClientScan, error) {
	var out ClientScan
	var raw string
	var ruleValue any = &raw
	if !hydrate {
		ruleValue = &out.RuleCount
	}
	var coverage, query string
	err := row.Scan(&out.ID, &out.owner, &out.admin, &out.State, &out.Reason, &out.From, &out.To, &out.Kind, &out.Model, &out.upper, &out.afterAt, &out.afterID, &out.Candidates, &out.Scanned, &out.Matched, &out.CreatedAt, &out.UpdatedAt, &out.ExpiresAt, &out.ScanKind, &out.FilterRevision, &out.checkpoint, &coverage, &out.Changed, &out.upperSource, &out.afterSource, &query, ruleValue)
	if errors.Is(err, sql.ErrNoRows) {
		return out, ErrNotFound
	}
	if err != nil {
		return out, err
	}
	var input ScanInput
	if len(query) > 4096 || json.Unmarshal([]byte(query), &input) != nil || input.UserID < 0 {
		return out, ErrUnavailable
	}
	out.UserID = int64(input.UserID)
	out.Coverage = "complete"
	if out.State == "queued" || out.State == "running" {
		out.Coverage = "partial"
	}
	if out.State == "limited" || out.State == "failed" || out.State == "cancelled" {
		out.Coverage, out.TruncatedReason = "partial", out.Reason
	}
	if out.Changed {
		out.Coverage = "changed"
	}
	if len(coverage) > 4096 || len(out.checkpoint) > 16384 {
		return out, ErrUnavailable
	}
	out.SourceWatermark = strconv.FormatInt(out.upperSource, 10)
	var coverageFacts struct {
		Partial      bool   `json:"partial"`
		Reason       string `json:"reason"`
		LastSourceAt *int64 `json:"last_source_at"`
		LastSourceID *int64 `json:"last_source_id"`
	}
	if json.Unmarshal([]byte(coverage), &coverageFacts) == nil {
		out.LastSourceAt = coverageFacts.LastSourceAt
		if coverageFacts.LastSourceID != nil {
			out.LastSourceID = strconv.FormatInt(*coverageFacts.LastSourceID, 10)
		}
		if coverageFacts.Partial && out.Coverage == "complete" {
			out.Coverage = "partial"
			out.TruncatedReason = coverageFacts.Reason
		}
	}
	var frozen scanCheckpoint
	if json.Unmarshal([]byte(out.checkpoint), &frozen) == nil {
		out.Signal, out.config = frozen.Signal, frozen.Config
	}
	if !hydrate {
		return out, nil
	}
	if len(raw) > 16<<20 || json.Unmarshal([]byte(raw), &out.rules) != nil || len(out.rules) > MaxRules {
		return out, ErrUnavailable
	}
	for _, rule := range out.rules {
		if validateRule(rule) != nil || !rule.Enabled {
			return out, ErrUnavailable
		}
	}
	out.RuleCount = len(out.rules)
	return out, nil
}

func (r *Repository) CreateScan(ctx context.Context, actor Actor, input ScanInput) (ClientScan, error) {
	if !scanTokenPattern.MatchString(input.RequestToken) || input.LookbackHours < 0 || input.LookbackHours > 720 || (input.LookbackHours > 0 && (input.From != 0 || input.To != 0)) {
		return ClientScan{}, ErrInvalid
	}
	if input.ScanKind == "" {
		input.ScanKind = "client_hits"
	}
	if input.ScanKind != "client_hits" && input.ScanKind != "users" && input.ScanKind != "shared_ips" && input.ScanKind != "user_ips" ||
		!validUserSignal(input.Signal) ||
		(input.ScanKind != "users" && input.Signal != "") ||
		(input.ScanKind != "client_hits" && input.Model != "") ||
		input.UserID < 0 || (input.UserID != 0 && input.ScanKind != "user_ips") {
		return ClientScan{}, ErrInvalid
	}
	if input.Kind == "" {
		input.Kind = "total"
	}
	encoded, _ := json.Marshal(input)
	tx, err := r.begin(ctx, actor, true)
	if err != nil {
		return ClientScan{}, err
	}
	defer tx.Rollback()
	var priorID, priorQuery string
	var priorExpiry int64
	err = tx.QueryRowContext(ctx, `SELECT id,query_json,expires_at FROM risk_client_scans WHERE user_id=? AND request_token=?`, actor.UserID, input.RequestToken).Scan(&priorID, &priorQuery, &priorExpiry)
	if err == nil {
		if priorQuery != string(encoded) || priorExpiry <= r.now().Unix() {
			return ClientScan{}, ErrConflict
		}
		managementlog.MarkReplay(ctx)
		return r.ownedScan(ctx, tx, actor, priorID, false)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return ClientScan{}, err
	}
	if input.UserID != 0 {
		var exists bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id=?)`, input.UserID).Scan(&exists); err != nil {
			return ClientScan{}, err
		}
		if !exists {
			return ClientScan{}, ErrNotFound
		}
	}
	now := r.now().Unix()
	config, err := readConfig(ctx, tx)
	if err != nil {
		return ClientScan{}, err
	}
	w := Window{From: input.From, To: input.To, Kind: input.Kind, Model: input.Model, Limit: MaxPage}
	if input.LookbackHours > 0 {
		w.From, w.To = max(0, now-input.LookbackHours*3600), now
	} else if input.ScanKind == "shared_ips" && input.From == 0 && input.To == 0 {
		w.From, w.To = max(0, now-int64(config.SharedIPHours)*3600), now
	}
	w, err = w.validate(now)
	if err != nil {
		return ClientScan{}, err
	}
	var retained, running, unfinished int
	if err = tx.QueryRowContext(ctx, `SELECT count(*),COALESCE(sum(state IN ('queued','running')),0),COALESCE(sum(user_id=? AND state IN ('queued','running')),0) FROM risk_client_scans WHERE expires_at>?`, actor.UserID, now).Scan(&retained, &running, &unfinished); err != nil {
		return ClientScan{}, err
	}
	if retained >= MaxRetainedScans || running >= MaxRunningScans || unfinished >= MaxActorScans {
		return ClientScan{}, ErrConflict
	}
	var rules []Rule
	if input.ScanKind == "client_hits" {
		rules, err = rulesTx(ctx, tx)
		if err != nil {
			return ClientScan{}, err
		}
	}
	frozen := make([]Rule, 0, len(rules))
	for _, rule := range rules {
		if !rule.Enabled {
			continue
		}
		// Actor identities are not needed to reproduce rule matching.
		rule.CreatedByUserID, rule.UpdatedByUserID = nil, nil
		frozen = append(frozen, rule)
	}
	raw, err := json.Marshal(frozen)
	if err != nil || len(raw) > 16<<20 {
		return ClientScan{}, ErrUnavailable
	}
	var upper, upperSource, total int64
	if err = tx.QueryRowContext(ctx, `SELECT (SELECT COALESCE(MAX(request_log_id),0) FROM request_source_facts),(SELECT COALESCE(MAX(source_id),0) FROM request_source_facts)`).Scan(&upper, &upperSource); err != nil {
		return ClientScan{}, err
	}
	where, args := scanPredicate(w.From, w.To, upperSource)
	switch input.ScanKind {
	case "client_hits":
		err = tx.QueryRowContext(ctx, `SELECT count(*) FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE `+where, args...).Scan(&total)
	case "users":
		err = tx.QueryRowContext(ctx, `SELECT
 (SELECT count(*) FROM request_source_facts WHERE occurred_at>=? AND occurred_at<? AND source_id<=? AND user_id IS NOT NULL AND kind IN ('self','charity','unclassified'))
 +(SELECT count(*) FROM (SELECT DISTINCT user_id FROM risk_audit_minutes WHERE minute>=? AND minute<?) m WHERE NOT EXISTS (
 SELECT 1 FROM request_source_facts s WHERE s.user_id=m.user_id AND s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND s.kind IN ('self','charity','unclassified')))
`, w.From, w.To, upperSource, w.From, w.To, w.From, w.To, upperSource).Scan(&total)
	case "shared_ips":
		err = tx.QueryRowContext(ctx, `SELECT count(*) FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND l.origin_discord_id IS NOT NULL AND l.origin_user_id IS NOT NULL AND s.kind IN ('self','charity','unclassified') AND (?='total' OR s.kind=?) AND s.ip_quality IN ('direct_peer','trusted_forwarded')`, w.From, w.To, upperSource, w.Kind, w.Kind).Scan(&total)
	case "user_ips":
		if input.UserID != 0 {
			err = tx.QueryRowContext(ctx, `SELECT count(*) FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE l.origin_user_id=? AND s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND s.kind IN ('self','charity','unclassified') AND (?='total' OR s.kind=?) AND s.ip_quality IN ('direct_peer','trusted_forwarded')`, input.UserID, w.From, w.To, upperSource, w.Kind, w.Kind).Scan(&total)
		} else {
			err = tx.QueryRowContext(ctx, `SELECT count(*) FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND l.origin_discord_id IS NOT NULL AND l.origin_user_id IS NOT NULL AND s.kind IN ('self','charity','unclassified') AND (?='total' OR s.kind=?) AND s.ip_quality IN ('direct_peer','trusted_forwarded')`, max(int64(0), w.From-int64(config.UserIPWindowHours)*3600), w.To, upperSource, w.Kind, w.Kind).Scan(&total)
		}
	}
	if err != nil {
		return ClientScan{}, err
	}
	id, err := db.GenerateOpaqueID("scn_")
	if err != nil {
		return ClientScan{}, err
	}
	state := "queued"
	if total == 0 || input.ScanKind == "client_hits" && len(frozen) == 0 {
		state = "completed"
	}
	checkpoint, err := json.Marshal(scanCheckpoint{Signal: input.Signal, Config: config})
	if err != nil {
		return ClientScan{}, err
	}
	coverage := `{}`
	if input.UserID != 0 {
		var excluded bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM request_logs l LEFT JOIN request_source_facts s ON s.request_log_id=l.id WHERE (l.origin_user_id=? OR (l.origin_user_id IS NULL AND l.user_id=?)) AND l.route_kind<>'model_discovery' AND ((s.request_log_id IS NULL AND l.started_at>=? AND l.started_at<?) OR (s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND s.kind IN ('self','charity','unclassified') AND (?='total' OR s.kind=?) AND (l.origin_user_id IS NULL OR s.ip_quality NOT IN ('direct_peer','trusted_forwarded')))))`, input.UserID, input.UserID, w.From, w.To, w.From, w.To, upperSource, w.Kind, w.Kind).Scan(&excluded)
		if err != nil {
			return ClientScan{}, err
		}
		if excluded {
			coverage = `{"partial":true,"reason":"identity_or_ip_unavailable"}`
		}
	} else if input.ScanKind == "user_ips" || input.ScanKind == "shared_ips" {
		prefix := w.From
		if input.ScanKind == "user_ips" {
			prefix = max(int64(0), prefix-int64(config.UserIPWindowHours)*3600)
		}
		var excluded bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=? AND s.kind IN ('self','charity','unclassified') AND (?='total' OR s.kind=?) AND (l.origin_discord_id IS NULL OR l.origin_user_id IS NULL OR s.ip_quality NOT IN ('direct_peer','trusted_forwarded')))`, prefix, w.To, upperSource, w.Kind, w.Kind).Scan(&excluded)
		if err != nil {
			return ClientScan{}, err
		}
		if excluded || prefix < now-int64(Retention/time.Second) {
			coverage = `{"partial":true,"reason":"identity_or_ip_unavailable"}`
			if prefix < now-int64(Retention/time.Second) {
				coverage = `{"partial":true,"reason":"prefix_retention"}`
			}
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO risk_client_scans(id,user_id,admin,request_token,query_json,rules_json,state,from_at,to_at,call_kind,model,upper_log_id,after_at,candidates,created_at,updated_at,expires_at,kind,filter_revision,checkpoint_json,upper_source_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, actor.UserID, actor.Admin, input.RequestToken, string(encoded), string(raw), state, w.From, w.To, w.Kind, w.Model, upper, w.From, total, now, now, now+int64(ScanLifetime/time.Second), input.ScanKind, config.Revision, string(checkpoint), upperSource)
	if err != nil {
		return ClientScan{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE risk_client_scans SET coverage_json=? WHERE id=?`, coverage, id); err != nil {
		return ClientScan{}, err
	}
	out, err := readScan(tx.QueryRowContext(ctx, `SELECT `+scanColumns+` FROM risk_client_scans WHERE id=?`, id))
	if err != nil {
		return out, err
	}
	managementlog.SetTarget(ctx, "risk_scan", id, "")
	managementlog.SetCorrelation(ctx, "risk_scan", id)
	outcome := managementlog.Accepted
	if out.State != "queued" && out.State != "running" {
		outcome = managementlog.Succeeded
	}
	managementlog.SetResult(ctx, managementlog.Result{Outcome: outcome})
	if err = managementlog.Commit(ctx, tx); err != nil {
		return out, err
	}
	if out.State == "queued" {
		r.wakeScans()
	}
	return out, nil
}

func scanPredicate(from, to, upper int64) (string, []any) {
	where := `l.origin_user_id IS NOT NULL AND s.kind IN ('self','charity','unclassified') AND s.occurred_at>=? AND s.occurred_at<? AND s.source_id<=?`
	args := []any{from, to, upper}
	return where, args
}

func (r *Repository) ownedScan(ctx context.Context, tx *sql.Tx, actor Actor, id string, hydrate bool) (ClientScan, error) {
	if !db.ValidateOpaqueID(id, "scn_") {
		return ClientScan{}, ErrInvalid
	}
	columns := scanMetaColumns
	if hydrate {
		columns = scanColumns
	}
	return readScanRow(tx.QueryRowContext(ctx, `SELECT `+columns+` FROM risk_client_scans WHERE id=? AND user_id=? AND admin=? AND expires_at>? AND reason<>'permission_changed'`, id, actor.UserID, actor.Admin, r.now().Unix()), hydrate)
}

func (r *Repository) GetScan(ctx context.Context, actor Actor, id string) (ClientScan, error) {
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return ClientScan{}, err
	}
	defer tx.Rollback()
	return r.ownedScan(ctx, tx, actor, id, false)
}

func (r *Repository) RecentScans(ctx context.Context, actor Actor) ([]ClientScan, error) {
	return r.recentScans(ctx, actor, 10, true)
}

func (r *Repository) RecentTasks(ctx context.Context, actor Actor) ([]ClientScan, error) {
	return r.recentScans(ctx, actor, MaxRetainedScans, false)
}

func (r *Repository) recentScans(ctx context.Context, actor Actor, limit int, clientOnly bool) ([]ClientScan, error) {
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT `+scanMetaColumns+` FROM risk_client_scans
		WHERE user_id=? AND admin=? AND expires_at>? AND reason<>'permission_changed'
		AND (NOT ? OR kind='client_hits')
		ORDER BY created_at DESC,id DESC LIMIT ?`, actor.UserID, actor.Admin, r.now().Unix(), clientOnly, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ClientScan, 0)
	for rows.Next() {
		item, err := readScanRow(rows, false)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (r *Repository) CancelScan(ctx context.Context, actor Actor, id string) (ClientScan, error) {
	return r.cancelScan(ctx, actor, id, false)
}

func (r *Repository) cancelScan(ctx context.Context, actor Actor, id string, clientOnly bool) (ClientScan, error) {
	tx, err := r.begin(ctx, actor, true)
	if err != nil {
		return ClientScan{}, err
	}
	defer tx.Rollback()
	out, err := r.ownedScan(ctx, tx, actor, id, false)
	if err != nil {
		return out, err
	}
	if clientOnly && out.ScanKind != "client_hits" {
		return ClientScan{}, ErrInvalid
	}
	outcome := managementlog.NoChange
	if out.State == "queued" || out.State == "running" {
		outcome = managementlog.Succeeded
		out.State, out.UpdatedAt = "cancelled", r.now().Unix()
		if _, err = tx.ExecContext(ctx, `UPDATE risk_client_scans SET state='cancelled',checkpoint_json=`+scanCheckpointWithoutIdentitySQL+`,updated_at=? WHERE id=?`, out.UpdatedAt, id); err != nil {
			return out, err
		}
	}
	managementlog.SetTarget(ctx, "risk_scan", id, "")
	managementlog.SetResult(ctx, managementlog.Result{Outcome: outcome})
	if err = managementlog.RecordContextTx(ctx, tx); err != nil {
		return out, err
	}
	return out, commitScanResult(ctx, tx, id)
}

type ScanResults struct {
	Scan       ClientScan      `json:"scan"`
	Items      []SourceRequest `json:"items"`
	Page       string          `json:"page"`
	PageSize   int             `json:"page_size"`
	TotalItems string          `json:"total_items"`
	TotalPages string          `json:"total_pages"`
}

func (r *Repository) ScanResults(ctx context.Context, actor Actor, id string, page int64, size int) (ScanResults, error) {
	out := ScanResults{Items: make([]SourceRequest, 0)}
	if page < 1 || page > 2147483647 || (size != 10 && size != 20 && size != 50 && size != 100) {
		return out, ErrInvalid
	}
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	out.Scan, err = r.ownedScan(ctx, tx, actor, id, true)
	if err != nil {
		return out, err
	}
	var total int64
	if out.Scan.ScanKind != "client_hits" {
		return out, ErrInvalid
	}
	if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM risk_scan_results WHERE scan_id=? AND published=1`, id).Scan(&total); err != nil {
		return out, err
	}
	pages := max(1, (total+int64(size)-1)/int64(size))
	page = min(page, pages)
	out.Page, out.PageSize, out.TotalItems, out.TotalPages = strconv.FormatInt(page, 10), size, strconv.FormatInt(total, 10), strconv.FormatInt(pages, 10)
	rows, err := tx.QueryContext(ctx, `SELECT request_log_id FROM risk_scan_results WHERE scan_id=? AND published=1 ORDER BY row_no LIMIT ? OFFSET ?`, id, size, (page-1)*int64(size))
	if err != nil {
		return out, err
	}
	ids := make([]int64, 0, size)
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return out, err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return out, err
	}
	if len(ids) == 0 {
		return out, nil
	}
	out.Items, err = matchedSources(ctx, tx, ids, out.Scan.rules)
	return out, err
}

func matchedSources(ctx context.Context, tx *sql.Tx, ids []int64, rules []Rule) ([]SourceRequest, error) {
	// Each retained reference resolves through the ordinary source/log rows;
	// deletion and log retention therefore cannot revive historical identities.
	items, err := sourcesByID(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	out := make([]SourceRequest, 0, len(ids))
	budget := 100
	for _, id := range ids {
		if item, ok := items[id]; ok {
			matches := matchRules(item.Source, rules, false)
			item.MatchCount = len(matches)
			n := min(len(matches), 20, budget)
			item.Matches, item.MatchesTruncated = matches[:n], n < len(matches)
			budget -= n
			out = append(out, item)
		}
	}
	return out, nil
}

func sourcesByID(ctx context.Context, tx *sql.Tx, ids []int64) (map[int64]SourceRequest, error) {
	args := make([]any, len(ids))
	placeholders := make([]string, len(ids))
	for i, id := range ids {
		args[i] = id
		placeholders[i] = "?"
	}
	rows, err := tx.QueryContext(ctx, `SELECT s.request_log_id,l.origin_user_id,l.logical_request_id,s.kind,s.occurred_at,s.source_json,s.effective_ip,s.ip_quality,l.model,COALESCE(l.caller_result_class,'running'),EXISTS(SELECT 1 FROM dispatch_claims dc WHERE dc.logical_request_id=l.logical_request_id AND dc.dispatched_at IS NOT NULL),l.error_code,COALESCE(l.rejection_reason,''),l.duration_ms,l.completed_at FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE l.origin_user_id IS NOT NULL AND s.request_log_id IN (`+strings.Join(placeholders, ",")+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[int64]SourceRequest, len(ids))
	for rows.Next() {
		var item SourceRequest
		var raw, ip, quality string
		var duration int64
		var completed sql.NullInt64
		if err = rows.Scan(&item.LogID, &item.UserID, &item.RequestID, &item.Kind, &item.OccurredAt, &raw, &ip, &quality, &item.Model, &item.Outcome, &item.Dispatched, &item.ErrorCode, &item.RejectionReason, &duration, &completed); err != nil {
			return nil, err
		}
		item.Source, err = decodeSource(raw)
		if err != nil {
			item.Source = Source{Quality: map[string]FieldQuality{"source": {Invalid: true}}}
		}
		item.Source.EffectiveIP, item.Source.IPQuality = ip, quality
		if completed.Valid {
			item.DurationMillis = &duration
		}
		out[item.LogID] = item
	}
	return out, rows.Err()
}

func scanBusy(err error) bool {
	var sqliteError *sqlite.Error
	if !errors.As(err, &sqliteError) {
		return false
	}
	code := sqliteError.Code() & 0xff
	return code == 5 || code == 6 // SQLITE_BUSY or SQLITE_LOCKED.
}

// Wakes are hints; each worker still selects durable work after waking.
func (r *Repository) wakeScans() {
	for _, wake := range r.scanWake {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

type scanWorkError struct {
	phase string
	err   error
}

func (e *scanWorkError) Error() string { return e.phase + ": " + e.err.Error() }
func (e *scanWorkError) Unwrap() error { return e.err }

func scanRetry(err error) bool {
	return errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || scanBusy(err)
}

// A task is claimed only in RAM for one batch. The durable checkpoint remains
// the restart authority, and concurrent workers cannot select the same task.
func (r *Repository) claimScan(ctx context.Context) (string, func(), error) {
	r.scanSelection.Lock()
	defer r.scanSelection.Unlock()
	rows, err := r.readDB.QueryContext(ctx, `SELECT id FROM risk_client_scans WHERE state IN ('queued','running') AND expires_at>? ORDER BY updated_at,created_at,id LIMIT ?`, r.now().Unix(), MaxRunningScans)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return "", nil, err
		}
		if _, active := r.claimedScans[id]; active {
			continue
		}
		r.claimedScans[id] = struct{}{}
		return id, func() {
			r.scanSelection.Lock()
			delete(r.claimedScans, id)
			r.scanSelection.Unlock()
		}, nil
	}
	return "", nil, rows.Err()
}

// ProcessScanBatch commits at most one batch. A cancelled transaction leaves
// its previous checkpoint intact, including when the service is shutting down.
func (r *Repository) ProcessScanBatch(ctx context.Context) (progress bool, result error) {
	parent := ctx
	select {
	case r.scanSlots <- struct{}{}:
		defer func() { <-r.scanSlots }()
	default:
		return false, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	phase := "queue"
	defer func() {
		if result == nil {
			return
		}
		// SQLite can report interruption or a rolled-back transaction on timeout.
		if ctx.Err() != nil {
			result = ctx.Err()
		}
		result = &scanWorkError{phase: phase, err: result}
	}()
	scanID, release, err := r.claimScan(ctx)
	if err != nil || scanID == "" {
		return false, err
	}
	defer release()
	phase = "transaction_wait"
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	defer func() {
		// Scheduling contention and the batch deadline leave the durable
		// checkpoint intact and never consume a task's failure budget.
		if result == nil || parent.Err() != nil || ctx.Err() != nil || scanRetry(result) {
			return
		}
		_ = tx.Rollback()
		bounded, cancel := context.WithTimeout(parent, 2*time.Second)
		defer cancel()
		recovery, beginErr := r.db.BeginTx(bounded, nil)
		if beginErr != nil {
			return
		}
		defer recovery.Rollback()
		_, updateErr := recovery.ExecContext(bounded, `UPDATE risk_client_scans SET failures=failures+1,state=CASE WHEN failures>=2 THEN 'failed' ELSE state END,reason=CASE WHEN failures>=2 THEN 'scan_failed' ELSE reason END,checkpoint_json=CASE WHEN failures>=2 THEN `+scanCheckpointWithoutIdentitySQL+` ELSE checkpoint_json END WHERE id=? AND state IN ('queued','running')`, scanID)
		if updateErr == nil {
			_ = commitScanResult(bounded, recovery, scanID)
		}
	}()
	phase = "batch"
	now := r.now().Unix()
	scan, err := readScan(tx.QueryRowContext(ctx, `SELECT `+scanColumns+` FROM risk_client_scans WHERE id=? AND state IN ('queued','running') AND expires_at>?`, scanID, now))
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var allowed bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND ((?=1 AND is_admin=1) OR (?=0 AND is_admin=0 AND COALESCE(level,auto_level) IN (5,6))) AND (is_banned=0 OR (banned_until IS NOT NULL AND banned_until<=?)))`, scan.owner, scan.admin, scan.admin, now).Scan(&allowed)
	if err != nil {
		return false, err
	}
	if allowed && !scan.admin {
		err := authz.RequireStewardPermission(ctx, tx, scan.owner, "risk.manage")
		if errors.Is(err, authz.ErrPermissionDenied) || errors.Is(err, authz.ErrForbidden) {
			allowed = false
		} else if err != nil {
			return false, err
		}
	}
	if err = managementlog.StartRelatedCaptureTx(ctx, tx, "risk_scan", scan.ID); err != nil {
		return false, err
	}
	if !allowed {
		_, err = tx.ExecContext(ctx, `UPDATE risk_client_scans SET state='cancelled',reason='permission_changed',checkpoint_json=`+scanCheckpointWithoutIdentitySQL+`,updated_at=? WHERE id=?`, now, scan.ID)
		if err != nil {
			return false, err
		}
		return true, commitScanResult(ctx, tx, scan.ID)
	}
	if scan.ScanKind == "user_ips" && scan.UserID == 0 {
		return r.processUserIPsBatch(ctx, tx, scan, now)
	}
	if scan.ScanKind != "client_hits" {
		return r.processAggregateScanBatch(ctx, tx, scan, now)
	}
	read := observability.RiskScanStage(ctx, scan.ScanKind, "next")
	items, err := readScanCandidates(ctx, tx, scan)
	read(err)
	if err != nil {
		return false, err
	}
	finish := observability.RiskScanStage(ctx, scan.ScanKind, "group")
	defer func() { finish(result) }()
	scan.State = "running"
	for _, item := range items {
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		scan.Scanned++
		scan.afterAt, scan.afterID, scan.afterSource = item.at, item.id, item.sourceID
		if (scan.Kind == "total" || item.kind == scan.Kind) && (scan.Model == "" || item.model == scan.Model) && len(matchRules(item.source, scan.rules, false)) > 0 {
			scan.Matched++
			if _, err = tx.ExecContext(ctx, `INSERT INTO risk_scan_results(scan_id,row_no,user_id,request_log_id,result_json,published) VALUES(?,?,?,?,'{}',1)`, scan.ID, scan.Matched, item.userID, item.id); err != nil {
				return false, err
			}
			if scan.Matched == MaxScanResults {
				scan.State, scan.Reason = "limited", "result_limit"
				break
			}
		}
		if scan.Scanned >= MaxScanCandidates {
			scan.State, scan.Reason = "limited", "candidate_limit"
			break
		}
	}
	if scan.State == "running" && len(items) < clientScanBatchSize {
		scan.State = "completed"
	}
	finish(nil)
	finish = observability.RiskScanStage(ctx, scan.ScanKind, "checkpoint")
	_, err = tx.ExecContext(ctx, `UPDATE risk_client_scans SET state=?,reason=?,after_at=?,after_log_id=?,after_source_id=?,scanned=?,matched=?,updated_at=?,failures=0 WHERE id=?`, scan.State, scan.Reason, scan.afterAt, scan.afterID, scan.afterSource, scan.Scanned, scan.Matched, now, scan.ID)
	if err != nil {
		return false, err
	}
	return true, commitScanResult(ctx, tx, scan.ID)
}

type scanCandidate struct {
	id, sourceID, at, userID int64
	source                   Source
	invalid                  bool
	kind, model              string
}

const scanCandidateSelect = `SELECT s.request_log_id,s.source_id,s.occurred_at,l.origin_user_id,s.source_json,s.effective_ip,s.ip_quality,s.kind,l.model FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE l.origin_user_id IS NOT NULL AND s.kind IN ('self','charity','unclassified')`
const scanSameSecond = scanCandidateSelect + ` AND s.occurred_at=? AND s.source_id>? AND s.source_id<=? ORDER BY s.source_id LIMIT ?`
const scanLaterSeconds = scanCandidateSelect + ` AND s.occurred_at>? AND s.occurred_at<? AND s.source_id<=? ORDER BY s.occurred_at,s.source_id LIMIT ?`

// Separate the current second from later seconds. SQLite can seek both index
// columns for the former; a row-value comparison can rescan a long same-second
// prefix even when its EXPLAIN plan reports a time-index range.
func readScanCandidates(ctx context.Context, tx *sql.Tx, scan ClientScan) ([]scanCandidate, error) {
	items := make([]scanCandidate, 0, clientScanBatchSize)
	for step := range 2 {
		query := scanSameSecond
		args := []any{scan.afterAt, scan.afterSource, scan.upperSource, clientScanBatchSize - len(items)}
		if step == 1 {
			query = scanLaterSeconds
			args = []any{scan.afterAt, scan.To, scan.upperSource, clientScanBatchSize - len(items)}
		}
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var item scanCandidate
			var raw, ip, quality string
			if err = rows.Scan(&item.id, &item.sourceID, &item.at, &item.userID, &raw, &ip, &quality, &item.kind, &item.model); err != nil {
				rows.Close()
				return nil, err
			}
			item.source, err = decodeSource(raw)
			if err != nil {
				item.invalid = true
				item.source = Source{Quality: map[string]FieldQuality{"source": {Invalid: true}}}
			}
			item.source.EffectiveIP, item.source.IPQuality = ip, quality
			items = append(items, item)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
		if len(items) == clientScanBatchSize {
			break
		}
	}
	return items, nil
}

// RunScans runs two bounded task workers. SQLite may serialize their commits,
// while RAM claims keep a task's batches exclusive within this single instance.
func (r *Repository) RunScans(ctx context.Context) {
	var workers sync.WaitGroup
	workers.Add(2)
	for index := range 2 {
		go func() {
			defer workers.Done()
			r.runScanWorker(ctx, index == 0, r.scanWake[index])
		}()
	}
	workers.Wait()
}

func logScanWorkError(ctx context.Context, operation string, err error) {
	if err == nil || ctx.Err() != nil {
		return
	}
	phase := "retention"
	var workError *scanWorkError
	if errors.As(err, &workError) {
		phase = workError.phase
	}
	if scanRetry(err) {
		class := "busy"
		if errors.Is(err, context.DeadlineExceeded) {
			class = "deadline"
		} else if errors.Is(err, context.Canceled) {
			class = "cancelled"
		}
		slog.Info("client audit scan deferred", "operation", operation, "phase", phase, "error_class", class)
		return
	}
	slog.Warn("client audit scan failed", "operation", operation, "phase", phase, "error_class", "storage")
}

func (r *Repository) runScanWorker(ctx context.Context, cleanup bool, wake <-chan struct{}) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	var cleanupAt time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-wake:
		case <-timer.C:
		}
		// Cleanup follows its own cadence, including while task batches are busy.
		if cleanup && !time.Now().Before(cleanupAt) {
			result, err := r.CleanupScans(ctx)
			logScanWorkError(ctx, "retention", err)
			cleanupAt = time.Now().Add(30 * time.Second)
			if result.More && err == nil {
				cleanupAt = time.Now().Add(time.Second)
			}
		}
		progress, err := r.ProcessScanBatch(ctx)
		delay := 30 * time.Second
		if progress {
			delay = 250 * time.Millisecond
		}
		if err != nil {
			logScanWorkError(ctx, "batch", err)
			delay = 5 * time.Second
		}
		if cleanup {
			delay = min(delay, max(time.Until(cleanupAt), 0))
		}
		timer.Reset(delay)
	}
}
