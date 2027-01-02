package observability

import (
	"context"
	"database/sql"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/requestkind"
)

// Performance keeps bounded, anonymous latency histograms in memory. It never
// stores request paths, identities, headers, bodies or individual samples.
type Performance struct {
	mu     sync.Mutex
	series map[performanceKey]*performanceSeries
	http   HTTPPerformance
}

const (
	chatPath             = "/v1/chat/completions"
	embeddingsPath       = "/v1/embeddings"
	imageGenerationsPath = "/v1/images/generations"
)

type performanceKey struct{ route, method string }
type performanceSeries struct {
	count, failed, canceled, deadlines, active, peak int64
	canceledServerErrors                             int64
	slowCount                                        int64
	slowMax                                          time.Duration
	slowShape                                        *LogReadShape
	lake                                             *LakeCheckpointPerformance
	inference                                        *InferencePerformance
	discord503                                       map[string]int64
	gachaDraws                                       map[string]int64
	retention                                        *RetentionPerformance
	riskMinutes                                      *RiskMinutePerformance
	total, first                                     latencyHistogram
	activeSince                                      time.Time
	activeTime                                       time.Duration
}

// Accumulate concurrent elapsed time in this window, including unfinished work.
func (s *performanceSeries) accrue(now time.Time) {
	if !s.activeSince.IsZero() {
		s.activeTime += time.Duration(s.active) * now.Sub(s.activeSince)
	}
	s.activeSince = now
}

var latencyBounds = [...]time.Duration{
	time.Millisecond, 2 * time.Millisecond, 5 * time.Millisecond,
	10 * time.Millisecond, 20 * time.Millisecond, 50 * time.Millisecond,
	100 * time.Millisecond, 200 * time.Millisecond, 500 * time.Millisecond,
	time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second,
	30 * time.Second, time.Minute, 2 * time.Minute, 5 * time.Minute,
	10 * time.Minute, 20 * time.Minute,
}

type latencyHistogram struct {
	buckets [len(latencyBounds) + 1]int64
	max     time.Duration
}

func (h *latencyHistogram) add(elapsed time.Duration) {
	i := sort.Search(len(latencyBounds), func(i int) bool { return elapsed <= latencyBounds[i] })
	h.buckets[i]++
	h.max = max(h.max, elapsed)
}

// Percentiles are bucket upper bounds, including the observed maximum for
// the overflow bucket. They are not exact individual request measurements.
func (h latencyHistogram) percentile(count, percent int64) int64 {
	target := (count*percent + 99) / 100
	if target == 0 {
		return 0
	}
	var seen int64
	for i, n := range h.buckets {
		seen += n
		if seen >= target {
			if i == len(latencyBounds) {
				return h.max.Milliseconds()
			}
			return latencyBounds[i].Milliseconds()
		}
	}
	return 0
}

type PerformanceRow struct {
	Route                string                     `json:"route"`
	Method               string                     `json:"method,omitempty"`
	Completed            int64                      `json:"completed"`
	ServerErrors         int64                      `json:"server_errors,omitempty"`
	CanceledServerErrors *int64                     `json:"canceled_server_errors,omitempty"`
	Failures             int64                      `json:"failures,omitempty"`
	Canceled             int64                      `json:"canceled,omitempty"`
	Deadlines            int64                      `json:"deadlines,omitempty"`
	SlowCount            int64                      `json:"slow_count,omitempty"`
	SlowMaxMS            int64                      `json:"slow_max_ms,omitempty"`
	Chat                 *InferencePerformance      `json:"chat,omitempty"`
	Embeddings           *InferencePerformance      `json:"embeddings,omitempty"`
	ImageGenerations     *InferencePerformance      `json:"image_generations,omitempty"`
	DiscordCallback503   map[string]int64           `json:"discord_callback_503,omitempty"`
	GachaDraws           map[string]int64           `json:"gacha_draws,omitempty"`
	Retention            *RetentionPerformance      `json:"retention,omitempty"`
	RiskMinutes          *RiskMinutePerformance     `json:"risk_minutes,omitempty"`
	LakeCheckpoints      *LakeCheckpointPerformance `json:"lake_checkpoints,omitempty"`
	SlowestShape         *LogReadShape              `json:"slowest_shape,omitempty"`
	Active               int64                      `json:"active"`
	Peak                 int64                      `json:"peak"`
	ActiveMS             int64                      `json:"active_ms"`
	P50MS                int64                      `json:"p50_ms"`
	P95MS                int64                      `json:"p95_ms"`
	P99MS                int64                      `json:"p99_ms"`
	MaxMS                int64                      `json:"max_ms"`
	FirstP95MS           int64                      `json:"first_response_p95_ms,omitempty"`
}

