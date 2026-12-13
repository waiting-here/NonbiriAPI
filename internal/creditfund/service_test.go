package creditfund

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

type adminID int64

func (a adminID) AuthorizeAdmin(_ context.Context, _ *sql.Tx, user int64) error {
	if user != int64(a) {
		return authz.ErrForbidden
	}
	return nil
}

const testTime int64 = 1800000000

func must(t testing.TB, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func testService(t *testing.T) (*Service, int64, func()) {
	t.Helper()
	s, admin, reopen, _, _ := testServiceWithStore(t)
	return s, admin, reopen
}

func testServiceWithStore(t *testing.T) (*Service, int64, func(), *db.Store, *secret.Vault) {
	t.Helper()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	must(t, err)
	t.Cleanup(func() { vault.Close() })
	path := filepath.Join(t.TempDir(), "fund.sqlite")
	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	must(t, err)
	t.Cleanup(func() { store.Close() })
	z := make([]byte, 16)
	r, err := store.DB().Exec("INSERT INTO users(is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES(1,?,?,?,?,?,?,?,?,?,?)", z, z, z, z, z, z, z, z, testTime, testTime)
	must(t, err)
	admin, err := r.LastInsertId()
	must(t, err)
	store.SetManagementCapture(managementlog.CaptureEventID)
	s := New(store.DB(), store.ReadDB(), adminID(admin))
	s.now = func() time.Time { return time.Unix(testTime, 0) }
	return s, admin, func() {
		store.Close()
		var e error
		store, e = db.Open(path, vault)
		must(t, e)
		store.SetManagementCapture(managementlog.CaptureEventID)
		s.db, s.read = store.DB(), store.ReadDB()
	}, store, vault
}

func status(t testing.TB, s *Service, admin int64) Status {
	t.Helper()
	st, err := s.Status(t.Context(), admin)
	must(t, err)
	return st
}

func save(t testing.TB, s *Service, admin int64, c Change) Receipt {
	t.Helper()
	c.Revision = status(t, s, admin).Revision
	key := fmt.Sprintf("local-credit-fund-test-%d", c.Revision)
	receipt, err := s.Change(t.Context(), admin, key, c)
	must(t, err)
	replay, err := s.Change(t.Context(), admin, key, c)
	must(t, err)
	if replay != receipt || receipt.Status.Revision != c.Revision+1 {
		t.Fatalf("receipt mismatch %+v %+v", receipt, replay)
	}
	if _, err = s.Change(t.Context(), admin, key+"-new", c); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale edit %v", err)
	}
	return receipt
}

func cash(action string, asset ledger.Asset, milli string) Change {
	return Change{Action: action, Asset: asset, Amount: milli, Reason: "Community event"}
}
func config(rate int64, cap string) Change {
	return Change{Action: "settings", RetainBP: &rate, Cap: cap}
}

func queue(t testing.TB, s *Service, fees, penalties int64) {
	t.Helper()
	tx, e := s.db.Begin()
	must(t, e)
	defer tx.Rollback()
	must(t, AccrueTx(t.Context(), tx, fees, penalties, testTime))
	must(t, tx.Commit())
}
func reconcile(t testing.TB, s *Service) {
	t.Helper()
	tx, e := s.read.BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	must(t, e)
	defer tx.Rollback()
	must(t, ledger.ValidateRecovery(t.Context(), tx))
	must(t, db.ValidateAssetLedger(t.Context(), tx))
	must(t, db.ValidateAssetBalances(t.Context(), tx))
}

