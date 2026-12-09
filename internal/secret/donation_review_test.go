package secret_test

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

func TestDonationReviewStableRestartRewrapAndMissingMaterial(t *testing.T) {
	ctx := context.Background()
	vault, err := secret.New(bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer vault.Close()
	path := filepath.Join(t.TempDir(), "review.sqlite")

	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	review, err := secret.NewDonationReview(vault)
	if err != nil {
		t.Fatal(err)
	}
	if err = review.Initialize(ctx, store.DB()); err != nil {
		t.Fatal(err)
	}
	seed := func(v *secret.Vault, r *secret.DonationReview, index byte, body, url, kind string) int64 {
		t.Helper()
		contextID := make([]byte, 16)
		contextID[15] = index
		credentialContext, err := secret.NewGenerationTwoEndpointKeyContext(contextID)
		if err != nil {
			t.Fatal(err)
		}
		encoded, err := v.SealForGenerationTwoContext([]byte(body), credentialContext)
		if err != nil {
			t.Fatal(err)
		}
		tx, err := store.DB().BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		result, err := tx.Exec(`INSERT INTO endpoint_key_secrets(context_id,canonical_base_url,connector_type,encrypted_secret,created_at) VALUES(?,?,?,?,?)`, contextID, url, kind, encoded, 1700000000)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := result.LastInsertId()
		if err = r.BackfillEndpointSecrets(ctx, tx, []int64{id}, time.Now()); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
		return id
	}
	first := seed(vault, review, 1, "Exact Body", "https://one.example.test/v1", "openai-compatible")
	restarted, err := secret.NewDonationReview(vault)
	if err != nil {
		t.Fatal(err)
	}
	if err = restarted.Initialize(ctx, store.DB()); err != nil {
		t.Fatal(err)
	}
	second := seed(vault, restarted, 2, "Exact Body", "https://two.example.test", "anthropic-compatible")
	equal := func(a, b int64, want bool) {
		t.Helper()
		var matches bool
		if err := store.DB().QueryRow(`SELECT a.key_body_review_hmac=b.key_body_review_hmac FROM endpoint_key_secrets a,endpoint_key_secrets b WHERE a.id=? AND b.id=?`, a, b).Scan(&matches); err != nil || matches != want {
			t.Fatalf("body identity comparison=%v want=%v error=%v", matches, want, err)
		}
	}
	equal(first, second, true)
	different := seed(vault, review, 3, "exact Body", "https://one.example.test/v1", "openai-compatible")
	equal(first, different, false)
	target, err := secret.New(bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	tx, err := store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = review.RewrapMaterial(ctx, tx, target, time.Now().Add(time.Second)); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	rotated, err := secret.NewDonationReview(target)
	if err != nil {
		t.Fatal(err)
	}
	if err = rotated.Initialize(ctx, store.DB()); err != nil {
		t.Fatal(err)
	}
	fourth := seed(target, rotated, 4, "Exact Body", "https://restored.example.test", "anthropic-compatible")
	equal(first, fourth, true)
	var envelope []byte
	if err = store.DB().QueryRow(`SELECT envelope FROM donation_review_material`).Scan(&envelope); err != nil {
		t.Fatal(err)
	}
	if _, err = store.DB().Exec(`DELETE FROM donation_review_material`); err != nil {
		t.Fatal(err)
	}
	if err = rotated.Initialize(ctx, store.DB()); !errors.Is(err, secret.ErrReviewMaterial) {
		t.Fatalf("missing replacement: %v", err)
	}
	var rows int
	if err = store.DB().QueryRow(`SELECT count(*) FROM donation_review_material`).Scan(&rows); err != nil || rows != 0 {
		t.Fatal("missing material was replaced")
	}
	if _, err = store.DB().Exec(`INSERT INTO donation_review_material(id,version,envelope,created_at,updated_at) VALUES(1,1,?,?,?)`, envelope, time.Now().Unix(), time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	if err = rotated.Initialize(ctx, store.DB()); err != nil {
		t.Fatal(err)
	}
	if _, err = store.DB().Exec(`UPDATE donation_review_material SET envelope=zeroblob(64)`); err != nil {
		t.Fatal(err)
	}
	if err = rotated.Initialize(ctx, store.DB()); !errors.Is(err, secret.ErrReviewMaterial) {
		t.Fatalf("corrupt material: %v", err)
	}
}
