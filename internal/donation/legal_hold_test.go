package donation

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

type donationHeldReadStub struct {
	write func(*sql.Tx) error
	allow bool
	calls int
	id    int64
}

func (stub *donationHeldReadStub) AuthorizeStewardHeldDonationRead(ctx context.Context, tx *sql.Tx, _ int64, id, now int64) (bool, error) {
	return stub.AuthorizeHeldDonationRead(ctx, tx, id, now)
}

func (stub *donationHeldReadStub) AuthorizeHeldDonationRead(
	_ context.Context,
	tx *sql.Tx,
	donationID int64,
	_ int64,
) (bool, error) {
	stub.calls++
	stub.id = donationID
	if stub.write != nil {
		if err := stub.write(tx); err != nil {
			return false, err
		}
	}
	return stub.allow, nil
}

func TestFailureSelectionCommitsHeldReadAndExpiry(t *testing.T) {
	e := newDonationTestEnv(t)
	e.seedUser(t, "", nil, true)
	level := int64(6)
	steward := e.seedUser(t, "selection-held-steward", &level, false)
	owner := e.seedUser(t, "selection-held-owner", nil, false)
	_, key := e.seedEndpointKey(t, owner, 'k')
	item := e.createDonation(t, owner, key)
	id := parseTestID(t, item.ID)
	mutation := donationMutation(t, 'H', http.MethodPost, routeWithdraw, []int64{id}, map[string]any{"expected_revision": 1})
	if _, err := e.service.Withdraw(t.Context(), owner, id, mutation, RevisionInput{ExpectedRevision: 1}); err != nil {
		t.Fatal(err)
	}
	// Observe the authorizer's transaction without duplicating lifecycle policy.
	if _, err := e.store.DB().Exec("CREATE TEMP TABLE hold_effects (effect TEXT)"); err != nil {
		t.Fatal(err)
	}
	effect := "read"
	hook := &donationHeldReadStub{allow: true, write: func(tx *sql.Tx) error {
		if _, err := tx.Exec("INSERT INTO hold_effects VALUES(?)", effect); err != nil {
			return err
		}
		if effect == "error" {
			return ErrUnavailable
		}
		return nil
	}}
	if err := e.service.AttachAdminHeldReadAuthorizer(hook); err != nil {
		t.Fatal(err)
	}
	view := failureSelection{View: "donation_keys", DonationID: id}
	read := func(role reviewerRole, actor int64, want error) {
		t.Helper()
		page, err := e.service.selectFailureReset(t.Context(), role, actor, view, "")
		if !errors.Is(err, want) || err == nil && len(page.Items) != 1 || err != nil && len(page.Items) != 0 {
			t.Fatalf("selection: %+v, %v, want %v", page, err, want)
		}
	}
	read(reviewerAdmin, 0, nil)
	if hook.calls != 0 {
		t.Fatal("ordinary selection used a hold")
	}
	e.clock.Add(terminalRetention)
	read(reviewerAdmin, 0, nil)
	read(reviewerSteward, steward, nil)
	effect = "error"
	read(reviewerAdmin, 0, ErrUnavailable)
	effect, hook.allow = "expiry", false
	read(reviewerSteward, steward, ErrNotFound)
	var effects string
	if err := e.store.DB().QueryRow("SELECT COALESCE(group_concat(effect ORDER BY rowid),'') FROM hold_effects").Scan(&effects); err != nil {
		t.Fatal(err)
	}
	if effects != "read,read,expiry" {
		t.Fatalf("committed effects = %q", effects)
	}
}

