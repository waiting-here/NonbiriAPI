package blackjack_test

import (
	"errors"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game/blackjack"
)

func (f *fixture) workerTick() error {
	f.t.Helper()
	result, err := f.s.RecoverBeforeListen(f.ctx, f.clock.Load(), 128, time.Now().Add(time.Second))
	if err == nil && (result.Processed != 1 || result.More) {
		f.t.Fatalf("unexpected active tick: %+v", result)
	}
	return err
}

func TestIdleDecisionReusesOnlyTheCurrentObservedSecond(t *testing.T) {
	f := newFixture(t, 2)
	f.db.SetMaxOpenConns(1)
	f.join(0)
	f.join(1)
	id := f.installPairTable()
	tick := func() {
		t.Helper()
		if err := f.workerTick(); err != nil {
			t.Fatal(err)
		}
	}
	f.exec("PRAGMA query_only=ON")
	tick()
	f.exec("PRAGMA query_only=OFF")
	f.clock.Store(144)
	tick()
	var observed int64
	if err := f.db.QueryRow("SELECT observed_at FROM game_blackjack_clock WHERE id=1").Scan(&observed); err != nil || observed != 144 {
		t.Fatalf("missing clock advance %d: %v", observed, err)
	}
	f.exec("PRAGMA query_only=ON")
	for range 3 {
		tick()
	}
	f.exec("PRAGMA query_only=OFF")
	// A recorded deadline alone doesn't prove the table has been settled.
	f.clock.Store(145)
	f.exec("UPDATE game_blackjack_clock SET observed_at=145 WHERE id=1")
	tick()
	var phase string
	if err := f.db.QueryRow("SELECT phase FROM game_blackjack_sessions WHERE id=?", id).Scan(&phase); err != nil || phase != "result" {
		t.Fatalf("deadline: %s %v", phase, err)
	}
	f.recovery()
}

func TestIdleDecisionRequiresNoWorkInTheCurrentSnapshot(t *testing.T) {
	for _, scenario := range []string{"action", "stop", "waiting", "state", "rules"} {
		t.Run(scenario, func(t *testing.T) {
			f := newFixture(t, 3)
			f.join(0)
			f.join(1)
			id := f.installPairTable()
			switch scenario {
			case "action":
				if _, err := f.s.Act(f.ctx, f.intent(0, 0, "hit")); err != nil {
					t.Fatal(err)
				}
			case "stop":
				f.exec("UPDATE game_blackjack_entries SET stopped=1 WHERE session_id=? AND seat_no=1", id)
			case "waiting":
				f.join(2)
				f.exec("UPDATE maintenance_state SET enabled=1 WHERE id=1")
			case "state":
				f.exec("UPDATE game_blackjack_sessions SET state_json='{}',revision=revision+1 WHERE id=?", id)
			case "rules":
				f.exec("DELETE FROM site_config WHERE key='game_blackjack_enabled'")
			}
			f.clock.Store(126)
			f.exec("UPDATE game_blackjack_clock SET observed_at=126 WHERE id=1")
			err := f.workerTick()
			if scenario == "state" || scenario == "rules" {
				if !errors.Is(err, blackjack.ErrInvariant) {
					t.Fatalf("invalid table ignored: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if scenario == "waiting" {
				var state string
				if err := f.db.QueryRow("SELECT state FROM game_blackjack_entries WHERE user_id=?", f.users[2].UserID).Scan(&state); err != nil || state != "released" {
					t.Fatalf("waiting during maintenance: %q %v", state, err)
				}
			} else {
				var batch int
				if err := f.db.QueryRow("SELECT last_batch FROM game_blackjack_sessions WHERE id=?", id).Scan(&batch); err != nil || batch != 126 {
					t.Fatalf("action batch: %d %v", batch, err)
				}
			}
			f.recovery()
		})
	}
}

func TestIdleWorkerDoesNotWriteAndResumesForNewQueue(t *testing.T) {
	f := newFixture(t, 1)
	f.db.SetMaxOpenConns(1)
	f.exec(`PRAGMA query_only=ON`)
	for range 3 {
		f.clock.Add(1)
		result, err := f.s.RecoverBeforeListen(f.ctx, f.clock.Load(), 128, time.Now().Add(time.Second))
		if err != nil || result.Processed != 0 {
			t.Fatalf("idle tick wrote database: %+v %v", result, err)
		}
	}
	f.exec(`PRAGMA query_only=OFF`)
	f.clock.Store(131)
	f.join(0)
	f.clock.Store(150)
	result, err := f.s.RecoverBeforeListen(f.ctx, 150, 128, time.Now().Add(time.Second))
	if err != nil || result.Processed == 0 {
		t.Fatalf("new queue did not resume: %+v %v", result, err)
	}
	var seated int
	if err := f.db.QueryRow(`SELECT COUNT(*) FROM game_blackjack_entries WHERE state='seated'`).Scan(&seated); err != nil || seated != 1 {
		t.Fatalf("new table not seated: %d %v", seated, err)
	}
}
