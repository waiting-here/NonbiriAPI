package donation

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/connectionstore/testseed"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

type bulkDeletionBaseURLValidator struct{}

func (bulkDeletionBaseURLValidator) ValidateBaseURL(value string) (string, error) {
	return value, nil
}

type bulkDeletionSecretWriter struct{}

func (bulkDeletionSecretWriter) WriteEndpointSecret(
	context.Context,
	*sql.Tx,
	resources.SecretWriteInput,
) (resources.StoredSecret, error) {
	return resources.StoredSecret{}, errors.New("unexpected secret write")
}

func (bulkDeletionSecretWriter) MarkEndpointSecretOrphaned(
	ctx context.Context,
	tx *sql.Tx,
	refID, decisionNow int64,
) error {
	_, err := tx.ExecContext(ctx, `UPDATE endpoint_key_secrets
SET orphaned_at=? WHERE id=? AND orphaned_at IS NULL
AND NOT EXISTS(SELECT 1 FROM secret_live_references WHERE secret_ref_id=endpoint_key_secrets.id)`, decisionNow, refID)
	if err != nil {
		return err
	}
	return nil
}

type bulkDeletionDiscoveryRail struct{}

func (bulkDeletionDiscoveryRail) Discover(
	context.Context,
	resources.DiscoveryClaimInput,
) (resources.DiscoveryClaimResult, error) {
	return resources.DiscoveryClaimResult{Succeeded: true}, nil
}

type bulkDeletionDiscoveryWorker struct{}

func (bulkDeletionDiscoveryWorker) ReserveDiscovery() (resources.DiscoveryReservation, bool) {
	return nil, false
}

type bulkDeletionLifecycleHook struct{}

func (bulkDeletionLifecycleHook) ProtectNewEndpointKey(context.Context, *sql.Tx, int64, int64, int64) error {
	return nil
}

func (bulkDeletionLifecycleHook) ReconcileModelDiscovery(context.Context, *sql.Tx, int64, int64) error {
	return nil
}

func (bulkDeletionLifecycleHook) ReconcileRoutingProjection(context.Context, *sql.Tx, int64, int64) error {
	return nil
}

func (bulkDeletionLifecycleHook) PrepareEndpointDeletion(context.Context, *sql.Tx, int64, int64, int64) error {
	return nil
}

func (bulkDeletionLifecycleHook) PrepareEndpointKeyDeletion(context.Context, *sql.Tx, int64, []int64, int64) error {
	return nil
}

func (bulkDeletionLifecycleHook) PrepareModelDeletion(context.Context, *sql.Tx, int64, int64, int64) error {
	return nil
}

func TestResourcesRepositoryDeletesEmptyEndpoint(t *testing.T) {
	environment := newDonationTestEnv(t)
	owner := environment.seedUser(t, "empty-endpoint-owner", nil, false)
	otherOwner := environment.seedUser(t, "other-endpoint-owner", nil, false)
	endpointID, _ := seedBulkDeletionEndpoint(t, environment, owner, 0)
	otherEndpointID, _ := seedBulkDeletionEndpoint(t, environment, otherOwner, 0)
	repository, err := resources.New(resources.Config{
		Store: environment.store, Connectors: connector.NewDefaultRegistry(),
		BaseURLs: bulkDeletionBaseURLValidator{}, Secrets: bulkDeletionSecretWriter{},
		KeyDeletion: environment.service, DiscoveryRail: bulkDeletionDiscoveryRail{},
		KeyCreation: bulkDeletionLifecycleHook{}, Projection: bulkDeletionLifecycleHook{},
		DiscoveryWorker: bulkDeletionDiscoveryWorker{}, CursorKeys: environment.vault,
		FinalAuth: environment.auth,
		Now:       func() time.Time { return time.Unix(environment.clock.Load(), 0) },
	})
	if err != nil {
		t.Fatal(err)
	}
	mutation := resources.ControlMutation{
		IdempotencyKey: "LLLLLLLLLLLLLLLLLLLLLL", Method: http.MethodDelete,
		Route: "/api/endpoints/{id}", PathIDs: []string{strconv.FormatInt(endpointID, 10)},
	}
	if _, err := repository.DeleteEndpoint(context.Background(), otherOwner, endpointID, mutation, 1); !errors.Is(err, resources.ErrNotFound) {
		t.Fatalf("foreign endpoint deletion = %v", err)
	}
	for attempt := range 2 {
		deleted, err := repository.DeleteEndpoint(context.Background(), owner, endpointID, mutation, 1)
		if err != nil || deleted.Status != http.StatusNoContent {
			t.Fatalf("DeleteEndpoint attempt %d = %#v, %v", attempt, deleted, err)
		}
	}
	for id, want := range map[int64]int{endpointID: 0, otherEndpointID: 1} {
		var count int
		if err := environment.store.DB().QueryRow(`SELECT COUNT(*) FROM endpoints WHERE id=?`, id).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != want {
			t.Fatalf("endpoint %d count = %d, want %d", id, count, want)
		}
	}
}

