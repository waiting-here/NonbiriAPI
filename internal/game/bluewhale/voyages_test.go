package bluewhale

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
)

func TestAllIndependentAwardsBadgesAndChangedAmount(t *testing.T) {
	f := newFixture(t)
	f.s.seed = func() (uint32, error) { return 283, nil }
	who := Identity{UserID: f.user}
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_price_milli'`)
	f.exec(`UPDATE site_config SET value='1000000' WHERE key='game_bluewhale_express_first_reward_milli'`)
	f.exec(`UPDATE site_config SET value='5000000' WHERE key='game_bluewhale_voyage_first_reward_milli'`)
	for _, mode := range []string{"express", "voyage", "bossrush", "escort"} {
		last := 20
		if mode == "bossrush" || mode == "escort" {
			last = 0
		}
		for i := 0; i <= last; i++ {
			if i == 9 || i == 10 || i == 19 {
				if _, e := f.startChallenge(mode, i+1, fmt.Sprintf("cannot-skip-%s-%d", mode, i)); !errors.Is(e, ErrInvalid) {
					t.Fatal("skipped uncleared difficulty", mode, i, e)
				}
			}
			f.now.Add(121000)
			v, e := f.startChallenge(mode, i, fmt.Sprintf("awards-verified-%s-%d", mode, i))
			if e != nil {
				t.Fatal(mode, i, e)
			}
			if mode == "express" && i == 20 {
				finishExpressA20(t, f, who, v.ID)
				continue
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
			if i == 10 && (c.Progress == nil || !slices.Contains(c.Progress.Badges, mode+"_a10") || slices.Contains(c.Progress.Badges, mode+"_a20")) {
				t.Fatal("A10 and A20 honors must be separate", mode, c.Progress)
			}
		}
	}
	for mode, challenge := range map[string]int{"express": 21, "voyage": 21, "endless": 20, "bossrush": 1, "escort": 1} {
		if _, e := f.startChallenge(mode, challenge, "invalid-challenge-"+mode); !errors.Is(e, ErrInvalid) {
			t.Fatal(mode, challenge, e)
		}
	}
	state, e := f.s.State(f.ctx, who)
	if e != nil || !reflect.DeepEqual(state.Progress.Badges, []string{"express_a10", "voyage_a10", "bossrush_10", "escort_3", "express_a20", "voyage_a20"}) {
		t.Fatal(state, e)
	}
	for _, mode := range []string{"express", "voyage", "endless"} {
		clears := state.Progress.Clears[mode]
		if len(clears) != 21 || clears[10] != 10 || clears[20] != 20 {
			t.Fatal(mode, clears)
		}
		for lane, want := range map[string]int{"": 20, "10": 10, "11": 11, "20": 20} {
			board := boardFor(t, f, mode, lane, "all")
			if len(board.Rows) != 1 || !board.Rows[0].IsMe || board.Rows[0].Challenge != want {
				t.Fatal(mode, lane, board)
			}
		}
	}
	tx, e := f.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	exported, e := f.s.export(f.ctx, tx, f.user, f.now.Load()/1000, 200)
	if e != nil || !reflect.DeepEqual(exported.Progress, state.Progress) || len(exported.Sessions) != 44 {
		t.Fatal("exported sessions or unlocks", len(exported.Sessions), exported.Progress, e)
	}
	var advanced int
	for _, mark := range exported.Bests {
		if mark.Lane == 20 && mark.Challenge == 20 {
			advanced++
		}
	}
	if advanced != 3 {
		t.Fatal("exported A20 ranks", advanced)
	}
	if e = tx.Rollback(); e != nil {
		t.Fatal(e)
	}
	if general, game := f.balances(); general != 121_100_000 || game != 3000 {
		t.Fatal(general, game)
	}
	f.redeemHonors(state.Progress.Badges, state.Progress.ClaimedBadges)
	f.checkRows(0)
	f.exec(`UPDATE site_config SET value='1234' WHERE key='game_bluewhale_escort_first_reward_milli'`)
	v, e := f.start("escort", "repeat-escort-after-change")
	if e != nil {
		t.Fatal(e)
	}
	f.result(replay.Result{Won: true, Rescued: 1})
	v, e = f.s.Finish(f.ctx, who, v.ID, returnBody)
	if e != nil || v.FirstClear || v.Reward != "0" {
		t.Fatal(v, e)
	}
}

// Exercise the final unlock with an actual command stream. A mid-voyage
// edit and a repeated request must neither change nor duplicate its award.
func finishExpressA20(t *testing.T, f *fixture, who Identity, id string) {
	t.Helper()
	raw, err := os.ReadFile("replay/testdata/express-a20-283.json")
	if err != nil {
		t.Fatal(err)
	}
	var run struct {
		Body        json.RawMessage
		ResultScore int
	}
	if err = json.Unmarshal(raw, &run); err != nil {
		t.Fatal(err)
	}
	f.s.verifyRun = replay.VerifyRun
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_express_first_reward_a17_milli'`)
	f.now.Add(285000)
	for range 2 {
		v, err := f.s.Finish(f.ctx, who, id, run.Body)
		if err != nil || !v.FirstClear || v.Reward != "1000" || v.Mark == nil || v.Mark.Challenge != 20 || v.Mark.Centis != 28487 || v.Mark.Score != run.ResultScore {
			t.Fatal("verified express A20", v, err)
		}
	}
}

func TestFourSaveSlotsExpiryAndDeletion(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	var bossID string
	for _, mode := range []string{"express", "voyage", "escort", "bossrush"} {
		f.now.Add(121000)
		v, e := f.start(mode, "sealed-while-other-slots-"+mode)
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
		if _, e = f.start(mode, "blocked-start-save-slot-"+mode); !errors.Is(e, ErrConflict) {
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
	price := "5"
	v, e := f.s.Start(f.ctx, next, StartRequest{Mode: "bossrush", ExpectedPrice: &price}, "first-boss-after-new-account")
	if e != nil {
		t.Fatal(e)
	}
	c, e := f.s.Seal(f.ctx, Identity{UserID: next}, v.ID, pickBody)
	if e != nil || c.FirstClear || c.Reward != "0" {
		t.Fatal(c, e)
	}
	f.checkRows(1)
}
