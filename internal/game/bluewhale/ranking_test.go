package bluewhale

import (
	"database/sql"
	"fmt"
	"testing"
)

func postMark(t *testing.T, f *fixture, user int64, session int, mark RankMark, at int64) bool {
	t.Helper()
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	best, err := publishRank(f.ctx, tx, user, fmt.Sprintf("bw_%022d", session), mark, at)
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return best
}

func boardFor(t *testing.T, f *fixture, mode, lane, window string) Board {
	t.Helper()
	b, err := f.s.Leaderboard(f.ctx, f.user, mode, lane, window)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestRankingRollingPerChallengeAndRetention(t *testing.T) {
	f := newFixture(t)
	const day = int64(86400)
	const now = int64(200 * day)
	f.now.Store(now * 1000)
	m := RankMark{Mode: "endless", Challenge: 9, Progress: 9, Centis: 10110, Score: 55555}
	postMark(t, f, f.user, 1, m, now-30*day)
	m.Challenge, m.Progress, m.Centis, m.Score = 6, 18, 34345, 5007
	postMark(t, f, f.user, 2, m, now-7*day)
	m.Progress, m.Score, m.Live = 17, 9200, true
	if postMark(t, f, f.user, 3, m, now-2*day) {
		t.Fatal("lower progress replaced personal record")
	}
	assert := func(lane, window string, challenge, progress int, live bool) {
		t.Helper()
		b := boardFor(t, f, "endless", lane, window)
		if len(b.Rows) != 1 || !b.Rows[0].IsMe || b.Me != nil || b.Rows[0].Challenge != challenge || b.Rows[0].Progress != progress || b.Rows[0].Live != live {
			t.Fatalf("lane %s window %s: %+v", lane, window, b)
		}
	}
	assert("", "all", 9, 9, false)
	assert("", "30d", 6, 18, false)
	assert("", "", 6, 17, true)
	assert("6", "all", 6, 18, false)
	if b := boardFor(t, f, "endless", "9", "30d"); len(b.Rows) != 0 {
		t.Fatal(b)
	}
	// A later, faster mark changes the tier but leaves the A9 lifetime winner intact.
	m.Centis, m.Progress, m.Score = 34344, 18, 1
	if !postMark(t, f, f.user, 3, m, now-1) {
		t.Fatal("ignored time before score")
	}
	assert("", "7d", 6, 18, true)
	assert("6", "all", 6, 18, true)
	assert("", "all", 9, 9, false)
	if err := func() error {
		tx, err := f.db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		if err = closeRanks(f.ctx, tx, f.user, fmt.Sprintf("bw_%022d", 3)); err != nil {
			return err
		}
		return tx.Commit()
	}(); err != nil {
		t.Fatal(err)
	}
	assert("", "7d", 6, 18, false)
	f.now.Store((now + 31*day) * 1000)
	for i := 0; ; i++ {
		pending, err := f.s.pruneRanks(f.ctx, now+31*day, 1)
		if err != nil || i > 10 {
			t.Fatal(err, i)
		}
		if !pending {
			break
		}
	}
	if len(boardFor(t, f, "endless", "", "30d").Rows) > 0 {
		t.Fatal("expired record")
	}
	assert("6", "all", 6, 18, false)
	assert("", "all", 9, 9, false)
	m.Challenge, m.Progress, m.Live = 1, 9, true
	postMark(t, f, f.user, 4, m, now+31*day)
	assert("", "7d", 1, 9, true)
	assert("", "all", 9, 9, false)
}
func TestRankingTiesAndPublicIdentities(t *testing.T) {
	f := newFixture(t)
	f.now.Store(10_000_000)
	m := RankMark{Mode: "escort", Progress: 3, Centis: 13097, LossTenths: 99, Score: 666}
	for i := 0; i < 20; i++ {
		username := fmt.Sprintf("pilot-%02d", i)
		user := addTestPlayer(t, f, username, username)
		if i > 1 {
			m.LossTenths++
		}
		postMark(t, f, user, i+1, m, 9000+int64(i))
	}
	postMark(t, f, f.user, 21, m, 9200)
	b := boardFor(t, f, "escort", "", "7d")
	if len(b.Rows) != 20 || b.Rows[0].Rank != "1" || b.Rows[1].Rank != "1" || b.Rows[2].Rank != "3" || b.Rows[0].Identity.DisplayName != "pilot-00" || b.Me == nil || b.Me.Rank != "20" || !b.Me.IsMe {
		t.Fatal(b)
	}
	admin, err := f.db.Exec(`INSERT INTO users(username,is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) SELECT 'operator',1,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at FROM users WHERE id=?`, f.user)
	if err != nil {
		t.Fatal(err)
	}
	id, err := admin.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	postMark(t, f, id, 24, RankMark{Mode: "escort", Progress: 3, Centis: 10}, 9580)
	if _, err := f.db.Exec("UPDATE users SET game_profile_public=0 WHERE username='pilot-00'"); err != nil {
		t.Fatal(err)
	}
	b = boardFor(t, f, "escort", "", "all")
	if len(b.Rows) != 20 || b.Me == nil || b.Rows[0].Identity.Kind != "anonymous" || b.Rows[0].Identity.DisplayName != "" || b.Me.Rank != "20" {
		t.Fatal(b)
	}
	m.Overloads, m.LossTenths, m.Centis = 1, 0, 10
	if postMark(t, f, f.user, 22, m, 9300) {
		t.Fatal("overload was ignored")
	}
	m.Overloads, m.LossTenths, m.Centis, m.Score = 0, 117, 13097, 667
	if !postMark(t, f, f.user, 23, m, 9400) {
		t.Fatal("final score tiebreaker ignored")
	}
}
func TestRankingSingleMilestoneDoesNotLeakAcrossModes(t *testing.T) {
	f := newFixture(t)
	f.now.Store(10_000_000)
	for i, mode := range []string{"voyage", "express", "bossrush"} {
		m := RankMark{Mode: mode, Progress: 1, Score: 1234, Centis: 9876, Build: "wake", Live: mode == "bossrush"}
		postMark(t, f, f.user, i+1, m, 9550)
		postMark(t, f, f.user, i+2, m, 9550)
		if rows := boardFor(t, f, mode, "", "all").Rows; len(rows) != 1 || rows[0].Mode != mode || rows[0].Live != m.Live || (mode == "bossrush") != (rows[0].Build == "wake") {
			t.Fatal(rows)
		}
	}
	for _, entry := range [][3]string{{"bossrush", "0", "all"}, {"express", "11", "7d"}, {"voyage", "0", "week"}, {"speedrun", "", ""}} {
		if _, err := f.s.Leaderboard(f.ctx, f.user, entry[0], entry[1], entry[2]); err == nil {
			t.Fatal(entry)
		}
	}
	tx, err := f.db.BeginTx(f.ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	rows, err := exportRanks(f.ctx, tx, f.user, 5)
	if err != nil || len(rows) != 5 {
		t.Fatalf("got %d ranks, %v", len(rows), err)
	}
}