type HTTPPerformance struct {
	Completed int64 `json:"completed"`
	Active    int64 `json:"active"`
	Peak      int64 `json:"peak"`
}

type PoolPerformance struct {
	InUse  int   `json:"in_use"`
	Open   int   `json:"open"`
	Waits  int64 `json:"waits"`
	WaitMS int64 `json:"wait_ms"`
}

type PoolPerformanceWindow struct {
	Writer PoolPerformance `json:"writer"`
	Reader PoolPerformance `json:"reader"`
}

type PerformanceWindow struct {
	WriterVersion int                   `json:"writer_version"`
	HTTP          HTTPPerformance       `json:"http"`
	Pools         PoolPerformanceWindow `json:"db_pools"`
	WindowMS      int64                 `json:"window_ms"`
	Rows          []PerformanceRow      `json:"routes"`
	DBInUse       int                   `json:"db_in_use"`
	DBOpen        int                   `json:"db_open"`
	DBWaits       int64                 `json:"db_waits"`
	DBWaitMS      int64                 `json:"db_wait_ms"`
}

type performanceContextKey struct{}

func NewPerformance() *Performance {
	return &Performance{series: make(map[performanceKey]*performanceSeries)}
}

type performanceResult struct {
	inference                  *inferenceSample
	origin                     *inferenceOrigin
	status                     int
	checkpoint                 *checkpointSample
	discord                    *discordCallbackSample
	draw                       *drawSample
	retention                  *RetentionBatch
	riskMinutes                *RiskMinutePerformance
	failed, canceled, deadline bool
	shape                      *LogReadShape
}

func (p *Performance) begin(key performanceKey) func(time.Duration, time.Duration, bool, bool) {
	finish := p.beginSample(key)
	return func(total, first time.Duration, failed, canceled bool) {
		finish(total, first, performanceResult{failed: failed, canceled: canceled})
	}
}

func (p *Performance) beginSample(key performanceKey) func(time.Duration, time.Duration, performanceResult) {
	p.mu.Lock()
	s := p.series[key]
	if s == nil {
		s = &performanceSeries{}
		p.series[key] = s
	}
	s.accrue(time.Now())
	s.active++
	s.peak = max(s.peak, s.active)
	if key.method != "" {
		p.http.Active++
		p.http.Peak = max(p.http.Peak, p.http.Active)
	}
	p.mu.Unlock()
	return func(total, first time.Duration, result performanceResult) {
		p.mu.Lock()
		s.accrue(time.Now())
		s.active--
		s.count++
		if key.method != "" {
			p.http.Active--
			p.http.Completed++
		}
		if result.retention != nil {
			s.addRetention(*result.retention)
		}
		if result.riskMinutes != nil {
			s.addRiskMinutes(*result.riskMinutes)
		}
		if result.inference != nil {
			s.addInference(key, result, total, first)
		}
		if result.checkpoint != nil {
			s.addCheckpoint(result.status, result.checkpoint)
		}
		if result.draw != nil {
			if decision := result.draw.bucket.Load(); decision != nil {
				if s.gachaDraws == nil {
					s.gachaDraws = make(map[string]int64)
				}
				s.gachaDraws[*decision]++
			}
		}
		if result.discord != nil && result.status == http.StatusServiceUnavailable {
			if s.discord503 == nil {
				s.discord503 = make(map[string]int64)
			}
			s.discord503[result.discord.atResponse]++
		}
		if result.failed {
			s.failed++
			if key.method != "" && result.canceled {
				s.canceledServerErrors++
			}
		}
		if result.canceled {
			s.canceled++
		}
		if result.deadline {
			s.deadlines++
		}
		if result.shape != nil && total >= slowLogPhase {
			s.slowCount++
			if total > s.slowMax {
				s.slowMax = total
				s.slowShape = result.shape
			}
		}
		s.total.add(total)
		if key.method != "" {
			s.first.add(first)
		}
		p.mu.Unlock()
	}
}

