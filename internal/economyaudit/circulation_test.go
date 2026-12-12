package economyaudit

import (
	"database/sql"
	"math/big"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func TestCirculationDistinguishesSettlementFromHoldsAndCreditsOnly(t *testing.T) {
	leg := func(kind string, n int64) posting { return posting{ledger.General, kind, big.NewInt(n)} }
	for _, tt := range []struct {
		name         string
		entries      []posting
		in, out, net string
	}{
		{"earmark", []posting{leg("user", -1000), leg("reserve", 1000)}, "0", "0", "0"},
		{"release", []posting{leg("reserve", -1000), leg("user", 1000)}, "0", "0", "0"},
		{"charge less", []posting{leg("reserve", -1000), leg("user", 200), leg("platform", 800)}, "800", "0", "-800"},
		{"charge more", []posting{leg("reserve", -1000), leg("user", -200), leg("platform", 1200)}, "1200", "0", "-1200"},
		{"deleted user", []posting{leg("reserve", -1000), leg("external", 200), leg("platform", 800)}, "800", "0", "-1000"},
		{"push after rake", []posting{leg("reserve", -1000), leg("external", -1000), leg("user", 970), leg("pool", 20), leg("platform", 1010)}, "1010", "0", "-10"},
		{"ticket refund", []posting{leg("platform", -350), leg("user", 350)}, "0", "350", "350"},
		{"pool remains available", []posting{leg("user", -100), leg("pool", 100)}, "0", "0", "0"},
		{"retire from settlement account", []posting{leg("platform", -600), leg("external", 600)}, "0", "600", "0"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := classifyPostings("", tt.entries)
			if err != nil {
				t.Fatal(err)
			}
			m := got[ledger.General]
			w := m.wire()
			if w.PlatformIn != tt.in || w.PlatformOut != tt.out || m.circulatingDelta().String() != tt.net {
				t.Fatal(w, m.circulatingDelta())
			}
		})
	}
}

func TestTicketRefundDoesNotIssueAgainAndOlderGapsStayLocal(t *testing.T) {
	f := newAuditFixture(t)
	at := int64(auditNow - 3*86400)
	f.fund(t, 1, at-86400)
	f.tx(t, func(tx *sql.Tx) {
		p, err := ledger.CodedAccount(f.ctx, tx, "platform")
		if err != nil {
			t.Fatal(err)
		}
		ticket, err := ledger.NewFatFishTicket(f.meta(t, at), f.wallets[ledger.General], p.ID, ledger.AmountFromMilli(350))
		applyAuditPlan(t, tx, ticket, err)
		sys := f.meta(t, at+86400)
		sys.ActorUserID = 0
		refund, err := ledger.NewFatFishRefund(sys, p.ID, f.wallets[ledger.General], ledger.AmountFromMilli(350))
		applyAuditPlan(t, tx, refund, err)
		credit, err := ledger.NewAdminGameAdjustment(f.meta(t, at), f.wallets[ledger.Game], f.external[ledger.Game], ledger.AmountFromMilli(710), "game funding")
		applyAuditPlan(t, tx, credit, err)
	})
	query := func(start, end int64) Summary {
		t.Helper()
		data, err := f.service.Summary(f.ctx, f.admin, Filter{Asset: ledger.General, From: start, To: end, Bucket: "day"})
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	check := func() {
		t.Helper()
		g := query(at, at+86400)
		if g.Counterpart == nil || g.Counterpart.Asset != ledger.Game || len(g.Counterpart.Channels) != 1 || g.Counterpart.Channels[0].Metrics.Issued != "710" {
			t.Fatal(g.Counterpart)
		}
		if g.Flows.PlatformIn != "350" || g.Flows.PlatformOut != "0" || *g.Reconciliation.CirculatingOpeningNet != "1000" || *g.Reconciliation.CirculatingClosingNet != "650" {
			t.Fatal(g.Flows, g.Reconciliation)
		}
		u := query(at+86400, at+2*86400)
		if u.Flows.PlatformIn != "0" || u.Flows.PlatformOut != "350" || u.Flows.Issued != "0" || *u.Reconciliation.CirculatingOpeningNet != "650" || *u.Reconciliation.CirculatingClosingNet != "1000" {
			t.Fatal(u.Flows, u.Reconciliation)
		}
		both := query(at, at+2*86400)
		if both.Flows.PlatformIn != "350" || both.Flows.PlatformOut != "350" || both.Inventory.CirculatingNet != "1000" {
			t.Fatal(both)
		}
	}
	check()
	f.project(t)
	check()
	// A period whose physical entries have expired may have one unresolved
	// split. Never fill in its missing amounts with a later known payment.
	if _, err := f.database.Exec("UPDATE economy_audit_buckets SET platform_in=NULL,platform_out=NULL WHERE kind='fatfish_ticket'"); err != nil {
		t.Fatal(err)
	}
	full := query(at-86400, at+2*86400)
	if full.Flows.PlatformIn != "" || full.Flows.PlatformOut != "" || full.Flows.Issued != "1000" || full.Reconciliation.CirculatingOpeningNet != nil || full.Reconciliation.Status != "matched" {
		t.Fatal(full.Flows, full.Reconciliation)
	}
	later := query(at+86400, at+2*86400)
	if later.Flows.PlatformOut != "350" || later.Reconciliation.CirculatingOpeningNet == nil || *later.Reconciliation.CirculatingOpeningNet != "650" {
		t.Fatal(later)
	}
}

func TestGroupBucketsCoalescesWithoutMixingAssetsAndTime(t *testing.T) {
	d := dimension{"settle", "operation", "test"}
	items := []movement{}
	for i := int64(1); i <= 100; i++ {
		items = append(items, movement{seq: i, at: 86400 - 1800 + i%2 - 1, dim: d, amounts: map[ledger.Asset]*measures{
			ledger.General: {platformIn: *big.NewInt(1), count: 1},
			ledger.Game:    {platformOut: *big.NewInt(2), count: 1},
		}})
	}
	all, err := groupBuckets(items, 30)
	if err != nil || len(all) != 8 {
		t.Fatal(len(all), err)
	}
	for k, b := range all {
		start := int64(1)
		if k.start < 86400-1800 {
			start = 2
		}
		amounts := Metrics{"0", "0", "0", "0", "0", "50", "50", "0"}
		if k.asset == ledger.Game {
			amounts.PlatformIn = "0"
			amounts.PlatformOut = "100"
		}
		if b.first != start || b.last != start+98 || b.delta.wire() != amounts {
			t.Fatal(k, b.first, b.last, b.delta.wire())
		}
	}
}
