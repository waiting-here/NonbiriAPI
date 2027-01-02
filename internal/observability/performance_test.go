package observability

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestPerformanceBoundedAnonymousRoutes(t *testing.T) {
	p := NewPerformance()
	h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		TimeTransaction(r.Context(), "untrusted-user-value")()
		w.WriteHeader(http.StatusNoContent)
	}))
	for i := range 1000 {
		for _, prefix := range []string{"/api/", "/admin/api/", "/api/games/gwent/", "/private/"} {
			r := httptest.NewRequest("PRIVATE-METHOD", fmt.Sprintf("%sprivate-user-%d?secret=private-token", prefix, i), nil)
			r.Header.Set("Authorization", "private-credential")
			h.ServeHTTP(httptest.NewRecorder(), r)
		}
	}
	rows := p.Drain()
	if len(rows) != 4 {
		t.Fatalf("unbounded route series: %d", len(rows))
	}
	data, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "private") || strings.Contains(string(data), "PRIVATE") {
		t.Fatalf("request data leaked: %s", data)
	}
	for _, row := range rows {
		if row.Completed != 1000 || row.Method != "OTHER" || row.Active != 0 {
			t.Fatalf("incorrect aggregate: %+v", row)
		}
	}
}

func TestPerformanceHistogramAndInFlightWindow(t *testing.T) {
	p := NewPerformance()
	key := performanceKey{"test", "GET"}
	long := p.begin(key)
	for _, duration := range []time.Duration{time.Millisecond, 2 * time.Millisecond, 3 * time.Millisecond, 40 * time.Minute} {
		p.begin(key)(duration, time.Millisecond, false, false)
	}
	row := p.Drain()[0]
	if row.Completed != 4 || row.Active != 1 || row.Peak != 2 || row.P50MS != 2 || row.P95MS != 2400000 || row.FirstP95MS != 1 {
		t.Fatalf("first window: %+v", row)
	}
	long(time.Second, time.Millisecond, true, true)
	row = p.Drain()[0]
	if row.Completed != 1 || row.Peak != 1 || row.Active != 0 || row.ServerErrors != 1 || row.Canceled != 1 || row.P99MS != 1000 {
		t.Fatalf("second window: %+v", row)
	}
	if rows := p.Drain(); len(rows) != 0 {
		t.Fatalf("empty window: %+v", rows)
	}
}

func TestPerformanceConcurrentDrain(t *testing.T) {
	p := NewPerformance()
	var workers sync.WaitGroup
	for range 20 {
		workers.Go(func() {
			for range 100 {
				p.begin(performanceKey{"test", "GET"})(time.Millisecond, time.Millisecond, false, false)
			}
		})
	}
	var completed int64
	for range 50 {
		for _, row := range p.Drain() {
			completed += row.Completed
		}
	}
	workers.Wait()
	for _, row := range p.Drain() {
		completed += row.Completed
		if row.Active != 0 {
			t.Fatalf("active requests leaked: %+v", row)
		}
	}
	if completed != 2000 {
		t.Fatalf("completed=%d", completed)
	}
}