func (p *Performance) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		key := performanceKey{performanceRoute(r.URL.Path), performanceMethod(r.Method)}
		finish := p.beginSample(key)
		var checkpoint *checkpointSample
		var draw *drawSample
		writer := &performanceWriter{ResponseWriter: w, started: started}
		returned := false
		defer func() {
			elapsed := time.Since(started)
			first := writer.first
			if !writer.responded {
				first = elapsed
			}
			// Preserve canceled as the inclusive count for the incoming request.
			// A timeout on a child context does not expire the request itself.
			ctxErr := r.Context().Err()
			finish(elapsed, first, performanceResult{
				failed:   !returned || writer.status >= 500,
				canceled: ctxErr != nil,
				deadline: ctxErr == context.DeadlineExceeded,
				status:   writer.status, checkpoint: checkpoint,
				inference: writer.inference, origin: writer.origin,
				discord: writer.discord, draw: draw,
			})
		}()
		root := "http." + key.method + "." + key.route
		ctx := context.WithValue(p.Context(r.Context()), connectionRootKey{}, root)
		if key.method == http.MethodPost && (key.route == chatPath || key.route == embeddingsPath || key.route == imageGenerationsPath) {
			writer.inference = &inferenceSample{}
			ctx = context.WithValue(ctx, inferenceKey{}, writer.inference)
			ctx = egress.WithGateWaitRecorder(ctx, &writer.inference.gateWaits)
		}
		if key.method == http.MethodGet && key.route == "/api/auth/discord/callback" {
			writer.discord = &discordCallbackSample{}
			ctx = context.WithValue(ctx, discordCallbackKey{}, writer.discord)
		}
		if key.method == http.MethodPost && key.route == "/api/gacha/actions" {
			draw = &drawSample{}
			ctx = context.WithValue(ctx, drawKey{}, draw)
		}
		if key.method == http.MethodPost && isCheckpoint(r.URL.Path) {
			checkpoint = &checkpointSample{}
			ctx = context.WithValue(ctx, checkpointKey{}, checkpoint)
		}
		next.ServeHTTP(writer, r.WithContext(ctx))
		returned = true
	})
}

// TimeTransaction measures a transaction's work after acquisition. Register it
// before deferred rollback and finish it immediately after commit. Game callers
// begin timing after their writer lock and decision clock have been acquired.
func TimeTransaction(ctx context.Context, operation string) func() {
	p, _ := ctx.Value(performanceContextKey{}).(*Performance)
	if p == nil {
		return func() {}
	}
	switch operation {
	case "session", "catalog", "blackjack_state", "duel_state":
	default:
		return func() {}
	}
	started := time.Now()
	finish := p.begin(performanceKey{"transaction." + operation, ""})
	return sync.OnceFunc(func() { finish(time.Since(started), 0, false, ctx.Err() != nil) })
}

func (p *Performance) Drain() []PerformanceRow {
	rows, _ := p.drain()
	return rows
}

