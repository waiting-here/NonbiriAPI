package attendance

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/limitedactivities"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/rewardasset"
	"github.com/waiting-here/NonbiriAPI/internal/rewards"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

type authority struct {
	admin       int64
	maintenance atomic.Bool
}

func (a *authority) AuthorizeAdmin(_ context.Context, _ *sql.Tx, user int64) error {
	if user != a.admin {
		return authz.ErrForbidden
	}
	return nil
}
func (a *authority) AuthorizeUserMutation(ctx context.Context, tx *sql.Tx, user int64) error {
	var alive bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND is_admin=0 AND is_banned=0 AND NOT EXISTS(SELECT 1 FROM user_deletion_markers WHERE user_id=users.id))", user).Scan(&alive); err != nil {
		return err
	}
	if !alive {
		return authz.ErrForbidden
	}
	return nil
}
func (a *authority) AuthorizeUserActivity(context.Context, *sql.Tx, int64) error {
	if a.maintenance.Load() {
		return maintenance.ErrMaintenanceOn
	}
	return nil
}

type fixture struct {
	store              *db.Store
	s                  *Service
	a                  *authority
	admin, user, other int64
	now, keys          atomic.Int64
}

func setup(t *testing.T) *fixture {
	t.Helper()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { vault.Close() })
	path := filepath.Join(t.TempDir(), "attendance.sqlite")
	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	f := &fixture{store: store}
	f.now.Store(time.Date(2028, 2, 26, 12, 0, 0, 0, time.UTC).Unix())
	f.admin = f.add(t, true)
	f.user = f.add(t, false)
	f.other = f.add(t, false)
	f.a = &authority{admin: f.admin}
	f.exec(t, "INSERT INTO site_config(key,value,updated_at) VALUES('site_timezone_offset_minutes','480',0) ON CONFLICT(key) DO UPDATE SET value='480'")
	f.exec(t, "UPDATE site_config SET value='1' WHERE key='activities_enabled'")
	f.s, err = New(Config{Database: store.DB(), ReadDatabase: store.ReadDB(), Users: f.a, Admins: f.a, Gate: f.a, Keys: vault, Now: func() time.Time { return time.Unix(f.now.Load(), 0) }})
	if err != nil {
		t.Fatal(err)
	}
	return f
}
func (f *fixture) add(t *testing.T, admin bool) int64 {
	t.Helper()
	z := make([]byte, 16)
	r, err := f.store.DB().Exec("INSERT INTO users(is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)", admin, z, z, z, z, z, z, z, z, f.now.Load(), f.now.Load())
	if err != nil {
		t.Fatal(err)
	}
	id, err := r.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	tx, err := f.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, asset := range []ledger.Asset{ledger.General, ledger.Game} {
		if _, err = ledger.CreateUserAssetAccount(t.Context(), tx, id, asset, f.now.Load()); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return id
}
func (f *fixture) key() string { return fmt.Sprintf("attendance-request-%022d", f.keys.Add(1)) }
func (f *fixture) exec(t *testing.T, q string, args ...any) {
	t.Helper()
	if _, err := f.store.DB().Exec(q, args...); err != nil {
		t.Fatal(err)
	}
}
func (f *fixture) count(t *testing.T, q string, args ...any) int {
	t.Helper()
	var n int
	if err := f.store.DB().QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
func (f *fixture) balance(t *testing.T, asset ledger.Asset) string {
	t.Helper()
	tx, err := f.store.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	a, err := ledger.UserAssetAccount(t.Context(), tx, f.user, asset)
	if err != nil {
		t.Fatal(err)
	}
	return a.Balance.Decimal()
}
func input(mode string) Input {
	return Input{Title: "Daily rewards", Description: "Join each day", StartDate: "2028-02-27", EndDate: "2028-03-05", Mode: mode, Published: true, Tiers: []TierInput{{Days: 1, Rewards: []rewardasset.Item{{Asset: "general", Quantity: "2"}}}, {Days: 3, Rewards: []rewardasset.Item{{Asset: "general", Quantity: "3"}, {Asset: "game", Quantity: "4"}}}}}
}
func (f *fixture) create(t *testing.T, in Input) Period {
	t.Helper()
	p, err := f.s.Create(t.Context(), f.admin, f.key(), in)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
func (f *fixture) sign(t *testing.T, p Period) SignInResult {
	t.Helper()
	out, err := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), p.TimezoneOffsetMinutes)})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestAutomaticAwardsIndependentPeriodsAndBestStreak(t *testing.T) {
	f := setup(t)
	cumulative := f.create(t, input("cumulative"))
	consecutive := f.create(t, input("consecutive"))
	f.now.Store(cumulative.startsAt)
	for _, p := range []Period{cumulative, consecutive} {
		r := f.sign(t, p)
		if len(r.Awards) != 1 || r.Awards[0].Days != 1 || r.Period.TotalDays != 1 {
			t.Fatal(r)
		}
	}
	f.now.Add(86400)
	r := f.sign(t, cumulative)
	if len(r.Awards) != 0 {
		t.Fatal(r)
	}
	f.now.Add(86400)
	r = f.sign(t, cumulative)
	if r.Period.TotalDays != 3 || !r.Period.RewardsComplete || r.Period.CanSignIn || len(r.Awards) != 1 || len(r.Awards[0].Results) != 2 {
		t.Fatal(r)
	}
	r = f.sign(t, consecutive)
	if r.Period.TotalDays != 2 || r.Period.CurrentStreak != 1 || r.Period.BestStreak != 1 || len(r.Awards) != 0 {
		t.Fatal("broken streak", r)
	}
	f.now.Add(86400)
	if _, err := f.s.SignIn(t.Context(), f.user, cumulative.ID, f.key(), SignInInput{siteDate(f.now.Load(), 480)}); !errors.Is(err, ErrConflict) {
		t.Fatal("completed cumulative period accepted another sign-in", err)
	}
	f.sign(t, consecutive)
	f.now.Add(86400)
	r = f.sign(t, consecutive)
	if r.Period.BestStreak != 3 || r.Period.TotalDays != 4 || !r.Period.RewardsComplete || r.Period.CanSignIn || len(r.Awards) != 1 || r.Awards[0].Days != 3 {
		t.Fatal(r)
	}
	f.now.Add(2 * 86400)
	if _, err := f.s.SignIn(t.Context(), f.user, consecutive.ID, f.key(), SignInInput{siteDate(f.now.Load(), 480)}); !errors.Is(err, ErrConflict) {
		t.Fatal("completed consecutive period reopened after a missed day", err)
	}
	receipt, err := f.s.SignIn(t.Context(), f.user, consecutive.ID, f.key(), SignInInput{r.SiteDate})
	if err != nil || !receipt.AlreadySigned || !reflect.DeepEqual(receipt.Awards, r.Awards) ||
		receipt.Period.TotalDays != 4 || receipt.Period.CurrentStreak != 0 || receipt.Period.EligibleDays != 3 ||
		!receipt.Period.RewardsComplete || receipt.Period.CanSignIn {
		t.Fatal("the final daily receipt or earned progress changed after a missed day", receipt, err)
	}
	if n := f.count(t, "SELECT count(*) FROM attendance_sign_ins WHERE user_id=?", f.user); n != 7 {
		t.Fatal("completed periods gained new sign-in records", n)
	}
	if f.balance(t, ledger.General) != "10000" || f.balance(t, ledger.Game) != "8000" {
		t.Fatal("bundle delivery differs", f.balance(t, ledger.General), f.balance(t, ledger.Game))
	}
	if f.count(t, "SELECT count(*) FROM checkins") != 0 {
		t.Fatal("period attendance changed daily check-in")
	}
	future := input("cumulative")
	future.StartDate = siteDate(f.now.Load()+86400, 480)
	future.EndDate = siteDate(f.now.Load()+8*86400, 480)
	f.create(t, future)
	page, err := f.s.List(t.Context(), f.user, false, 1, 1)
	if err != nil || page.Total != 3 || len(page.Items) != 1 || page.Items[0].Status != "active" {
		t.Fatal("upcoming period displaced ongoing attendance", page, err)
	}
}

