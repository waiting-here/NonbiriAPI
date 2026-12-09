package migration

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/reports/ratekey"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

// Only retained, non-orphaned immutable ciphertext can establish a key-body identity. Donation
// history without an exact body remains unknown, including after deletion.
func fillCredentialReviewMaterial(ctx context.Context, tx *sql.Tx, vault *secret.Vault) error {
	review, err := secret.NewDonationReview(vault)
	if err != nil {
		return err
	}
	var after int64
	for {
		rows, err := tx.QueryContext(ctx, `SELECT id FROM endpoint_key_secrets WHERE id>? AND orphaned_at IS NULL AND key_body_review_hmac IS NULL ORDER BY id LIMIT 256`, after)
		if err != nil {
			return err
		}
		var ids []int64
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		if err := review.BackfillEndpointSecrets(ctx, tx, ids, time.Time{}); err != nil {
			return err
		}
		after = ids[len(ids)-1]
	}
}

// The old digest cannot be reversed. Resolve only extant non-admin accounts.
// Unknown hashes, including existing stable windows for deleted accounts, keep
// their original counts and expiry. Other scopes are unaffected.
func convertReportWindows(ctx context.Context, tx *sql.Tx, database *sql.DB, vault *secret.Vault, now int64, apply bool) error {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT scope_hash FROM report_rate_buckets WHERE scope='account' AND expires_at>?`, now)
	if err != nil {
		return err
	}
	pending := make(map[[32]byte]bool)
	for rows.Next() {
		var hash []byte
		if err := rows.Scan(&hash); err != nil {
			rows.Close()
			return err
		}
		pending[[32]byte(hash)] = true
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(pending) == 0 {
		return err
	}
	key, err := vault.DeriveGenerationTwoSubkey([]byte(ratekey.Purpose))
	if err != nil {
		return err
	}
	defer clear(key)
	identities, err := continuity.New(database, vault, database)
	if err != nil {
		return err
	}
	defer identities.Close()
	users, err := tx.QueryContext(ctx, `SELECT u.id,c.identity_key FROM users u LEFT JOIN user_continuity_identities c ON c.user_id=u.id WHERE u.is_admin=0`)
	if err != nil {
		return err
	}
	defer users.Close()
	for users.Next() {
		var id int64
		var bound []byte
		if err := users.Scan(&id, &bound); err != nil {
			return err
		}
		old := ratekey.Digest(key, []byte("account"), strconv.AppendInt(nil, id, 10))
		if pending[old] {
			identity, err := identities.UserKeyTx(ctx, tx, id)
			if err != nil {
				return err
			}
			stable := ratekey.Account(key, identity[:])
			if apply {
				_, err = tx.ExecContext(ctx, `INSERT INTO report_rate_buckets(scope,scope_hash,window_start,count,updated_at,expires_at)
SELECT 'account',?,window_start,count,updated_at,expires_at FROM report_rate_buckets WHERE scope='account' AND scope_hash=? AND expires_at>?
ON CONFLICT(scope,scope_hash,window_start) DO UPDATE SET count=report_rate_buckets.count+excluded.count,updated_at=MAX(report_rate_buckets.updated_at,excluded.updated_at)`, stable[:], old[:], now)
				if err != nil {
					return err
				}
				if _, err = tx.ExecContext(ctx, `DELETE FROM report_rate_buckets WHERE scope='account' AND scope_hash=? AND expires_at>?`, old[:], now); err != nil {
					return err
				}
			}
			delete(pending, old)
		}
		if len(bound) != 0 {
			delete(pending, ratekey.Account(key, bound))
		}
		if len(pending) == 0 {
			break
		}
	}
	return users.Err()
}
