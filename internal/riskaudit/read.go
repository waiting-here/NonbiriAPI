package riskaudit

import (
	"context"
	"database/sql"
	"sort"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

const maxReadMinutes = 200000

type UserSummary struct {
	UserID                 int64  `json:"user_id,string"`
	Username               string `json:"username,omitempty"`
	RPMCommitted           int64  `json:"rpm_committed"`
	RPMDenied              int64  `json:"rpm_denied"`
	ConcurrencyDenied      int64  `json:"concurrency_denied"`
	Peak                   int    `json:"peak"`
	OccupancyMillis        int64  `json:"occupancy_millis"`
	CompleteMinutes        int    `json:"complete_minutes"`
	IncompleteMinutes      int    `json:"incomplete_minutes"`
	HighRPMMinutes         int    `json:"high_rpm_minutes"`
	HighConcurrencyMinutes int    `json:"high_concurrency_minutes"`
	RPMRisk                bool   `json:"rpm_risk"`
	ConcurrencyRisk        bool   `json:"concurrency_risk"`
	RiskScope              string `json:"risk_scope"`
}

func validUserSignal(signal string) bool {
	return signal == "" || signal == "any" || signal == "rpm" || signal == "concurrency"
}

func (u UserSummary) matchesSignal(signal string) bool {
	switch signal {
	case "":
		return true
	case "any":
		return u.RPMRisk || u.ConcurrencyRisk
	case "rpm":
		return u.RPMRisk
	case "concurrency":
		return u.ConcurrencyRisk
	default:
		return false
	}
}

// SummarizeMinutes compares only complete consecutive observations from one
// process and policy revision. Gaps and multiple epochs never become zeros.
func SummarizeMinutes(userID int64, values []Minute, gaps map[int64]bool, cfg Config, now int64, kind string) UserSummary {
	summary, _ := summarizeMinutes(userID, values, gaps, cfg, now, kind)
	return summary
}

// The reader and the scan must agree even when coverage is zero. Resolve
// this against the whole window before clipping the detail to its last page.
type minuteWindow struct {
	totals   map[int64]int
	gaps     map[int64]bool
	settings Config
	end      int64
}

const minuteCounted = "counted"

func (w minuteWindow) streakUse(m Minute) string {
	switch {
	case m.Kind != "total":
		return "breakdown"
	case m.ConfigRevision != w.settings.Revision:
		return "earlier_settings"
	case m.Minute+60 > w.end:
		return "partial_window"
	case w.totals[m.Minute] != 1:
		return "overlap"
	case w.gaps[m.Minute] || m.Coverage&CoverageDropped != 0:
		return "gap"
	case m.Coverage&CoverageClock != 0:
		return "clock"
	case m.Coverage&CoverageLimitChanged != 0:
		return "limit_changed"
	case m.RPMPending != 0 || m.Coverage&CoverageUnresolved != 0:
		return "pending"
	case m.RPMLimit <= 0 || m.ConcurrencyLimit <= 0:
		return "missing_limit"
	case m.UpdatedAt < m.Minute+60 || m.Coverage != 0:
		return "incomplete"
	default:
		return minuteCounted
	}
}

// MinuteSignals describes just this minute. A sustained signal still needs
// consecutive records, checked by the summary over the entire window.
type MinuteSignals struct {
	RPM         bool `json:"rpm"`
	Concurrency bool `json:"concurrency"`
}

func (w minuteWindow) signals(m Minute) MinuteSignals {
	threshold := w.settings.ThresholdPercent
	highRPM := float64(m.RPMCommitted)*100 >= float64(m.RPMLimit)*float64(threshold)
	highConcurrency := float64(m.OccupancyMillis)*100 >= 60000*float64(m.ConcurrencyLimit)*float64(threshold)
	if m.SaturationMicrosMillis != nil {
		highConcurrency = *m.SaturationMicrosMillis >= int64(threshold)*600000000
	}
	return MinuteSignals{RPM: highRPM, Concurrency: highConcurrency}
}

func summarizeMinutes(userID int64, values []Minute, gaps map[int64]bool, cfg Config, now int64, kind string) (UserSummary, minuteWindow) {
	out := UserSummary{UserID: userID, RiskScope: "total"}
	if kind == "" {
		kind = "total"
	}
	window := minuteWindow{totals: make(map[int64]int), gaps: gaps, settings: cfg, end: now}
	totals := make([]Minute, 0)
	for _, m := range values {
		if m.UserID != userID {
			continue
		}
		if m.Kind == kind {
			out.RPMCommitted += m.RPMCommitted
			out.RPMDenied += m.RPMDenied
			out.ConcurrencyDenied += m.ConcurrencyDenied
			out.OccupancyMillis += m.OccupancyMillis
			out.Peak = max(out.Peak, m.Peak)
		}
		if m.Kind == "total" {
			window.totals[m.Minute]++
			totals = append(totals, m)
		}
	}
	sort.Slice(totals, func(i, j int) bool {
		if totals[i].Minute == totals[j].Minute {
			return totals[i].Epoch < totals[j].Epoch
		}
		return totals[i].Minute < totals[j].Minute
	})
	var previous Minute
	rpmRun, concurrencyRun := 0, 0
	for _, m := range totals {
		if window.streakUse(m) != minuteCounted {
			out.IncompleteMinutes++
			rpmRun = 0
			concurrencyRun = 0
			previous = Minute{}
			continue
		}
		out.CompleteMinutes++
		if previous.Minute+60 != m.Minute || previous.Epoch != m.Epoch || previous.ConfigRevision != m.ConfigRevision {
			rpmRun = 0
			concurrencyRun = 0
		}
		signals := window.signals(m)
		if signals.RPM {
			rpmRun++
		} else {
			rpmRun = 0
		}
		if signals.Concurrency {
			concurrencyRun++
		} else {
			concurrencyRun = 0
		}
		out.HighRPMMinutes = max(out.HighRPMMinutes, rpmRun)
		out.HighConcurrencyMinutes = max(out.HighConcurrencyMinutes, concurrencyRun)
		previous = m
	}
	out.RPMRisk = out.HighRPMMinutes >= cfg.ConsecutiveMinutes
	out.ConcurrencyRisk = out.HighConcurrencyMinutes >= cfg.ConsecutiveMinutes
	return out, window
}

func readGaps(ctx context.Context, tx *sql.Tx, from, to int64) (map[int64]bool, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT minute FROM risk_audit_gaps WHERE minute>=? AND minute<? ORDER BY minute LIMIT 43201`, from/60*60, to)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer rows.Close()
	result := make(map[int64]bool)
	for rows.Next() {
		var m int64
		if rows.Scan(&m) != nil {
			return nil, ErrUnavailable
		}
		result[m] = true
	}
	if rows.Err() != nil {
		return nil, ErrUnavailable
	}
	return result, nil
}

// A scan resumes one user at a time. Walk accounts after the cursor and
// probe each user's time range to avoid repeatedly sorting the full window.
// The live list has no source watermark. The time indexes let an empty
// window return without walking every inactive account.
const candidateUsers = `SELECT u.id FROM users u
WHERE u.id>?1 AND (
 EXISTS(SELECT 1 FROM risk_audit_minutes m WHERE m.user_id=u.id AND m.minute>=?2 AND m.minute<?3)
 OR EXISTS(SELECT 1 FROM request_source_facts s INDEXED BY idx_request_sources_user_time
   WHERE s.user_id=u.id AND s.occurred_at>=?2 AND s.occurred_at<?3
   AND (?4 IS NULL OR s.source_id<=?4) AND s.kind IN ('self','charity','unclassified'))
)
ORDER BY u.id LIMIT CASE WHEN EXISTS(SELECT 1 FROM risk_audit_minutes INDEXED BY idx_risk_minutes_retention
 WHERE minute>=?2 AND minute<?3)
 OR EXISTS(SELECT 1 FROM request_source_facts INDEXED BY idx_request_sources_scan
 WHERE occurred_at>=?2 AND occurred_at<?3 AND kind IN ('self','charity','unclassified'))
 THEN ?5 ELSE 0 END`

func candidateUserIDs(ctx context.Context, tx *sql.Tx, w Window, upper any) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, candidateUsers, w.After, w.From, w.To, upper, w.Limit+1)
	if err != nil {
		return nil, ErrUnavailable
	}
	users := make([]int64, 0, w.Limit+1)
	for rows.Next() {
		var id int64
		if rows.Scan(&id) != nil {
			rows.Close()
			return nil, ErrUnavailable
		}
		users = append(users, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, ErrUnavailable
	}
	return users, nil
}

func (r *Repository) Users(ctx context.Context, actor Actor, window Window) (Page[UserSummary], error) {
	w, err := window.validate(r.now().Unix())
	if err != nil {
		return Page[UserSummary]{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return Page[UserSummary]{}, err
	}
	defer tx.Rollback()
	config, err := readConfig(ctx, tx)
	if err != nil {
		return Page[UserSummary]{}, err
	}
	users, err := candidateUserIDs(ctx, tx, w, nil)
	if err != nil {
		return Page[UserSummary]{}, err
	}
	page := Page[UserSummary]{Items: make([]UserSummary, 0), From: w.From, To: w.To, Coverage: "observed_minutes", HasMore: len(users) > w.Limit}
	if page.HasMore {
		users = users[:w.Limit]
	}
	if len(users) > 0 {
		page.Next = users[len(users)-1]
	}
	minutes, truncated, err := readMinutes(ctx, tx, users, w)
	if err != nil {
		return page, err
	}
	if truncated {
		page.Coverage = "bounded_scan"
	}
	gaps, err := readGaps(ctx, tx, w.From, w.To)
	if err != nil {
		return page, err
	}
	page.Items = summarizeUserMinutes(users, minutes, gaps, config, w.To, w.Kind)
	addReviewNames(ctx, tx, actor, page.Items)
	page.Scanned = len(users)
	return page, nil
}

// Names are optional, current profile information. Read only this page, in
// the same snapshot as the reviewer's grants. Never copy names into a scan.
func addReviewNames(ctx context.Context, tx *sql.Tx, actor Actor, items []UserSummary) {
	if len(items) == 0 {
		return
	}
	allowed, err := profileAccess(ctx, tx, actor)
	if err != nil || !allowed {
		return
	}
	byID := make(map[int64]*UserSummary, len(items))
	args := make([]any, len(items))
	for i := range items {
		args[i] = items[i].UserID
		byID[items[i].UserID] = &items[i]
	}
	rows, err := tx.QueryContext(ctx, "SELECT id, username FROM users WHERE id IN (?"+strings.Repeat(",?", len(args)-1)+")", args...)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var name string
		if rows.Scan(&id, &name) == nil {
			byID[id].Username = name
		}
	}
}

// summarizeUserMinutes consumes readMinutes' user_id order once. Both the
// selected users and their observations are ordered, including empty groups.
func summarizeUserMinutes(users []int64, minutes []Minute, gaps map[int64]bool, config Config, now int64, kind string) []UserSummary {
	items := make([]UserSummary, 0, len(users))
	for _, user := range users {
		end := 0
		for end < len(minutes) && minutes[end].UserID == user {
			end++
		}
		items = append(items, SummarizeMinutes(user, minutes[:end], gaps, config, now, kind))
		minutes = minutes[end:]
	}
	return items
}

type SourceRequest struct {
	LogID            int64   `json:"log_id,string"`
	UserID           int64   `json:"user_id,string"`
	RequestID        string  `json:"request_id"`
	Kind             string  `json:"call_kind"`
	OccurredAt       int64   `json:"occurred_at"`
	Source           Source  `json:"source"`
	Model            string  `json:"model"`
	Outcome          string  `json:"outcome"`
	Dispatched       bool    `json:"dispatched"`
	ErrorCode        string  `json:"error_code"`
	RejectionReason  string  `json:"rejection_reason"`
	DurationMillis   *int64  `json:"duration_millis"`
	ResponseStarted  *bool   `json:"response_started"`
	Matches          []Match `json:"matches"`
	MatchCount       int     `json:"match_count"`
	MatchesTruncated bool    `json:"matches_truncated"`
}

func sourcesTx(ctx context.Context, tx *sql.Tx, w Window, user int64) (Page[SourceRequest], error) {
	page := Page[SourceRequest]{Items: make([]SourceRequest, 0), From: w.From, To: w.To, Coverage: "source_page"}
	const sourceProjection = `SELECT s.request_log_id,l.origin_user_id,l.logical_request_id,s.kind,s.occurred_at,s.source_json,s.effective_ip,s.ip_quality,l.model,COALESCE(l.caller_result_class,'running'),EXISTS(SELECT 1 FROM dispatch_claims dc WHERE dc.logical_request_id=l.logical_request_id AND dc.dispatched_at IS NOT NULL),l.error_code,COALESCE(l.rejection_reason,''),l.duration_ms,l.completed_at`
	query := `SELECT s.request_log_id FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE l.origin_user_id IS NOT NULL AND s.occurred_at>=? AND s.occurred_at<? AND s.request_log_id>? AND s.kind IN ('self','charity','unclassified')`
	args := []any{w.From, w.To, w.After}
	if user > 0 {
		query += ` AND l.origin_user_id=?`
		args = append(args, user)
	} else if user < 0 {
		query += ` AND l.origin_user_id<>?`
		args = append(args, -user)
	}
	if w.Model != "" {
		query += ` AND l.model=?`
		args = append(args, w.Model)
	}
	if w.Kind != "" && w.Kind != "total" {
		query += ` AND s.kind=?`
		args = append(args, w.Kind)
	}
	query += ` ORDER BY s.request_log_id LIMIT ?`
	args = append(args, w.Limit+1)
	selection := db.MaterializePage(query, `ORDER BY request_log_id`)
	rows, err := tx.QueryContext(ctx, sourceProjection+` FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE s.request_log_id IN (`+selection+`) ORDER BY s.request_log_id`, args...)
	if err != nil {
		return page, ErrUnavailable
	}
	defer rows.Close()
	for rows.Next() {
		var entry SourceRequest
		var raw, ip, quality string
		var attempts int
		var duration int64
		var completed sql.NullInt64
		if rows.Scan(&entry.LogID, &entry.UserID, &entry.RequestID, &entry.Kind, &entry.OccurredAt, &raw, &ip, &quality, &entry.Model, &entry.Outcome, &attempts, &entry.ErrorCode, &entry.RejectionReason, &duration, &completed) != nil {
			return page, ErrUnavailable
		}
		entry.Source, err = decodeSource(raw)
		if err != nil {
			entry.Source = Source{Quality: map[string]FieldQuality{"source": {Invalid: true}}}
			page.Coverage = "invalid_source"
		}
		entry.Source.EffectiveIP, entry.Source.IPQuality = ip, quality
		entry.Dispatched = attempts > 0
		if completed.Valid {
			entry.DurationMillis = &duration
		}
		page.Items = append(page.Items, entry)
	}
	if rows.Err() != nil {
		return page, ErrUnavailable
	}
	page.HasMore = len(page.Items) > w.Limit
	if page.HasMore {
		page.Items = page.Items[:w.Limit]
	}
	page.Scanned = len(page.Items)
	if len(page.Items) > 0 {
		page.Next = page.Items[len(page.Items)-1].LogID
	}
	return page, nil
}
func (r *Repository) ClientMatches(ctx context.Context, actor Actor, window Window) (Page[SourceRequest], error) {
	w, err := window.validate(r.now().Unix())
	if err != nil {
		return Page[SourceRequest]{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return Page[SourceRequest]{}, err
	}
	defer tx.Rollback()
	rules, err := rulesTx(ctx, tx)
	if err != nil {
		return Page[SourceRequest]{}, err
	}
	page, err := sourcesTx(ctx, tx, w, 0)
	if err != nil {
		return page, err
	}
	matched := make([]SourceRequest, 0)
	matchBudget := 100
	for _, entry := range page.Items {
		if ctx.Err() != nil {
			return page, ErrUnavailable
		}
		attachMatches(&entry, rules, &matchBudget)
		if entry.MatchCount > 0 {
			matched = append(matched, entry)
		}
	}
	page.Items = matched
	return page, nil
}

// A bounded detail budget avoids repeating large rule evidence for every call.
// The full match count remains visible when individual details are omitted.
func attachMatches(entry *SourceRequest, rules []Rule, budget *int) {
	matches := MatchRules(entry.Source, rules)
	entry.MatchCount = len(matches)
	n := min(len(matches), 20, *budget)
	entry.Matches = matches[:n]
	entry.MatchesTruncated = n < len(matches)
	*budget -= n
}

type CancellationBucket struct {
	Label string `json:"label"`
	Count int    `json:"count"`
}

// MinuteEvidence is a read-time interpretation. It never enters a collector,
// a stored scan, or the account's minute history.
type MinuteEvidence struct {
	Minute
	StreakUse string         `json:"streak_use"`
	Signals   *MinuteSignals `json:"signals,omitempty"`
}

func (w minuteWindow) evidence(minutes []Minute, truncated bool) ([]MinuteEvidence, string) {
	coverage := "observed_minutes"
	if len(minutes) > 100 {
		minutes = minutes[len(minutes)-100:]
		coverage = "latest_100_observations"
	}
	if truncated {
		coverage = "bounded_scan"
	}
	rows := make([]MinuteEvidence, len(minutes))
	for i, m := range minutes {
		rows[i] = MinuteEvidence{Minute: m, StreakUse: w.streakUse(m)}
		if rows[i].StreakUse == minuteCounted {
			signals := w.signals(m)
			rows[i].Signals = &signals
		}
	}
	return rows, coverage
}

type UserDetail struct {
	UserID                      int64                `json:"user_id,string"`
	Summary                     UserSummary          `json:"summary"`
	ThresholdPercent            int                  `json:"threshold_percent"`
	ConsecutiveMinutes          int                  `json:"consecutive_minutes"`
	Minutes                     []MinuteEvidence     `json:"minutes"`
	Requests                    Page[SourceRequest]  `json:"requests"`
	Cancellations               []CancellationBucket `json:"cancellations"`
	UnknownCancellationDuration int                  `json:"unknown_cancellation_duration"`
	Coverage                    string               `json:"coverage"`
	Comparison                  Comparison           `json:"comparison"`
	SourceDistribution          []SourceCount        `json:"source_distribution"`
}

type SourceCount struct {
	UserAgent string `json:"user_agent"`
	IPQuality string `json:"ip_quality"`
	Count     int    `json:"count"`
}
type SampleStats struct {
	Samples         int                  `json:"samples"`
	Dispatched      int                  `json:"dispatched"`
	Rejected        int                  `json:"rejected"`
	Failed          int                  `json:"failed"`
	UnknownDuration int                  `json:"unknown_duration"`
	Cancellations   []CancellationBucket `json:"cancellations"`
}
type Comparison struct {
	Model    string      `json:"model"`
	From     int64       `json:"from"`
	To       int64       `json:"to"`
	User     SampleStats `json:"user"`
	Others   SampleStats `json:"others"`
	HasMore  bool        `json:"has_more"`
	Coverage string      `json:"coverage"`
}

func sampleStats(values []SourceRequest, model string) SampleStats {
	out := SampleStats{Cancellations: []CancellationBucket{{Label: "[0,2)"}, {Label: "[2,30)"}, {Label: "[30,120)"}, {Label: "[120,130)"}, {Label: "[130,+∞)"}}}
	for _, v := range values {
		if v.Model != model {
			continue
		}
		out.Samples++
		if v.Dispatched {
			out.Dispatched++
		}
		if v.Outcome == "failed" {
			out.Failed++
			if !v.Dispatched {
				out.Rejected++
			}
		}
		if v.Outcome == "cancelled" {
			if v.DurationMillis == nil {
				out.UnknownDuration++
			} else {
				out.Cancellations[cancellationIndex(*v.DurationMillis)].Count++
			}
		}
	}
	return out
}

func cancellationIndex(ms int64) int {
	switch {
	case ms < 2000:
		return 0
	case ms < 30000:
		return 1
	case ms < 120000:
		return 2
	case ms < 130000:
		return 3
	default:
		return 4
	}
}
func (r *Repository) User(ctx context.Context, actor Actor, userID int64, window Window) (UserDetail, error) {
	if userID <= 0 {
		return UserDetail{}, ErrInvalid
	}
	w, err := window.validate(r.now().Unix())
	if err != nil {
		return UserDetail{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return UserDetail{}, err
	}
	defer tx.Rollback()
	// An unavailable optional grant leaves the ID and usage visible.
	profiles, _ := profileAccess(ctx, tx, actor)
	var name string
	if err := tx.QueryRowContext(ctx, "SELECT CASE WHEN ? THEN username ELSE '' END FROM users WHERE id=?", profiles, userID).Scan(&name); err == sql.ErrNoRows {
		return UserDetail{}, ErrNotFound
	} else if err != nil {
		return UserDetail{}, ErrUnavailable
	}
	config, err := readConfig(ctx, tx)
	if err != nil {
		return UserDetail{}, err
	}
	minutes, truncated, err := readMinutes(ctx, tx, []int64{userID}, w)
	if err != nil {
		return UserDetail{}, err
	}
	gaps, err := readGaps(ctx, tx, w.From, w.To)
	if err != nil {
		return UserDetail{}, err
	}
	var requests Page[SourceRequest]
	if w.Page > 0 {
		requests, err = sourcesNumberedTx(ctx, tx, w, userID)
	} else {
		requests, err = sourcesTx(ctx, tx, w, userID)
	}
	if err != nil {
		return UserDetail{}, err
	}
	rules, err := rulesTx(ctx, tx)
	if err != nil {
		return UserDetail{}, err
	}
	summary, windowEvidence := summarizeMinutes(userID, minutes, gaps, config, w.To, w.Kind)
	summary.Username = name
	observations, coverage := windowEvidence.evidence(minutes, truncated)
	out := UserDetail{
		UserID: userID, Summary: summary, Requests: requests, Minutes: observations, Coverage: coverage,
		ThresholdPercent: config.ThresholdPercent, ConsecutiveMinutes: config.ConsecutiveMinutes,
		Cancellations: []CancellationBucket{{Label: "[0,2)"}, {Label: "[2,30)"}, {Label: "[30,120)"}, {Label: "[120,130)"}, {Label: "[130,+∞)"}},
	}
	matchBudget := 100
	for i := range out.Requests.Items {
		item := &out.Requests.Items[i]
		attachMatches(item, rules, &matchBudget)
		if item.Outcome == "cancelled" {
			if item.DurationMillis == nil {
				out.UnknownCancellationDuration++
			} else {
				out.Cancellations[cancellationIndex(*item.DurationMillis)].Count++
			}
		}
	}
	model := w.Model
	if model == "" && len(requests.Items) > 0 {
		model = requests.Items[0].Model
	}
	out.Comparison = Comparison{Model: model, From: w.From, To: w.To, User: sampleStats(requests.Items, model), Others: sampleStats(nil, model), Coverage: "no_model_sample"}
	if model != "" {
		comparisonWindow := w
		comparisonWindow.Model = model
		comparisonWindow.After = 0
		comparisonWindow.Limit = MaxPage
		others, e := sourcesTx(ctx, tx, comparisonWindow, -userID)
		if e != nil {
			return UserDetail{}, e
		}
		out.Comparison.Others = sampleStats(others.Items, model)
		out.Comparison.HasMore = others.HasMore
		out.Comparison.Coverage = "first_100_other_logical_calls"
	}
	distribution := make(map[string]int)
	out.SourceDistribution = make([]SourceCount, 0)
	for _, item := range requests.Items {
		key := item.Source.UserAgent + "\x00" + item.Source.IPQuality
		if index, ok := distribution[key]; ok {
			out.SourceDistribution[index].Count++
		} else {
			distribution[key] = len(out.SourceDistribution)
			out.SourceDistribution = append(out.SourceDistribution, SourceCount{UserAgent: item.Source.UserAgent, IPQuality: item.Source.IPQuality, Count: 1})
		}
	}
	return out, nil
}

type IPAssociation struct {
	UserID     int64  `json:"user_id,string"`
	Kind       string `json:"call_kind"`
	FirstSeen  int64  `json:"first_seen"`
	LastSeen   int64  `json:"last_seen"`
	Requests   int64  `json:"requests"`
	Dispatched int64  `json:"dispatched"`
	Rejected   int64  `json:"rejected"`
}
type SharedIP struct {
	IP                    string          `json:"ip"`
	Users                 int             `json:"users"`
	Requests              int64           `json:"requests"`
	FirstSeen             int64           `json:"first_seen"`
	LastSeen              int64           `json:"last_seen"`
	Associations          []IPAssociation `json:"associations"`
	AssociationsTruncated bool            `json:"associations_truncated"`
}
type SharedIPPage struct {
	Items    []SharedIP `json:"items"`
	Next     string     `json:"next,omitempty"`
	HasMore  bool       `json:"has_more"`
	From     int64      `json:"from"`
	To       int64      `json:"to"`
	Coverage string     `json:"coverage"`
}

func (r *Repository) SharedIPs(ctx context.Context, actor Actor, window Window, after string) (SharedIPPage, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return SharedIPPage{}, err
	}
	defer tx.Rollback()
	config, err := readConfig(ctx, tx)
	if err != nil {
		return SharedIPPage{}, err
	}
	if window.To == 0 {
		window.To = r.now().Unix()
	}
	if window.From == 0 {
		window.From = window.To - int64(config.SharedIPHours)*3600
	}
	w, err := window.validate(r.now().Unix())
	if err != nil {
		return SharedIPPage{}, err
	}
	if after != "" {
		normalized, ok := normalizeIP(after)
		if !ok || normalized != after {
			return SharedIPPage{}, ErrInvalid
		}
	}
	page := SharedIPPage{Items: make([]SharedIP, 0), From: w.From, To: w.To, Coverage: "authenticated_logical_calls"}
	kindClause := ""
	args := []any{w.From, w.To}
	if w.Kind != "" && w.Kind != "total" {
		kindClause = " AND s.kind=?"
		args = append(args, w.Kind)
	}
	args = append(args, after, config.SharedIPUsers, w.Limit+1)
	rows, err := tx.QueryContext(ctx, db.MaterializePage(`SELECT effective_ip,COUNT(DISTINCT l.origin_discord_id),COUNT(*),MIN(occurred_at),MAX(occurred_at) FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE occurred_at>=? AND occurred_at<? AND l.origin_user_id IS NOT NULL AND l.origin_discord_id IS NOT NULL AND kind IN ('self','charity','unclassified') AND ip_quality IN ('direct_peer','trusted_forwarded')`+kindClause+` AND effective_ip>? GROUP BY effective_ip HAVING COUNT(DISTINCT l.origin_discord_id)>=? ORDER BY effective_ip LIMIT ?`, `ORDER BY effective_ip`), args...)
	if err != nil {
		return page, ErrUnavailable
	}
	for rows.Next() {
		var value SharedIP
		if rows.Scan(&value.IP, &value.Users, &value.Requests, &value.FirstSeen, &value.LastSeen) != nil {
			rows.Close()
			return page, ErrUnavailable
		}
		if normalized, ok := normalizeIP(value.IP); !ok || normalized != value.IP {
			page.Coverage = "invalid_ip_excluded"
			continue
		}
		page.Items = append(page.Items, value)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return page, ErrUnavailable
	}
	page.HasMore = len(page.Items) > w.Limit
	if page.HasMore {
		page.Items = page.Items[:w.Limit]
	}
	if len(page.Items) > 0 {
		page.Next = page.Items[len(page.Items)-1].IP
	}
	for i := range page.Items {
		item := &page.Items[i]
		associationArgs := []any{item.IP, w.From, w.To}
		if kindClause != "" {
			associationArgs = append(associationArgs, w.Kind)
		}
		rows, err := tx.QueryContext(ctx, db.MaterializePage(`SELECT l.origin_user_id,s.kind,MIN(s.occurred_at),MAX(s.occurred_at),COUNT(*),SUM(CASE WHEN EXISTS(SELECT 1 FROM dispatch_claims dc WHERE dc.logical_request_id=l.logical_request_id AND dc.dispatched_at IS NOT NULL) THEN 1 ELSE 0 END),SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM dispatch_claims dc WHERE dc.logical_request_id=l.logical_request_id AND dc.dispatched_at IS NOT NULL) AND l.caller_result_class='failed' THEN 1 ELSE 0 END) FROM request_source_facts s JOIN request_logs l ON l.id=s.request_log_id WHERE s.effective_ip=? AND s.occurred_at>=? AND s.occurred_at<? AND l.origin_user_id IS NOT NULL AND l.origin_discord_id IS NOT NULL AND s.kind IN ('self','charity','unclassified') AND s.ip_quality IN ('direct_peer','trusted_forwarded')`+kindClause+` GROUP BY l.origin_user_id,s.kind ORDER BY l.origin_user_id,s.kind LIMIT 101`, `ORDER BY origin_user_id,kind`), associationArgs...)
		if err != nil {
			return page, ErrUnavailable
		}
		item.Associations = make([]IPAssociation, 0)
		for rows.Next() {
			var entry IPAssociation
			if rows.Scan(&entry.UserID, &entry.Kind, &entry.FirstSeen, &entry.LastSeen, &entry.Requests, &entry.Dispatched, &entry.Rejected) != nil {
				rows.Close()
				return page, ErrUnavailable
			}
			item.Associations = append(item.Associations, entry)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return page, ErrUnavailable
		}
		if len(item.Associations) > 100 {
			item.Associations = item.Associations[:100]
			item.AssociationsTruncated = true
		}
	}
	return page, nil
}
