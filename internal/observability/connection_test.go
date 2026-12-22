package observability

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestConnectionOccupancyAcrossWindowsAndCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		ctx, cancel := context.WithCancel(t.Context())
		finish := p.StartConnectionSpan(ctx, "hold")
		time.Sleep(time.Minute)
		rows, httpStats := p.drain()
		if len(rows) != 1 || rows[0].Route != "occupancy.hold.unclassified" || rows[0].ActiveMS != 60000 || rows[0].Active != 1 || httpStats != (HTTPPerformance{}) {
			t.Fatalf("first window: %+v %+v", rows, httpStats)
		}
		time.Sleep(time.Second)
		cancel()
		finish(context.Canceled)
		finish(nil)
		rows, httpStats = p.drain()
		if len(rows) != 1 || rows[0].ActiveMS != 1000 || rows[0].Completed != 1 || rows[0].Canceled != 1 || rows[0].Active != 0 || httpStats != (HTTPPerformance{}) {
			t.Fatalf("second window: %+v %+v", rows, httpStats)
		}
		if rows := p.Drain(); len(rows) != 0 {
			t.Fatal(rows)
		}
	})
}

func TestRetentionWriterContextAcceptsOnlyFixedDomains(t *testing.T) {
	p := NewPerformance()
	for _, domain := range []string{"ledger", "terminal_requests", "request_logs", "private-number", "ledger/23"} {
		ctx := RetentionWriterContext(t.Context(), domain)
		p.StartConnectionSpan(ctx, "transaction")(nil)
	}
	rows, httpStats := p.drain()
	if len(rows) != 4 || httpStats != (HTTPPerformance{}) {
		t.Fatal(rows, httpStats)
	}
	for _, row := range rows {
		switch row.Route {
		case "occupancy.transaction.retention.ledger", "occupancy.transaction.retention.terminal_requests", "occupancy.transaction.retention.request_logs":
			if row.Completed != 1 {
				t.Fatal(row)
			}
		case "occupancy.transaction.unclassified":
			if row.Completed != 2 {
				t.Fatal(row)
			}
		default:
			t.Fatal(row)
		}
	}
}

func TestWriterRootsSeparateForegroundAndWorkersWithoutDoublingRequests(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hold := p.StartConnectionSpan(r.Context(), "hold")
			tx := p.StartConnectionSpan(r.Context(), "transaction")
			time.Sleep(2 * time.Millisecond)
			end := p.StartConnectionSpan(r.Context(), "commit")
			time.Sleep(time.Millisecond)
			end(nil)
			tx(nil)
			hold(nil)
		}))
		counts := map[string]int64{"/api/gacha/actions": 1, "/api/rewards/redeem": 250, "/api/games/bluewhale/sessions": 1, "/api/gacha/actions/secret": 1}
		for path, n := range counts {
			for range n {
				handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path+"?token=secret", nil))
			}
		}
		for _, job := range []string{"access_log", "game.rps", "inactivity", "startup", "secret"} {
			ctx := WorkerContext(t.Context(), job)
			rollback := p.StartConnectionSpan(ctx, "rollback")
			rollback(context.Canceled)
			rollback(nil)
		}
		rows, httpStats := p.drain()
		if httpStats.Completed != 253 || httpStats.Active != 0 {
			t.Fatal(httpStats)
		}
		seen := map[string]PerformanceRow{}
		for _, row := range rows {
			if strings.Contains(row.Route, "secret") || row.Active != 0 {
				t.Fatal(row)
			}
			seen[row.Route] = row
		}
		for route, n := range map[string]int64{"/api/gacha/actions": 1, "/api/rewards/redeem": 250, "game.bluewhale": 1, "/api/other": 1} {
			if seen[route].Completed != n {
				t.Fatal(route, seen[route])
			}
			for phase, elapsed := range map[string]int64{"hold": 3, "transaction": 3, "commit": 1} {
				row := seen["occupancy."+phase+".http.POST."+route]
				if row.Completed != n || row.ActiveMS != n*elapsed || row.MaxMS != elapsed {
					t.Fatalf("%s %s: %+v", route, phase, row)
				}
			}
		}
		for _, root := range []string{"worker.access_log", "worker.game.rps", "worker.inactivity", "worker.startup", "unclassified"} {
			if row := seen["occupancy.rollback."+root]; row.Completed != 1 || row.Canceled != 1 || row.Failures != 0 {
				t.Fatal(root, row)
			}
		}
	})
}

func TestConnectionOccupancyUsesOnlyFixedHTTPAndOperationRoots(t *testing.T) {
	p := NewPerformance()
	p.StartConnectionSpan(t.Context(), "private SQL")(nil)
	if len(p.Drain()) != 0 {
		t.Fatal("unknown driver class recorded")
	}
	handler := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.StartConnectionSpan(r.Context(), "hold")(nil)
		ctx := context.WithValue(r.Context(), connectionRootKey{}, "operation.catalog")
		p.StartConnectionSpan(ctx, "transaction")(nil)
	}))
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/private-user/path?token=private", nil))
	rows := p.Drain()
	if len(rows) != 3 {
		t.Fatal(rows)
	}
	for _, row := range rows {
		if strings.Contains(row.Route, "private") || strings.Contains(row.Route, "token") {
			t.Fatal(row)
		}
		if strings.HasPrefix(row.Route, "occupancy.") && row.Method != "" {
			t.Fatal("database phase increased HTTP totals")
		}
	}
}