func TestHTTPPerformancePairsServerErrorsWithTheSameRequest(t *testing.T) {
	p := NewPerformance()
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	expired, stop := context.WithDeadline(t.Context(), time.Unix(0, 0))
	defer stop()
	serve := func(ctx context.Context, status int) {
		h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(status)
		}))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, "GET", "/api/me", nil))
		if rec.Code != status {
			t.Fatalf("changed response to %d", rec.Code)
		}
	}
	check := func(overlap, deadlines int64) {
		t.Helper()
		rows := p.Drain()
		if len(rows) != 1 || rows[0].Completed != 2 || rows[0].ServerErrors != 1 || rows[0].Canceled != 1 || rows[0].Deadlines != deadlines {
			t.Fatalf("unexpected HTTP totals: %+v", rows)
		}
		raw, err := json.Marshal(rows[0])
		var wire struct {
			Overlap *int64 `json:"canceled_server_errors"`
		}
		if err != nil || json.Unmarshal(raw, &wire) != nil || wire.Overlap == nil || *wire.Overlap != overlap {
			t.Fatalf("expected an explicit overlap of %d: %s", overlap, raw)
		}
	}
	// Identical totals can describe different requests.
	serve(t.Context(), http.StatusServiceUnavailable)
	serve(canceled, http.StatusOK)
	check(0, 0)
	serve(canceled, http.StatusServiceUnavailable)
	serve(t.Context(), http.StatusOK)
	check(1, 0)
	serve(expired, http.StatusServiceUnavailable)
	serve(t.Context(), http.StatusOK)
	check(1, 1)
	serve(expired, http.StatusOK)
	serve(t.Context(), http.StatusServiceUnavailable)
	check(0, 1)

	for _, response := range []struct {
		ctx    context.Context
		status int
	}{{canceled, http.StatusOK}, {t.Context(), http.StatusServiceUnavailable}} {
		serve(response.ctx, response.status)
		row := p.Drain()[0]
		if row.CanceledServerErrors == nil || *row.CanceledServerErrors != 0 || row.Deadlines != 0 {
			t.Fatalf("missing measurement for a single nonempty group: %+v", row)
		}
	}

	serve(t.Context(), http.StatusOK)
	p.begin(performanceKey{route: "operation.test"})(0, 0, true, true)
	raw, err := json.Marshal(p.Drain())
	if err != nil || strings.Contains(string(raw), "canceled_server_errors") || strings.Contains(string(raw), "deadlines") {
		t.Fatalf("unexpected HTTP fields on successful requests or non-HTTP operations: %s", raw)
	}
}

func TestPerformancePreservesStreamingCancellationAndPanic(t *testing.T) {
	p := NewPerformance()
	ctx, cancel := context.WithCancel(context.Background())
	rec := httptest.NewRecorder()
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		end := TimeTransaction(r.Context(), "session")
		end()
		end() // A deferred rollback after commit must not record twice.
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Fatal(err)
		}
		if !rec.Flushed {
			t.Fatal("stream flush was swallowed")
		}
		_, _ = w.Write([]byte("event\n"))
		cancel()
	})).ServeHTTP(rec, httptest.NewRequest("GET", "/api/me", nil).WithContext(ctx))
	rows := p.Drain()
	if len(rows) != 2 || rows[0].Canceled != 1 || rows[1].Completed != 1 || rows[1].FirstP95MS != 0 || rec.Body.String() != "event\n" {
		t.Fatalf("stream/transaction results: %+v", rows)
	}
	func() {
		defer func() {
			if recover() != "test panic" {
				t.Error("handler panic was swallowed or replaced")
			}
		}()
		p.Wrap(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("test panic") })).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/me", nil))
	}()
	if row := p.Drain()[0]; row.ServerErrors != 1 || row.Active != 0 {
		t.Fatalf("panic accounting: %+v", row)
	}
}

func TestPerformanceWindowPoolDeltasAndShutdown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		windows := make(chan PerformanceWindow, 1)
		done := make(chan struct{})
		var stats atomic.Value
		stats.Store(sql.DBStats{WaitCount: 10, WaitDuration: time.Second})
		go func() {
			defer close(done)
			p.Run(ctx, func() (sql.DBStats, sql.DBStats) {
				current := stats.Load().(sql.DBStats)
				return current, sql.DBStats{WaitCount: current.WaitCount * 2, WaitDuration: current.WaitDuration * 2}
			}, func(window PerformanceWindow) { windows <- window })
		}()
		synctest.Wait()
		stats.Store(sql.DBStats{WaitCount: 13, WaitDuration: 1500 * time.Millisecond, InUse: 1, OpenConnections: 1})
		time.Sleep(time.Minute)
		window := <-windows
		if window.WindowMS != 60000 || window.DBWaits != 9 || window.DBWaitMS != 1500 || window.Pools.Reader.Waits != 6 || window.Pools.Reader.WaitMS != 1000 || window.DBInUse != 1 || window.DBOpen != 1 {
			t.Fatalf("pool delta: %+v", window)
		}
		cancel()
		<-done
	})
}