func TestResourcesRepositoryDeletesEndpointWithMoreThanDonationCreateLimit(t *testing.T) {
	environment := newDonationTestEnv(t)
	owner := environment.seedUser(t, "bulk-delete-owner", nil, false)
	environment.seedUser(t, "", nil, true)
	if _, err := environment.store.DB().Exec(`UPDATE site_config SET value='101'
WHERE key='default_endpoint_key_limit'`); err != nil {
		t.Fatal(err)
	}

	endpointID, endpointKeyIDs := seedBulkDeletionEndpoint(t, environment, owner, 101)
	donation := environment.createDonation(t, owner, endpointKeyIDs[0], endpointKeyIDs[1])
	donationID := parseTestID(t, donation.ID)
	donationKeyIDs := []int64{parseTestID(t, donation.Keys[0].ID), parseTestID(t, donation.Keys[1].ID)}
	review := ReviewInput{Decision: "approve", ExpectedRevision: 1, Reason: "bulk endpoint deletion",
		KeySettings: []KeySetting{
			{DonationKeyID: donationKeyIDs[0], Enabled: true},
			{DonationKeyID: donationKeyIDs[1], Enabled: true},
		},
	}
	if _, err := environment.service.ReviewAdmin(context.Background(),
		donationMutation(t, 'K', http.MethodPost, routeAdminReview, []int64{donationID}, map[string]any{"decision": "approve"}),
		donationID, review); err != nil {
		t.Fatal(err)
	}
	charityModelID := seedBulkDeletionCharityBindings(t, environment, donationKeyIDs, endpointKeyIDs[:2])

	repository, err := resources.New(resources.Config{
		Store: environment.store, Connectors: connector.NewDefaultRegistry(),
		BaseURLs: bulkDeletionBaseURLValidator{}, Secrets: bulkDeletionSecretWriter{},
		KeyDeletion: environment.service, DiscoveryRail: bulkDeletionDiscoveryRail{},
		KeyCreation: bulkDeletionLifecycleHook{}, Projection: bulkDeletionLifecycleHook{},
		DiscoveryWorker: bulkDeletionDiscoveryWorker{}, CursorKeys: environment.vault,
		FinalAuth: environment.auth,
		Now:       func() time.Time { return time.Unix(environment.clock.Load(), 0) },
	})
	if err != nil {
		t.Fatal(err)
	}
	mutation := resources.ControlMutation{
		IdempotencyKey: "LLLLLLLLLLLLLLLLLLLLLL",
		Method:         http.MethodDelete,
		Route:          "/api/endpoints/{id}",
		PathIDs:        []string{strconv.FormatInt(endpointID, 10)},
	}
	deleted, err := repository.DeleteEndpoint(context.Background(), owner, endpointID, mutation, 1)
	if err != nil || deleted.Status != http.StatusNoContent {
		t.Fatalf("DeleteEndpoint = %#v, %v", deleted, err)
	}

	var endpointCount, endpointKeyCount, memberships, bindings, orphaned, currentCredentials int
	for _, check := range []struct {
		query  string
		args   []any
		target *int
	}{
		{`SELECT COUNT(*) FROM endpoints WHERE id=?`, []any{endpointID}, &endpointCount},
		{`SELECT COUNT(*) FROM endpoint_keys WHERE endpoint_id=?`, []any{endpointID}, &endpointKeyCount},
		{`SELECT COUNT(*) FROM donation_key_memberships WHERE donation_id=?`, []any{donationID}, &memberships},
		{`SELECT COUNT(*) FROM charity_model_bindings WHERE charity_model_id=?`, []any{charityModelID}, &bindings},
		{`SELECT COUNT(*) FROM endpoint_key_secrets WHERE orphaned_at=?`, []any{donationTestNow}, &orphaned},
		{`SELECT COUNT(*) FROM credentials c JOIN credential_versions v ON v.id=c.current_version_id JOIN endpoint_key_secrets s ON s.id=v.secret_ref_id WHERE c.user_id=? AND c.deleted_at IS NULL AND s.orphaned_at IS NULL`, []any{owner}, &currentCredentials},
	} {
		if err := environment.store.DB().QueryRow(check.query, check.args...).Scan(check.target); err != nil {
			t.Fatal(err)
		}
	}
	if endpointCount != 0 || endpointKeyCount != 0 || memberships != 0 || bindings != 0 || orphaned != 0 || currentCredentials != 101 {
		t.Fatalf("post-delete counts endpoint=%d keys=%d memberships=%d bindings=%d orphaned=%d credentials=%d",
			endpointCount, endpointKeyCount, memberships, bindings, orphaned, currentCredentials)
	}
	var status string
	var revision, bindingRevision int64
	if err := environment.store.DB().QueryRow(`SELECT status,revision FROM donations WHERE id=?`, donationID).
		Scan(&status, &revision); err != nil {
		t.Fatal(err)
	}
	if err := environment.store.DB().QueryRow(`SELECT binding_revision FROM charity_models WHERE id=?`, charityModelID).
		Scan(&bindingRevision); err != nil {
		t.Fatal(err)
	}
	if status != "deleted" || revision != 3 || bindingRevision != 8 {
		t.Fatalf("post-delete state status=%q revision=%d binding_revision=%d", status, revision, bindingRevision)
	}
	var ended, detached int
	if err := environment.store.DB().QueryRow(`SELECT COUNT(*),
SUM(CASE WHEN endpoint_key_id IS NULL THEN 1 ELSE 0 END) FROM donation_keys
WHERE donation_id=? AND ended_reason='member_removed'`, donationID).Scan(&ended, &detached); err != nil {
		t.Fatal(err)
	}
	if ended != 2 || detached != 2 {
		t.Fatalf("ended/detached donation keys = %d/%d", ended, detached)
	}
}

