package economyaudit

import (
	"database/sql"
	"math/big"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func TestWalletDistributionUsesExactPositiveBalances(t *testing.T) {
	// Rounding up the cohort must include the second-largest wallet. A
	// median need not invent finer units than the ledger can represent.
	amounts := make([]db.U128, 0, 101)
	for n := 100; n > 0; n-- {
		amounts = append(amounts, db.U128{15: byte(n)})
	}
	large := new(big.Int).Lsh(big.NewInt(1), 120)
	var high db.U128
	large.FillBytes(high[:])
	got := walletDistribution(append(amounts, high), 4)
	want := WalletDistribution{"101", "4", "51", "2", new(big.Int).Add(large, big.NewInt(100)).String()}
	if got != want {
		t.Fatal(got, want)
	}
	if got := walletDistribution(nil, 1); got != (WalletDistribution{"0", "1", "0", "0", "0"}) {
		t.Fatal(got)
	}
}

func TestLiveDashboardMatchesDurableTotalsAcrossEdgesAndFilters(t *testing.T) {
	f := newAuditFixture(t)
	// The two windows share a partial hour. The tail includes past, current
	// and future timestamps in nonchronological ledger sequence order.
	filter := Filter{Asset: ledger.General, From: auditNow - 10811, To: auditNow - 11, Bucket: "hour"}
	f.fund(t, 1, filter.From-10801)
	f.fund(t, 3, filter.From-2)
	f.project(t)
	f.fund(t, 2, filter.To-1)
	f.fund(t, 1, filter.From+3600)
	f.fund(t, 1, filter.From-2)
	f.tx(t, func(tx *sql.Tx) {
		platform, err := ledger.CodedAccount(f.ctx, tx, "platform")
		if err != nil {
			t.Fatal(err)
		}
		plan, err := ledger.NewFatFishTicket(f.meta(t, filter.From+7200), f.wallets[ledger.General], platform.ID, ledger.AmountFromMilli(350))
		applyAuditPlan(t, tx, plan, err)
		plan, err = ledger.NewAdminGameAdjustment(f.meta(t, filter.From+7200), f.wallets[ledger.Game], f.external[ledger.Game], ledger.AmountFromMilli(-740), "game debit")
		applyAuditPlan(t, tx, plan, err)
	})
	check := func(filtered Filter) Summary {
		t.Helper()
		summary, err := f.service.Summary(f.ctx, f.admin, filtered)
		if err != nil || summary.Previous == nil || summary.Wallets == nil || summary.Reconciliation.Status != "matched" {
			t.Fatal(summary, err)
		}
		series, err := f.service.Series(f.ctx, f.admin, filtered)
		if err != nil || !reflect.DeepEqual(summary.Trend, &series) {
			t.Fatal(err, series, summary.Trend)
		}
		channels, err := f.service.Channels(f.ctx, f.admin, filtered)
		if err != nil || !reflect.DeepEqual(summary.Channels, channels.Data) {
			t.Fatal(err, channels, summary)
		}
		current := summary.Flows
		previous := summary.Previous
		if previous.From != filtered.From-10800 || previous.To != filtered.From {
			t.Fatal(previous)
		}
		if filtered.Asset == ledger.Game {
			if summary.Wallets.Negative != "1" || summary.Wallets.Positive != "0" || current.Reclaimed != "740" || previous.Flows.Reclaimed != "0" {
				t.Fatal(summary, summary.Wallets)
			}
		} else {
			if *summary.Wallets != (WalletDistribution{"1", "0", "7650", "1", "7650"}) {
				t.Fatal(summary.Wallets)
			}
			r := summary.Reconciliation
			// The second of the two credits posted at To-1 and To belongs
			// to the following interval. It is present in current stock only.
			if r.WalletOpeningNet == nil || *r.WalletOpeningNet != "4000" || r.WalletClosingNet == nil || *r.WalletClosingNet != "6650" || r.IntervalClosingNet == nil || *r.IntervalClosingNet != "7000" {
				t.Fatal("unfiltered wallet stock must follow transfers as well as issuance", r)
			}
			if filtered.Kind == "" {
				if current != (Metrics{"3000", "0", "3000", "350", "350", "4", "350", "0"}) || previous.Flows != (Metrics{"3000", "0", "3000", "0", "0", "3", "0", "0"}) {
					t.Fatal(current, previous.Flows)
				}
			} else if current != (Metrics{"0", "0", "0", "350", "350", "1", "350", "0"}) || previous.Flows != zeroMetrics() {
				t.Fatal(current, previous.Flows)
			}
		}
		return summary
	}
	filters := []Filter{filter, filter, filter}
	filters[1].Kind, filters[1].Channel = "fatfish_ticket", "fat_fish"
	filters[2].Asset = ledger.Game
	var before []Summary
	for _, q := range filters {
		before = append(before, check(q))
	}
	f.project(t)
	for i, q := range filters {
		if after := check(q); !reflect.DeepEqual(before[i], after) {
			t.Fatalf("query %d changed after the projector caught up: %+v vs %+v", i, before[i], after)
		}
	}
	// Incomplete history is not an implicit zero comparison.
	filter.From -= 3600
	summary, err := f.service.Summary(f.ctx, f.admin, filter)
	if err != nil || summary.Previous != nil {
		t.Fatal(summary, err)
	}
}

func TestDuelChannelQueriesAgreeWithProjection(t *testing.T) {
	f := newAuditFixture(t)
	for _, kind := range []ledger.Kind{ledger.KindAITicket, ledger.KindAITerminal, ledger.KindDuelQueueReserve, ledger.KindDuelTerminal} {
		for _, prefix := range []string{"gwt_", "lik_", "bid_", "gwtq_", "bidq_", "likq_", "other_", "gwt_short"} {
			id := prefix + strings.Repeat("A", 22)
			c := ledger.ClassifyForAudit(kind, id)
			for _, channel := range []string{"gwent", "likes", "bidding", "unclassified"} {
				sqlPart := operationChannelCondition(Filter{Kind: string(kind), Channel: channel}, "source_id")
				var matched bool
				if err := f.database.QueryRow("SELECT (1"+sqlPart+") FROM (SELECT ? AS source_id)", id).Scan(&matched); err != nil || matched != (c.Channel == channel) {
					t.Fatal(kind, prefix, channel, matched, c, err)
				}
			}
		}
	}
}