func TestDonationOrdinaryCutoffAndKnownIDHeldRead(t *testing.T) {
	environment := newDonationTestEnv(t)
	environment.seedUser(t, "", nil, true)
	level := int64(6)
	steward := environment.seedUser(t, "held-donation-steward", &level, false)
	owner := environment.seedUser(t, "held-read-donation-owner", nil, false)
	_, endpointKeyID := environment.seedEndpointKey(t, owner, 'j')
	donation := environment.createDonation(t, owner, endpointKeyID)
	donationID := parseTestID(t, donation.ID)
	mutation := donationMutation(t, 'J', http.MethodPost, routeWithdraw, []int64{donationID},
		map[string]any{"expected_revision": 1})
	if _, err := environment.service.Withdraw(context.Background(), owner, donationID, mutation,
		RevisionInput{ExpectedRevision: 1}); err != nil {
		t.Fatal(err)
	}
	environment.clock.Store(environment.clock.Load() + terminalRetention)

	hook := &donationHeldReadStub{allow: true}
	if err := environment.service.AttachAdminHeldReadAuthorizer(hook); err != nil {
		t.Fatal(err)
	}
	if _, err := environment.service.GetOwner(context.Background(), owner, donationID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("owner read at retention boundary = %v, want not found", err)
	}
	ownerItems, _, err := environment.service.ListOwner(context.Background(), owner, 0, 10)
	if err != nil || len(ownerItems) != 0 {
		t.Fatalf("owner list at retention boundary = %d, %v", len(ownerItems), err)
	}
	adminItems, _, err := environment.service.ListAdmin(context.Background(), "", 0, 10)
	if err != nil || len(adminItems) != 0 {
		t.Fatalf("admin ordinary list at retention boundary = %d, %v", len(adminItems), err)
	}
	if _, err := environment.service.GetAdmin(context.Background(), donationID); err != nil {
		t.Fatalf("active held known-ID read = %v", err)
	}
	if hook.calls != 1 || hook.id != donationID {
		t.Fatalf("held read hook calls=%d id=%d", hook.calls, hook.id)
	}
	if _, err := environment.service.GetSteward(context.Background(), steward, donationID); err != nil {
		t.Fatalf("steward held donation: %v", err)
	}
	if _, err := environment.service.KeysStewardPage(context.Background(), steward, donationID, pagination.Default()); err != nil {
		t.Fatalf("steward held donation keys: %v", err)
	}
	if _, err := environment.store.DB().Exec(`UPDATE users SET level=5 WHERE id=?`, steward); err != nil {
		t.Fatal(err)
	}
	policy := authz.DefaultStewardPermissions(5)
	policy.DonationScope = authz.DonationScopeFull
	writeDonationPolicy(t, environment, steward, policy)
	if _, err := environment.service.UsesPage(context.Background(), reviewerSteward, steward, donationID, UseFilter{}, pagination.Default()); err != nil {
		t.Fatal("configured full5 held uses", err)
	}
	policy.DonationScope = authz.DonationScopeEnhanced
	writeDonationPolicy(t, environment, steward, policy)
	if _, err := environment.store.DB().Exec(`INSERT INTO admin_endpoint_tags(base_url,tag) SELECT canonical_base_url,'steward_gateway' FROM donation_keys WHERE donation_id=?`, donationID); err != nil {
		t.Fatal(err)
	}
	if keys, err := environment.service.KeysStewardPage(context.Background(), steward, donationID, pagination.Default()); err != nil || len(keys.Data) != 1 {
		t.Fatal("enhanced held keys", keys, err)
	}
	if _, err := environment.store.DB().Exec(`DELETE FROM admin_endpoint_tags`); err != nil {
		t.Fatal(err)
	}
	callsBeforeTagRead := hook.calls
	if _, err := environment.service.KeysStewardPage(context.Background(), steward, donationID, pagination.Default()); err == nil || hook.calls != callsBeforeTagRead {
		t.Fatal("removed tag reached held keys", err)
	}
	policy.DonationScope = authz.DonationScopeNone
	writeDonationPolicy(t, environment, steward, policy)
	calls := hook.calls
	if _, err := environment.service.UsesPage(context.Background(), reviewerSteward, steward, donationID, UseFilter{}, pagination.Default()); !errors.Is(err, authz.ErrPermissionDenied) || hook.calls != calls {
		t.Fatal("revoked scope reached held reader", err)
	}
	if _, err := environment.store.DB().Exec(`UPDATE users SET level=6 WHERE id=?`, steward); err != nil {
		t.Fatal(err)
	}
	hook.allow = false
	if _, err := environment.service.GetSteward(context.Background(), steward, donationID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("steward read released donation hold: %v", err)
	}
	if _, err := environment.service.KeysStewardPage(context.Background(), steward, donationID, pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("steward read released donation keys: %v", err)
	}
	if _, err := environment.service.GetAdmin(context.Background(), donationID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unheld known-ID read at retention boundary = %v, want not found", err)
	}
}