func TestSignInRetryAcrossMidnightAndConcurrentAward(t *testing.T) {
	f := setup(t)
	p := f.create(t, input("cumulative"))
	f.now.Store(p.startsAt + 86390)
	key, date := f.key(), siteDate(f.now.Load(), p.TimezoneOffsetMinutes)
	first, err := f.s.SignIn(t.Context(), f.user, p.ID, key, SignInInput{date})
	if err != nil {
		t.Fatal(err)
	}
	f.now.Add(20)
	replay, err := f.s.SignIn(t.Context(), f.user, p.ID, key, SignInInput{date})
	if err != nil || !reflect.DeepEqual(first.SignInReceipt, replay.SignInReceipt) || replay.Period.SignedToday {
		t.Fatal(replay, err)
	}
	retry, err := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{date})
	if err != nil || !retry.AlreadySigned || retry.SignedAt != first.SignedAt {
		t.Fatal(retry, err)
	}
	if _, err = f.s.SignIn(t.Context(), f.user, p.ID, key, SignInInput{siteDate(f.now.Load(), 480)}); !errors.Is(err, ErrConflict) {
		t.Fatal("key accepted a new date", err)
	}
	var wg sync.WaitGroup
	failures := make(chan error, 12)
	for range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, e := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), 480)})
			if e != nil {
				failures <- e
			} else if r.Period.TotalDays != 2 || len(r.Awards) != 0 {
				failures <- fmt.Errorf("unexpected concurrent result: %+v", r)
			}
		}()
	}
	wg.Wait()
	close(failures)
	for e := range failures {
		t.Error(e)
	}
	if f.count(t, "SELECT count(*) FROM attendance_sign_ins WHERE user_id=?", f.user) != 2 || f.count(t, "SELECT count(*) FROM attendance_awards WHERE user_id=?", f.user) != 1 || f.balance(t, ledger.General) != "2000" {
		t.Fatal("retry produced duplicate facts")
	}
	other, err := f.s.SignIn(t.Context(), f.other, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), 480)})
	if err != nil || other.Period.TotalDays != 1 || len(other.Awards) != 1 {
		t.Fatal("another user's progress leaked", other, err)
	}
	f.now.Add(86400)
	date = siteDate(f.now.Load(), 480)
	var winners atomic.Int64
	failures = make(chan error, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, e := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{date})
			if e != nil {
				failures <- e
			} else if !r.Period.RewardsComplete || r.Period.CanSignIn || len(r.Awards) != 1 {
				failures <- fmt.Errorf("threshold sign-in did not return a completed receipt: %+v", r)
			} else if !r.AlreadySigned {
				winners.Add(1)
			}
		}()
	}
	wg.Wait()
	close(failures)
	for e := range failures {
		t.Error(e)
	}
	if winners.Load() != 1 || f.count(t, "SELECT count(*) FROM attendance_awards WHERE user_id=?", f.user) != 2 || f.balance(t, ledger.Game) != "4000" {
		t.Fatal("concurrent threshold delivered twice", winners.Load())
	}
}

