package rewards

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/creditfund"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/rewardasset"
)

func fundedCode(quota int64) Input {
	in := input("code")
	in.Quota = &quota
	in.Funding = "fund"
	return in
}

func codeEdit(c Campaign) Edit {
	return Edit{ID: c.ID, Title: c.Title, Enabled: c.Enabled, Quota: c.Quota, Revision: c.Revision, StartsAt: c.StartsAt, EndsAt: c.EndsAt}
}

func TestReservationListUsesLiveAmountsBeforePagination(t *testing.T) {
	f := setup(t)
	f.fund(t, 50625)
	live := f.create(t, fundedCode(1), "live")
	short := fundedCode(1)
	end := f.at.Load() + 60
	short.EndsAt = &end
	expiring := f.create(t, short, "expiring")
	paused := fundedCode(1)
	paused.Enabled = false
	f.create(t, paused, "paused")
	delivery := f.create(t, f.confirm(t, input("broadcast"), "20250"), "delivery")
	for range 51 {
		f.create(t, input("code"), f.nextKey())
	}
	check := func(kind string, ids ...string) {
		t.Helper()
		list, err := f.s.list(t.Context(), f.admin, campaignFilter{kind: kind, reserved: true})
		if err != nil || len(list.Items) != len(ids) || list.Next != "" {
			t.Fatalf("unexpected %q page size=%d next=%q error=%v", kind, len(list.Items), list.Next, err)
		}
		for i, c := range list.Items {
			if c.ID != ids[i] || c.ReservedMilli == "" || c.ReservedMilli == "0" {
				t.Fatalf("reserved %q item %d = %+v", kind, i, c)
			}
		}
	}
	check("", delivery.ID, expiring.ID, live.ID)
	f.at.Store(end)
	check("", delivery.ID, live.ID)
	check("broadcast", delivery.ID)
	check("code", live.ID)
	latest, err := f.s.list(t.Context(), f.admin, campaignFilter{id: expiring.ID})
	if err != nil || len(latest.Items) != 1 || latest.Items[0].ID != expiring.ID || latest.Items[0].ReservedMilli != "0" {
		t.Fatalf("expired code unavailable to the open editor: %+v err=%v", latest, err)
	}
	if _, err := f.s.list(t.Context(), f.user, campaignFilter{id: live.ID}); err == nil {
		t.Fatal("regular member could inspect a campaign")
	}
}

func TestExpiredCodeReceiptsUseCurrentReservation(t *testing.T) {
	f := setup(t)
	f.fund(t, 10125)
	in := fundedCode(1)
	end := f.at.Load() + 60
	in.EndsAt = &end
	c := f.create(t, in, "expires")
	edit := codeEdit(c)
	edit.Title = "Edited shortly before expiry"
	if saved, err := f.s.Update(t.Context(), f.admin, edit); err != nil || saved.ReservedMilli != "10125" {
		t.Fatalf("before expiry: %+v err=%v", saved, err)
	}
	f.at.Store(end)
	if replay := f.create(t, in, "expires"); replay.ID != c.ID || replay.ReservedMilli != "0" {
		t.Fatalf("create replay: %+v", replay)
	}
	if replay, err := f.s.Update(t.Context(), f.admin, edit); err != nil || replay.ID != c.ID || replay.ReservedMilli != "0" {
		t.Fatalf("edit replay: %+v err=%v", replay, err)
	}
}

func TestFundCodeValidationAndMaxPrecision(t *testing.T) {
	f := setup(t)
	for _, change := range []func(*Input){
		func(in *Input) { in.Quota = nil },
		func(in *Input) { in.Rewards = in.Rewards[1:] },
		func(in *Input) { in.Funding = "unknown" },
		func(in *Input) { in.Rewards = append(in.Rewards, in.Rewards[0]) },
	} {
		in := fundedCode(1)
		change(&in)
		if _, err := f.s.Preview(t.Context(), f.admin, in); !errors.Is(err, ErrInvalid) {
			t.Fatal(err)
		}
		if _, err := f.s.Create(t.Context(), f.admin, f.nextKey(), in); !errors.Is(err, ErrInvalid) {
			t.Fatal(err)
		}
	}
	in := fundedCode(maxCount)
	in.Rewards = []rewardasset.Item{{Asset: "general", Quantity: "9000000000000"}}
	in = f.confirm(t, in, "81064793292668919000000000000000")
	if _, err := f.s.Create(t.Context(), f.admin, f.nextKey(), in); !errors.Is(err, creditfund.ErrInsufficient) {
		t.Fatal(err)
	}
	in = input("code")
	c := f.create(t, in, "ordinary-default")
	in.Funding = "standard"
	if got := f.create(t, in, "ordinary-default"); got.ID != c.ID || got.Funding != "standard" || got.ReservedMilli != "" {
		t.Fatalf("different default for retry: %+v", got)
	}
	if _, err := f.s.Redeem(t.Context(), f.user, f.nextKey(), c.Code); err != nil {
		t.Fatal(err)
	}
	if f.scalar(t, "SELECT count(*) FROM credit_fund_allocations") != 0 || f.scalar(t, "SELECT count(*) FROM credit_operations WHERE kind=?", string(ledger.KindRedemptionCode)) != 2 {
		t.Fatal("ordinary code drew from fund")
	}
}

