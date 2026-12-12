// Package fundtest provisions synthetic award funds for service tests.
package fundtest

import (
	"database/sql"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"math/big"
	"testing"
)

// Fund adds milli to a test fund and raises the cap by that amount.
func Fund(t testing.TB, tx *sql.Tx, milli, at int64) {
	t.Helper()
	ctx := t.Context()
	var admin int64
	if err := tx.QueryRowContext(ctx, "SELECT id FROM users WHERE is_admin=1 LIMIT 1").Scan(&admin); err != nil {
		t.Fatal(err)
	}
	var account sql.NullInt64
	var capRaw []byte
	if err := tx.QueryRowContext(ctx, "SELECT account_id,cap_milli FROM credit_fund WHERE id=1").Scan(&account, &capRaw); err != nil {
		t.Fatal(err)
	}
	if !account.Valid {
		id, err := db.GenerateOpaqueID("pol_")
		if err != nil {
			t.Fatal(err)
		}
		a, err := ledger.CreatePoolAccount(ctx, tx, id, at)
		if err != nil {
			t.Fatal(err)
		}
		account.Int64 = a.ID
		if _, err = tx.ExecContext(ctx, "UPDATE credit_fund SET account_id=?,pool_id=? WHERE id=1", a.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	cap, err := db.U128FromBig(new(big.Int).Add(new(big.Int).SetBytes(capRaw), big.NewInt(milli)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.ExecContext(ctx, "UPDATE credit_fund SET cap_milli=? WHERE id=1", db.EncodeU128(cap)); err != nil {
		t.Fatal(err)
	}
	external, err := ledger.CodedAccount(ctx, tx, "external")
	if err != nil {
		t.Fatal(err)
	}
	id, err := db.GenerateOpaqueID("op_")
	if err != nil {
		t.Fatal(err)
	}
	p, err := ledger.NewAdminPoolAdjustment(ledger.Meta{OperationID: id, ActorUserID: admin, CreatedAt: at}, account.Int64, external.ID, ledger.AmountFromMilli(milli), "Test campaign fund")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = ledger.Apply(ctx, tx, p); err != nil {
		t.Fatal(err)
	}
}
