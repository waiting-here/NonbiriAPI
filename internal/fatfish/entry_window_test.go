package fatfish

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func TestEntryScheduleUsesServerClockAndBothWindows(t *testing.T) {
	f := newFishFixture(t)
	id, node := f.publishOne(t)
	ctx := context.Background()
	now := f.clock.Load() / 1000
	start, end := now+20, now+40
	set := func(from, to any, paused int) {
		t.Helper()
		if _, err := f.db.Exec(`UPDATE limited_activity_configs SET starts_at=?,ends_at=?,paused=? WHERE activity_key='fat-fish'`, from, to, paused); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want string) *EntryWindow {
		t.Helper()
		p, err := f.s.Period(ctx, f.user, id)
		if err != nil {
			t.Fatal(err)
		}
		page, err := f.s.ListPeriods(ctx, f.user, 1)
		if err != nil || len(page.Items) != 1 {
			t.Fatalf("directory: %v %+v", err, page)
		}
		if !reflect.DeepEqual(p.Entry, page.Items[0].Entry) || p.Entry == nil || p.Entry.ServerNowMS != f.clock.Load() || p.Entry.State != want {
			t.Fatalf("want %q, detail %+v page %+v", want, p.Entry, page.Items[0].Entry)
		}
		return p.Entry
	}
	if got := check("open"); got.StartsAt == nil || *got.StartsAt != fixtureNow-10 || got.EndsAt == nil || *got.EndsAt != fixtureNow+1000 {
		t.Fatalf("period should bound activity: %+v", got)
	}
	set(nil, nil, 0)
	if got := check("unavailable"); got.StartsAt != nil || got.EndsAt != nil {
		t.Fatalf("invented window: %+v", got)
	}
	set(now+2000, now+3000, 0)
	check("unavailable")
	set(start, end, 0)
	if got := check("scheduled"); got.StartsAt == nil || *got.StartsAt != start || got.EndsAt == nil || *got.EndsAt != end {
		t.Fatalf("activity should bound period: %+v", got)
	}
	f.tick(start*1000 - 1 - f.clock.Load())
	check("scheduled")
	if _, err := f.s.Unlock(ctx, f.user, id, node, UnlockInput{ExpectedRevision: "1"}, fishKey(9001)); !errors.Is(err, ErrClosed) {
		t.Fatalf("early entry: %v", err)
	}
	f.tick(1)
	check("open")
	set(start, end, 1)
	check("paused")
	if _, err := f.s.Unlock(ctx, f.user, id, node, UnlockInput{ExpectedRevision: "1"}, fishKey(9002)); !errors.Is(err, ErrClosed) {
		t.Fatalf("paused entry: %v", err)
	}
	set(start, end, 0)
	if _, err := f.db.Exec(`UPDATE fatfish_periods SET paused=1 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	check("paused")
	if _, err := f.db.Exec(`UPDATE fatfish_periods SET paused=0 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	f.tick(end*1000 - 1 - f.clock.Load())
	check("open")
	if _, err := f.s.Unlock(ctx, f.user, id, node, UnlockInput{ExpectedRevision: "1"}, fishKey(9003)); err != nil {
		t.Fatal(err)
	}
	f.tick(1)
	check("ended")
	if p, err := f.s.AdminPeriod(ctx, f.admin, id); err != nil || p.Entry != nil {
		t.Fatalf("admin editing snapshot should remain independent: %+v %v", p.Entry, err)
	}
}