func insertDonationLegalHold(
	t *testing.T,
	database *sql.DB,
	donationID, adminUserID, createdAt int64,
) {
	t.Helper()
	holdID, err := db.GenerateOpaqueID("lgh_")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO legal_holds(
id,object_kind,object_ref,state,revision,basis,created_by_user_id,created_at,expires_at
) VALUES(?,'donation',?,'active',1,'donation hold',?,?,?)`,
		holdID, fmt.Sprintf("%d", donationID), adminUserID, createdAt, createdAt+3600); err != nil {
		t.Fatalf("insert donation legal hold: %v", err)
	}
}

func TestHeldDonationDeadlineMarkerAggregateAndDeidentification(t *testing.T) {
	environment := newDonationTestEnv(t)
	owner := environment.seedUser(t, "held-donation-owner", nil, false)
	admin := environment.seedUser(t, "", nil, true)
	_, endpointKeyID := environment.seedEndpointKey(t, owner, 'h')
	donation := environment.createDonation(t, owner, endpointKeyID)
	donationID := parseTestID(t, donation.ID)
	donationKeyID := parseTestID(t, donation.Keys[0].ID)
	mutation := donationMutation(t, 'H', http.MethodPost, routeWithdraw, []int64{donationID},
		map[string]any{"expected_revision": 1})
	if _, err := environment.service.Withdraw(context.Background(), owner, donationID, mutation,
		RevisionInput{ExpectedRevision: 1}); err != nil {
		t.Fatalf("withdraw held donation: %v", err)
	}
	terminalAt := environment.clock.Load()
	deadline := terminalAt + terminalRetention
	insertDonationLegalHold(t, environment.store.DB(), donationID, admin, deadline-10)

	tx, err := environment.store.DB().BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, delta := range []int64{-1, 0, 1} {
		decisionNow := deadline + delta
		state, err := environment.service.InspectForCreate(
			context.Background(), tx, donation.ID, decisionNow,
		)
		if err != nil {
			_ = tx.Rollback()
			t.Fatalf("inspect donation at deadline%+d: %v", delta, err)
		}
		if !state.Exists || state.OrdinaryDeadline != deadline || state.LegalHoldConsumed {
			_ = tx.Rollback()
			t.Fatalf("donation state at deadline%+d = %+v", delta, state)
		}
		items, err := environment.service.ExportUserTx(context.Background(), tx, owner, decisionNow, 10)
		if err != nil {
			_ = tx.Rollback()
			t.Fatalf("ordinary donation export at deadline%+d: %v", delta, err)
		}
		want := 0
		if delta < 0 {
			want = 1
		}
		if len(items) != want {
			_ = tx.Rollback()
			t.Fatalf("ordinary donation export at deadline%+d has %d rows, want %d", delta, len(items), want)
		}
	}
	if err := environment.service.ConsumeMarker(context.Background(), tx, donation.ID); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := environment.service.ConsumeMarker(context.Background(), tx, donation.ID); !errors.Is(err, ErrConflict) {
		_ = tx.Rollback()
		t.Fatalf("second donation marker consumption = %v, want conflict", err)
	}
	var reviewID int64
	if err := tx.QueryRow(`SELECT id FROM donation_reviews WHERE donation_id=? ORDER BY id LIMIT 1`, donationID).Scan(&reviewID); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if _, err := tx.Exec(`DELETE FROM donation_keys WHERE id=?`, donationKeyID); err == nil {
		_ = tx.Rollback()
		t.Fatal("active donation hold allowed key deletion")
	}
	if _, err := tx.Exec(`DELETE FROM donation_reviews WHERE id=?`, reviewID); err == nil {
		_ = tx.Rollback()
		t.Fatal("active donation hold allowed review deletion")
	}
	if err := environment.service.PrepareAccountDeletion(context.Background(), tx, owner, deadline); err != nil {
		_ = tx.Rollback()
		t.Fatalf("deidentify held donation: %v", err)
	}
	exists, err := environment.service.ReadHeld(context.Background(), tx, donation.ID, deadline)
	if err != nil || !exists {
		_ = tx.Rollback()
		t.Fatalf("read deidentified held donation = %v, %v", exists, err)
	}
	exists, err = environment.service.ReadHeld(context.Background(), tx, "9223372036854775807", deadline)
	if err != nil || exists {
		_ = tx.Rollback()
		t.Fatalf("read missing held donation = %v, %v", exists, err)
	}
	var projectedUser sql.NullInt64
	var keyCount, reviewCount, consumed int
	if err := tx.QueryRow(`SELECT user_id,legal_hold_consumed FROM donations WHERE id=?`, donationID).Scan(
		&projectedUser, &consumed,
	); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM donation_keys WHERE donation_id=?`, donationID).Scan(&keyCount); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM donation_reviews WHERE donation_id=?`, donationID).Scan(&reviewCount); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if projectedUser.Valid || consumed != 1 || keyCount != 1 || reviewCount < 1 {
		_ = tx.Rollback()
		t.Fatalf("held donation user=%+v consumed=%d keys=%d reviews=%d",
			projectedUser, consumed, keyCount, reviewCount)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestHeldDonationInspectionConvergesDueApprovalInCallerTransaction(t *testing.T) {
	environment := newDonationTestEnv(t)
	owner := environment.seedUser(t, "due-held-donation-owner", nil, false)
	environment.seedUser(t, "", nil, true)
	_, endpointKeyID := environment.seedEndpointKey(t, owner, 'i')
	donation := environment.createDonation(t, owner, endpointKeyID)
	donationID := parseTestID(t, donation.ID)
	donationKeyID := parseTestID(t, donation.Keys[0].ID)
	expiresAt := environment.clock.Load() + 100
	mutation := donationMutation(t, 'I', http.MethodPost, routeAdminReview, []int64{donationID},
		map[string]any{"decision": "approve"})
	if _, err := environment.service.ReviewAdmin(context.Background(), mutation, donationID, ReviewInput{
		Decision: "approve", ExpectedRevision: 1, Reason: "approved for expiry",
		KeySettings: []KeySetting{{DonationKeyID: donationKeyID, Enabled: true, ExpiresAt: &expiresAt}},
	}); err != nil {
		t.Fatalf("approve donation: %v", err)
	}

	tx, err := environment.store.DB().BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	state, err := environment.service.InspectForCreate(context.Background(), tx, donation.ID, expiresAt)
	if err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if !state.Exists || state.OrdinaryDeadline != expiresAt+terminalRetention || state.LegalHoldConsumed {
		_ = tx.Rollback()
		t.Fatalf("due approved state = %+v", state)
	}
	var status string
	var terminalAt int64
	var expiryReviews int
	if err := tx.QueryRow(`SELECT status,terminal_at FROM donations WHERE id=?`, donationID).Scan(&status, &terminalAt); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM donation_reviews WHERE donation_id=? AND action='expire'`, donationID).Scan(&expiryReviews); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if status != "expired" || terminalAt != expiresAt || expiryReviews != 1 {
		_ = tx.Rollback()
		t.Fatalf("transactional expiry status=%q terminal=%d reviews=%d", status, terminalAt, expiryReviews)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	var committedStatus string
	var committedTerminal sql.NullInt64
	if err := environment.store.DB().QueryRow(`SELECT status,terminal_at FROM donations WHERE id=?`, donationID).Scan(
		&committedStatus, &committedTerminal,
	); err != nil {
		t.Fatal(err)
	}
	if committedStatus != "approved" || committedTerminal.Valid {
		t.Fatalf("inspection escaped caller rollback: status=%q terminal=%+v", committedStatus, committedTerminal)
	}
}
