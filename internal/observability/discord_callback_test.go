package observability

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestCallback503UsesFirstResponseAndFixedBuckets(t *testing.T) {
	const path = "/api/auth/discord/callback"
	p := NewPerformance()
	for _, tc := range []struct {
		step     DiscordCallbackStep
		upstream int
		first    int
	}{
		{DiscordToken, 429, 503}, {DiscordToken, 501, 503}, {DiscordToken, 599, 503},
		{DiscordIdentity, 0, 503}, {DiscordIdentity, 200, 503}, {DiscordIdentity, 413, 503},
		{DiscordExchange, 0, 503}, {DiscordStateCheck, 0, 503}, {DiscordAccountRead, 0, 503},
		{DiscordSession, 0, 503}, {DiscordConfiguration, 0, 503},
		{255, 189324, 503}, {0, 0, 503},
		{DiscordAccountRead, 0, 200}, {DiscordStateCheck, 0, 401},
		{DiscordToken, 429, 500}, {DiscordIdentity, 503, 302},
	} {
		h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if tc.step != 0 {
				MarkDiscordCallbackFailure(r.Context(), tc.step, tc.upstream)
				MarkDiscordCallbackFailure(r.Context(), DiscordExchange, 0)
			}
			w.WriteHeader(tc.first)
			MarkDiscordCallbackFailure(r.Context(), DiscordSession, 0)
			w.WriteHeader(503)
		}))
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path+"?code=private-code&state=private-session", nil))
	}
	// Similar paths, other methods and a status-less handler do not count.
	for _, endpoint := range []struct{ method, path string }{{"GET", path + "/extra"}, {"POST", path}, {"GET", "/api/session"}, {"GET", path}} {
		h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkDiscordCallbackFailure(r.Context(), DiscordStateCheck, 0)
			if r.Method != "GET" || r.URL.Path != path {
				w.WriteHeader(503)
			}
		}))
		req := httptest.NewRequest(endpoint.method, endpoint.path, nil)
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	want := map[string]int64{
		"token.rate_limited": 1, "token.server_error": 2, "identity.no_status": 1,
		"identity.unreadable": 1, "identity.other_status": 1, "exchange": 1,
		"state_check": 1, "account_read": 1, "session": 1, "configuration": 1, "unclassified": 2,
	}
	rows := p.Drain()
	matches := 0
	for _, row := range rows {
		if row.Route == path && row.Method == http.MethodGet {
			matches++
			if !maps.Equal(row.DiscordCallback503, want) || row.Completed != 18 || row.ServerErrors != 14 {
				t.Fatalf("callback=%+v", row)
			}
		} else if row.DiscordCallback503 != nil {
			t.Fatalf("unexpected buckets on %s %s", row.Method, row.Route)
		}
	}
	encoded, err := json.Marshal(rows)
	if err != nil || matches != 1 || strings.Count(string(encoded), "discord_callback_503") != 1 || strings.Contains(string(encoded), "private") || strings.Contains(string(encoded), "189324") {
		t.Fatalf("rows=%s error=%v", encoded, err)
	}
}

func TestCallback503FinishesInOneWindow(t *testing.T) {
	p := NewPerformance()
	const count = 16
	waiting, done := sync.WaitGroup{}, sync.WaitGroup{}
	waiting.Add(count)
	done.Add(count)
	release := make(chan struct{})
	h := p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkDiscordCallbackFailure(r.Context(), DiscordIdentity, 503)
		w.WriteHeader(503)
		waiting.Done()
		<-release
	}))
	for range count {
		go func() {
			defer done.Done()
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/auth/discord/callback", nil))
		}()
	}
	waiting.Wait()
	before := p.Drain()
	close(release)
	done.Wait()
	after := p.Drain()
	if len(before) != 1 || before[0].Completed != 0 || before[0].Active != count || before[0].DiscordCallback503 != nil {
		t.Fatalf("before=%+v", before)
	}
	if len(after) != 1 || after[0].Completed != count || after[0].ServerErrors != count || !maps.Equal(after[0].DiscordCallback503, map[string]int64{"identity.server_error": count}) {
		t.Fatalf("after=%+v", after)
	}
	for _, row := range p.Drain() {
		if row.DiscordCallback503 != nil {
			t.Fatalf("stale=%+v", row)
		}
	}
}