func TestNewReceiptsOnlyAndRollbackAtBatchBoundary(t *testing.T) {
	s, admin, reopen := testService(t)
	ctx := t.Context()
	st := status(t, s, admin)
	if st.RetainBP != 0 || st.Cap != "0" || st.Available != "0" || st.PendingCount != 0 {
		t.Fatal(st)
	}
	// The first 1,000 are already held. Simulate receipts totalling 600 by
	// moving the corresponding amount into the account before queueing.
	save(t, s, admin, cash("issue", ledger.General, "1600"))
	queue(t, s, 500, 100)
	queue(t, s, 0, 0)
	reopen()
	st = status(t, s, admin)
	if st.PlatformGeneral != "1600" || st.PendingCount != 1 || st.NextRetirement != "600" || st.Retired != "0" {
		t.Fatal(st)
	}
	tx, err := s.db.Begin()
	must(t, err)
	must(t, settleTx(ctx, tx, testTime))
	must(t, tx.Rollback())
	if status(t, s, admin) != st {
		t.Fatal("rolled back retirement changed totals")
	}
	// An edit flushes pending receipts at the previous rate.
	st = save(t, s, admin, config(2500, "200")).Status
	if st.PlatformGeneral != "1000" || st.PendingCount != 0 || st.Retired != "600" || st.Penalties != "100" || st.Retained != "0" {
		t.Fatal(st)
	}
	for i := 0; i < 4; i++ {
		queue(t, s, 1, 1)
		must(t, s.settle(ctx))
		must(t, s.settle(ctx))
	}
	st = status(t, s, admin)
	if st.PlatformGeneral != "993" || st.Retired != "607" || st.Penalties != "104" || st.Retained != "1" {
		t.Fatal(st)
	}
	save(t, s, admin, config(10000, "200"))
	queue(t, s, 8, 3)
	must(t, s.settle(ctx))
	st = status(t, s, admin)
	if st.PlatformGeneral != "990" || st.Retired != "610" || st.Penalties != "107" || st.Retained != "9" {
		t.Fatal(st)
	}
	var count int
	must(t, s.db.QueryRow("SELECT COUNT(*) FROM credit_operations WHERE kind='charity_retirement'").Scan(&count))
	if count != 6 {
		t.Fatal(count)
	}
	reconcile(t, s)
}