func TestRewardBundleCapacityRollsBackSignInAndCanRetry(t *testing.T) {
	f := setup(t)
	in := input("cumulative")
	in.Tiers = []TierInput{{Days: 1, Rewards: []rewardasset.Item{{Asset: "general", Quantity: "1"}, {Asset: "gacha:limited", Quantity: "1"}}}}
	p := f.create(t, in)
	f.now.Store(p.startsAt)
	f.exec(t, "INSERT INTO gacha_profiles(user_id,limited,month,entered_at,updated_at) VALUES(?,9007199254740991,'2028-02',1,1)", f.user)
	key := f.key()
	date := siteDate(f.now.Load(), 480)
	if _, err := f.s.SignIn(t.Context(), f.user, p.ID, key, SignInInput{date}); !errors.Is(err, rewards.ErrCapacity) {
		t.Fatal(err)
	}
	for _, table := range []string{"attendance_progress", "attendance_sign_ins", "attendance_awards"} {
		if f.count(t, "SELECT count(*) FROM "+table) != 0 {
			t.Fatal("failed delivery persisted", table)
		}
	}
	if f.balance(t, ledger.General) != "0" || f.count(t, "SELECT count(*) FROM idempotency_records WHERE scope='activity'") != 0 {
		t.Fatal("partial bundle or failed replay committed")
	}
	page, err := f.s.List(t.Context(), f.user, false, 1, 20)
	if err != nil || len(page.Items) != 1 || !page.Items[0].CanSignIn || page.Items[0].RewardsComplete {
		t.Fatal("failed final reward locked the period", page, err)
	}
	f.exec(t, "UPDATE gacha_profiles SET limited=0 WHERE user_id=?", f.user)
	r, err := f.s.SignIn(t.Context(), f.user, p.ID, key, SignInInput{date})
	if err != nil || !r.Period.RewardsComplete || r.Period.CanSignIn || len(r.Awards) != 1 || f.balance(t, ledger.General) != "1000" {
		t.Fatal(r, err)
	}
}

