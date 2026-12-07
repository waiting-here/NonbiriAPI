package donation

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/agentplan"
)

// PendingReviewUse pins one member of the complete pending submission.
type PendingReviewUse struct {
	UseID                  string  `json:"use_id"`
	ExpectedRevision       string  `json:"expected_revision"`
	ExpectedReviewRevision *string `json:"expected_review_revision"`
}
type PendingReviewInput struct {
	ExpectedRevision string             `json:"expected_revision"`
	Decision         string             `json:"decision"`
	Reason           string             `json:"reason"`
	Uses             []PendingReviewUse `json:"uses"`
}
type agentPendingVersion struct {
	PendingReviewUse
	PendingID                 string  `json:"pending_id"`
	GrantID                   string  `json:"grant_id"`
	CredentialVersion         string  `json:"credential_version"`
	DiscoverySourceRevisionID *string `json:"discovery_source_revision_id"`
	EffectiveSourceRevisionID string  `json:"effective_source_revision_id"`
	CatalogGeneration         string  `json:"catalog_generation"`
	DiscoveryState            string  `json:"discovery_state"`
}

const pendingReviewKeys = `SELECT dk.id AS key_id FROM donation_keys dk WHERE dk.donation_id=?
 AND EXISTS (SELECT 1 FROM donation_uses u WHERE u.donation_key_id=dk.id AND u.current_pending_revision_id IS NOT NULL)`

type agentPendingSnapshot struct {
	DonationID string                `json:"donation_id"`
	Revision   string                `json:"revision"`
	Status     string                `json:"status"`
	Pending    []agentPendingVersion `json:"pending"`
}

func pendingSubmissionTx(ctx context.Context, tx *sql.Tx, id int64) (agentPendingSnapshot, error) {
	out := agentPendingSnapshot{DonationID: strconv.FormatInt(id, 10), Pending: []agentPendingVersion{}}
	var revision int64
	if ctx == nil || tx == nil || id <= 0 {
		return out, ErrInvalidRequest
	}
	if err := tx.QueryRowContext(ctx, `SELECT revision,status FROM donations WHERE id=? AND terminal_at IS NULL`, id).Scan(&revision, &out.Status); errors.Is(err, sql.ErrNoRows) {
		return out, ErrNotFound
	} else if err != nil {
		return out, err
	}
	out.Revision = strconv.FormatInt(revision, 10)
	rows, err := tx.QueryContext(ctx, `SELECT u.id,u.revision,ur.id,ur.grant_revision_id,ur.credential_version,ur.discovery_source_revision_id,rr.revision,COALESCE(`+reviewSourceSQL+`,0),COALESCE(st.result_generation,0),COALESCE(cur.state,'unknown')
 FROM donation_uses u JOIN donation_keys dk ON dk.id=u.donation_key_id JOIN donation_use_revisions ur ON ur.id=u.current_pending_revision_id AND ur.use_id=u.id
 LEFT JOIN donation_key_review_requirements rr ON rr.hmac=ur.key_body_review_hmac
 LEFT JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id LEFT JOIN discovery_source_states st ON st.source_revision_id=`+reviewSourceSQL+`
 LEFT JOIN discovery_runs cur ON cur.id=st.current_run_id AND cur.source_revision_id=st.source_revision_id
 WHERE dk.donation_id=? AND ur.review_state='pending' ORDER BY u.id`, id)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var v agentPendingVersion
		var use, rev, pending, grant, credential, effective, generation int64
		var source, review sql.NullInt64
		if err = rows.Scan(&use, &rev, &pending, &grant, &credential, &source, &review, &effective, &generation, &v.DiscoveryState); err != nil {
			rows.Close()
			return out, err
		}
		v.UseID = strconv.FormatInt(use, 10)
		v.ExpectedRevision = strconv.FormatInt(rev, 10)
		v.ExpectedReviewRevision = decimalPointer(review)
		v.PendingID = strconv.FormatInt(pending, 10)
		v.GrantID = strconv.FormatInt(grant, 10)
		v.CredentialVersion = strconv.FormatInt(credential, 10)
		v.DiscoverySourceRevisionID = decimalPointer(source)
		v.EffectiveSourceRevisionID = strconv.FormatInt(effective, 10)
		v.CatalogGeneration = strconv.FormatInt(generation, 10)
		out.Pending = append(out.Pending, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return out, err
	}
	if len(out.Pending) == 0 {
		return out, ErrConflict
	}
	return out, nil
}

func agentPendingTx(ctx context.Context, tx *sql.Tx, id, now int64) (agentPendingSnapshot, string, error) {
	out, err := pendingSubmissionTx(ctx, tx, id)
	if err != nil {
		return out, "", err
	}
	// Discovery generations do not change when someone edits a manual catalog.
	// The charity side has a per-key revision. On the donor side, stream the
	// model IDs seen by the reviewer, independently of unrelated key edits.
	digest := sha256.New()
	enc := json.NewEncoder(digest)
	if err = enc.Encode(out); err != nil {
		return out, "", err
	}
	rows, err := tx.QueryContext(ctx, reviewUsesSQL(pendingReviewKeys, true)+`
 SELECT dk.id,dk.manual_catalog_revision,c.normalized_model_id
 FROM selected k JOIN donation_keys dk ON dk.id=k.key_id
 LEFT JOIN (SELECT DISTINCT key_id,endpoint_key_id FROM submitted) sub ON sub.key_id=k.key_id
 LEFT JOIN model_catalog_entries c ON c.endpoint_key_id=sub.endpoint_key_id AND c.source_type='manual'
 ORDER BY dk.id,c.normalized_model_id`, id, now)
	if err != nil {
		return out, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var key, rev int64
		var model sql.NullString
		if err = rows.Scan(&key, &rev, &model); err != nil {
			return out, "", err
		}
		if err = enc.Encode([]any{key, rev, model.String}); err != nil {
			return out, "", err
		}
	}
	if err = rows.Err(); err != nil {
		return out, "", err
	}
	return out, hex.EncodeToString(digest.Sum(nil)), nil
}

