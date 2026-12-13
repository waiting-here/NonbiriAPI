package attendance

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	pages "github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	haven "github.com/waiting-here/NonbiriAPI/internal/whalehaven/config"
)

// These tests are built with both releases so the target can replay a request
// against the source's database and compare the complete public response.
const releasedAttendanceKey = "released-attendance-sign-in"

func releasedAttendancePath(t *testing.T) string {
	t.Helper()
	path := os.Getenv("NONBIRI_RELEASED_ATTENDANCE_FIXTURE")
	if path == "" {
		t.Skip("the pinned release gate supplies the source")
	}
	return path
}

func TestWriteReleasedAttendanceFixture(t *testing.T) {
	path := releasedAttendancePath(t)
	if strconv.Itoa(db.CurrentSchemaVersion) != os.Getenv("NONBIRI_UPGRADE_SOURCE_SCHEMA") {
		t.Fatal("the fixture binary does not match the selected source schema")
	}
	f := setup(t)
	p := f.create(t, input("cumulative"))
	f.now.Store(p.startsAt)
	result, err := f.s.SignIn(t.Context(), f.user, p.ID, releasedAttendanceKey, SignInInput{SiteDate: p.StartDate})
	if err != nil || result.Period.TotalDays != 1 || len(result.Awards) != 1 || f.balance(t, "general") != "2000" {
		t.Fatal(result, err)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path+".json", raw, 0o600); err != nil {
		t.Fatal(err)
	}
	// Let each released binary write its own complete settings document.
	// An empty table would exercise only the target's fresh-install defaults.
	settings := haven.Defaults()
	settings.Enabled, settings.ExchangeEnabled = true, true
	settings.Values["welfare_cut_bp"] = 0
	settings.Values["daily_exchange_pearls"] = 150
	document, err := json.Marshal(settings)
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, "INSERT INTO whale_haven_settings(revision,effective_at,document) VALUES(2,100,?)", string(document))
	if db.CurrentSchemaVersion == 63 {
		// Use another member so the sign-in balance remains an independent check.
		f.exec(t, "UPDATE site_config SET value='1' WHERE key='activity_loan_enabled'")
		f.exec(t, `UPDATE site_config SET value='["10","20","30"]' WHERE key='activity_loan_tiers'`)
		borrowForUpgrade(t, upgradeLoans(t, f), f.other)
	}
	f.exec(t, "VACUUM INTO ?", path)
	if err = os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
}

func upgradeLoans(t *testing.T, f *fixture) *activities.Repository {
	t.Helper()
	auth := &authority{}
	repo, err := activities.NewRepository(activities.RepositoryConfig{
		Store: f.store, UserFinalAuth: auth, AdminFinalAuth: auth, UserGate: auth,
		CursorKeys: releasedAttendanceVault(t), Now: func() time.Time { return time.Unix(f.now.Load(), 0) },
	})
	if err != nil {
		t.Fatal(err)
	}
	return repo
}

func borrowForUpgrade(t *testing.T, repo *activities.Repository, owner int64) string {
	t.Helper()
	ctx := t.Context()
	quote, err := repo.QuoteLoan(ctx, owner, "1")
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]string{"quote_token": quote.QuoteToken})
	if err != nil {
		t.Fatal(err)
	}
	result, _, err := repo.Borrow(ctx, owner, activities.ControlMutation{
		IdempotencyKey: "released-activity-loan-" + strconv.FormatInt(owner, 10),
		Method:         "POST", Route: "/api/activities/loan", CanonicalBody: body,
	}, quote.QuoteToken)
	if err != nil || result.Value.GameAfter != "9" || result.Value.GeneralAfter != "-13" {
		t.Fatal("loan terms changed", result.Value, err)
	}
	return result.Value.OperationID
}

func releasedAttendanceVault(t *testing.T) *secret.Vault {
	t.Helper()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { vault.Close() })
	return vault
}

func TestReplayReleasedAttendance(t *testing.T) {
	path := releasedAttendancePath(t)
	vault := releasedAttendanceVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	f := fixture{store: store}
	var period, date string
	var signedAt int64
	if err = store.ReadDB().QueryRow("SELECT period_id,user_id,site_date,signed_at FROM attendance_sign_ins").Scan(&period, &f.user, &date, &signedAt); err != nil {
		t.Fatal(err)
	}
	auth := &authority{}
	s, err := New(Config{Database: store.DB(), ReadDatabase: store.ReadDB(), Users: auth, Admins: auth, Gate: auth, Keys: vault, Now: func() time.Time { return time.Unix(signedAt, 0) }})
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.SignIn(t.Context(), f.user, period, releasedAttendanceKey, SignInInput{SiteDate: date})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile(path + ".json")
	if err != nil || !bytes.Equal(raw, want) || f.balance(t, "general") != "2000" {
		t.Fatal("released receipt, progress, tiers or balance changed on replay", string(raw), err)
	}
	if os.Getenv("NONBIRI_UPGRADE_SOURCE_SCHEMA") == "63" {
		f.now.Store(signedAt)
		var borrower int64
		if err := store.ReadDB().QueryRow("SELECT user_id FROM activity_loans").Scan(&borrower); err != nil {
			t.Fatal(err)
		}
		loans := upgradeLoans(t, &f)
		page, err := loans.ListLoans(t.Context(), borrower, pages.Default())
		if err != nil || len(page.Data) != 1 || page.Data[0].GeneralAfter != "-13" || page.Data[0].GameAfter != "9" {
			t.Fatal("released loan receipt changed", page, err)
		}
		if _, err := loans.QuoteLoan(t.Context(), borrower, "1"); !errors.Is(err, activities.ErrInsufficientCredits) {
			t.Fatal("the old general deficit must still prevent borrowing", err)
		}
		newOperation := borrowForUpgrade(t, loans, f.add(t, false))
		for kind, op := range map[string]string{"external": page.Data[0].OperationID, "platform": newOperation} {
			if f.count(t, "SELECT count(*) FROM credit_entries WHERE operation_id=? AND account_kind_snapshot=?", op, kind) != 2 {
				t.Fatal("wrong loan counterparty after upgrade", kind)
			}
		}
	}
}

func TestReleasedAttendanceRejectsUpgradedSchema(t *testing.T) {
	path := releasedAttendancePath(t)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	store, err := db.Open(path, releasedAttendanceVault(t))
	if store != nil {
		store.Close()
		t.Fatal("released application opened the upgraded database")
	}
	var mismatch *db.StartupError
	if !errors.As(err, &mismatch) || mismatch.Kind != db.StartupSchemaMismatch || mismatch.ExpectedSchemaVersion != db.CurrentSchemaVersion || mismatch.ActualSchemaVersion == nil || strconv.Itoa(*mismatch.ActualSchemaVersion) != os.Getenv("NONBIRI_UPGRADE_TARGET_SCHEMA") {
		t.Fatal("wrong rejection", err)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("rejection modified the upgraded database", err)
	}
}
