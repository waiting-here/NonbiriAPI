package lakenotes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

func TestCheckpointDecisionsMatchFinalHTTPConflicts(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	ctx := f.ctx(f.user)
	start, err := f.service.Start(ctx, f.user, testKey(7100), StartInput{f.profile(t).Revision})
	if err != nil {
		t.Fatal(err)
	}
	c := start.Value.Cast
	mux := http.NewServeMux()
	if err := RegisterRoutes(userRoutes{mux, f}, userRoutes{mux, f}, adminRoutes{mux, f}, f.service); err != nil {
		t.Fatal(err)
	}
	perf := observability.NewPerformance()
	handler := perf.Wrap(mux)
	var requests, conflicts int64
	submit := func(in CheckpointInput, key, expected int) CastView {
		t.Helper()
		raw, err := json.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, baseRoute+"/casts/"+c.ID+"/checkpoint", bytes.NewReader(raw))
		req.Header.Set("Idempotency-Key", testKey(key))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != expected {
			t.Fatalf("case %d: status %d, expected %d", key, rec.Code, expected)
		}
		requests++
		if rec.Code == http.StatusConflict {
			conflicts++
			return CastView{}
		}
		var out CastResult
		if err = json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out.Cast
	}
	initial := checkpoint(c, 120)
	c = submit(initial, 7101, 200)
	submit(checkpoint(c, 1), 7102, 409) // no further time budget
	gap := checkpoint(c, 2)
	gap.FromTick++
	submit(gap, 7103, 409)
	submit(initial, 7104, 409) // stale revision
	f.now.Add(int64(time.Second))
	submit(checkpoint(c, 1), 7101, 409) // same key, different intent
	paused, err := f.service.Pause(ctx, f.user, c.ID, testKey(7105), control(c))
	if err != nil {
		t.Fatal(err)
	}
	submit(checkpoint(paused.Value.Cast, 1), 7106, 409)
	if replay := submit(initial, 7101, 200); !replay.Readonly || !replay.Paused {
		t.Fatal("expected read-only confirmation")
	}
	resume := func(c CastView, key int) CastView {
		t.Helper()
		r, err := f.service.Resume(ctx, f.user, c.ID, testKey(key), control(c))
		if err != nil {
			t.Fatal(err)
		}
		return r.Value.Cast
	}
	c = resume(paused.Value.Cast, 7107)
	submit(initial, 7101, 409) // a receipt survived a handover
	f.now.Add(int64(LeaseDuration))
	late := checkpoint(c, 1)
	old := submit(late, 7108, 200)
	if old.AckTick != c.AckTick || !old.Paused {
		t.Fatal("expired cast advanced")
	}
	submit(late, 7108, 200)
	c = resume(old, 7109)
	for batch := 0; batch < 100 && !c.State.Terminal(); batch++ {
		f.now.Add(int64(2 * time.Second))
		c = submit(checkpoint(c, 120), 7110+batch, 200)
	}
	if !c.State.Terminal() {
		t.Fatal("expected terminal cast")
	}
	submit(checkpoint(c, 1), 7300, 409)
	var got *observability.LakeCheckpointPerformance
	rows := perf.Drain()
	for _, row := range rows {
		if row.LakeCheckpoints != nil {
			if got != nil || row.Route != "game.lake-notes" || row.Method != "POST" || row.Completed != requests {
				t.Fatal("wrong HTTP denominator", row)
			}
			got = row.LakeCheckpoints
		}
	}
	reasons := map[string]int64{"clock": 1, "input": 1, "changed": 1, "receipt": 1, "paused": 1, "replay_changed": 1, "ended": 1}
	if got == nil || got.Completed != requests || got.Conflicts != conflicts || conflicts != 7 || !reflect.DeepEqual(got.Reasons, reasons) || got.Stopped != 1 || got.ReadOnlyReplays != 2 {
		t.Fatalf("unexpected classification for %d requests, %d conflicts: %+v", requests, conflicts, got)
	}
	if !reflect.DeepEqual(got.ClockLeadTicks, map[string]int64{"one_to_six": 1}) {
		t.Fatalf("one step beyond the allowance: %+v", got.ClockLeadTicks)
	}
	data, err := json.Marshal(rows)
	if err != nil || strings.Contains(string(data), c.ID) || strings.Contains(string(data), "lake-operation-") || strings.Contains(string(data), "initial_held") {
		t.Fatal("unbounded data in performance rows", err)
	}
}