func (p *Performance) drain() ([]PerformanceRow, HTTPPerformance) {
	p.mu.Lock()
	defer p.mu.Unlock()
	rows := make([]PerformanceRow, 0, len(p.series))
	now := time.Now()
	for key, s := range p.series {
		if s.count == 0 && s.peak == 0 {
			continue
		}
		s.accrue(now)
		row := PerformanceRow{
			Route: key.route, Method: key.method, Completed: s.count,
			ServerErrors: s.failed, Canceled: s.canceled, Deadlines: s.deadlines,
			SlowCount: s.slowCount, SlowMaxMS: s.slowMax.Milliseconds(), SlowestShape: s.slowShape,
			Active: s.active, Peak: s.peak,
			ActiveMS: s.activeTime.Milliseconds(),
			P50MS:    s.total.percentile(s.count, 50), P95MS: s.total.percentile(s.count, 95),
			P99MS: s.total.percentile(s.count, 99), MaxMS: s.total.max.Milliseconds(),
			FirstP95MS: s.first.percentile(s.count, 95), LakeCheckpoints: s.lake,
			Retention:          s.retention,
			RiskMinutes:        s.riskMinutes,
			DiscordCallback503: s.discord503,
			GachaDraws:         s.gachaDraws,
		}
		switch key.route {
		case chatPath:
			row.Chat = s.inference
		case embeddingsPath:
			row.Embeddings = s.inference
		case imageGenerationsPath:
			row.ImageGenerations = s.inference
		}
		if key.method == "" {
			row.Failures, row.ServerErrors = s.failed, 0
		} else if s.failed > 0 || s.canceled > 0 {
			// An explicit zero distinguishes disjoint counts and signals that
			// incoming deadlines are measured even in cancellation-only rows.
			overlap := s.canceledServerErrors
			row.CanceledServerErrors = &overlap
		}
		rows = append(rows, row)
		*s = performanceSeries{active: s.active, peak: s.active, activeSince: now}
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Route == rows[j].Route {
			return rows[i].Method < rows[j].Method
		}
		return rows[i].Route < rows[j].Route
	})
	http := p.http
	p.http = HTTPPerformance{Active: http.Active, Peak: http.Active}
	return rows, http
}

// Run emits one aggregate per minute. DB waiting is a pool-wide delta and
// cannot be attributed to an individual route or request from this report.
func (p *Performance) Run(ctx context.Context, stats func() (sql.DBStats, sql.DBStats), emit func(PerformanceWindow)) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	previousWriter, previousReader := stats()
	since := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			now := time.Now()
			writer, reader := stats()
			rows, http := p.drain()
			delta := func(current, previous sql.DBStats) PoolPerformance {
				return PoolPerformance{InUse: current.InUse, Open: current.OpenConnections,
					Waits:  current.WaitCount - previous.WaitCount,
					WaitMS: (current.WaitDuration - previous.WaitDuration).Milliseconds()}
			}
			pools := PoolPerformanceWindow{Writer: delta(writer, previousWriter), Reader: delta(reader, previousReader)}
			emit(PerformanceWindow{
				WriterVersion: 2,
				WindowMS:      now.Sub(since).Milliseconds(), Rows: rows, HTTP: http, Pools: pools,
				DBInUse: writer.InUse + reader.InUse, DBOpen: writer.OpenConnections + reader.OpenConnections,
				DBWaits:  pools.Writer.Waits + pools.Reader.Waits,
				DBWaitMS: ((writer.WaitDuration - previousWriter.WaitDuration) + (reader.WaitDuration - previousReader.WaitDuration)).Milliseconds(),
			})
			previousWriter, previousReader, since = writer, reader, now
		}
	}
}

type performanceWriter struct {
	http.ResponseWriter
	inference *inferenceSample
	origin    *inferenceOrigin
	discord   *discordCallbackSample
	started   time.Time
	first     time.Duration
	status    int
	responded bool
}