func TestCharityManagementPerformanceUsesBoundedRouteTemplates(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	templates := map[string]string{
		"/charity-models":                                         "/charity-models",
		"/charity-models/private-object":                          "/charity-models/{id}",
		"/charity-models/private-object/bindings":                 "/charity-models/{id}/bindings",
		"/charity-models/private-object/binding-candidates":       "/charity-models/{id}/binding-candidates",
		"/charity-models/private-object/bindings/batch-receipt":   "/charity-models/{id}/bindings/batch-receipt",
		"/charity-models/private-object/bindings/private-binding": "/charity-models/{id}/bindings/{id}",
		"/charity-price-templates":                                "/charity-price-templates",
		"/charity-price-templates/private-object":                 "/charity-price-templates/{id}",
	}
	for _, base := range []string{"/api/steward", "/admin/api"} {
		for path, want := range templates {
			if got := performanceRoute(base + path); got != base+want {
				t.Fatalf("%s: %s", base+path, got)
			}
			for i := range 100 {
				unique := strings.ReplaceAll(path, "private-object", fmt.Sprintf("private-object-%d", i))
				unique = strings.ReplaceAll(unique, "private-binding", fmt.Sprintf("private-binding-%d", i))
				request := httptest.NewRequest(http.MethodGet, base+unique+"?private-query=private-secret", nil)
				request.Header.Set("Authorization", "private-token")
				handler.ServeHTTP(httptest.NewRecorder(), request)
			}
		}
	}
	for _, path := range []string{"/api/steward/charity-models//bindings", "/api/steward/charity-models/1/private-tail", "/api/steward/charity-models/1/bindings/2/private-tail", "/api/steward/charity-price-templates/1/private-tail", "/api/steward/charity-models-private"} {
		if got := performanceRoute(path); got != "/api/other" {
			t.Fatalf("unregistered route=%s", got)
		}
	}
	rows := p.Drain()
	if len(rows) != 2*len(templates) {
		t.Fatalf("unexpected route cardinality: %d", len(rows))
	}
	encoded, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "private") {
		t.Fatalf("request values leaked: %s", encoded)
	}
	for _, row := range rows {
		if row.Completed != 100 {
			t.Fatalf("split aggregate: %+v", row)
		}
	}
}

func TestDebugStreamDoesNotSetOtherReadLatency(t *testing.T) {
	p := NewPerformance()
	begin := func(path string) func(time.Duration, time.Duration, bool, bool) {
		return p.begin(performanceKey{performanceRoute(path), http.MethodGet})
	}
	stream := begin("/api/debug/events")
	begin("/api/debug/session")(8*time.Millisecond, time.Millisecond, false, false)
	stream(2*time.Minute, time.Millisecond, false, true)
	rows := p.Drain()
	if len(rows) != 2 {
		t.Fatalf("stream and ordinary reads shared a row: %+v", rows)
	}
	for _, row := range rows {
		if row.Route == "/api/debug/events" && row.Completed == 1 && row.MaxMS == 120000 && row.Canceled == 1 {
			continue
		}
		if row.Route != "/api/other" || row.Completed != 1 || row.MaxMS != 8 || row.Canceled != 0 {
			t.Fatalf("unexpected timing or cancellation: %+v", row)
		}
	}
}

