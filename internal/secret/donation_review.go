package secret

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"errors"
	"time"
)

var ErrReviewMaterial = errors.New("secret: donation review material unavailable")
var ErrReviewConflict = errors.New("secret: donation review revision conflict")

const reviewPurpose = "donation-key-body-review/v1"
const reviewAAD = "NonbiriAPI/generation/2/donation-review-material/v1"

// DonationReview keeps credential-body identity inside the trusted secret boundary.
type DonationReview struct{ vault *Vault }

func NewDonationReview(vault *Vault) (*DonationReview, error) {
	if vault == nil {
		return nil, ErrReviewMaterial
	}
	return &DonationReview{vault: vault}, nil
}

// Initialize verifies the existing singleton without creating or replacing it.
func (r *DonationReview) Initialize(ctx context.Context, store *sql.DB) error {
	if r == nil || store == nil {
		return ErrReviewMaterial
	}
	var version int
	var envelope []byte
	if err := store.QueryRowContext(ctx, "SELECT version,envelope FROM donation_review_material WHERE id=1").Scan(&version, &envelope); err != nil || version != 1 {
		return ErrReviewMaterial
	}
	defer clear(envelope)
	return r.vault.ValidateDatabaseMaterial(envelope)
}

func (r *DonationReview) load(ctx context.Context, tx *sql.Tx) ([]byte, error) {
	if r == nil || r.vault == nil || tx == nil {
		return nil, ErrReviewMaterial
	}
	var envelope []byte
	var version int
	if err := tx.QueryRowContext(ctx, `SELECT version,envelope FROM donation_review_material WHERE id=1`).Scan(&version, &envelope); err != nil || version != 1 {
		return nil, ErrReviewMaterial
	}
	key, err := r.vault.open(string(envelope), []byte(reviewAAD))
	clear(envelope)
	if err != nil || len(key) != sha256.Size {
		clear(key)
		return nil, ErrReviewMaterial
	}
	return key, nil
}

func (r *DonationReview) RecordEndpointSecret(ctx context.Context, tx *sql.Tx, id int64, plaintext []byte, now time.Time) error {
	key, err := r.load(ctx, tx)
	if err != nil {
		return err
	}
	defer clear(key)
	if id <= 0 || len(plaintext) == 0 || len(plaintext) > MaxPlaintextBytes {
		return ErrInvalidPlaintext
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write(plaintext)
	digest := mac.Sum(nil)
	defer clear(digest)
	result, err := tx.ExecContext(ctx, `UPDATE endpoint_key_secrets SET key_body_review_hmac=? WHERE id=? AND key_body_review_hmac IS NULL`, digest, id)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrReviewConflict
	}
	return nil
}

// BackfillEndpointSecrets accepts the migration's bounded, verified source set.
func (r *DonationReview) BackfillEndpointSecrets(ctx context.Context, tx *sql.Tx, ids []int64, now time.Time) error {
	if len(ids) > 1000 {
		return ErrReviewMaterial
	}
	for _, id := range ids {
		var contextID []byte
		var encoded string
		var present int
		if err := tx.QueryRowContext(ctx, `SELECT context_id,encrypted_secret,key_body_review_hmac IS NOT NULL FROM endpoint_key_secrets WHERE id=?`, id).Scan(&contextID, &encoded, &present); err != nil {
			return err
		}
		if present != 0 {
			continue
		}
		credentialContext, err := NewGenerationTwoEndpointKeyContext(contextID)
		clear(contextID)
		if err != nil {
			return ErrReviewMaterial
		}
		plaintext, err := r.vault.OpenForGenerationTwoContext(encoded, credentialContext)
		if err != nil {
			return ErrReviewMaterial
		}
		err = r.RecordEndpointSecret(ctx, tx, id, plaintext, now)
		clear(plaintext)
		if err != nil {
			return err
		}
	}
	return nil
}

// CaptureSubmission snapshots every member's current credential in the submission
// transaction. A missing identity prevents approval of the entire submission.
func (r *DonationReview) CaptureSubmission(ctx context.Context, tx *sql.Tx, donationID int64, members int) (bool, error) {
	key, err := r.load(ctx, tx)
	if err != nil {
		return false, err
	}
	clear(key)
	_, err = tx.ExecContext(ctx, `UPDATE donation_keys AS dk SET (key_body_review_hmac,review_revision)=(
 SELECT s.key_body_review_hmac,req.revision FROM endpoint_key_current_credentials c
 JOIN endpoint_key_secrets s ON s.id=c.secret_ref_id
 LEFT JOIN donation_key_review_requirements req ON req.hmac=s.key_body_review_hmac
 WHERE c.id=dk.endpoint_key_id AND length(s.key_body_review_hmac)=?)
 WHERE dk.donation_id=? AND dk.key_body_review_hmac IS NULL`, sha256.Size, donationID)
	if err != nil {
		return false, err
	}
	var captured int
	var required bool
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(dk.key_body_review_hmac),COALESCE(MAX(req.required),0)
 FROM donation_keys dk LEFT JOIN donation_key_review_requirements req ON req.hmac=dk.key_body_review_hmac
 WHERE dk.donation_id=?`, donationID).Scan(&captured, &required); err != nil {
		return false, err
	}
	if members < 1 || captured != members {
		return false, ErrReviewMaterial
	}
	return required, nil
}

func (r *DonationReview) RequireDonation(ctx context.Context, tx *sql.Tx, donationID int64, now time.Time) error {
	key, err := r.load(ctx, tx)
	if err != nil {
		return err
	}
	clear(key)
	var unknown int
	if err = tx.QueryRowContext(ctx, `WITH bodies AS (SELECT key_body_review_hmac AS hmac FROM donation_keys WHERE donation_id=? UNION SELECT ur.key_body_review_hmac FROM donation_uses u JOIN donation_keys dk ON dk.id=u.donation_key_id JOIN donation_use_revisions ur ON ur.use_id=u.id AND (ur.id=u.current_approved_revision_id OR ur.id=u.current_pending_revision_id) WHERE dk.donation_id=?) SELECT count(*) FROM bodies WHERE hmac IS NULL`, donationID, donationID).Scan(&unknown); err != nil {
		return err
	}
	if unknown != 0 {
		return ErrReviewMaterial
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO donation_key_review_requirements(hmac,required,revision,created_at,updated_at)
 SELECT hmac,1,1,?,? FROM (SELECT key_body_review_hmac AS hmac FROM donation_keys WHERE donation_id=? UNION SELECT ur.key_body_review_hmac FROM donation_uses u JOIN donation_keys dk ON dk.id=u.donation_key_id JOIN donation_use_revisions ur ON ur.use_id=u.id AND (ur.id=u.current_approved_revision_id OR ur.id=u.current_pending_revision_id) WHERE dk.donation_id=?) WHERE hmac IS NOT NULL
 ON CONFLICT(hmac) DO UPDATE SET required=1,revision=revision+1,updated_at=excluded.updated_at`, now.Unix(), now.Unix(), donationID, donationID)
	return err
}

