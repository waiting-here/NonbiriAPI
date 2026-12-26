package activities

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"strconv"
	"testing"
	"time"
)

func TestProjectionUsesCommittedReadSnapshotWhileWriterIsHeld(t *testing.T) {
	f := newActivityFixture(t, 1_800_100_000)
	user, _ := f.seedUser("snapshot-reader", false)
	f.setActivityConfig(true, true, false, 0, 0)
	before, err := f.repository.ProjectActivities(t.Context(), user)
	if err != nil {
		t.Fatal(err)
	}
	writer, err := f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	if _, err = writer.Exec("UPDATE site_config SET value='0' WHERE key=?", configActivitiesEnabled); err != nil {
		t.Fatal(err)
	}
	if _, err = writer.Exec("UPDATE config_revisions SET revision=revision+1 WHERE domain='activities'"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	during, err := f.repository.ProjectActivities(ctx, user)
	if err != nil || !during.Snapshot.Master.Enabled || during.Revision != before.Revision {
		t.Fatalf("projection blocked or observed uncommitted state: %+v %v", during, err)
	}
	if err = writer.Commit(); err != nil {
		t.Fatal(err)
	}
	after, err := f.repository.ProjectActivities(t.Context(), user)
	if err != nil || after.Snapshot.Master.Enabled || after.Revision == before.Revision {
		t.Fatalf("committed snapshot missing: %+v %v", after, err)
	}
}

func TestProjectionRevisionIncludesOnlyThisAccountAndRecentOrOpenPools(t *testing.T) {
	open := beijingThursday(2027, 2, 11)
	f := newActivityFixture(t, open-1)
	user, _ := f.seedUser("reader", false)
	other, _ := f.seedUser("other", false)
	if _, err := f.repository.ProjectActivities(t.Context(), other+1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing account: %v", err)
	}
	revision := func(id int64) *big.Int {
		t.Helper()
		view, err := f.repository.ProjectActivities(t.Context(), id)
		if err != nil {
			t.Fatal(err)
		}
		value, ok := new(big.Int).SetString(view.Revision, 10)
		if !ok {
			t.Fatalf("invalid revision %q", view.Revision)
		}
		return value
	}
	before, unaffected := revision(user), revision(other)
	wide := new(big.Int).Lsh(big.NewInt(1), 90)
	if _, err := f.store.DB().Exec("UPDATE users SET revision=? WHERE id=?", wide.FillBytes(make([]byte, 16)), user); err != nil {
		t.Fatal(err)
	}
	if revision(user).Cmp(before.Add(before, wide)) != 0 || revision(other).Cmp(unaffected) != 0 {
		t.Fatal("account revisions leaked or lost precision")
	}

	var ids []string
	for i := range 5 {
		at := open + int64(i)*7*86400
		f.clock.Store(at - 1)
		ids = append(ids, createThursdayRecoveryPeriod(t, f, at, strconv.Itoa(i)))
		f.clock.Store(at + 86400)
		for range 12 {
			step, _, err := f.repository.RunSettlementStep(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if !step.Changed {
				break
			}
		}
	}
	// In this five-week fixture, all but the first period and its closed
	// pool contribute. Include all open pools, even those without a period.
	var capacity []byte
	var periods, pools int64
	if err := f.store.DB().QueryRow(`
SELECT revision,
       (SELECT sum(revision) FROM thursday_periods WHERE id<>?),
       (SELECT sum(revision) FROM shared_pools WHERE state='open' OR period_id<>?)
  FROM credit_capacity WHERE id=1`, ids[0], ids[0]).Scan(&capacity, &periods, &pools); err != nil {
		t.Fatal(err)
	}
	want := big.NewInt(f.configRevision() + periods + pools)
	want.Add(want, new(big.Int).SetBytes(capacity))
	want.Add(want, wide)
	if got := revision(user); got.Cmp(want) != 0 {
		t.Fatalf("revision %s, want %s", got, want)
	}
}

func TestProjectionReadPoolCancellationAndCloseReturnErrors(t *testing.T) {
	f := newActivityFixture(t, 1_800_100_000)
	user, _ := f.seedUser("waiting-reader", false)
	var held []*sql.Conn
	for range 2 {
		conn, err := f.store.ReadDB().Conn(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, conn)
		t.Cleanup(func() { _ = conn.Close() })
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if _, err := f.repository.ProjectActivities(ctx, user); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("pool wait = %v", err)
	}
	for _, conn := range held {
		_ = conn.Close()
	}
	if _, err := f.repository.ProjectActivities(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	if stats := f.store.ReadDB().Stats(); stats.InUse != 0 || stats.WaitCount == 0 {
		t.Fatalf("reader leaked or bypassed wait: %+v", stats)
	}
	if err := f.store.ReadDB().Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := f.repository.ProjectActivities(t.Context(), user); err == nil {
		t.Fatal("closed reader silently returned a snapshot")
	}
	if err := f.store.DB().PingContext(t.Context()); err != nil {
		t.Fatal(err)
	}
}
