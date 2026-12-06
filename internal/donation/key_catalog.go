package donation

import (
	"context"
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/connectionstore"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

const (
	routeAdminKeyCatalog   = "/admin/api/donations/{id}/keys/{keyId}/catalog"
	routeStewardKeyCatalog = "/api/steward/donations/{id}/keys/{keyId}/catalog"
)

type KeyCatalogSource struct {
	Scope                   string `json:"scope"`
	DiscoverySourceID       string `json:"discovery_source_id"`
	DiscoverySourceRevision string `json:"discovery_source_revision"`
	DiscoveryState          string `json:"discovery_state"`
	DiscoveredCount         *int   `json:"discovered_count,omitempty"`
}

type KeyCatalogItem struct {
	ModelID             string `json:"model_id"`
	DisplayName         string `json:"display_name"`
	InPendingDiscovery  bool   `json:"in_pending_discovery"`
	InApprovedDiscovery bool   `json:"in_approved_discovery"`
	InDonorManual       bool   `json:"in_donor_manual"`
	InCharityManual     bool   `json:"in_charity_manual"`
	DiscoverySourceID   string `json:"discovery_source_id,omitempty"`
}

type KeyCatalogPage struct {
	Sources    []KeyCatalogSource  `json:"sources"`
	Data       []KeyCatalogItem    `json:"data"`
	Pagination pagination.Metadata `json:"pagination"`
}

func (s *Service) KeyCatalogAdmin(ctx context.Context, donationID, keyID int64, q string, page pagination.Request) (KeyCatalogPage, error) {
	return s.keyCatalogPage(ctx, reviewerAdmin, 0, donationID, keyID, q, page)
}

func (s *Service) KeyCatalogSteward(ctx context.Context, userID, donationID, keyID int64, q string, page pagination.Request) (KeyCatalogPage, error) {
	if ctx != nil && authz.StewardPermissionFromContext(ctx) == "" {
		ctx = authz.WithStewardPermission(ctx, "donations.browse")
	}
	return s.keyCatalogPage(ctx, reviewerSteward, userID, donationID, keyID, q, page)
}

func (s *Service) keyCatalogPage(ctx context.Context, role reviewerRole, actorID, donationID, keyID int64, q string, page pagination.Request) (KeyCatalogPage, error) {
	out := KeyCatalogPage{
		Sources: []KeyCatalogSource{},
		Data:    []KeyCatalogItem{},
	}
	q = strings.TrimSpace(q)
	if ctx == nil || donationID <= 0 || keyID <= 0 || !page.Valid() || !utf8.ValidString(q) || utf8.RuneCountInString(q) > 200 {
		return out, ErrInvalidRequest
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	tx, scope, err := s.beginScopedTx(ctx, role, actorID, true)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()

	now, err := s.nowUnix()
	if err != nil {
		return out, err
	}
	if err := requireManagedDonationTx(ctx, tx, role, donationID, now); err != nil {
		return out, err
	}
	if err := scope.RequireKey(ctx, tx, donationID, keyID, now, false); err != nil {
		return out, scopeError(err)
	}

	sources, err := readKeyCatalogSourcesTx(ctx, tx, keyID)
	if err != nil {
		return out, err
	}
	out.Sources = sources

	items, meta, err := readKeyCatalogItemsTx(ctx, tx, donationID, keyID, q, page)
	if err != nil {
		return out, err
	}
	out.Data = items
	out.Pagination = meta

	if err := tx.Commit(); err != nil {
		return out, err
	}
	return out, nil
}

func readKeyCatalogSourcesTx(ctx context.Context, tx *sql.Tx, keyID int64) ([]KeyCatalogSource, error) {
	sources := []KeyCatalogSource{}
	query := `SELECT rev.scope,sr.source_id,sr.source_revision,COALESCE(cur.state,'unknown'),succ.id IS NOT NULL,COALESCE(succ.model_count,0)
FROM (
 SELECT 'pending' AS scope,0 AS scope_ord,` + connectionstore.DiscoverySourceRevisionSQL + ` AS sr_id
 FROM donation_keys dk
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id=u.current_pending_revision_id AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
 WHERE dk.id=?
 UNION
 SELECT 'approved' AS scope,1 AS scope_ord,` + connectionstore.DiscoverySourceRevisionSQL + ` AS sr_id
 FROM donation_keys dk
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id=u.current_approved_revision_id AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
 WHERE dk.id=?
) rev
JOIN discovery_source_revisions sr ON sr.id=rev.sr_id
LEFT JOIN discovery_source_states st ON st.source_revision_id=sr.id
LEFT JOIN discovery_runs cur ON cur.id=st.current_run_id AND cur.source_revision_id=sr.id
LEFT JOIN discovery_runs succ ON succ.id=COALESCE(st.last_successful_run_id,CASE WHEN cur.state='succeeded' THEN cur.id END) AND succ.source_revision_id=sr.id AND succ.state='succeeded'
GROUP BY rev.scope,rev.scope_ord,sr.id,sr.source_id,sr.source_revision,cur.state,succ.id,succ.model_count
ORDER BY rev.scope_ord ASC,sr.source_id ASC,sr.source_revision ASC`

	rows, err := tx.QueryContext(ctx, query, keyID, keyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var scope, state string
		var sourceID, sourceRev int64
		var hasCount bool
		var count int
		if err := rows.Scan(&scope, &sourceID, &sourceRev, &state, &hasCount, &count); err != nil {
			return nil, err
		}
		switch state {
		case "unknown", "checking", "succeeded", "failed":
		default:
			return nil, ErrInvariant
		}
		item := KeyCatalogSource{
			Scope:                   scope,
			DiscoverySourceID:       strconv.FormatInt(sourceID, 10),
			DiscoverySourceRevision: strconv.FormatInt(sourceRev, 10),
			DiscoveryState:          state,
		}
		if hasCount {
			n := count
			item.DiscoveredCount = &n
		}
		sources = append(sources, item)
	}
	return sources, rows.Err()
}

var keyCatalogMergedCTE = `WITH raw_models AS (
 SELECT c.normalized_model_id AS model_id,c.normalized_model_id AS display_name,
  1 AS in_pending,0 AS in_approved,0 AS in_donor_manual,0 AS in_charity_manual,
  sr.source_id AS pending_source_id,0 AS approved_source_id,0 AS has_charity_label
 FROM donation_keys dk
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id=u.current_pending_revision_id AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
 JOIN discovery_source_revisions sr ON sr.id=` + connectionstore.DiscoverySourceRevisionSQL + `
 JOIN discovery_source_states st ON st.source_revision_id=sr.id
 JOIN discovery_runs r ON r.id=COALESCE(st.last_successful_run_id,st.current_run_id) AND r.source_revision_id=sr.id AND r.state='succeeded'
 JOIN model_catalog_entries c INDEXED BY idx_catalog_run_model ON c.discovery_run_id=r.id AND c.source_type='automatic'
 WHERE dk.id=?
 UNION ALL
 SELECT c.normalized_model_id,c.normalized_model_id,
  0,1,0,0,0,sr.source_id,0
 FROM donation_keys dk
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id=u.current_approved_revision_id AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
 JOIN discovery_source_revisions sr ON sr.id=` + connectionstore.DiscoverySourceRevisionSQL + `
 JOIN discovery_source_states st ON st.source_revision_id=sr.id
 JOIN discovery_runs r ON r.id=COALESCE(st.last_successful_run_id,st.current_run_id) AND r.source_revision_id=sr.id AND r.state='succeeded'
 JOIN model_catalog_entries c INDEXED BY idx_catalog_run_model ON c.discovery_run_id=r.id AND c.source_type='automatic'
 WHERE dk.id=?
 UNION ALL
 SELECT c.normalized_model_id,c.normalized_model_id,
  0,0,1,0,0,0,0
 FROM donation_keys dk
 JOIN donations d ON d.id=dk.donation_id
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id IN (u.current_pending_revision_id,u.current_approved_revision_id) AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id AND a.owner_user_id=d.user_id AND a.relationship_valid=1
 JOIN model_catalog_entries c ON c.endpoint_key_id=a.endpoint_key_id AND c.source_type='manual'
 WHERE dk.id=? AND dk.donation_id=?
 UNION ALL
 SELECT dm.normalized_model_id,dm.display_name,
  0,0,0,1,0,0,1
 FROM donation_key_manual_models dm
 WHERE dm.donation_key_id=?
),
merged AS (
 SELECT model_id,
  COALESCE(MAX(CASE WHEN has_charity_label=1 THEN display_name END),model_id) AS display_name,
  MAX(in_pending) AS in_pending,
  MAX(in_approved) AS in_approved,
  MAX(in_donor_manual) AS in_donor_manual,
  MAX(in_charity_manual) AS in_charity_manual,
  CASE WHEN MAX(pending_source_id)>0 THEN MAX(pending_source_id) ELSE MAX(approved_source_id) END AS source_id
 FROM raw_models
 WHERE model_id<>''
 GROUP BY model_id
)`

func readKeyCatalogItemsTx(ctx context.Context, tx *sql.Tx, donationID, keyID int64, q string, page pagination.Request) ([]KeyCatalogItem, pagination.Metadata, error) {
	items := []KeyCatalogItem{}
	const filterSQL = ` WHERE (?='' OR instr(lower(model_id),lower(?))>0 OR instr(lower(display_name),lower(?))>0)`
	baseArgs := []any{keyID, keyID, keyID, donationID, keyID, q, q, q}

	var total int64
	if err := tx.QueryRowContext(ctx, keyCatalogMergedCTE+` SELECT COUNT(*) FROM merged`+filterSQL, baseArgs...).Scan(&total); err != nil {
		return nil, pagination.Metadata{}, err
	}
	meta, offset, err := page.Window(total)
	if err != nil {
		return nil, pagination.Metadata{}, ErrInvalidRequest
	}
	if total == 0 || offset >= total {
		return items, meta, nil
	}

	selectArgs := append(append([]any{}, baseArgs...), page.Size, offset)
	rows, err := tx.QueryContext(ctx, keyCatalogMergedCTE+` SELECT model_id,display_name,in_pending,in_approved,in_donor_manual,in_charity_manual,source_id FROM merged`+filterSQL+` ORDER BY model_id ASC LIMIT ? OFFSET ?`, selectArgs...)
	if err != nil {
		return nil, pagination.Metadata{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var item KeyCatalogItem
		var inPending, inApproved, inDonor, inCharity int
		var sourceID int64
		if err := rows.Scan(&item.ModelID, &item.DisplayName, &inPending, &inApproved, &inDonor, &inCharity, &sourceID); err != nil {
			return nil, pagination.Metadata{}, err
		}
		item.InPendingDiscovery = inPending > 0
		item.InApprovedDiscovery = inApproved > 0
		item.InDonorManual = inDonor > 0
		item.InCharityManual = inCharity > 0
		if sourceID > 0 {
			item.DiscoverySourceID = strconv.FormatInt(sourceID, 10)
		}
		items = append(items, item)
	}
	return items, meta, rows.Err()
}

func (api *httpAPI) keyCatalogHandler(role reviewerRole) AuthorizedUserHandler {
	return func(w http.ResponseWriter, r *http.Request, p UserPrincipal) {
		donationID, ok := parsePathID(w, r, "id")
		if !ok {
			return
		}
		keyID, ok := parsePathID(w, r, "keyId")
		if !ok || !requireNoBody(w, r) {
			return
		}
		values, ok := requestQuery(w, r)
		if !ok {
			return
		}
		page, err := parseNumberedQuery(values, "q")
		if err != nil {
			writeDonationError(w, err)
			return
		}
		q := values.Get("q")
		var out KeyCatalogPage
		if role == reviewerAdmin {
			out, err = api.service.KeyCatalogAdmin(r.Context(), donationID, keyID, q, page)
		} else {
			out, err = api.service.KeyCatalogSteward(r.Context(), p.UserID, donationID, keyID, q, page)
		}
		if err != nil {
			writeDonationError(w, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, out)
	}
}
