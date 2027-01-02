package observability

import (
	"maps"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func TestGachaCountsOnlyCompletedActionPosts(t *testing.T) {
	const path = "/api/gacha/actions"
	p := NewPerformance()
	for _, tc := range []struct{ method, path string }{
		{"GET", path}, {"POST", "/api/gacha/entry"}, {"POST", "/admin/api/gacha"}, {"POST", path + "/extra"},
	} {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkGachaDraw(r.Context(), 1, DrawCommitted)
			w.WriteHeader(200)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(tc.method, tc.path, nil))
	}
	for _, row := range p.Drain() {
		if row.GachaDraws != nil {
			t.Fatalf("unrelated request counted: %+v", row)
		}
	}
	record := func(n int, result DrawDecision, status int) {
		p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			MarkGachaDraw(r.Context(), n, result)
			w.WriteHeader(status)
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path, nil))
	}
	record(2, DrawCommitted, 400)
	record(1, 255, 500)
	record(10, DrawTickets, 200)
	record(1, DrawClosed, 200)
	record(1, DrawReplayed, 200)
	first := p.Drain()
	want := map[string]int64{"single.other": 1, "ten.tickets": 1, "single.closed": 1, "single.replayed": 1}
	if len(first) != 1 || first[0].Completed != 5 || !maps.Equal(first[0].GachaDraws, want) {
		t.Fatal(first)
	}
	// A duplicate and a late marker must not duplicate or overwrite the first result.
	var late func()
	p.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		MarkGachaDraw(r.Context(), 1, DrawCommitted)
		late = func() { MarkGachaDraw(r.Context(), 10, DrawClosed) }
		late()
		active := p.Drain()
		if len(active) != 1 || active[0].Active != 1 || active[0].GachaDraws != nil {
			t.Fatal(active)
		}
		w.WriteHeader(200)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path, nil))
	late()
	second := p.Drain()
	if len(second) != 1 || second[0].Completed != 1 || !maps.Equal(second[0].GachaDraws, map[string]int64{"single.committed": 1}) {
		t.Fatal(second)
	}
	if !maps.Equal(first[0].GachaDraws, want) {
		t.Fatal("a later window modified earlier counts")
	}

	var wg sync.WaitGroup
	for i := range 40 {
		wg.Go(func() {
			if i%2 == 0 {
				record(10, DrawCommitted, 200)
			} else {
				record(1, DrawTickets, 200)
			}
		})
	}
	wg.Wait()
	last := p.Drain()
	if len(last) != 1 || last[0].Completed != 40 || !maps.Equal(last[0].GachaDraws, map[string]int64{"ten.committed": 20, "single.tickets": 20}) {
		t.Fatal(last)
	}
}