func TestFundCodeQuotaEditsPauseResumeAndExpiry(t *testing.T) {
	ctx := t.Context()
	f := setup(t)
	f.fund(t, 30375)
	in := fundedCode(3)
	start, end := f.at.Load()+10, f.at.Load()+20
	in.StartsAt, in.EndsAt = &start, &end
	c := f.create(t, f.confirm(t, in, "30375"), "planned")
	if c.ReservedMilli != "30375" {
		t.Fatal(c)
	}
	if _, err := f.s.Redeem(ctx, f.user, f.nextKey(), c.Code); !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
	f.at.Store(start)
	key := f.nextKey()
	for range 2 {
		if _, err := f.s.Redeem(ctx, f.user, key, c.Code); err != nil {
			t.Fatal(err)
		}
	}
	if c = f.allocation(t, c.ID, "20250"); c.Claimed != 1 {
		t.Fatal(c)
	}
	edit := codeEdit(c)
	edit.Quota = nil
	if _, err := f.s.Update(ctx, f.admin, edit); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	edit = codeEdit(c)
	edit.Enabled = false
	for range 2 {
		if got, err := f.s.Update(ctx, f.admin, edit); err != nil || got.ReservedMilli != "0" || got.Enabled {
			t.Fatal(got, err)
		}
	}
	c = f.allocation(t, c.ID, "0")
	competing := f.create(t, fundedCode(2), "other-code")
	edit = codeEdit(c)
	edit.Enabled = true
	if _, err := f.s.Update(ctx, f.admin, edit); !errors.Is(err, creditfund.ErrInsufficient) {
		t.Fatal(err)
	}
	if got := f.allocation(t, c.ID, "0"); got.Enabled || got.Revision != c.Revision {
		t.Fatalf("partial resume %+v", got)
	}
	disabled := codeEdit(competing)
	disabled.Enabled = false
	if _, err := f.s.Update(ctx, f.admin, disabled); err != nil {
		t.Fatal(err)
	}
	two := int64(2)
	edit.Quota = &two
	got, err := f.s.Update(ctx, f.admin, edit)
	if err != nil || got.ReservedMilli != "10125" {
		t.Fatal(got, err)
	}
	// Moving just the deadline must also move the worker's expiry index.
	edit = codeEdit(got)
	later := end + 10
	edit.EndsAt = &later
	got, err = f.s.Update(ctx, f.admin, edit)
	if err != nil || got.ReservedMilli != "10125" {
		t.Fatal(got, err)
	}
	f.at.Store(end)
	if _, err = f.s.ProcessBatch(ctx, 10); err != nil {
		t.Fatal(err)
	}
	f.allocation(t, c.ID, "10125")
	f.at.Store(later)
	if _, err = f.s.ProcessBatch(ctx, 10); err != nil {
		t.Fatal(err)
	}
	f.allocation(t, c.ID, "0")
	if _, err = f.s.Redeem(ctx, f.other, f.nextKey(), c.Code); !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
	edit = codeEdit(got)
	edit.EndsAt = nil
	got, err = f.s.Update(ctx, f.admin, edit)
	if err != nil || got.ReservedMilli != "10125" {
		t.Fatal(got, err)
	}
	if _, err = f.s.Redeem(ctx, f.other, f.nextKey(), c.Code); err != nil {
		t.Fatal(err)
	}
	got = f.allocation(t, c.ID, "0")
	edit = codeEdit(got)
	one := int64(1)
	edit.Quota = &one
	if _, err = f.s.Update(ctx, f.admin, edit); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	if f.scalar(t, "SELECT count(*) FROM credit_operations WHERE kind=?", string(ledger.KindFundedRedemptionCode)) != 2 {
		t.Fatal("incorrect charge count")
	}
}

