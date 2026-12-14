package creditfund

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func poolMove(st Status, kind string, intoPool bool, milli string) Change {
	c := cash("pool_transfer", ledger.General, milli)
	c.Revision = st.Revision
	c.From, c.To = "platform", kind
	if !intoPool {
		c.From, c.To = c.To, c.From
	}
	pool := st.pool(kind)
	ref := &PoolRef{ID: pool.ID, PeriodDate: pool.PeriodDate}
	if kind == activities.PoolTypeWelfare {
		c.Welfare = ref
	} else {
		c.Thursday = ref
	}
	return c
}

func TestPoolTransferBalancesReplayAndOverdraft(t *testing.T) {
	for _, kind := range []string{"welfare", "thursday"} {
		t.Run(kind, func(t *testing.T) {
			ctx := t.Context()
			s, admin, reopen := testService(t)
			st := status(t, s, admin)
			var notified []string
			s.SetPoolPublisher(func(ctx context.Context, facts activities.PublishFacts) {
				if !facts.Global || len(facts.AccountIDs) != 0 {
					t.Fatalf("unexpected facts: %+v", facts)
				}
				notified = append(notified, status(t, s, admin).pool(kind).BalanceMilli)
			})
			const key = "fund-pool-move-0000001"
			const wide = "9223372036854775808"
			move := poolMove(st, kind, true, wide)
			first, err := s.Change(ctx, admin, key, move)
			must(t, err)
			a := first.Status
			if a.PlatformGeneral != "-"+wide || a.PlatformGame != "0" || a.Fund != "0" || a.pool(kind).BalanceMilli != wide || a.pool(kind).Revision == st.pool(kind).Revision {
				t.Fatalf("not a transfer: %+v", first)
			}
			var entries int
			must(t, s.read.QueryRow(`SELECT count(*) FROM credit_entries e JOIN credit_operations o ON o.id=e.operation_id
    WHERE o.id=? AND o.kind='pool_transfer' AND o.actor_user_id=? AND e.asset_type='general'
      AND e.account_kind_snapshot IN ('platform','pool')`, first.OperationID, admin).Scan(&entries))
			if entries != 2 {
				t.Fatalf("wanted both legs of the transfer, got %d entries", entries)
			}
			if _, err = s.Change(ctx, admin, key+"-short", poolMove(a, kind, false, "9223372036854775809")); !errors.Is(err, ErrInsufficient) || status(t, s, admin) != a {
				t.Fatalf("overdrawn %s: %v", kind, err)
			}
			b := save(t, s, admin, poolMove(a, kind, false, wide)).Status
			if b.PlatformGeneral != "0" || b.pool(kind).BalanceMilli != "0" {
				t.Fatal(b)
			}
			reopen()
			replay, err := s.Change(ctx, admin, key, move)
			must(t, err)
			if first != replay || status(t, s, admin) != b || len(notified) != 2 || notified[0] != wide || notified[1] != "0" {
				t.Fatalf("replay %+v notifications %v", replay, notified)
			}
			move.Amount = "1"
			if _, err = s.Change(ctx, admin, key, move); !errors.Is(err, ErrConflict) {
				t.Fatal(err)
			}
			reconcile(t, s)
		})
	}
}

func TestPoolTransferVersionsAndAuthorization(t *testing.T) {
	s, admin, _ := testService(t)
	st := status(t, s, admin)
	move := poolMove(st, "welfare", true, "1")
	const key = "fund-pool-move-auth-001"
	if _, err := s.Change(t.Context(), admin+1, key, move); !errors.Is(err, authz.ErrForbidden) {
		t.Fatal(err)
	}
	// A claim or a game allocation can advance a pool without editing treasury settings.
	_, err := s.db.Exec("UPDATE shared_pools SET revision=revision+1 WHERE pool_type='welfare'")
	must(t, err)
	if _, err = s.Change(t.Context(), admin, key, move); err != nil {
		t.Fatalf("ordinary pool activity invalidated manual transfer: %v", err)
	}
	latest := status(t, s, admin)
	if latest.Welfare.BalanceMilli != "1" || latest.PlatformGeneral != "-1" {
		t.Fatal(latest)
	}
	move = poolMove(latest, "welfare", true, "1")
	move.Welfare.ID = latest.Thursday.ID
	if _, err = s.Change(t.Context(), admin, key+"-sub", move); !errors.Is(err, ErrConflict) || status(t, s, admin) != latest {
		t.Fatalf("substituted pool ID: %v", err)
	}
}

func TestPoolTransferRejectsUnrelatedFieldsAndDestinations(t *testing.T) {
	s, admin, _ := testService(t)
	st := status(t, s, admin)
	for i, edit := range []func(*Change){
		func(c *Change) { c.From = "thursday" },
		func(c *Change) { c.To = "platform" },
		func(c *Change) { c.To = "extras" },
		func(c *Change) { c.Asset = ledger.Game },
		func(c *Change) { c.Welfare = nil },
		func(c *Change) { c.Welfare.PeriodDate = "2027-03-18" },
		func(c *Change) { c.Welfare.ID = "pol_unknown" },
		func(c *Change) { c.Thursday = &PoolRef{ID: st.Thursday.ID, PeriodDate: st.Thursday.PeriodDate} },
		func(c *Change) { c.Amount = "0" },
		func(c *Change) { c.Amount = "-1" },
		func(c *Change) { c.Amount = "1.23" },
		func(c *Change) { c.Reason = " " },
		func(c *Change) { c.Action = "issue" },
		func(c *Change) { c.Action = "return" },
		func(c *Change) { ref := c.Welfare; *c = config(0, "10"); c.Revision = st.Revision; c.Welfare = ref },
	} {
		move := poolMove(st, "welfare", true, "1")
		edit(&move)
		if _, err := s.Change(t.Context(), admin, "fund-pool-invalid-scope", move); !errors.Is(err, ErrInvalid) {
			t.Fatalf("case %d: %v", i, err)
		}
	}
	if status(t, s, admin) != st {
		t.Fatal("invalid changes reached storage")
	}
}

func TestConcurrentPoolTransfers(t *testing.T) {
	s, admin, _ := testService(t)
	var published atomic.Int32
	s.SetPoolPublisher(func(context.Context, activities.PublishFacts) { published.Add(1) })
	move := poolMove(status(t, s, admin), "welfare", true, "10")
	ctx := t.Context()
	done := make(chan error, 2)
	for i := range 2 {
		go func() {
			_, err := s.Change(ctx, admin, fmt.Sprintf("fund-pool-concurrent-%d", i), move)
			done <- err
		}()
	}
	a, b := <-done, <-done
	if a == nil {
		a, b = b, a
	}
	if b != nil || !errors.Is(a, ErrConflict) || published.Load() != 1 {
		t.Fatalf("concurrent results: %v and %v", a, b)
	}
	if got := status(t, s, admin); got.Welfare.BalanceMilli != "10" || got.PlatformGeneral != "-10" {
		t.Fatal(got)
	}
	reconcile(t, s)
}