func (w *performanceWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *performanceWriter) WriteHeader(status int) {
	if status >= 200 && !w.responded {
		w.responded, w.status, w.first = true, status, time.Since(w.started)
		if w.inference != nil {
			w.origin = w.inference.pending.Load()
		}
		if status == http.StatusServiceUnavailable && w.discord != nil {
			w.discord.atResponse = "unclassified"
			if bucket := w.discord.pending.Load(); bucket != nil {
				w.discord.atResponse = *bucket
			}
		}
	}
	w.ResponseWriter.WriteHeader(status)
}
func (w *performanceWriter) Write(body []byte) (int, error) {
	if !w.responded {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(body)
}
func (w *performanceWriter) Flush() {
	_ = w.FlushError()
}
func (w *performanceWriter) FlushError() error {
	if !w.responded {
		w.WriteHeader(http.StatusOK)
	}
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func performanceMethod(method string) string {
	switch method {
	case "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS":
		return method
	default:
		return "OTHER"
	}
}

func performanceRoute(path string) string {
	if route := logQueryRoute(path); route != "" {
		return route
	}
	if route := charityManagementRoute(path); route != "" {
		return route
	}
	if requestkind.OperationForPath(path).Valid() {
		return path
	}
	if strings.HasPrefix(path, "/v1/models/") {
		return "/v1/models/{model}"
	}
	switch path {
	case "/healthz", "/readyz":
		return "health"
	case "/api/gacha/actions", "/api/gacha/entry", "/api/gacha/state", "/api/rewards/redeem",
		"/api/activities/loans", "/api/activities/thursday/contributions", "/api/activities/welfare/claims",
		"/api/limited-activities/picture-book/exchange", "/api/donations", "/api/caller-key/regenerate",
		"/api/auth/discord/callback", "/api/auth/logout", "/api/auth/mfa/verify":
		return path
	case "/api/session", "/api/me", "/api/usage", "/api/config", "/api/homepage",
		"/api/activities", "/api/attendance", "/api/me/foreground-language",
		"/api/home/game-summary", "/api/games", "/api/checkin", "/api/checkin/game",
		"/api/charity/models", "/api/models", "/api/model-preflight", "/api/caller-key", "/api/announcements", "/api/events", "/api/debug/events":
		return path
	case "/v1/messages", "/v1/models":
		return path
	}
	if strings.HasPrefix(path, "/api/games/") {
		game, action, _ := strings.Cut(strings.TrimPrefix(path, "/api/games/"), "/")
		switch game {
		case "whale-haven":
			switch action {
			case "profile", "availability", "actions":
				return "game.whale-haven." + action
			default:
				return "game.whale-haven"
			}
		case "blackjack", "bidding", "likes", "linklink", "rps", "bluewhale", "fishing", "lake-notes", "gacha", "steady-catch", "gwent":
			if path == "/api/games/"+game+"/leaderboard" {
				return "game." + game + ".leaderboard"
			}
			if strings.HasSuffix(path, "/state") {
				return "game." + game + ".state"
			}
			return "game." + game
		}
		return "game.other"
	}
	for _, prefix := range []string{"/admin/api/", "/api/", "/v1/", "/assets/"} {
		if strings.HasPrefix(path, prefix) {
			return prefix + "other"
		}
	}
	return "page.other"
}

// Only fixed route templates enter metrics; object identifiers never do.
func charityManagementRoute(path string) string {
	for _, base := range []string{"/api/steward", "/admin/api"} {
		for _, resource := range []string{"/charity-models", "/charity-price-templates"} {
			root := base + resource
			if path == root {
				return root
			}
			rest, ok := strings.CutPrefix(path, root+"/")
			if !ok {
				continue
			}
			id, tail, nested := strings.Cut(rest, "/")
			if id == "" {
				continue
			}
			if !nested {
				return root + "/{id}"
			}
			if resource == "/charity-models" {
				switch tail {
				case "bindings", "binding-candidates", "bindings/batch", "bindings/batch-receipt", "bindings/order":
					return root + "/{id}/" + tail
				}
				if binding, ok := strings.CutPrefix(tail, "bindings/"); ok && binding != "" && !strings.Contains(binding, "/") {
					return root + "/{id}/bindings/{id}"
				}
			}
		}
	}
	return ""
}

// Log metrics use fixed templates; filters and request identifiers are excluded.
func logQueryRoute(path string) string {
	for _, root := range []string{"/api/log-searches/", "/api/steward/log-searches/", "/admin/api/log-searches/"} {
		if id, ok := strings.CutPrefix(path, root); ok && id != "" && !strings.Contains(id, "/") {
			return root + "{id}"
		}
	}
	for _, root := range []string{"/api/logs", "/api/steward/logs", "/admin/api/logs"} {
		if path == root {
			return root
		}
		tail, ok := strings.CutPrefix(path, root+"/")
		if !ok || tail == "" || strings.Contains(tail, "/") {
			continue
		}
		switch tail {
		case "export.csv", "export.json":
			return root + "/" + tail
		case "pressure", "diagnostic-capacity":
			if root != "/api/logs" {
				return root + "/" + tail
			}
		}
		return root + "/{id}"
	}
	return ""
}