func TestCalendarBoundariesLeapDayAndTimezoneFreeze(t *testing.T) {
	for _, offset := range []int{-720, 0, 330, 840} {
		t.Run(fmt.Sprint(offset), func(t *testing.T) {
			f := setup(t)
			f.exec(t, "UPDATE site_config SET value=? WHERE key='site_timezone_offset_minutes'", fmt.Sprint(offset))
			in := input("consecutive")
			in.StartDate = "2028-02-28"
			in.EndDate = "2028-03-01"
			p := f.create(t, in)
			if err := f.store.SetSiteTimezoneOffsetMinutes(0); !errors.Is(err, db.ErrConflict) {
				t.Fatal("period did not freeze timezone", err)
			}
			f.now.Store(p.startsAt - 1)
			if _, err := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), offset)}); !errors.Is(err, ErrClosed) {
				t.Fatal(err)
			}
			for day := range 3 {
				f.now.Store(p.startsAt + int64(day)*86400)
				r := f.sign(t, p)
				if r.Period.CurrentStreak != day+1 {
					t.Fatal(r)
				}
				if day == 1 && r.SiteDate != "2028-02-29" {
					t.Fatal("leap day", r)
				}
			}
			f.now.Store(p.endsAt)
			if _, err := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), offset)}); !errors.Is(err, ErrClosed) {
				t.Fatal("end was inclusive", err)
			}
		})
	}
}

func TestPeriodEditingPermissionsAndReaderIsolation(t *testing.T) {
	f := setup(t)
	in := input("cumulative")
	invalid := in
	invalid.StartDate = siteDate(f.now.Load(), 480)
	if _, err := f.s.Create(t.Context(), f.admin, f.key(), invalid); !errors.Is(err, ErrInvalid) {
		t.Fatal("same-day start", err)
	}
	invalid = in
	invalid.EndDate = invalid.StartDate
	if _, err := f.s.Create(t.Context(), f.admin, f.key(), invalid); !errors.Is(err, ErrInvalid) {
		t.Fatal("unreachable tier", err)
	}
	if _, err := f.s.Create(t.Context(), f.user, f.key(), in); !errors.Is(err, authz.ErrForbidden) {
		t.Fatal("nonadmin configured period", err)
	}
	p := f.create(t, in)
	draft := in
	draft.Published = false
	f.create(t, draft)
	writer, err := f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	page, err := f.s.List(ctx, f.user, false, 1, 1)
	if err != nil || page.Total != 1 || len(page.Items) != 1 {
		t.Fatal(page, err)
	}
	admin, err := f.s.List(ctx, f.admin, true, 2, 1)
	if err != nil || admin.Total != 2 || len(admin.Items) != 1 {
		t.Fatal(admin, err)
	}
	if err = writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	f.now.Store(p.startsAt)
	f.sign(t, p)
	edit := Edit{Input: in, ExpectedRevision: p.Revision}
	edit.Title = "Updated title"
	edit.Description = "Changed\r\ncopy"
	updated, err := f.s.Update(t.Context(), f.admin, p.ID, f.key(), edit)
	if err != nil || updated.ConfigEditable || updated.Description != "Changed\ncopy" {
		t.Fatal(updated, err)
	}
	edit.ExpectedRevision = updated.Revision
	edit.Tiers = append([]TierInput(nil), in.Tiers...)
	edit.Tiers[0].Days = 2
	if _, err = f.s.Update(t.Context(), f.admin, p.ID, f.key(), edit); !errors.Is(err, ErrConflict) {
		t.Fatal("reward rights rewritten", err)
	}
	f.a.maintenance.Store(true)
	page, err = f.s.List(t.Context(), f.user, false, 1, 20)
	if err != nil || page.Available || page.UnavailableReason != "maintenance" {
		t.Fatal(page, err)
	}
	f.a.maintenance.Store(false)
	f.exec(t, "UPDATE site_config SET value='0' WHERE key='activities_enabled'")
	page, err = f.s.List(t.Context(), f.user, false, 1, 20)
	if err != nil || page.Available || page.Items[0].CanSignIn {
		t.Fatal(page, err)
	}
	if _, err = f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), 480)}); !errors.Is(err, ErrClosed) {
		t.Fatal(err)
	}
}

