package charityrouting

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/donationstate"
)

// These menu projections expose only shared configuration facts. Donation
// management endpoints retain their separate, narrower ownership policy.
type BindingDonation struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	KeyCount    int    `json:"key_count"`
}

type BindingSourceKey struct {
	DonationNote  string          `json:"donation_note"`
	ApprovalNote  *string         `json:"approval_note"`
	DonationKeyID string          `json:"donation_key_id"`
	Source        CandidateSource `json:"source"`
	Note          string          `json:"note"`
}

const bindingSourceFrom = ` FROM charity_models cm
JOIN donations d
JOIN donation_keys dk ON dk.donation_id=d.id
JOIN donation_key_memberships m ON m.donation_key_id=dk.id AND m.endpoint_key_id=dk.endpoint_key_id
JOIN endpoint_keys k ON k.id=m.endpoint_key_id
LEFT JOIN endpoint_key_limits kl ON kl.endpoint_key_id=k.id
WHERE cm.id=? AND d.status IN ('pending','approved') AND d.terminal_at IS NULL AND d.user_id IS NOT NULL
AND dk.ended_at IS NULL AND (dk.expires_at IS NULL OR dk.expires_at>?)
AND EXISTS(SELECT 1 FROM donation_uses u WHERE u.donation_key_id=dk.id AND u.current_approved_revision_id IS NOT NULL)
AND EXISTS(SELECT 1 FROM charity_model_catalog pc WHERE pc.donation_key_id=dk.id
 AND (pc.automatic_supports>0 OR pc.manual_supports>0)
 ` + candidateUnboundPredicate + `)`

// An individual key page always belongs to one donation. Read its review
// once per query, including when the page contains many keys.
func bindingKeySelection(from string, args []any, donationID int64) (string, []any) {
	const projection = `SELECT dk.id,dk.connector_type,dk.canonical_base_url,dk.display_head,dk.display_tail,dk.safe_note,
COALESCE(kl.max_concurrency,0),COALESCE(kl.max_rpm,0),COALESCE(kl.concurrency_overflow,'reject'),
COALESCE(kl.rpm_overflow,'reject'),COALESCE(kl.concurrency_queue_limit,0),COALESCE(kl.rpm_queue_limit,0),d.description,
(SELECT CASE WHEN d.status='approved' AND d.reviewed_at IS NOT NULL
             AND ` + donationstate.RecordedDecisionSQL + ` NOT IN ('reject','force_reject')
        THEN d.review_note END FROM donations d WHERE d.id=?) AS approval_note`
	values := append([]any{donationID}, args...)
	return projection + from + ` AND d.id=?`, append(values, donationID)
}

func bindingSourceSelection(modelID, now int64, keyState string, includeBound ...bool) (string, []any) {
	from := bindingSourceFrom
	if len(includeBound) > 0 && includeBound[0] {
		from = strings.ReplaceAll(from, candidateUnboundPredicate, "")
	}
	args := []any{modelID, now}
	if donationstate.Filtered(keyState) {
		from = strings.Replace(from, "WHERE cm.id=?", "LEFT JOIN endpoints e ON e.id=k.endpoint_id WHERE cm.id=?", 1)
		from += ` AND (` + donationstate.SQL() + `)=?`
		args = append(args, now, now, now, now, keyState)
	}
	return from, args
}

