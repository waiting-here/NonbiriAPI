package gacha

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/limitedactivities"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

type drawRoutes map[string]limitedactivities.AuthorizedUserHandler

func (r drawRoutes) RegisterUserRoute(method, path string, h limitedactivities.AuthorizedUserHandler) error {
	r[method+" "+path] = h
	return nil
}

func TestDrawPerformanceSeparatesChargesFromReplies(t *testing.T) {
	const path = "/api/gacha/actions"
	f := newFixture(t)
	f.s.random = func(int) (int, error) { return 0, nil }
	pool := f.pool(t, "Private fixture pool", DefaultRules(), "i-chatgpt")
	routes := drawRoutes{}
	if err := RegisterRoutes(routes, statisticsRoutes{}, f.s); err != nil {
		t.Fatal(err)
	}
	perf := observability.NewPerformance()
	handler := perf.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		routes["POST "+path](w, r, limitedactivities.UserPrincipal{UserID: f.user})
	}))
	call := func(key string, input Action, status int, contains string) {
		t.Helper()
		b, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Idempotency-Key", "private-fixture-key-"+key)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status || !strings.Contains(w.Body.String(), contains) {
			t.Fatalf("%q: unexpected response, got %d, want %d containing %q", key, w.Code, status, contains)
		}
	}
	single := Action{Action: "draw", PoolID: "permanent", Quantity: 1}
	ten := Action{Action: "draw", PoolID: "permanent", Quantity: 10}
	call("enter", Action{Action: "enter"}, 200, "snapshot")
	call("", single, 400, "error")
	call("invalid", Action{Action: "draw", PoolID: "permanent", Quantity: 2}, 400, "error")
	f.recorder.fail.Store(true)
	call("failed", ten, 503, "error")
	f.recorder.fail.Store(false)
	if n := f.scalar(t, "SELECT permanent FROM gacha_profiles WHERE user_id=?", f.user); n != 10 {
		t.Fatalf("tickets after rollback %d", n)
	}
	call("ten", ten, 200, `"draw":{`)
	call("ten", ten, 200, `"draw":{`)
	call("ten", single, 409, "error")
	call("empty", single, 200, "tickets-insufficient")
	f.at.Add(181 * 86400)
	call("ten", ten, 200, "receipt-expired")
	call("old", Action{Action: "draw", PoolID: pool.ID, Quantity: 10}, 200, "pool-closed")
	if n := f.scalar(t, "SELECT count(*) FROM gacha_operations WHERE user_id=? AND action='draw'", f.user); n != 1 {
		t.Fatalf("stored draw count %d", n)
	}
	if n := f.scalar(t, "SELECT permanent FROM gacha_profiles WHERE user_id=?", f.user); n != 0 {
		t.Fatalf("tickets after one draw and retries %d", n)
	}
	rows := perf.Drain()
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte(pool.ID)) || bytes.Contains(raw, []byte("private-fixture-key")) {
		t.Fatal("performance entry contains an operation or pool identifier")
	}
	var decoded []struct {
		Route     string           `json:"route"`
		Completed int64            `json:"completed"`
		Draws     map[string]int64 `json:"gacha_draws"`
	}
	if err = json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	want := map[string]int64{
		"ten.committed": 1, "ten.replayed": 2, "ten.other": 1, "ten.closed": 1,
		"single.tickets": 1, "single.other": 1,
	}
	for _, row := range decoded {
		if row.Route == path {
			if row.Completed != 10 || !maps.Equal(row.Draws, want) {
				t.Fatalf("completed %d, got %v, want %v", row.Completed, row.Draws, want)
			}
			return
		}
	}
	t.Fatal("missing actions row")
}
