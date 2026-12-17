package lakenotes

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

func control(v CastView) ControlInput { return ControlInput{v.Generation, v.Revision} }
func checkpoint(v CastView, n uint64) CheckpointInput {
	return CheckpointInput{ControlInput: control(v), FromTick: v.AckTick + 1, ToTick: v.AckTick + n, InitialHeld: v.State.Held, Edges: []Edge{}}
}
func TestSingleCastReplayGenerationAndCumulativeBudget(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	v := f.profile(t)
	start, e := f.service.Start(f.ctx(f.user), f.user, testKey(60), StartInput{v.Revision})
	if e != nil {
		t.Fatal(e)
	}
	c := start.Value.Cast
	draws := f.random.draws.Load()
	repeated, e := f.service.Start(f.ctx(f.user), f.user, testKey(61), StartInput{v.Revision})
	if e != nil || repeated.Value.Cast.ID != c.ID || f.random.draws.Load() != draws {
		t.Fatal(repeated, e)
	}
	if c.Readonly || !repeated.Value.Cast.Readonly || repeated.Value.Cast.Paused ||
		repeated.Value.Profile.Cast == nil || !repeated.Value.Profile.Cast.Readonly ||
		repeated.Value.Cast.Generation != c.Generation || repeated.Value.Cast.Revision != c.Revision {
		t.Fatal("the second tab should observe the live cast without taking control")
	}
	if _, e = f.service.Action(f.ctx(f.user), f.user, testKey(62), ActionInput{ExpectedProfileRevision: start.Value.Profile.Revision, Action: rules.Action{Name: "rest"}}); !errors.Is(e, ErrConflict) {
		t.Fatal(e)
	}
	// Listing phase in a steady checkpoint's UPDATE rewrites the unique
	// active-cast index even when the column value stays the same.
	if _, err := f.database.Exec(`CREATE TEMP TRIGGER reject_redundant_cast_phase
BEFORE UPDATE OF phase ON lake_notes_casts WHEN NEW.phase=OLD.phase
BEGIN SELECT RAISE(ABORT, 'redundant cast phase write'); END`); err != nil {
		t.Fatal(err)
	}
	in := checkpoint(c, 120)
	ack, e := f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(63), in)
	if e != nil || ack.Value.Cast.AckTick != 120 {
		t.Fatal(ack, e)
	}
	retry, e := f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(63), in)
	if e != nil || !retry.Replayed || retry.Value.Cast.Revision != ack.Value.Cast.Revision {
		t.Fatal(retry, e)
	}
	c = ack.Value.Cast
	for i := 0; i < 5; i++ {
		paused, e := f.service.Pause(f.ctx(f.user), f.user, c.ID, testKey(70+i*2), control(c))
		if e != nil {
			t.Fatal(e)
		}
		resumed, e := f.service.Resume(f.ctx(f.user), f.user, c.ID, testKey(71+i*2), control(paused.Value.Cast))
		if e != nil {
			t.Fatal(e)
		}
		if resumed.Value.Cast.Generation == c.Generation || resumed.Value.Cast.State.Held {
			t.Fatal(resumed)
		}
		c = resumed.Value.Cast
	}
	if _, e = f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(63), in); !errors.Is(e, ErrConflict) {
		t.Fatal("old generation replay resumed controller", e)
	}
	f.now.Add(int64(time.Second) / 10)
	if _, e = f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(90), checkpoint(c, 120)); !errors.Is(e, ErrConflict) {
		t.Fatal("resume created tick budget", e)
	}
	f.now.Add(2 * int64(time.Second))
	ack, e = f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(91), checkpoint(c, 120))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(92), checkpoint(c, 1)); !errors.Is(e, ErrConflict) {
		t.Fatal("old revision accepted", e)
	}
	if _, e = f.service.Cast(f.ctx(f.other), f.other, c.ID); !errors.Is(e, ErrNotFound) {
		t.Fatal("cross-user cast", e)
	}
}
func TestControllerReceiptsKeepOnlyReplayIdentity(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	ctx := f.ctx(f.user)
	begin := StartInput{f.profile(t).Revision}
	start := func(key string) (MutationResult[CastResult], error) {
		return f.service.Start(ctx, f.user, key, begin)
	}
	first, err := start(testKey(270))
	if err != nil {
		t.Fatal(err)
	}
	id := first.Value.Cast.ID
	before := control(first.Value.Cast)
	pause := func(key string) (MutationResult[CastResult], error) {
		return f.service.Pause(ctx, f.user, id, key, before)
	}
	paused, err := pause(testKey(271))
	if err != nil {
		t.Fatal(err)
	}
	after := control(paused.Value.Cast)
	resume := func(key string) (MutationResult[CastResult], error) {
		return f.service.Resume(ctx, f.user, id, key, after)
	}
	resumed, err := resume(testKey(272))
	if err != nil {
		t.Fatal(err)
	}
	controllers := []struct {
		path  string
		input any
		fresh MutationResult[CastResult]
		want  string
		run   func(string) (MutationResult[CastResult], error)
	}{
		{"", begin, first, `{"cast":{"id":"` + id + `"}}`, start},
		{"/" + id + "/pause", before, paused, "{}", pause},
		{"/" + id + "/resume", after, resumed, "{}", resume},
	}
	for i, op := range controllers {
		body, err := json.Marshal(op.fresh.Value)
		if err != nil || op.fresh.Replayed || !bytes.Equal(op.fresh.freshJSON, body) || op.fresh.Value.Profile.Cast == nil {
			t.Fatalf("incomplete fresh response for %q: %v", op.path, err)
		}
		f.tx(t, func(tx *sql.Tx) {
			prepare := func(key string) idempotency.Decision {
				input, _, err := f.service.prepare(f.user, false, key, "POST", baseRoute+"/casts"+op.path, op.input, testNow)
				if err != nil {
					t.Fatal(err)
				}
				d, err := idempotency.Begin(ctx, tx, input)
				if err != nil {
					t.Fatal(err)
				}
				return d
			}
			stored := prepare(testKey(270 + i))
			if stored.Kind != idempotency.Replay || string(stored.ResponseBody) != op.want {
				t.Fatalf("unexpected stored receipt for %q (%d bytes)", op.path, len(stored.ResponseBody))
			}
			// A second key models the full JSON issued by the previous server.
			legacy := prepare(testKey(280 + i))
			if err := idempotency.Complete(ctx, tx, legacy, 200, body); err != nil {
				t.Fatal(err)
			}
		})
	}
	// An earlier controller may be retrying a lost reply after a takeover.
	// Reading its receipt must never grant it control of today's live cast.
	if resumed.Value.Cast.Readonly {
		t.Fatal("the fresh resume did not get control")
	}
	for i, op := range controllers {
		for _, key := range []string{testKey(270 + i), testKey(280 + i)} {
			got, err := op.run(key)
			if err != nil || !got.Replayed || !got.Value.Cast.Readonly || got.Value.Cast.Paused ||
				got.Value.Cast.Generation != resumed.Value.Cast.Generation {
				t.Fatalf("replayed %q may not resume a live cast: %v", op.path, err)
			}
		}
	}
	// Both shapes must read the latest controller, including a lease that
	// expires before replay. Neither may re-roll, resume or advance the cast.
	draws := f.random.draws.Load()
	f.now.Add(int64(LeaseDuration))
	for i, op := range controllers {
		for _, key := range []string{testKey(270 + i), testKey(280 + i)} {
			got, err := op.run(key)
			if err != nil || !got.Replayed || got.freshJSON != nil || !got.Value.Cast.Paused || got.Value.Cast.Generation != resumed.Value.Cast.Generation {
				t.Fatalf("stale controller replay for %q: %v", op.path, err)
			}
			current, err := f.service.Cast(ctx, f.user, id)
			if err != nil || !reflect.DeepEqual(got.Value, current) || f.random.draws.Load() != draws {
				t.Fatalf("replay differs from fresh read for %q: %v", op.path, err)
			}
		}
	}
	if _, err := f.database.Exec("DELETE FROM sessions WHERE user_id=?", f.user); err != nil {
		t.Fatal(err)
	}
	for i, op := range controllers {
		if _, err := op.run(testKey(270 + i)); !errors.Is(err, authz.ErrUnauthorized) {
			t.Fatalf("revoked session replayed %q: %v", op.path, err)
		}
	}
}