type ReviewApproval struct {
	DonationKeyID    int64
	Enabled          bool
	ExpectedRevision *int64
}

// ApproveDonationKeys clears only explicitly enabled, currently required bodies.
func (r *DonationReview) ApproveDonationKeys(ctx context.Context, tx *sql.Tx, donationID int64, approvals []ReviewApproval, now time.Time) error {
	key, err := r.load(ctx, tx)
	if err != nil {
		return err
	}
	clear(key)
	type selected struct {
		hmac     []byte
		revision int64
	}
	selections := make(map[string]selected)
	defer func() {
		for _, item := range selections {
			clear(item.hmac)
		}
	}()
	for _, approval := range approvals {
		if !approval.Enabled {
			continue
		}
		var digest []byte
		var required int
		var revision sql.NullInt64
		err = tx.QueryRowContext(ctx, `SELECT dk.key_body_review_hmac,COALESCE(r.required,0),r.revision FROM donation_keys dk LEFT JOIN donation_key_review_requirements r ON r.hmac=dk.key_body_review_hmac WHERE dk.id=? AND dk.donation_id=?`, approval.DonationKeyID, donationID).Scan(&digest, &required, &revision)
		if err != nil {
			return err
		}
		if len(digest) != sha256.Size {
			clear(digest)
			return ErrReviewMaterial
		}
		if required == 0 {
			clear(digest)
			continue
		}
		if approval.ExpectedRevision == nil || *approval.ExpectedRevision != revision.Int64 {
			clear(digest)
			return ErrReviewConflict
		}
		if _, ok := selections[string(digest)]; ok {
			clear(digest)
			continue
		}
		selections[string(digest)] = selected{digest, revision.Int64}
	}
	for _, item := range selections {
		result, err := tx.ExecContext(ctx, `UPDATE donation_key_review_requirements SET required=0,revision=revision+1,updated_at=? WHERE hmac=? AND required=1 AND revision=?`, now.Unix(), item.hmac, item.revision)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrReviewConflict
		}
	}
	return nil
}

// RewrapMaterial preserves stable identity across a change of encryption master.
func (r *DonationReview) RewrapMaterial(ctx context.Context, tx *sql.Tx, target *Vault, now time.Time) error {
	key, err := r.load(ctx, tx)
	if err != nil {
		return err
	}
	defer clear(key)
	encoded, err := target.seal(key, []byte(reviewAAD))
	if err != nil {
		return ErrReviewMaterial
	}
	_, err = tx.ExecContext(ctx, `UPDATE donation_review_material SET envelope=?,updated_at=? WHERE id=1`, []byte(encoded), now.Unix())
	return err
}

// ApproveUseRevision checks only the exact pending authorization's body.
// Its caller owns the donation/use authorization and pointer transition in
// this transaction; the current self credential is never substituted.
func (r *DonationReview) ApproveUseRevision(ctx context.Context, tx *sql.Tx, useRevisionID int64, expectedReviewRevision *int64, now time.Time) error {
	key, err := r.load(ctx, tx)
	if err != nil {
		return err
	}
	clear(key)
	if useRevisionID <= 0 {
		return ErrReviewMaterial
	}
	var digest []byte
	var required int
	var revision sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT ur.key_body_review_hmac,COALESCE(req.required,0),req.revision
 FROM donation_use_revisions ur JOIN donation_uses u ON u.id=ur.use_id AND u.current_pending_revision_id=ur.id
 LEFT JOIN donation_key_review_requirements req ON req.hmac=ur.key_body_review_hmac
 WHERE ur.id=? AND ur.review_state='pending'`, useRevisionID).Scan(&digest, &required, &revision)
	defer clear(digest)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrReviewConflict
	}
	if err != nil {
		return err
	}
	if len(digest) != sha256.Size {
		return ErrReviewMaterial
	}
	if required == 0 {
		return nil
	}
	if !revision.Valid || expectedReviewRevision == nil || *expectedReviewRevision != revision.Int64 || revision.Int64 == int64(^uint64(0)>>1) {
		return ErrReviewConflict
	}
	result, err := tx.ExecContext(ctx, `UPDATE donation_key_review_requirements SET required=0,revision=revision+1,updated_at=? WHERE hmac=? AND required=1 AND revision=?`, now.Unix(), digest, revision.Int64)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrReviewConflict
	}
	return nil
}
