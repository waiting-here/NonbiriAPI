package economyaudit

import (
	"database/sql"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"math/big"
	"strconv"
	"testing"
)

func TestGameStakesAndPrizesHaveIndependentGrossFlows(t *testing.T) {
	e := func(kind string, delta int64) posting { return posting{ledger.General, kind, big.NewInt(delta)} }
	for _, kind := range []ledger.Kind{ledger.KindFishingPayout, ledger.KindBlackjackPayout} {
		for _, prize := range []int64{0, 30, 100, 130} {
			cut := min(prize/10, int64(10))
			rows, err := classifyPostings(kind, []posting{e("reserve", -100), e("user", prize-cut), e("platform", cut), e("external", 100-prize),
				{ledger.Game, "reserve", big.NewInt(-50)}, {ledger.Game, "external", big.NewInt(50)}})
			if err != nil {
				t.Fatal(err)
			}
			m, g := rows[ledger.General], rows[ledger.Game]
			if m.issued.Int64() != prize || m.reclaimed.Int64() != 100 || m.transfer.Sign() != 0 || m.circulatingDelta().Int64() != prize-cut-100 || g.issued.Sign() != 0 || g.reclaimed.Int64() != 50 {
				t.Fatal(kind, prize, m.wire(), g.wire())
			}
		}
	}
	old, err := classifyPostings(ledger.KindFishingSettle, []posting{e("reserve", -100), e("user", 117), e("platform", 113), e("external", -130)})
	if err != nil || old[ledger.General].reclaimed.Sign() != 0 || old[ledger.General].transfer.Int64() != 100 {
		t.Fatal("historical flow changed", err)
	}
}

func TestTreasuryDeficitAndRetirementAreNeutralInCirculation(t *testing.T) {
	f := newAuditFixture(t)
	f.fund(t, 1, auditNow-5)
	f.tx(t, func(tx *sql.Tx) {
		p, err := ledger.CodedAccount(f.ctx, tx, "platform")
		if err != nil {
			t.Fatal(err)
		}
		meta := f.meta(t, auditNow-4)
		meta.ActorUserID = f.admin
		adjustment, e := ledger.NewPlatformAdjustment(meta, p.ID, f.external[ledger.General], ledger.General, ledger.AmountFromMilli(-1500), "Festival reserve")
		applyAuditPlan(t, tx, adjustment, e)
		ticket, e := ledger.NewFatFishTicket(f.meta(t, auditNow-3), f.wallets[ledger.General], p.ID, ledger.AmountFromMilli(300))
		applyAuditPlan(t, tx, ticket, e)
		meta = f.meta(t, auditNow-2)
		meta.ActorUserID = 0
		retirement, e := ledger.NewCharityRetirement(meta, p.ID, f.external[ledger.General], ledger.AmountFromMilli(150), "batch")
		applyAuditPlan(t, tx, retirement, e)
	})
	filter := auditFilter(ledger.General)
	for i := 0; i < 2; i++ {
		if i == 1 {
			f.project(t)
		}
		s, e := f.service.Summary(f.ctx, f.admin, filter)
		if e != nil {
			t.Fatal(e)
		}
		if s.Inventory.NegativePlatform != "1350" || s.Inventory.CirculatingNet != "700" || s.Inventory.Net != "-650" || s.Flows.PlatformIn != "300" || s.Flows.PlatformOut != "1650" || s.Reconciliation.Status != "matched" {
			t.Fatal(s.Inventory, s.Flows, s.Reconciliation)
		}
	}
	items, e := f.service.Operations(f.ctx, f.admin, filter)
	if e != nil {
		t.Fatal(e)
	}
	if len(items.Data) != 4 || items.Data[0].Note != "batch" || items.Data[2].Note != "Festival reserve" || items.Data[2].AdminID != strconv.FormatInt(f.admin, 10) || items.Data[3].Note != "" {
		t.Fatal("unexpected note coverage", items.Data)
	}
}