func (s *Service) bindingSources(ctx context.Context, role roleKind, actorID, modelID, donationID, afterID int64, limit int, keyState string, includeBound ...bool) ([]BindingDonation, []BindingSourceKey, int64, error) {
	if s == nil || ctx == nil || modelID <= 0 || donationID < 0 || afterID < 0 || limit < 1 || limit > maxPageLimit || (role != roleAdmin && role != roleSteward) || role == roleSteward && actorID <= 0 || !donationstate.Valid(keyState) {
		return nil, nil, 0, ErrInvalidRequest
	}
	if s.db == nil || nilDependency(s.donationState) {
		return nil, nil, 0, ErrUnavailable
	}
	now, err := s.nowUnix()
	if err != nil {
		return nil, nil, 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, 0, err
	}
	defer tx.Rollback()
	scope, err := s.managementScope(ctx, tx, role, actorID, modelID, false)
	if err != nil {
		return nil, nil, 0, err
	}
	if err := s.donationState.MaterializeDueExpiriesTx(ctx, tx, now, 100); err != nil {
		return nil, nil, 0, err
	}
	from, args := bindingSourceSelection(modelID, now, keyState, includeBound...)
	if scope.RestrictedKeys() {
		predicate, values := scope.KeyPredicate(now, true)
		from += " AND " + predicate
		args = append(args, values...)
	}
	var query string
	if donationID == 0 {
		query = `SELECT d.id,d.description,COUNT(DISTINCT dk.id)` + from + ` AND d.id>? GROUP BY d.id,d.description ORDER BY d.id LIMIT ?`
	} else {
		query, args = bindingKeySelection(from, args, donationID)
		query += ` AND dk.id>? ORDER BY dk.id LIMIT ?`
	}
	args = append(args, afterID, limit+1)
	rows, err := tx.QueryContext(ctx, db.MaterializePage(query, `ORDER BY id`), args...)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("charity routing: read binding sources: %w", err)
	}
	defer rows.Close()
	donations := make([]BindingDonation, 0, limit)
	keys := make([]BindingSourceKey, 0, limit)
	ids := make([]int64, 0, limit+1)
	for rows.Next() {
		var id int64
		if donationID == 0 {
			var entry BindingDonation
			if err := rows.Scan(&id, &entry.Description, &entry.KeyCount); err != nil {
				return nil, nil, 0, err
			}
			entry.ID = strconv.FormatInt(id, 10)
			donations = append(donations, entry)
		} else {
			var entry BindingSourceKey
			if err := rows.Scan(&id, &entry.Source.ConnectorType, &entry.Source.CanonicalBaseURL, &entry.Source.DisplayHead, &entry.Source.DisplayTail, &entry.Note, &entry.Source.MaxConcurrency, &entry.Source.MaxRPM, &entry.Source.ConcurrencyOverflow, &entry.Source.RPMOverflow, &entry.Source.ConcurrencyQueueLimit, &entry.Source.RPMQueueLimit, &entry.DonationNote, &entry.ApprovalNote); err != nil {
				return nil, nil, 0, err
			}
			entry.DonationKeyID = strconv.FormatInt(id, 10)
			keys = append(keys, entry)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, 0, err
	}
	rows.Close()
	next := int64(0)
	if len(ids) > limit {
		next = ids[limit-1]
		if donationID == 0 {
			donations = donations[:limit]
		} else {
			keys = keys[:limit]
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, 0, err
	}
	return donations, keys, next, nil
}

func (api *httpAPI) adminBindingDonations(w http.ResponseWriter, r *http.Request) {
	api.bindingSources(w, r, roleAdmin, 0, false)
}
func (api *httpAPI) adminBindingKeys(w http.ResponseWriter, r *http.Request) {
	api.bindingSources(w, r, roleAdmin, 0, true)
}
func (api *httpAPI) stewardBindingDonations(w http.ResponseWriter, r *http.Request, p UserPrincipal) {
	api.bindingSources(w, r, roleSteward, p.UserID, false)
}
func (api *httpAPI) stewardBindingKeys(w http.ResponseWriter, r *http.Request, p UserPrincipal) {
	api.bindingSources(w, r, roleSteward, p.UserID, true)
}

func (api *httpAPI) bindingSources(w http.ResponseWriter, r *http.Request, role roleKind, actorID int64, keys bool) {
	modelID, ok := parsePathID(w, r, "id")
	if !ok || !requireNoBody(w, r) {
		return
	}
	donationID := int64(0)
	if keys {
		donationID, ok = parsePathID(w, r, "donationId")
		if !ok {
			return
		}
	}
	values, ok := requestQuery(w, r)
	if !ok {
		return
	}
	page, numbered, pageErr := parseNumberedQuery(values, "key_state", "include_bound")
	if pageErr != nil {
		writeRoutingError(w, pageErr)
		return
	}
	if values.Has("include_bound") && values.Get("include_bound") != "true" && values.Get("include_bound") != "false" {
		writeRoutingError(w, ErrInvalidRequest)
		return
	}
	includeBound := values.Get("include_bound") == "true"
	keyState := values.Get("key_state")
	if !donationstate.Valid(keyState) || values.Has("key_state") && keyState == "" {
		writeRoutingError(w, ErrInvalidRequest)
		return
	}
	if numbered {
		donations, sourceKeys, err := api.service.bindingSourcesPage(r.Context(), role, actorID, modelID, donationID, keyState, page, includeBound)
		if err != nil {
			writeRoutingError(w, err)
			return
		}
		if keys {
			writeJSON(w, sourceKeys)
		} else {
			writeJSON(w, donations)
		}
		return
	}
	limit, cursor, ok := parsePage(values, "cursor", "limit", "key_state", "include_bound")
	if !ok {
		writeRoutingError(w, ErrInvalidRequest)
		return
	}
	now, err := api.service.nowUnix()
	if err != nil {
		writeRoutingError(w, err)
		return
	}
	scope := string(role) + "-charity-binding-donations"
	if keys {
		scope = string(role) + "-charity-binding-keys"
	}
	filterOwner := paginationOwner(role, actorID, strconv.FormatInt(modelID, 10), strconv.FormatInt(donationID, 10))
	if donationstate.Filtered(keyState) {
		filterOwner += ":key_state=" + keyState
	}
	if includeBound {
		filterOwner += ":include_bound=true"
	}
	owner, err := api.service.managementCursorOwner(r.Context(), role, actorID, modelID, filterOwner)
	if err != nil {
		writeRoutingError(w, err)
		return
	}
	after, err := api.service.decodeModelCursor(cursor, scope, owner, now)
	if err != nil {
		writeRoutingError(w, err)
		return
	}
	donations, sourceKeys, next, err := api.service.bindingSources(r.Context(), role, actorID, modelID, donationID, after, limit, keyState, includeBound)
	if err != nil {
		writeRoutingError(w, err)
		return
	}
	var nextCursor *string
	if next != 0 {
		value, err := api.service.encodeModelCursor(scope, owner, now, next)
		if err != nil {
			writeRoutingError(w, err)
			return
		}
		nextCursor = &value
	}
	if keys {
		writeJSON(w, Page[BindingSourceKey]{Data: sourceKeys, NextCursor: nextCursor})
	} else {
		writeJSON(w, Page[BindingDonation]{Data: donations, NextCursor: nextCursor})
	}
}