// AgentIntelligence is a server-owned automatic-review read. Its caller must
// authorize the configured administrator before exposing this safe projection.
func (s *Service) AgentIntelligence(ctx context.Context, tx *sql.Tx, donationID int64) (json.RawMessage, string, error) {
	now, err := s.nowUnix()
	if err != nil {
		return nil, "", err
	}
	snapshot, signature, err := agentPendingTx(ctx, tx, donationID, now)
	if err != nil {
		return nil, "", err
	}
	statuses, err := readDonationServiceStatusesTx(ctx, tx, []int64{donationID}, now)
	if err != nil {
		return nil, "", err
	}
	header, err := getDonationProjectionWithStatusesTx(ctx, tx, donationID, now, statuses)
	if err != nil {
		return nil, "", err
	}
	// Never include donor identity or even partial credential display material in
	// model context. Source URLs are the same safe facts as management pages.
	header.Owner = nil
	header.Reviewer = nil
	header.DiscordPublicThanks = nil
	for i := range header.Keys {
		header.Keys[i].DisplayHead = ""
		header.Keys[i].DisplayTail = ""
		header.Keys[i].EndpointKeyID = nil
		header.Keys[i].OwnerEndpointID = nil
	}
	uses := []Use{}
	for start := 0; start < len(snapshot.Pending); start += 100 {
		end := start + 100
		if end > len(snapshot.Pending) {
			end = len(snapshot.Pending)
		}
		ids := []int64{}
		for _, v := range snapshot.Pending[start:end] {
			id, _ := strconv.ParseInt(v.UseID, 10, 64)
			ids = append(ids, id)
		}
		values, err := readUsesTx(ctx, tx, useAccess{role: reviewerAdmin}, donationID, ids, now)
		if err != nil {
			return nil, "", err
		}
		for i := range values {
			values[i].EndpointKeyID = nil
			for _, r := range []*UseRevision{values[i].Pending, values[i].Approved, values[i].Latest} {
				if r != nil {
					r.DisplayHead = ""
					r.DisplayTail = ""
				}
			}
		}
		uses = append(uses, values...)
	}
	type catalogModel struct {
		KeyID                   string `json:"key_id"`
		Model                   string `json:"model"`
		Name                    string `json:"name"`
		Source                  string `json:"source"`
		Scope                   string `json:"scope,omitempty"`
		DiscoverySourceID       string `json:"discovery_source_id,omitempty"`
		DiscoverySourceRevision string `json:"discovery_source_revision,omitempty"`
		DiscoveryState          string `json:"discovery_state,omitempty"`
	}
	models := []catalogModel{}
	var budget agentplan.ReadBudget
	if _, err = agentplan.MarshalRead(struct {
		Donation AdminDonation
		Version  agentPendingSnapshot
		Uses     []Use
	}{header, snapshot, uses}); err != nil {
		return nil, signature, err
	}
	// An unrelated, already approved key must not influence a new review.
	rows, err := tx.QueryContext(ctx, agentCatalogSQL(pendingReviewKeys, true)+`
 SELECT CAST(key_id AS TEXT),model,name,source,scope,source_id,source_revision,state
 FROM catalog ORDER BY key_id,model,source,scope,source_id,source_revision`, donationID, now)
	if err != nil {
		return nil, "", err
	}
	for rows.Next() {
		var v catalogModel
		if err = rows.Scan(&v.KeyID, &v.Model, &v.Name, &v.Source, &v.Scope, &v.DiscoverySourceID, &v.DiscoverySourceRevision, &v.DiscoveryState); err != nil {
			rows.Close()
			return nil, "", err
		}
		if err = budget.Add(v); err != nil {
			rows.Close()
			return nil, signature, err
		}
		models = append(models, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, "", err
	}
	data, err := agentplan.MarshalRead(struct {
		Donation  AdminDonation        `json:"donation"`
		Version   agentPendingSnapshot `json:"version"`
		Uses      []Use                `json:"uses"`
		Models    []catalogModel       `json:"models"`
		Signature string               `json:"signature"`
	}{header, snapshot, uses, models, signature})
	return data, signature, err
}

func (s *Service) AgentReviewOperations(ctx context.Context, tx *sql.Tx, donationID int64, signature, decision, note string) ([]agentplan.Operation, error) {
	now, err := s.nowUnix()
	if err != nil {
		return nil, err
	}
	snap, current, err := agentPendingTx(ctx, tx, donationID, now)
	if err != nil {
		return nil, err
	}
	if signature == "" || signature != current {
		return nil, ErrConflict
	}
	if decision == "manual" {
		return []agentplan.Operation{}, nil
	}
	if decision != "approve" && decision != "reject" || !validReviewReason(note) {
		return nil, ErrInvalidRequest
	}
	raw, err := json.Marshal(agentReviewWire{ExpectedRevision: snap.Revision, Decision: decision, Reason: note, Signature: signature})
	if err != nil {
		return nil, err
	}
	return []agentplan.Operation{{Kind: "donation.review", TargetID: snap.DonationID, Input: raw}}, nil
}