func TestFundCodeCompetingReservationsRedemptionsAndFailure(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	f.fund(t, 10125)
	var wg sync.WaitGroup
	type attempt struct {
		campaign Campaign
		err      error
	}
	results := make(chan attempt, 2)
	for range 2 {
		wg.Go(func() {
			c, err := f.s.Create(ctx, f.admin, f.nextKey(), fundedCode(1))
			results <- attempt{c, err}
		})
	}
	wg.Wait()
	close(results)
	var c Campaign
	var denied int
	for attempt := range results {
		switch {
		case errors.Is(attempt.err, creditfund.ErrInsufficient):
			denied++
		case attempt.err != nil:
			t.Fatal(attempt.err)
		default:
			c = attempt.campaign
		}
	}
	if denied != 1 || c.ID == "" || f.scalar(t, "SELECT count(*) FROM reward_campaigns") != 1 {
		t.Fatal(denied, c)
	}
	if _, err := f.db.Exec("INSERT INTO gacha_profiles(user_id,month,limited,entered_at,updated_at) VALUES(?,'2027-01',9007199254740991,0,0)", f.user); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.Redeem(ctx, f.user, f.nextKey(), c.Code); !errors.Is(err, ErrCapacity) {
		t.Fatal(err)
	}
	if got := f.allocation(t, c.ID, "10125"); got.Claimed != 0 || f.violations(t, f.user) != 0 || f.balance(t, f.user, ledger.General) != "0" {
		t.Fatal(got)
	}
	if _, err := f.db.Exec("UPDATE gacha_profiles SET limited=0 WHERE user_id=?", f.user); err != nil {
		t.Fatal(err)
	}
	claims := make(chan error, 2)
	for _, user := range []int64{f.user, f.other} {
		wg.Go(func() { _, err := f.s.Redeem(ctx, user, f.nextKey(), c.Code); claims <- err })
	}
	wg.Wait()
	close(claims)
	denied = 0
	for err := range claims {
		if errors.Is(err, ErrUnavailable) {
			denied++
		} else if err != nil {
			t.Fatal(err)
		}
	}
	if got := f.allocation(t, c.ID, "0"); denied != 1 || got.Claimed != 1 || f.scalar(t, "SELECT count(*) FROM credit_operations WHERE kind=?", string(ledger.KindFundedRedemptionCode)) != 1 {
		t.Fatal(got, denied)
	}
}

func TestFundCodeExpiresWhileWaitingForWriter(t *testing.T) {
	f := setup(t)
	f.fund(t, 10125)
	in := fundedCode(1)
	end := f.at.Load() + 1
	in.EndsAt = &end
	c := f.create(t, in, "blocked")
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	before := f.db.Stats().WaitCount
	result := make(chan error, 1)
	ctx := t.Context()
	go func() {
		_, err := f.s.Redeem(ctx, f.user, f.nextKey(), c.Code)
		result <- err
	}()
	deadline := time.Now().Add(2 * time.Second)
	for f.db.Stats().WaitCount == before && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if f.db.Stats().WaitCount == before {
		t.Fatal("redemption did not wait for writer")
	}
	f.at.Store(end)
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if err = <-result; !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
	if got := f.allocation(t, c.ID, "0"); got.Claimed != 0 || f.balance(t, f.user, ledger.General) != "0" {
		t.Fatal(got)
	}
}

func TestFundExpiredCreditAvailableBeforeWorkerTick(t *testing.T) {
	f := setup(t)
	f.fund(t, 10125)
	in := fundedCode(1)
	end := f.at.Load() + 1
	in.EndsAt = &end
	old := f.create(t, in, "old-deadline")
	paused := fundedCode(1)
	paused.Enabled = false
	next := f.create(t, f.confirm(t, paused, "0"), "paused-code")
	f.allocation(t, next.ID, "0")
	f.at.Store(end)
	edit := codeEdit(next)
	edit.Enabled = true
	if got, err := f.s.Update(t.Context(), f.admin, edit); err != nil || got.ReservedMilli != "10125" {
		t.Fatal(got, err)
	}
	f.allocation(t, old.ID, "0")
	if _, err := f.s.Redeem(t.Context(), f.other, f.nextKey(), old.Code); !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
	f.allocation(t, next.ID, "10125")
}
