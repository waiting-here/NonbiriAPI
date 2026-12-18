package companion

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game/host"
)

func TestHistoryCountAndSharedByteQuota(t *testing.T) {
	s := fixture(t)
	ctx := t.Context()
	db := s.shared.Database
	m := createGame(t, s, 1, "bidding", "official", token(20))
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	// Small synthetic bodies exercise the production indexes and counting limits without allocating a 128 MiB fixture.
	_, err = tx.Exec("ALTER TABLE companion_matches DROP COLUMN record_bytes")
	if err != nil {
		t.Fatal(err)
	}
	_, err = tx.Exec("ALTER TABLE companion_matches ADD COLUMN record_bytes INTEGER NOT NULL DEFAULT 1")
	if err != nil {
		t.Fatal(err)
	}
	_, err = tx.Exec("DELETE FROM companion_matches WHERE id=?", m.ID)
	if err != nil {
		t.Fatal(err)
	}
	st, err := tx.Prepare(`INSERT INTO companion_matches(id,user_id,game,mode,program,program_id,version,difficulty,official,seat,rules_hash,memory,contribute,start_key,start_hash,created_at,ended_at,status,ai_state,position,record,record_bytes)
 VALUES(?,?,'bidding','standard','official',0,1,1,1,0,?,'none',1,?,'h',?,?,'completed','idle','{}','{}',?)`)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	for i := range 1110 {
		id := strconv.Itoa(i)
		owner := int64(2)
		if i < 105 {
			owner = 1
		}
		if _, err = st.Exec(id, owner, m.Record.Initial.Rules, id, now-2000, now-1200+int64(i), 1); err != nil {
			t.Fatal(err)
		}
	}
	st.Close()
	if _, err = tx.Exec("INSERT INTO companion_preferences VALUES(1,'bidding','shared',1)"); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	capture := func() (match, map[string]source) {
		m := createGame(t, s, 1, "bidding", "official", token(20))
		src, err := s.historySources(ctx, &m)
		if err != nil {
			t.Fatal(err)
		}
		return m, src
	}
	m, src := capture()
	if src["personal"].Count != 100 || src["global"].Count != 1000 {
		t.Fatal(src)
	}
	var n int
	if err = db.QueryRow("SELECT COUNT(*) FROM companion_history_snapshot WHERE match_id=?", m.ID).Scan(&n); err != nil || n != 1100 {
		t.Fatal(n, err)
	}
	if _, err = db.Exec("DELETE FROM companion_matches WHERE id=?", m.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("UPDATE companion_matches SET record_bytes=?", historyBudget/100); err != nil {
		t.Fatal(err)
	}
	_, src = capture()
	if src["personal"].Count != 100 || src["global"].Count != 0 || src["global"].Skipped != 1000 {
		t.Fatal(src)
	}
}

type retainedPrograms struct{ testPrograms }

func (retainedPrograms) Retain(context.Context, string, int64, int) (int, error) { return 0, nil }

func TestRetentionYieldsBetweenCompanionPages(t *testing.T) {
	s := fixture(t)
	s.programs = retainedPrograms{}
	db := s.shared.Database
	const now = 1800000000
	if _, err := db.Exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<18)
 INSERT INTO companion_matches(id,user_id,game,mode,program,program_id,version,difficulty,official,seat,rules_hash,memory,contribute,start_key,start_hash,created_at,ended_at,status,ai_state,position,record)
 SELECT CAST(n AS TEXT),1,'gwent','standard','official',0,1,1,1,0,'test','none',1,CAST(n AS TEXT),'h',100,
 CASE WHEN n=18 THEN 0 WHEN n=17 THEN ?+1 ELSE ? END,
 CASE WHEN n=18 THEN 'active' ELSE 'completed' END,'idle','{}','{}' FROM seq`, now-retention, now-retention); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO companion_history_snapshot VALUES('18','1',1,1,0,2),('18','17',2,1,0,2)"); err != nil {
		t.Fatal(err)
	}
	baseCalls := 0
	module := s.Attach("gwent", &host.Module{Retain: func(context.Context, int64, int, time.Time) (host.WorkResult, error) {
		baseCalls++
		return host.WorkResult{}, nil
	}})
	for _, want := range []int{8, 8, 0} {
		r, err := module.Retain(t.Context(), now, 100, time.Now().Add(2*time.Second))
		if err != nil || r.Processed != want || r.More != (want > 0) {
			t.Fatal(r, err)
		}
	}
	var kept, linked int
	if err := db.QueryRow("SELECT (SELECT count(*) FROM companion_matches),(SELECT count(*) FROM companion_history_snapshot WHERE match_id='18' AND record_id='17')").Scan(&kept, &linked); err != nil || kept != 2 || linked != 1 || baseCalls != 1 {
		t.Fatal(kept, linked, baseCalls, err)
	}
}

func TestCompanionHistoryFollowsLastRetainedPage(t *testing.T) {
	s := fixture(t)
	now := time.Unix(1800000000, 0)
	s.shared.Now = func() time.Time { return now }
	db := s.shared.Database
	if _, err := db.Exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<14)
 INSERT INTO companion_matches(id,user_id,game,mode,program,program_id,version,difficulty,official,seat,rules_hash,memory,contribute,start_key,start_hash,created_at,ended_at,status,ai_state,position,record)
 SELECT CAST(n AS TEXT),CASE WHEN n=14 THEN 2 ELSE 1 END,'gwent','standard','official',0,1,1,1,0,'test','none',1,CAST(n AS TEXT),'h',100,
 ?+n,'completed','idle','{}','{}' FROM seq`, now.Unix()-retention); err != nil {
		t.Fatal(err)
	}
	read := func(requested, size, actual, total, count int, first string) {
		t.Helper()
		tx, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		v, err := s.historyPage(t.Context(), tx, "gwent", 1, requested, size)
		if err != nil {
			t.Fatal(err)
		}
		page := v.(Obj)
		items := page["items"].([]summary)
		if page["total"] != total || len(items) != count || (count > 0 && items[0].ID != first) || page["page"] != actual {
			t.Errorf("requested %d at size %d: page %v, total %v, %d returned", requested, size, page["page"], page["total"], len(items))
		}
	}
	read(2, 10, 2, 13, 3, "3")
	now = now.Add(7 * time.Second)
	read(2, 10, 1, 6, 6, "13")
	read(1000000, 2, 3, 6, 2, "9")
	now = now.Add(6 * time.Second)
	read(2, 10, 1, 0, 0, "")
}