func TestExportAndDeletionSerializeAgainstSignIn(t *testing.T) {
	f := setup(t)
	p := f.create(t, input("cumulative"))
	f.now.Store(p.startsAt)
	f.sign(t, p)
	tx, err := f.store.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	out, err := f.s.ExportUserTx(t.Context(), tx, f.user, f.now.Load(), 10)
	if err != nil || len(out.SignIns) != 1 || len(out.Periods) != 1 || !out.Periods[0].Tiers[0].Awarded {
		t.Fatal(out, err)
	}
	other, err := f.s.ExportUserTx(t.Context(), tx, f.other, f.now.Load(), 10)
	if err != nil || len(other.SignIns) != 0 {
		t.Fatal(other, err)
	}
	tx.Rollback()
	f.now.Add(86400)
	f.sign(t, p)
	limited, err := f.store.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.s.ExportUserTx(t.Context(), limited, f.user, f.now.Load(), 1); !errors.Is(err, ErrExportLimit) {
		t.Fatal("export silently truncated attendance", err)
	}
	limited.Rollback()
	deletion, err := f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer deletion.Rollback()
	if _, err = deletion.ExecContext(t.Context(), "INSERT INTO user_deletion_markers(user_id) VALUES(?)", f.user); err != nil {
		t.Fatal(err)
	}
	if err = DeleteUserTx(t.Context(), deletion, f.user); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, e := f.s.SignIn(t.Context(), f.user, p.ID, f.key(), SignInInput{siteDate(f.now.Load(), 480)})
		done <- e
	}()
	if err = deletion.Commit(); err != nil {
		t.Fatal(err)
	}
	if err = <-done; !errors.Is(err, authz.ErrForbidden) {
		t.Fatal("late sign-in survived deletion", err)
	}
	for _, table := range []string{"attendance_progress", "attendance_sign_ins", "attendance_awards"} {
		if f.count(t, "SELECT count(*) FROM "+table+" WHERE user_id=?", f.user) != 0 {
			t.Fatal("retained deleted account", table)
		}
	}
	if f.count(t, "SELECT count(*) FROM idempotency_records WHERE scope='activity'") != 0 {
		t.Fatal("deleted user's replay remained")
	}
}

func TestLargePeriodConfigurationReplayKeepsCompactReceipts(t *testing.T) {
	f := setup(t)
	in := input("cumulative")
	in.Description = strings.Repeat("文", 2000)
	in.EndDate = "2029-02-26"
	in.Tiers = nil
	for day := 1; day <= MaxTiers; day++ {
		items := []rewardasset.Item{{Asset: "general", Quantity: "9000000000000"}, {Asset: "game", Quantity: "9000000000000"}}
		if day <= 292 {
			items = append(items, rewardasset.Item{Asset: "sketch_paper", Quantity: "9000000000000"})
		}
		in.Tiers = append(in.Tiers, TierInput{Days: day, Rewards: items})
	}
	key := f.key()
	p, err := f.s.Create(t.Context(), f.admin, key, in)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(p)
	if err != nil || len(raw) <= idempotency.MaxResponseBytes {
		t.Fatal("fixture must exceed the shared replay body budget", len(raw), err)
	}
	replay, err := f.s.Create(t.Context(), f.admin, key, in)
	if err != nil || replay.ID != p.ID || len(replay.Tiers) != MaxTiers {
		t.Fatal("large create replay", replay.ID, err)
	}
	edit := Edit{Input: in, ExpectedRevision: p.Revision}
	edit.Title = "Edited future period"
	editKey := f.key()
	updated, err := f.s.Update(t.Context(), f.admin, p.ID, editKey, edit)
	if err != nil || updated.Revision != p.Revision+1 {
		t.Fatal(updated.Revision, err)
	}
	updated, err = f.s.Update(t.Context(), f.admin, p.ID, editKey, edit)
	if err != nil || updated.Revision != p.Revision+1 {
		t.Fatal("edit replay repeated configuration", updated.Revision, err)
	}
	edit.Title = "Conflicting request"
	if _, err = f.s.Update(t.Context(), f.admin, p.ID, editKey, edit); !errors.Is(err, ErrConflict) {
		t.Fatal("changed body reused a replay key", err)
	}
}

