package creditfund

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

type activityAuth struct{ adminID }

func (activityAuth) AuthorizeUserMutation(context.Context, *sql.Tx, int64) error { return nil }
func (activityAuth) AuthorizeUserActivity(context.Context, *sql.Tx, int64) error { return nil }

type openingAuth struct {
	adminID
	at    *int64
	opens int64
}

func (a openingAuth) AuthorizeAdmin(ctx context.Context, tx *sql.Tx, user int64) error {
	*a.at = a.opens
	return a.adminID.AuthorizeAdmin(ctx, tx, user)
}

func TestPoolTransferThursdayPeriodAndConfiguration(t *testing.T) {
	s, admin, _, store, vault := testServiceWithStore(t)
	ctx := t.Context()
	opens := time.Date(2027, 3, 17, 16, 0, 0, 0, time.UTC).Unix()
	at := opens - 1
	s.now = func() time.Time { return time.Unix(at, 0) }
	auth := activityAuth{adminID(admin)}
	r, err := activities.NewRepository(activities.RepositoryConfig{
		Store: store, UserFinalAuth: auth, AdminFinalAuth: auth, UserGate: auth, CursorKeys: vault, Now: s.now,
	})
	must(t, err)
	var rev int64
	must(t, s.read.QueryRow("SELECT revision FROM config_revisions WHERE domain='activities'").Scan(&rev))
	schedule := func(target, key string, when int64, literature string) activities.Period {
		t.Helper()
		input := activities.ThursdayNextMutation{
			ExpectedPeriodID: target, ExpectedRevision: rev, PeriodKey: key, OpensAt: when, Entry: "1", PerUserLimit: 1, Literature: literature,
		}
		body, err := idempotency.CanonicalJSON(input)
		must(t, err)
		period, _, err := r.PutThursdayNext(ctx, admin, activities.ControlMutation{
			IdempotencyKey: fmt.Sprintf("fund-create-period-%s-%s-%d", key, literature, rev),
			Method:         http.MethodPut, Route: "/admin/api/activities/thursday/next", CanonicalBody: body,
		}, input)
		must(t, err)
		rev, err = strconv.ParseInt(period.Value.Revision, 10, 64)
		must(t, err)
		return period.Value
	}
	created := schedule("", "2027-03-25", opens+7*86400, "first")
	original := status(t, s, admin)
	schedule(created.ID, "2027-03-25", opens+7*86400, "edited")
	if status(t, s, admin).Thursday != original.Thursday {
		t.Fatal("editing literature invalidated a transfer")
	}
	period := schedule(created.ID, "2027-03-18", opens, "edited")
	before := status(t, s, admin)
	if before.Thursday.ID != period.CurrentPoolID || before.Thursday.PeriodDate != "2027-03-18" || !before.Thursday.CanOut {
		t.Fatal(before)
	}
	if before.Thursday.ID != original.Thursday.ID || before.Thursday.Revision == original.Thursday.Revision {
		t.Fatalf("rescheduled pool: before=%+v after=%+v", original.Thursday, before.Thursday)
	}
	old := poolMove(original, "thursday", true, "2000")
	if _, err = s.Change(ctx, admin, "fund-before-reschedule", old); !errors.Is(err, ErrConflict) || status(t, s, admin) != before {
		t.Fatalf("old transfer form after reschedule: %v", err)
	}
	st := save(t, s, admin, poolMove(before, "thursday", true, "2000")).Status
	// Waiting for the final authorization can cross midnight. The new
	// window must be enforced even though the period row is still configured.
	s.auth = openingAuth{adminID(admin), &at, opens}
	if _, err = s.Change(ctx, admin, "fund-thursday-open-001", poolMove(st, "thursday", false, "1")); !errors.Is(err, ErrConflict) {
		t.Fatalf("open withdrawal: %v", err)
	}
	s.auth = adminID(admin)
	open := status(t, s, admin)
	if open.Thursday.BalanceMilli != "2000" || open.Revision != st.Revision || open.Thursday.CanOut || !open.Thursday.CanIn || open.Thursday.Reason != "open" {
		t.Fatal(open)
	}
	at = opens + 86400 - 1
	move := poolMove(open, "thursday", true, "1")
	first, err := s.Change(ctx, admin, "fund-thursday-late-001", move)
	must(t, err)
	at = opens + 86400
	stale := poolMove(first.Status, "thursday", true, "200")
	if _, err = s.Change(ctx, admin, "fund-thursday-late-002", stale); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale pool was accepted: %v", err)
	}
	replay, err := s.Change(ctx, admin, "fund-thursday-late-001", move)
	must(t, err)
	next := status(t, s, admin)
	if replay != first || first.Status.Thursday.BalanceMilli != "2001" || next.Thursday.ID != period.NextPoolID || next.Thursday.BalanceMilli != "0" || !next.Thursday.CanOut {
		t.Fatalf("replay=%+v next=%+v", replay, next)
	}
	next = save(t, s, admin, poolMove(next, "thursday", true, "10")).Status
	_, err = s.db.Exec("UPDATE thursday_periods SET state='configuration_error' WHERE id=?", period.ID)
	must(t, err)
	disabled := status(t, s, admin)
	if disabled.Thursday.Reason != "configuration_error" || disabled.Thursday.CanIn || disabled.Thursday.CanOut || disabled.Thursday.ID != "" || !disabled.Welfare.CanIn {
		t.Fatal(disabled)
	}
	if _, err = s.Change(ctx, admin, "fund-thursday-disabled", poolMove(next, "thursday", true, "1")); !errors.Is(err, ErrConflict) {
		t.Fatalf("configuration error: %v", err)
	}
	save(t, s, admin, poolMove(disabled, "welfare", true, "5"))
	save(t, s, admin, cash("issue", ledger.Game, "1"))
	reconcile(t, s)
}