func TestReturnAtCodeExpiryBeforeSweepAndRestart(t *testing.T) {
	s, admin, reopen := testService(t)
	ctx := t.Context()
	save(t, s, admin, config(0, "1500"))
	save(t, s, admin, cash("deposit", ledger.General, "1500"))
	tx, err := s.db.BeginTx(ctx, nil)
	must(t, err)
	defer tx.Rollback()
	// Larger than a worker batch. One later campaign must stay funded.
	for i := 0; i < 102; i++ {
		id, err := db.GenerateOpaqueID("rw_")
		must(t, err)
		end := testTime + 1
		if i == 101 {
			end++
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO reward_campaigns
 (id,kind,title,rewards,conditions,code,enabled,quota,ends_at,key_hash,request_hash,created_at,updated_at)
 VALUES(?,'code','Gift','[]','{}',?,1,1,?,randomblob(32),randomblob(32),?,?)`, id, fmt.Sprintf("GIFT%d", i), end, testTime, testTime)
		must(t, err)
		must(t, ReserveTx(ctx, tx, id, ledger.AmountFromMilli(10), testTime))
	}
	must(t, tx.Commit())
	if st := status(t, s, admin); st.Reserved != "1020" || st.Available != "480" || st.NextReleaseAt != testTime+1 {
		t.Fatal(st)
	}
	s.now = func() time.Time { return time.Unix(testTime+1, 0) }
	if st := status(t, s, admin); st.Reserved != "10" || st.Available != "1490" || st.NextReleaseAt != testTime+2 {
		t.Fatal(st)
	}
	save(t, s, admin, cash("return", ledger.General, "1490"))
	reopen()
	if st := status(t, s, admin); st.Reserved != "10" || st.Available != "0" || st.Fund != "10" {
		t.Fatal(st)
	}
	reconcile(t, s)
}

func TestDeficitConversionAndAwardLimit(t *testing.T) {
	s, admin, reopen := testService(t)
	ctx := t.Context()
	save(t, s, admin, config(0, "5000"))
	save(t, s, admin, cash("retire", ledger.Game, "500"))
	save(t, s, admin, cash("exchange", ledger.General, "300"))
	save(t, s, admin, cash("deposit", ledger.General, "5000"))
	st := status(t, s, admin)
	if st.PlatformGeneral != "-5300" || st.PlatformGame != "-200" || st.Available != "5000" {
		t.Fatal(st)
	}
	reopen()
	if status(t, s, admin) != st {
		t.Fatal("restart changed treasury")
	}
	for i, c := range []Change{config(33, "4999"), cash("deposit", ledger.General, "1"), cash("return", ledger.General, "5001")} {
		c.Revision = st.Revision
		_, err := s.Change(ctx, admin, fmt.Sprintf("prevent-budget-overflow-%d", i), c)
		if !errors.Is(err, ErrInsufficient) || status(t, s, admin) != st {
			t.Fatal(i, err)
		}
	}
	save(t, s, admin, cash("return", ledger.General, "4000"))
	save(t, s, admin, cash("issue", ledger.Game, "100"))
	st = save(t, s, admin, cash("exchange", ledger.Game, "300")).Status
	if st.PlatformGeneral != "-1000" || st.PlatformGame != "-400" || st.Fund != "1000" {
		t.Fatal(st)
	}
	// Deficits never extend to escrow accounts or shared pools.
	if _, err := s.db.Exec("UPDATE credit_accounts SET balance_sign=-1,balance_mag=nbi_u128(1) WHERE code='charity_reserve'"); err == nil {
		t.Fatal("overdrawn reservation")
	}
	reconcile(t, s)
}

func TestPostedBalanceBounds(t *testing.T) {
	s, admin, _ := testService(t)
	over := new(big.Int).Lsh(big.NewInt(1), 127)
	c := config(0, over.String())
	c.Revision = 1
	if _, err := s.Change(t.Context(), admin, "cannot-store-an-unfillable-cap", c); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	max := over.Sub(over, big.NewInt(1)).String()
	save(t, s, admin, cash("issue", ledger.General, max))
	c = cash("issue", ledger.General, "1")
	c.Revision = 2
	if _, err := s.Change(t.Context(), admin, "cannot-post-an-overflowing-total", c); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	if st := status(t, s, admin); st.PlatformGeneral != max || st.Revision != 2 {
		t.Fatal(st)
	}
}

func TestConcurrentAdminKeyAndAuthority(t *testing.T) {
	s, admin, _ := testService(t)
	ctx := t.Context()
	change := cash("issue", ledger.Game, "23000")
	change.Revision = 1
	key := "a-stable-concurrent-award-key"
	var wg sync.WaitGroup
	var results [5]Receipt
	var errs [5]error
	for i := range results {
		wg.Add(1)
		go func() { defer wg.Done(); results[i], errs[i] = s.Change(ctx, admin, key, change) }()
	}
	wg.Wait()
	for i, r := range results {
		must(t, errs[i])
		if r != results[0] || r.Status.PlatformGame != "23000" {
			t.Fatal(i, r)
		}
	}
	if _, err := s.Change(ctx, admin+1, key, change); !errors.Is(err, authz.ErrForbidden) {
		t.Fatal(err)
	}
	change.Amount = "3"
	if _, err := s.Change(ctx, admin, key, change); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	for _, item := range []struct {
		admin int64
		body  string
		code  int
	}{
		{admin, `{"revision":2,"action":"issue","asset":"game","amount_milli":"13","reason":"event"}`, 200},
		{admin, `{"revision":3,"action":"retire","asset":"game","amount_milli":"-5","reason":"invalid"}`, 400},
		{admin + 1, `{"revision":3,"action":"issue","asset":"game","amount_milli":"13","reason":"event"}`, 403},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, Route, strings.NewReader(item.body)).WithContext(ctx)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", "http-admin-action-test-unique-key")
		s.ServeAdmin(w, r, item.admin)
		if w.Code != item.code {
			t.Fatalf("http %d %s", w.Code, w.Body.String())
		}
	}
	if st := status(t, s, admin); st.PlatformGame != "23013" {
		t.Fatal(st)
	}
	reconcile(t, s)
}

func TestWideSplitAndBatchIndependence(t *testing.T) {
	fees := new(big.Int).Lsh(big.NewInt(1), 106)
	penalty := new(big.Int).Lsh(big.NewInt(1), 90)
	kept, retired, carry := split(fees, penalty, 1234, 0)
	if new(big.Int).Add(kept, retired).Cmp(new(big.Int).Add(fees, penalty)) != 0 || carry < 0 || carry > 9999 {
		t.Fatal(kept, retired, carry)
	}
	k, r, c := split(new(big.Int).Sub(fees, big.NewInt(7)), penalty, 1234, 0)
	k2, r2, c2 := split(big.NewInt(7), new(big.Int), 1234, c)
	if k.Add(k, k2).Cmp(kept) != 0 || r.Add(r, r2).Cmp(retired) != 0 || c2 != carry {
		t.Fatal("batch size changes retention")
	}
}
