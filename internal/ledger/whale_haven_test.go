package ledger

import (
	"errors"
	"testing"
)

func TestWhaleFeedPurchaseRequiresPositiveBalancedPayment(t *testing.T) {
	meta := Meta{mustLedgerID(t, "op_"), 1, ledgerTestNow}
	wallets, platforms := AccountPair{1, 2}, AccountPair{3, 4}
	for _, payment := range []Payment{{}, {Game: AmountFromMilli(-1), General: AmountFromMilli(10)}} {
		if _, err := NewWhaleFeedPurchase(meta, wallets, platforms, payment); !errors.Is(err, ErrInvalidPlan) {
			t.Fatalf("invalid payment %+v: %v", payment, err)
		}
	}
}
