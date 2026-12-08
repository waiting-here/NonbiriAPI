package bluewhale

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
)

func TestOldPaidRunFinishesAfterUpgradeWithoutNewRank(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	f.s.seed = func() (uint32, error) { return 42, nil }
	v, err := f.s.Start(f.ctx, f.user, "express", "old-express-recording-42")
	if err != nil {
		t.Fatal(err)
	}
	f.exec(`UPDATE game_bluewhale_sessions SET legacy=1 WHERE id=?`, v.ID)
	f.now.Add(200000)
	if _, err = f.s.Module().RecoverBeforeListen(f.ctx, 300, 10, time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("replay/testdata/express-42.json")
	if err != nil {
		t.Fatal(err)
	}
	var recording struct{ Body json.RawMessage }
	if err = json.Unmarshal(data, &recording); err != nil {
		t.Fatal(err)
	}
	v, err = f.s.Finish(f.ctx, who, v.ID, recording.Body)
	if err != nil || !v.Legacy || !v.FirstClear || v.Reward != "1" || v.Score != 41909 || v.Mark != nil {
		t.Fatal(v, err)
	}
	board, err := f.s.Leaderboard(f.ctx, f.user, "express", "", "all")
	if err != nil || len(board.Rows) > 0 {
		t.Fatal(board, err)
	}
	if _, err = f.s.StartChallenge(f.ctx, f.user, "express", 1, "next-challenge-after-upgrade"); err != nil {
		t.Fatal(err)
	}
}

func TestAllIndependentAwardsBadgesAndChangedAmount(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_price_milli'`)
	f.exec(`UPDATE site_config SET value='1000000' WHERE key='game_bluewhale_express_first_reward_milli'`)
	f.exec(`UPDATE site_config SET value='5000000' WHERE key='game_bluewhale_voyage_first_reward_milli'`)
	for _, mode := range []string{"express", "voyage", "bossrush", "escort"} {
		last := 10
		if mode == "bossrush" || mode == "escort" {
			last = 0
		}
		for i := 0; i <= last; i++ {
			f.now.Add(121000)
			v, e := f.s.StartChallenge(f.ctx, f.user, mode, i, fmt.Sprintf("awards-verified-%s-%d", mode, i))
			if e != nil {
				t.Fatal(mode, i, e)
			}
			res := replay.Result{Won: true, Score: 500, Ticks: 600, Rescued: 3, Overloads: 1, HullLoss: 63, Build: "salvo", Progress: &replay.Milestone{Progress: 10, Score: 500, Ticks: 600}}
			if mode == "voyage" {
				res.Snapshot = []byte(`{"phase":"won"}`)
				f.result(res)
				c, e := f.s.Checkpoint(f.ctx, who, v.ID, pickBody)
				if e != nil || c.Standard == nil || !c.Standard.FirstClear {
					t.Fatal(i, c, e)
				}
				res.Won = false
			}
			f.result(res)
			c, e := f.s.Finish(f.ctx, who, v.ID, returnBody)
			if e != nil || !c.FirstClear || c.Mark == nil || c.Mark.Challenge != i {
				t.Fatal(mode, i, c, e)
			}
		}
	}
	state, e := f.s.State(f.ctx, who)
	if e != nil || !reflect.DeepEqual(state.Progress.Badges, []string{"express_a10", "voyage_a10", "bossrush_10", "escort_3"}) {
		t.Fatal(state, e)
	}
	if general, game := f.balances(); general != 51100000 || game != 3000 {
		t.Fatal(general, game)
	}
	f.checkRows(0)
	f.exec(`UPDATE site_config SET value='1234' WHERE key='game_bluewhale_escort_first_reward_milli'`)
	v, e := f.s.Start(f.ctx, f.user, "escort", "repeat-escort-after-change")
	if e != nil {
		t.Fatal(e)
	}
	f.result(replay.Result{Won: true, Rescued: 1})
	v, e = f.s.Finish(f.ctx, who, v.ID, returnBody)
	if e != nil || v.FirstClear || v.Reward != "0" {
		t.Fatal(v, e)
	}
}

func TestFourSaveSlotsExpiryAndDeletion(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	var bossID string
	for _, mode := range []string{"express", "voyage", "escort", "bossrush"} {
		f.now.Add(121000)
		v, e := f.s.Start(f.ctx, f.user, mode, "sealed-while-other-slots-"+mode)
		if e != nil {
			t.Fatal(e)
		}
		r := replay.Result{Score: 500, Ticks: 981, Snapshot: []byte(`{"phase":"pick"}`)}
		if mode == "bossrush" {
			r.Build = "wake"
			r.Progress = &replay.Milestone{Progress: 1, Score: 240, Ticks: 540}
			bossID = v.ID
		}
		f.result(r)
		v, e = f.s.Seal(f.ctx, who, v.ID, pickBody)
		if e != nil || v.FirstClear != (mode == "bossrush") || v.Status != "sealed" {
			t.Fatal(mode, v, e)
		}
		if _, e = f.s.Start(f.ctx, f.user, mode, "blocked-start-save-slot-"+mode); !errors.Is(e, ErrConflict) {
			t.Fatal(mode, e)
		}
	}
	state, e := f.s.State(f.ctx, who)
	if e != nil || len(state.Sealed) != 4 || state.Current != nil {
		t.Fatal(state, e)
	}
	if _, e = f.s.Resume(f.ctx, who, bossID, "active-expired-bossrush"); e != nil {
		t.Fatal(e)
	}
	f.now.Add(86401 * 1000)
	state, e = f.s.State(f.ctx, who)
	if e != nil || len(state.Sealed) != 3 || state.Current == nil || state.Current.Status != "abandoned" || state.Current.Mark.Live || state.Current.Reward != "500" {
		t.Fatal(state, e)
	}
	tx, e := f.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	if e = f.s.deleteUser(f.ctx, tx, f.user, f.now.Load()/1000); e != nil {
		t.Fatal(e)
	}
	if e = tx.Commit(); e != nil {
		t.Fatal(e)
	}
	f.checkRows(0)
	state, e = f.s.State(f.ctx, who)
	if e != nil || state.Current != nil || len(state.Sealed) != 0 || len(state.Progress.Clears["bossrush"]) != 1 {
		t.Fatal(state, e)
	}

	if _, e = f.s.Finish(f.ctx, who, bossID, returnBody); !errors.Is(e, ErrNotFound) {
		t.Fatal("late result after deletion", e)
	}
	// A new account for the same provider identity keeps eligibility, never the old sessions.
	f.exec(`UPDATE users SET discord_id='retired-test-player' WHERE id=?`, f.user)
	next := addTestPlayer(t, f, "catch-test", "returning")
	state, e = f.s.State(f.ctx, Identity{UserID: next})
	if e != nil || state.Current != nil || len(state.Progress.Clears["bossrush"]) != 1 {
		t.Fatal(state, e)
	}
	v, e := f.s.Start(f.ctx, next, "bossrush", "first-boss-after-new-account")
	if e != nil {
		t.Fatal(e)
	}
	c, e := f.s.Seal(f.ctx, Identity{UserID: next}, v.ID, pickBody)
	if e != nil || c.FirstClear || c.Reward != "0" {
		t.Fatal(c, e)
	}
	f.checkRows(1)
}