func seedBulkDeletionEndpoint(
	t *testing.T,
	environment *donationTestEnv,
	owner int64,
	keyCount int,
) (int64, []int64) {
	t.Helper()
	tx, err := environment.store.DB().BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	endpointID, err := testseed.InsertEndpointTx(context.Background(), tx, testseed.EndpointInput{OwnerUserID: owner, Type: contract.TypeOpenAICompatible, BaseURL: "https://bulk.example.test/v1", At: donationTestNow})
	if err != nil {
		t.Fatal(err)
	}
	keyIDs := make([]int64, 0, keyCount)
	for index := 1; index <= keyCount; index++ {
		contextID := make([]byte, 16)
		contextID[14], contextID[15] = byte(index>>8), byte(index)
		credentialContext, err := secret.NewGenerationTwoEndpointKeyContext(contextID)
		if err != nil {
			t.Fatal(err)
		}
		body := fmt.Sprintf("fixture-key-%d", index)
		encoded, err := environment.vault.SealForGenerationTwoContext([]byte(body), credentialContext)
		if err != nil {
			t.Fatal(err)
		}
		result, err := tx.Exec(`INSERT INTO endpoint_key_secrets(
context_id,canonical_base_url,connector_type,encrypted_secret,created_at)
VALUES(?,'https://bulk.example.test/v1','openai-compatible',?,?)`, contextID, encoded, donationTestNow)
		if err != nil {
			t.Fatalf("seed secret %d: %v", index, err)
		}
		secretID, err := result.LastInsertId()
		if err != nil {
			t.Fatal(err)
		}
		fingerprint := make([]byte, 32)
		fingerprint[30], fingerprint[31] = byte(index>>8), byte(index)
		environment.recordTestSecret(t, tx, secretID, body)
		key, err := testseed.InsertEndpointKeyTx(context.Background(), tx, testseed.KeyInput{EndpointID: endpointID, SecretRefID: secretID, Fingerprint: fingerprint, DisplayHead: "head", DisplayTail: "tail", At: donationTestNow})
		if err != nil {
			t.Fatal(err)
		}
		keyIDs = append(keyIDs, key.KeyID)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	committed = true
	return endpointID, keyIDs
}

func seedBulkDeletionCharityBindings(
	t *testing.T,
	environment *donationTestEnv,
	donationKeyIDs, endpointKeyIDs []int64,
) int64 {
	t.Helper()
	if len(donationKeyIDs) != 2 || len(endpointKeyIDs) != 2 {
		t.Fatal("bulk deletion fixture requires two donation keys")
	}
	result, err := environment.store.DB().Exec(`INSERT INTO charity_models(
provider,model,full_name,enabled,pricing_mode,binding_revision,created_at,updated_at)
VALUES('fixture','bulk','[公益]fixture/bulk',1,'per_request',7,?,?)`, donationTestNow, donationTestNow)
	if err != nil {
		t.Fatal(err)
	}
	modelID, err := result.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	for index := range donationKeyIDs {
		upstream := fmt.Sprintf("fixture/bulk-%d", index)
		if _, err := environment.store.DB().Exec(`INSERT INTO donation_key_manual_models(donation_key_id,normalized_model_id,display_name,revision,created_at,updated_at) SELECT donation_key_id,?2,?2,1,?3,?3 FROM donation_key_memberships WHERE endpoint_key_id=?1`,
			endpointKeyIDs[index], upstream, donationTestNow); err != nil {
			t.Fatal(err)
		}
		environment.seedBinding(t, modelID, donationKeyIDs[index], upstream, index)
	}
	return modelID
}

func TestDonationLifecycleCompactsSurvivingCharityBindings(t *testing.T) {
	for _, action := range []string{"expiry", "key-removal", "account-deletion"} {
		t.Run(action, func(t *testing.T) {
			env := newDonationTestEnv(t)
			level := int64(6)
			owner := env.seedUser(t, "removed-donor", &level, false)
			other := env.seedUser(t, "retained-donor", &level, false)
			env.seedUser(t, "", nil, true)
			_, firstKey := env.seedEndpointKey(t, owner, 'a')
			_, secondKey := env.seedEndpointKey(t, other, 'b')
			first := env.createDonationWithSeed(t, owner, 'A', firstKey)
			second := env.createDonationWithSeed(t, other, 'B', secondKey)
			firstDonationKey := parseTestID(t, first.Keys[0].ID)
			secondDonationKey := parseTestID(t, second.Keys[0].ID)
			model := seedBulkDeletionCharityBindings(t, env, []int64{firstDonationKey, secondDonationKey}, []int64{firstKey, secondKey})
			var survivor int64
			if err := env.store.DB().QueryRow(`SELECT id FROM charity_model_bindings WHERE charity_model_id=? AND ord=1`, model).Scan(&survivor); err != nil {
				t.Fatal(err)
			}
			if _, err := env.store.DB().Exec(`INSERT INTO request_adaptations(scope,binding_id,revision,secret_context,secret_ciphertext,structure_json,updated_at) VALUES('binding',?,7,zeroblob(16),'retained-cipher','{}',6)`, survivor); err != nil {
				t.Fatal(err)
			}
			if action == "expiry" {
				if _, err := env.store.DB().Exec(`UPDATE donation_keys SET expires_at=? WHERE id=?`, donationTestNow+1, firstDonationKey); err != nil {
					t.Fatal(err)
				}
				for i := 0; i < 2; i++ {
					if _, err := env.service.MaterializeExpiries(context.Background(), donationTestNow+1, 100); err != nil {
						t.Fatal(err)
					}
				}
			} else {
				tx, err := env.store.DB().Begin()
				if err != nil {
					t.Fatal(err)
				}
				if action == "key-removal" {
					err = env.service.PrepareEndpointKeyDeletion(context.Background(), tx, owner, []int64{firstKey}, donationTestNow+1)
				} else {
					err = env.service.PrepareAccountDeletion(context.Background(), tx, owner, donationTestNow+1)
				}
				if err != nil {
					tx.Rollback()
					t.Fatal(err)
				}
				if err := tx.Commit(); err != nil {
					t.Fatal(err)
				}
			}
			var count, ord, revision, intact int
			if err := env.store.DB().QueryRow(`SELECT count(*),MIN(ord) FROM charity_model_bindings WHERE charity_model_id=?`, model).Scan(&count, &ord); err != nil || count != 1 || ord != 0 {
				t.Fatal("remaining binding gap", count, ord, err)
			}
			if err := env.store.DB().QueryRow(`SELECT binding_revision FROM charity_models WHERE id=?`, model).Scan(&revision); err != nil || revision != 8 {
				t.Fatal("revision not advanced once", revision, err)
			}
			if err := env.store.DB().QueryRow(`SELECT count(*) FROM request_adaptations WHERE binding_id=? AND revision=7 AND secret_ciphertext='retained-cipher' AND updated_at=6`, survivor).Scan(&intact); err != nil || intact != 1 {
				t.Fatal("surviving adaptation changed", intact, err)
			}
		})
	}
}