func TestLeasePauseRestartAndClosingTime(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	v := f.profile(t)
	start, e := f.service.Start(f.ctx(f.user), f.user, testKey(100), StartInput{v.Revision})
	if e != nil {
		t.Fatal(e)
	}
	c := start.Value.Cast
	f.now.Add(30 * int64(time.Second))
	current, e := f.service.Cast(f.ctx(f.user), f.user, c.ID)
	if e != nil || !current.Cast.Paused || current.Cast.AckTick != 0 {
		t.Fatal(current, e)
	}
	var elapsed int64
	if e = f.database.QueryRow("SELECT active_elapsed_ns FROM lake_notes_casts WHERE id=?", c.ID).Scan(&elapsed); e != nil || elapsed != 6*int64(time.Second) {
		t.Fatal(elapsed, e)
	}
	resumed, e := f.service.Resume(f.ctx(f.user), f.user, c.ID, testKey(101), control(current.Cast))
	if e != nil {
		t.Fatal(e)
	}
	f.now.Add(3600 * int64(time.Second))
	work, e := f.service.RecoverBeforeListener(f.ctx(f.user), f.now.Load()/int64(time.Second), 100, time.Second)
	if e != nil || work.Processed != 1 {
		t.Fatal(work, e)
	}
	if e = f.database.QueryRow("SELECT active_elapsed_ns FROM lake_notes_casts WHERE id=?", c.ID).Scan(&elapsed); e != nil || elapsed != 6*int64(time.Second) {
		t.Fatal("offline time credited", elapsed, e)
	}
	recovered, e := f.service.Cast(f.ctx(f.user), f.user, c.ID)
	if e != nil || !recovered.Cast.Paused || recovered.Cast.State.Plan != resumed.Value.Cast.State.Plan {
		t.Fatal(recovered, e)
	}
}
func TestTerminalExactlyOnceAndExportDeletion(t *testing.T) {
	f := newFixture(t)
	f.random.value = 0.0
	f.enable(t)
	v := f.profile(t)
	start, e := f.service.Start(f.ctx(f.user), f.user, testKey(120), StartInput{v.Revision})
	if e != nil {
		t.Fatal(e)
	}
	// Track the fish with the same confirmed rule state used by the server.
	c := start.Value.Cast
	profile := start.Value.Profile.Profile
	var terminalInput CheckpointInput
	var terminalKey string
	var terminal CastResult
	for batch := 0; batch < 100 && !c.State.Terminal(); batch++ {
		in := checkpoint(c, 120)
		next := c.State
		pp := profile
		held := c.State.Held
		for tick := in.FromTick; tick <= in.ToTick; tick++ {
			target := false
			if next.Fish != nil {
				target = next.Fish.Y < next.BarY
			}
			if target != held {
				in.Edges = append(in.Edges, Edge{tick, target})
				held = target
			}
			pp, next, e = rules.Advance(pp, next, []bool{held})
			if e != nil {
				t.Fatal(e)
			}
			if next.Terminal() {
				break
			}
		}
		f.now.Add(2 * int64(time.Second))
		k := testKey(130 + batch)
		out, e := f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, k, in)
		if e != nil {
			t.Fatal(e)
		}
		stored, e := f.service.Cast(f.ctx(f.user), f.user, c.ID)
		if e != nil || !reflect.DeepEqual(out.Value, stored) {
			t.Fatalf("checkpoint projection differs from committed snapshot: %v", e)
		}
		c, profile = out.Value.Cast, out.Value.Profile.Profile
		terminalInput, terminalKey, terminal = in, k, out.Value
	}
	if !c.State.Terminal() || c.Phase != "success" || len(profile.Basket) != 1 {
		t.Fatal(c, profile)
	}
	replay, e := f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, terminalKey, terminalInput)
	if e != nil || !replay.Replayed || replay.Value.Profile.Revision != terminal.Profile.Revision {
		t.Fatal(replay, e)
	}
	f.tx(t, func(tx *sql.Tx) {
		export, e := f.service.ExportUserTx(f.ctx(f.user), tx, f.user, f.now.Load()/int64(time.Second), 100)
		if e != nil || len(export.Casts) != 1 || len(export.Entries) != 0 {
			t.Fatal(export, e)
		}
		raw, _ := json.Marshal(export)
		for _, bad := range []string{"input_digest", "operation_key_hash", "active_elapsed_ns", "reward_plan"} {
			if strings.Contains(string(raw), bad) {
				t.Fatal("private field exported", bad)
			}
		}
	})
	f.tx(t, func(tx *sql.Tx) {
		if _, e := f.service.PrepareDeleteTx(f.ctx(f.admin), tx, f.user, f.now.Load()/int64(time.Second)); e != nil {
			t.Fatal(e)
		}
		if _, e := tx.Exec("DELETE FROM users WHERE id=?", f.user); e != nil {
			t.Fatal(e)
		}
	})
	if _, e = f.service.Checkpoint(f.ctx(f.user), f.user, c.ID, testKey(240), terminalInput); e == nil {
		t.Fatal("deleted user mutated")
	}
	var profiles int
	if e = f.database.QueryRow("SELECT count(*) FROM lake_notes_profiles WHERE user_id=?", f.user).Scan(&profiles); e != nil || profiles != 0 {
		t.Fatal(profiles, e)
	}
	if _, e = f.service.Retain(f.ctx(f.admin), f.now.Load()/int64(time.Second)+31*86400, lifecycle.WorkerBatchLimit, time.Second); e != nil {
		t.Fatal(e)
	}
}

