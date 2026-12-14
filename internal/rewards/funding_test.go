package rewards

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/creditfund"
	"github.com/waiting-here/NonbiriAPI/internal/creditfund/fundtest"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/rewardasset"
)

func (f *fixture) fund(t *testing.T, milli int64) {
	t.Helper()
	tx, err := f.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	fundtest.Fund(t, tx, milli, f.at.Load())
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) allocation(t *testing.T, id, remaining string) Campaign {
	t.Helper()
	page, err := f.s.List(t.Context(), f.admin, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range page.Items {
		if c.ID != id {
			continue
		}
		if c.Funding != "fund" || c.ReservedMilli != remaining {
			t.Fatalf("wrong allocation, got %+v, wanted %s", c, remaining)
		}
		return c
	}
	t.Fatal("campaign absent")
	return Campaign{}
}

func (f *fixture) confirm(t *testing.T, in Input, required string) Input {
	t.Helper()
	in.Funding = "fund"
	p, err := f.s.Preview(t.Context(), f.admin, in)
	if err != nil || p.RequiredMilli != required || (in.Kind == "broadcast") != (p.PreviewToken != "") {
		t.Fatalf("preview %+v, wanted %s, %v", p, required, err)
	}
	in.PreviewToken = p.PreviewToken
	return in
}

func (f *fixture) checkRejection(t *testing.T, in Input, expected error, status int, code string) {
	t.Helper()
	_, err := f.s.Create(t.Context(), f.admin, f.nextKey(), in)
	if !errors.Is(err, expected) {
		t.Fatalf("got %v, wanted %v", err, expected)
	}
	w := httptest.NewRecorder()
	respond(w, nil, err)
	if w.Code != status || !strings.Contains(w.Body.String(), `"code":"`+code+`"`) {
		t.Fatalf("%d: %s", w.Code, w.Body.String())
	}
}

func TestFundPreviewAndCreationAgree(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	in := input("broadcast")
	in.Funding = "fund"
	in.Conditions = Condition{Op: "compare", Field: "banned", Compare: "eq", Value: "false"}
	if _, err := f.s.Preview(ctx, f.user, in); !errors.Is(err, authz.ErrForbidden) {
		t.Fatal(err)
	}
	f.checkRejection(t, in, ErrPreviewChanged, http.StatusConflict, "refresh_required")
	if _, err := f.db.Exec("UPDATE users SET is_banned=1 WHERE id=?", f.other); err != nil {
		t.Fatal(err)
	}
	in = f.confirm(t, in, "10125")
	f.checkRejection(t, in, creditfund.ErrInsufficient, http.StatusForbidden, "insufficient_credits")
	f.fund(t, 10125)
	// One member leaves while another qualifies. Amount and count match.
	if _, err := f.db.Exec("UPDATE users SET is_banned=1-is_banned WHERE is_admin=0"); err != nil {
		t.Fatal(err)
	}
	f.checkRejection(t, in, ErrPreviewChanged, http.StatusConflict, "refresh_required")
	in = f.confirm(t, in, "10125")
	in.Title = "New offer"
	f.checkRejection(t, in, ErrPreviewChanged, http.StatusConflict, "refresh_required")
	if f.scalar(t, "SELECT count(*) FROM reward_campaigns") != 0 || f.scalar(t, "SELECT count(*) FROM reward_claims") != 0 {
		t.Fatal("failed creation leaked campaigns or recipients")
	}
	in = f.confirm(t, in, "10125")
	c := f.create(t, in, "fund-selected")
	if c.Matched != 1 || c.Pending != 1 || c.ReservedMilli != "10125" || c.PreviewToken != "" || f.scalar(t, "SELECT user_id FROM reward_claims WHERE campaign_id=?", c.ID) != f.other {
		t.Fatalf("campaign %+v", c)
	}
	if _, err := f.db.Exec("UPDATE users SET is_banned=0"); err != nil {
		t.Fatal(err)
	}
	// A lost response retries an already-approved operation without reselecting.
	if got := f.create(t, in, "fund-selected"); got.ID != c.ID {
		t.Fatal(got)
	}
	if n, err := f.s.ProcessBatch(ctx, 10); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if got := f.allocation(t, c.ID, "0"); got.Claimed != 1 || f.balance(t, f.user, ledger.General) != "0" || f.balance(t, f.other, ledger.General) != "10125" {
		t.Fatal(got)
	}
}

func TestFundOnlyCoversGeneralAndPreservesFailedShares(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	f.fund(t, 20250)
	if _, err := f.db.Exec("INSERT INTO gacha_profiles(user_id,month,limited,entered_at,updated_at) VALUES(?,'2027-01',9007199254740991,0,0)", f.user); err != nil {
		t.Fatal(err)
	}
	in := input("broadcast")
	in.Rewards = append([]rewardasset.Item{{Asset: "game", Quantity: "1.001"}}, in.Rewards...)
	c := f.create(t, f.confirm(t, in, "20250"), "fund-retry")
	if n, err := f.s.ProcessBatch(ctx, 10); err != nil || n != 2 {
		t.Fatal(n, err)
	}
	got := f.allocation(t, c.ID, "10125")
	if got.Failed != 1 || got.Claimed != 1 || f.balance(t, f.user, ledger.General) != "0" || f.balance(t, f.user, ledger.Game) != "0" {
		t.Fatalf("partial grant %+v", got)
	}
	if _, err := f.db.Exec("UPDATE gacha_profiles SET limited=0 WHERE user_id=?", f.user); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.Retry(ctx, f.admin, c.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := f.s.ProcessBatch(ctx, 10); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	f.allocation(t, c.ID, "0")
	for _, user := range []int64{f.user, f.other} {
		if f.balance(t, user, ledger.General) != "10125" || f.balance(t, user, ledger.Game) != "1001" {
			t.Fatalf("incorrect grant to %d", user)
		}
	}
	if f.scalar(t, "SELECT count(*) FROM credit_operations WHERE kind=?", string(ledger.KindFundedSiteReward)) != 2 || f.scalar(t, "SELECT count(*) FROM credit_operations WHERE kind=?", string(ledger.KindSiteReward)) != 4 {
		t.Fatal("wrong funding source for mixed bundle")
	}
}

func TestFundDeletionAndSkipReturnExactlyOneShare(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	skipped := f.add(t, false)
	paid := f.add(t, false)
	f.fund(t, 40500)
	if _, err := f.db.Exec("INSERT INTO gacha_profiles(user_id,month,limited,entered_at,updated_at) VALUES(?,'2027-01',9007199254740991,0,0)", f.user); err != nil {
		t.Fatal(err)
	}
	c := f.create(t, f.confirm(t, input("broadcast"), "40500"), "fund-lifecycle")
	remove := func(user int64) {
		t.Helper()
		tx, err := f.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if err = f.s.DeleteUserTx(ctx, tx, user); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec("INSERT INTO user_deletion_markers(user_id) VALUES(?)", user); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	remove(f.other) // pending
	f.allocation(t, c.ID, "30375")
	if _, err := f.db.Exec("INSERT INTO user_deletion_markers(user_id) VALUES(?)", skipped); err != nil {
		t.Fatal(err)
	}
	if n, err := f.s.ProcessBatch(ctx, 10); err != nil || n != 3 {
		t.Fatal(n, err)
	}
	if got := f.allocation(t, c.ID, "10125"); got.Failed != 1 || got.Skipped != 2 || got.Claimed != 1 {
		t.Fatal(got)
	}
	remove(f.user) // failed
	remove(paid)   // successful
	if got := f.allocation(t, c.ID, "0"); got.Failed != 0 || got.Skipped != 3 || got.Claimed != 1 {
		t.Fatal(got)
	}
	// Three released shares are available again. The fourth was paid.
	code := input("code")
	quota := int64(3)
	code.Quota = &quota
	code.Funding = "fund"
	f.create(t, code, "fund-back")
	quota = 1
	f.checkRejection(t, code, creditfund.ErrInsufficient, http.StatusForbidden, "insufficient_credits")
}