func TestActivityAndForegroundPerformanceKeepIndependentCounters(t *testing.T) {
	p := NewPerformance()
	h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Context().Err() != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	send := func(ctx context.Context, method, path string) {
		req := httptest.NewRequestWithContext(ctx, method, path+"?user=private", nil)
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	send(canceled, "GET", "/api/activities")
	send(t.Context(), "GET", "/api/attendance")
	send(t.Context(), "HEAD", "/api/me/foreground-language")
	send(t.Context(), "PUT", "/api/me/foreground-language")
	for _, path := range []string{"/api/activities/private", "/api/attendance-extra", "/api/me/foreground-language/private"} {
		send(t.Context(), "GET", path)
	}
	want := map[string]int64{
		"GET /api/activities":              1,
		"GET /api/attendance":              1,
		"HEAD /api/me/foreground-language": 1,
		"PUT /api/me/foreground-language":  1,
		"GET /api/other":                   3,
	}
	for _, row := range p.Drain() {
		key := row.Method + " " + row.Route
		if row.Completed != want[key] {
			t.Fatalf("unexpected performance group: %+v", row)
		}
		if key == "GET /api/activities" {
			if row.Canceled != 1 || row.ServerErrors != 1 || row.CanceledServerErrors == nil || *row.CanceledServerErrors != 1 {
				t.Fatalf("missing canceled activity error: %+v", row)
			}
		} else if row.Canceled != 0 || row.ServerErrors != 0 || row.CanceledServerErrors != nil {
			t.Fatalf("activity error counted on another route: %+v", row)
		}
		delete(want, key)
	}
	if len(want) != 0 {
		t.Fatalf("missing groups: %v", want)
	}
}

func TestPerformanceSeparatesEventStreamsAndLeaderboards(t *testing.T) {
	for path, want := range map[string]string{
		"/api/events":                         "/api/events",
		"/api/debug/events":                   "/api/debug/events",
		"/api/debug/events/private":           "/api/other",
		"/api/games/fishing/leaderboard":      "game.fishing.leaderboard",
		"/api/games/fishing/state":            "game.fishing.state",
		"/api/games/fishing/private-name":     "game.fishing",
		"/api/games/whale-haven/availability": "game.whale-haven.availability",
		"/api/games/whale-haven/profile":      "game.whale-haven.profile",
		"/api/games/whale-haven/actions":      "game.whale-haven.actions",
		"/api/games/whale-haven/private-name": "game.whale-haven",
		"/api/games/private/leaderboard":      "game.other",
		"/api/events/private":                 "/api/other",
	} {
		if got := performanceRoute(path); got != want {
			t.Fatalf("%s: got %s want %s", path, got, want)
		}
	}
}

func TestLogQueryPerformanceUsesBoundedRouteTemplates(t *testing.T) {
	p := NewPerformance()
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))
	expected := map[string]bool{}
	for _, root := range []string{"/api/logs", "/api/steward/logs", "/admin/api/logs"} {
		suffixes := []string{"", "/export.csv", "/export.json", "/{id}"}
		if root != "/api/logs" {
			suffixes = append(suffixes, "/pressure", "/diagnostic-capacity")
		}
		for _, suffix := range suffixes {
			expected[root+suffix] = true
			for i := range 10 {
				path := root + strings.ReplaceAll(suffix, "{id}", fmt.Sprintf("private-request-%d", i))
				request := httptest.NewRequest(http.MethodGet, path+"?charity_model=private-model&page=2", nil)
				request.Header.Set("Authorization", "private-token")
				handler.ServeHTTP(httptest.NewRecorder(), request)
			}
		}
	}
	rows := p.Drain()
	if len(rows) != len(expected) {
		t.Fatalf("got %d log routes, want %d", len(rows), len(expected))
	}
	for _, row := range rows {
		if !expected[row.Route] || row.Completed != 10 {
			t.Fatalf("split aggregate: %+v", row)
		}
		delete(expected, row.Route)
	}
	for _, path := range []string{"/api/logs/pressure", "/api/logs/diagnostic-capacity", "/api/logs/pressure-copy"} {
		if got := performanceRoute(path); got != "/api/logs/{id}" {
			t.Fatalf("unexpected user log route: %s", got)
		}
	}
	encoded, err := json.Marshal(rows)
	if err != nil || strings.Contains(string(encoded), "private") || strings.Contains(string(encoded), "charity_model") {
		t.Fatalf("log request values entered telemetry: %s %v", encoded, err)
	}
	for _, path := range []string{"/api/logs/", "/api/logs/private/extra", "/api/steward/logs-private", "/api/steward/logs//"} {
		if got := performanceRoute(path); got != "/api/other" {
			t.Fatalf("unexpected route: %s", got)
		}
	}
}