type routeCapture struct {
	users  map[string]limitedactivities.AuthorizedUserHandler
	admins map[string]limitedactivities.AuthorizedAdminHandler
}

func (rc *routeCapture) RegisterUserRoute(method, path string, h limitedactivities.AuthorizedUserHandler) error {
	rc.users[method+" "+path] = h
	return nil
}
func (rc *routeCapture) RegisterAdminRoute(method, path string, h limitedactivities.AuthorizedAdminHandler) error {
	rc.admins[method+" "+path] = h
	return nil
}

func TestListFilterPushdownAndLightweightEntry(t *testing.T) {
	f := setup(t)
	// Period A: 2028-02-27 .. 2028-02-28 (2 days, 1-day tier so rewards_complete after 1 sign-in).
	inA := input("cumulative")
	inA.Title = "Alpha Short"
	inA.StartDate = "2028-02-27"
	inA.EndDate = "2028-02-28"
	inA.Tiers = []TierInput{{Days: 1, Rewards: []rewardasset.Item{{Asset: "general", Quantity: "1"}}}}
	pA := f.create(t, inA)

	// Period B: 2028-02-28 .. 2028-03-05 (overlapping, later start_date -> FirstTitle when both signable).
	inB := input("cumulative")
	inB.Title = "Beta Overlap"
	inB.StartDate = "2028-02-28"
	inB.EndDate = "2028-03-05"
	pB := f.create(t, inB)

	// Draft period (unpublished) and FarUpcoming period.
	inDraft := input("cumulative")
	inDraft.Title = "Draft Unpublished"
	inDraft.StartDate = "2028-02-28"
	inDraft.EndDate = "2028-03-05"
	inDraft.Published = false
	f.create(t, inDraft)

	inUp := input("cumulative")
	inUp.Title = "Gamma Upcoming"
	inUp.StartDate = "2028-03-10"
	inUp.EndDate = "2028-03-15"
	f.create(t, inUp)

	// On 2028-02-28 (both pA and pB active, neither signed yet):
	f.now.Store(pB.startsAt)
	entry, err := f.s.Entry(t.Context(), f.user)
	if err != nil {
		t.Fatal(err)
	}
	if !entry.Enabled || entry.SignableCount != 2 || entry.FirstTitle != "Beta Overlap" || entry.TimezoneOffsetMinutes != 480 {
		t.Fatalf("unexpected entry with two overlapping active periods: %+v", entry)
	}

	// Sign pB today -> SignableCount becomes 1 (only pA left today), FirstTitle="Alpha Short".
	f.sign(t, pB)
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || entry.SignableCount != 1 || entry.FirstTitle != "Alpha Short" {
		t.Fatalf("after signing pB: %+v, err=%v", entry, err)
	}

	// Sign pA today (which also completes all tiers of pA -> rewards_complete=true!).
	rA := f.sign(t, pA)
	if !rA.Period.RewardsComplete {
		t.Fatalf("expected pA rewards_complete, got %+v", rA.Period)
	}
	entry, err = f.s.Entry(t.Context(), f.user)
	if err != nil || !entry.Enabled || entry.SignableCount != 0 || entry.FirstTitle != "" {
		t.Fatalf("after signing all today: %+v, err=%v", entry, err)
	}

	// One second BEFORE pA ends (2028-02-28 23:59:59 site time -> pA.endsAt - 1):
	// Even if pA weren't signed today, let's check f.other who has NOT signed pA or pB!
	f.now.Store(pA.endsAt - 1)
	otherEntryBefore, err := f.s.Entry(t.Context(), f.other)
	if err != nil || otherEntryBefore.SignableCount != 2 {
		t.Fatalf("one second before pA ends, expected 2 signable for other user, got %+v, err=%v", otherEntryBefore, err)
	}
	// f.user on next day if pA had another day: test rewards_complete exclusion by creating a 2-day period with 1-day tier signed yesterday!
	// Wait: let's check at exact pA.endsAt (2028-02-29 00:00:00 site time):
	// pA is now ended (ends_at <= at), while pB is on day 2 (f.user signed pB yesterday, NOT today, and pB has 3-day tier remaining!).
	f.now.Store(pA.endsAt)
	otherEntryAtEnd, err := f.s.Entry(t.Context(), f.other)
	if err != nil || otherEntryAtEnd.SignableCount != 1 || otherEntryAtEnd.FirstTitle != "Beta Overlap" {
		t.Fatalf("at exact pA.endsAt, expected pA excluded from Entry, got %+v, err=%v", otherEntryAtEnd, err)
	}
	userEntryDay2, err := f.s.Entry(t.Context(), f.user)
	if err != nil || userEntryDay2.SignableCount != 1 || userEntryDay2.FirstTitle != "Beta Overlap" {
		t.Fatalf("day 2 user entry wrong: %+v, err=%v", userEntryDay2, err)
	}

	// Verify user List hides ended pA (only active pB + upcoming Gamma = 2 items, active pB ordered before upcoming Gamma).
	uPage, err := f.s.List(t.Context(), f.user, false, 1, 20)
	if err != nil || uPage.Total != 2 || len(uPage.Items) != 2 || uPage.Items[0].ID != pB.ID || uPage.Items[0].Status != "active" || uPage.Items[1].Status != "upcoming" {
		t.Fatalf("user list failed to exclude ended period or order active first: %+v, err=%v", uPage, err)
	}

	// Verify rewards_complete on a still-active period excludes it from Entry on subsequent days!
	// Complete pB for f.user (sign day 2 and day 3 of pB while pB still runs until day 7).
	f.sign(t, pB)
	f.now.Add(86400)
	rB3 := f.sign(t, pB)
	if !rB3.Period.RewardsComplete {
		t.Fatalf("expected pB rewards_complete on day 3, got %+v", rB3.Period)
	}
	// Advance to day 4 (pB is still active and NOT signed today, but rewards_complete == true).
	f.now.Add(86400)
	userEntryAfterComplete, err := f.s.Entry(t.Context(), f.user)
	if err != nil || !userEntryAfterComplete.Enabled || userEntryAfterComplete.SignableCount != 0 || userEntryAfterComplete.FirstTitle != "" {
		t.Fatalf("expected rewards_complete active period excluded from Entry, got %+v, err=%v", userEntryAfterComplete, err)
	}

	// Disabled / Maintenance checks on Entry.
	f.a.maintenance.Store(true)
	mEntry, err := f.s.Entry(t.Context(), f.other)
	if err != nil || mEntry.Enabled || mEntry.SignableCount != 0 || mEntry.FirstTitle != "" {
		t.Fatalf("maintenance entry wrong: %+v, err=%v", mEntry, err)
	}
	f.a.maintenance.Store(false)
	f.exec(t, "UPDATE site_config SET value='0' WHERE key='activities_enabled'")
	dEntry, err := f.s.Entry(t.Context(), f.other)
	if err != nil || dEntry.Enabled || dEntry.SignableCount != 0 || dEntry.FirstTitle != "" {
		t.Fatalf("disabled entry wrong: %+v, err=%v", dEntry, err)
	}
	f.exec(t, "UPDATE site_config SET value='1' WHERE key='activities_enabled'")

	// Admin ListStatus("", "active", "ended") + HTTP route query validation.
	admActive, err := f.s.ListStatus(t.Context(), f.admin, true, "active", 1, 20)
	if err != nil || admActive.Total != 3 || len(admActive.Items) != 3 {
		t.Fatalf("expected 3 non-ended admin periods (pB, Draft, Gamma), got %+v, err=%v", admActive, err)
	}
	admEnded, err := f.s.ListStatus(t.Context(), f.admin, true, "ended", 1, 20)
	if err != nil || admEnded.Total != 1 || len(admEnded.Items) != 1 || admEnded.Items[0].ID != pA.ID {
		t.Fatalf("expected 1 ended admin period (pA), got %+v, err=%v", admEnded, err)
	}

	rc := &routeCapture{
		users:  map[string]limitedactivities.AuthorizedUserHandler{},
		admins: map[string]limitedactivities.AuthorizedAdminHandler{},
	}
	if err := RegisterRoutes(rc, rc, f.s); err != nil {
		t.Fatal(err)
	}
	// GET /api/attendance/entry rejects query string.
	rec := httptest.NewRecorder()
	rc.users["GET /api/attendance/entry"](rec, httptest.NewRequest("GET", "/api/attendance/entry?foo=1", nil), limitedactivities.UserPrincipal{UserID: f.other})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on entry query, got %d", rec.Code)
	}
	// GET /api/attendance/entry succeeds with clean request.
	rec = httptest.NewRecorder()
	rc.users["GET /api/attendance/entry"](rec, httptest.NewRequest("GET", "/api/attendance/entry", nil), limitedactivities.UserPrincipal{UserID: f.other})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on entry, got %d: %s", rec.Code, rec.Body.String())
	}
	// User GET /api/attendance rejects admin-only status param; admin accepts status=ended and rejects status=unknown.
	rec = httptest.NewRecorder()
	rc.users["GET /api/attendance"](rec, httptest.NewRequest("GET", "/api/attendance?status=ended", nil), limitedactivities.UserPrincipal{UserID: f.other})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on user status param, got %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	rc.admins["GET /admin/api/attendance"](rec, httptest.NewRequest("GET", "/admin/api/attendance?status=invalid", nil), limitedactivities.AdminPrincipal{UserID: f.admin})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid admin status, got %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	rc.admins["GET /admin/api/attendance"](rec, httptest.NewRequest("GET", "/admin/api/attendance?status=ended&page=1&page_size=10", nil), limitedactivities.AdminPrincipal{UserID: f.admin})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on admin ended list, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestEndingPeriodsLeaveLaterPagesWithoutLosingReceipt(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	var ending Period
	for i := 0; i < 3; i++ {
		in := input("cumulative")
		in.Title = fmt.Sprintf("Ends today %d", i)
		in.StartDate = "2028-02-27"
		in.EndDate = "2028-02-28"
		in.Tiers = in.Tiers[:1]
		ending = f.create(t, in)
	}
	active := f.create(t, input("consecutive"))
	f.now.Store(time.Date(2028, 2, 28, 15, 59, 59, 0, time.UTC).Unix())
	last, err := f.s.List(ctx, f.user, false, 2, 2)
	if err != nil || len(last.Items) != 2 || last.Total != 4 {
		t.Fatal(last, err)
	}
	key := f.key()
	sign := SignInInput{SiteDate: "2028-02-28"}
	first, err := f.s.SignIn(ctx, f.user, ending.ID, key, sign)
	if err != nil || len(first.Awards) != 1 {
		t.Fatal(first, err)
	}
	f.now.Add(1)
	last, err = f.s.List(ctx, f.user, false, 2, 2)
	if err != nil || last.Total != 1 || len(last.Items) != 0 {
		t.Fatal(last, err)
	}
	remaining, err := f.s.List(ctx, f.user, false, 1, 2)
	if err != nil || len(remaining.Items) != 1 || remaining.Items[0].ID != active.ID || !remaining.Items[0].CanSignIn {
		t.Fatal(remaining, err)
	}
	seen := map[string]bool{}
	for page := 1; page <= 2; page++ {
		history, err := f.s.ListStatus(ctx, f.admin, true, "ended", page, 2)
		if err != nil || history.Total != 3 || len(history.Items) != 3-page {
			t.Fatal(history, err)
		}
		for _, period := range history.Items {
			if period.Status != "ended" || seen[period.ID] || period.ID == active.ID {
				t.Fatal(history)
			}
			seen[period.ID] = true
		}
	}
	replay, err := f.s.SignIn(ctx, f.user, ending.ID, key, sign)
	if err != nil || !reflect.DeepEqual(first.SignInReceipt, replay.SignInReceipt) || replay.Period.Status != "ended" || f.balance(t, ledger.General) != "2000" {
		t.Fatal(replay, err)
	}
	if _, err = f.s.SignIn(ctx, f.other, ending.ID, f.key(), SignInInput{SiteDate: "2028-02-29"}); !errors.Is(err, ErrClosed) {
		t.Fatal("new sign-in after ending", err)
	}
}