func TestParticipationIgnoresAutomaticSavesAndRestoredCasts(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	ctx := f.ctx(f.user)
	var events []bool
	f.service.activity = func(_ context.Context, _ *sql.Tx, user, _ int64, played bool) error {
		if user != f.user {
			t.Fatal("wrong player")
		}
		events = append(events, played)
		return nil
	}
	input := StartInput{f.profile(t).Revision}
	started, err := f.service.Start(ctx, f.user, testKey(60), input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Start(ctx, f.user, testKey(61), input); err != nil {
		t.Fatal(err)
	}
	c := started.Value.Cast
	auto := checkpoint(c, 1)
	ack, err := f.service.Checkpoint(ctx, f.user, c.ID, testKey(62), auto)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Checkpoint(ctx, f.user, c.ID, testKey(62), auto); err != nil {
		t.Fatal(err)
	}
	pressed := checkpoint(ack.Value.Cast, 1)
	pressed.Edges = []Edge{{Tick: pressed.FromTick, Held: true}}
	ack, err = f.service.Checkpoint(ctx, f.user, c.ID, testKey(63), pressed)
	if err != nil {
		t.Fatal(err)
	}
	ack, err = f.service.Checkpoint(ctx, f.user, c.ID, testKey(64), checkpoint(ack.Value.Cast, 1))
	if err != nil {
		t.Fatal(err)
	}
	paused, err := f.service.Pause(ctx, f.user, c.ID, testKey(65), control(ack.Value.Cast))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Resume(ctx, f.user, c.ID, testKey(66), control(paused.Value.Cast)); err != nil {
		t.Fatal(err)
	}
	// A replay triggers neither path. Fresh passive operations still reach the policy hook.
	if !slices.Equal(events, []bool{true, false, false, true, true, false, true}) {
		t.Fatalf("participation per fresh mutation: %v", events)
	}
}
