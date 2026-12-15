package resources

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

type endpointDeletionReview struct {
	EndpointID    string `json:"endpoint_id"`
	Revision      string `json:"revision"`
	KeyCount      string `json:"key_count"`
	ManualCount   string `json:"manual_count"`
	ModelCount    string `json:"model_count"`
	DonationCount string `json:"donation_count"`
	Scope         string `json:"scope"`
}

func validEndpointDeletionScope(value string) bool {
	return len(value) == sha256.Size*2 && strings.Trim(value, "0123456789abcdef") == ""
}

func (r *Repository) reviewEndpointDeletion(ctx context.Context, userID, endpointID int64) (endpointDeletionReview, error) {
	return userPageRead(ctx, r, userID, pagination.Default(), func(ctx context.Context, tx *sql.Tx) (endpointDeletionReview, error) {
		return endpointDeletionReviewTx(ctx, tx, userID, endpointID)
	})
}

// Only a deletion review scans the affected records. Track identities as well as
// revisions so replacing one grant with another cannot pass a count-only check.
// Keep automatic discovery, unrelated bindings and traffic out of the review.
const endpointDeletionScopeSQL = `WITH grants AS MATERIALIZED (
 SELECT k.id,k.revision,k.current_grant_revision_id
 FROM endpoint_keys k JOIN endpoints e ON e.id=k.endpoint_id
 WHERE e.user_id=? AND e.id=?
)
SELECT 1 AS kind,k.id AS group_id,k.id AS item_id,k.revision,k.current_grant_revision_id FROM grants k
UNION ALL
SELECT 2,k.id,c.id,c.source_revision,k.id
 FROM grants k CROSS JOIN model_catalog_entries c ON c.endpoint_key_id=k.id AND c.source_type='manual'
UNION ALL
SELECT 3,m.id,t.id,t.revision,k.id
 FROM grants k CROSS JOIN model_binding_targets t ON t.endpoint_key_id=k.id
 JOIN model_bindings b ON b.id=t.binding_id JOIN models m ON m.id=b.model_id AND m.user_id=?
UNION ALL
SELECT 4,d.id,dm.donation_key_id,0,k.id
 FROM grants k CROSS JOIN donation_key_memberships dm ON dm.endpoint_key_id=k.id
 JOIN donations d ON d.id=dm.donation_id AND d.user_id=?
ORDER BY kind,group_id,item_id`

func endpointDeletionReviewTx(ctx context.Context, tx *sql.Tx, userID, endpointID int64) (endpointDeletionReview, error) {
	endpoint, err := getEndpointTx(ctx, tx, userID, endpointID)
	if err != nil {
		return endpointDeletionReview{}, err
	}
	rows, err := tx.QueryContext(ctx, endpointDeletionScopeSQL, userID, endpointID, userID, userID)
	if err != nil {
		return endpointDeletionReview{}, fmt.Errorf("resources: read endpoint deletion scope: %w", err)
	}
	defer rows.Close()
	digest := sha256.New()
	fmt.Fprintf(digest, "endpoint/%d/%s\n", endpointID, endpoint.Revision)
	var manual, models, donations, lastKind, lastGroup int64
	for rows.Next() {
		var kind, group, id, revision, ref int64
		if err := rows.Scan(&kind, &group, &id, &revision, &ref); err != nil {
			return endpointDeletionReview{}, fmt.Errorf("resources: scan endpoint deletion scope: %w", err)
		}
		fmt.Fprintf(digest, "%d/%d/%d/%d/%d\n", kind, group, id, revision, ref)
		switch kind {
		case 2:
			manual++
		case 3:
			if kind != lastKind || group != lastGroup {
				models++
			}
		case 4:
			if kind != lastKind || group != lastGroup {
				donations++
			}
		}
		lastKind, lastGroup = kind, group
	}
	if err := rows.Err(); err != nil {
		return endpointDeletionReview{}, fmt.Errorf("resources: iterate endpoint deletion scope: %w", err)
	}
	return endpointDeletionReview{
		EndpointID: endpoint.ID, Revision: endpoint.Revision, KeyCount: endpoint.KeyCount,
		ManualCount: strconv.FormatInt(manual, 10), ModelCount: strconv.FormatInt(models, 10),
		DonationCount: strconv.FormatInt(donations, 10), Scope: hex.EncodeToString(digest.Sum(nil)),
	}, nil
}
