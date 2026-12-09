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
	generation              int64
}

type KeyCatalogItem struct {
	ModelID     string `json:"model_id"`
	DisplayName string `json:"display_name"`
	KeyCatalogOrigins
	manualID, manualRevision *string
}

type KeyCatalogOrigins struct {
	InPendingDiscovery      bool   `json:"in_pending_discovery"`
	InApprovedDiscovery     bool   `json:"in_approved_discovery"`
	InDonorManual           bool   `json:"in_donor_manual"`
	InCharityManual         bool   `json:"in_charity_manual"`
	DiscoverySourceID       string `json:"discovery_source_id,omitempty"`
	DiscoverySourceRevision string `json:"discovery_source_revision,omitempty"`
}

type KeyCatalogPage struct {
	manualRevision string
	Sources        []KeyCatalogSource  `json:"sources"`
	Data           []KeyCatalogItem    `json:"data"`
	Pagination     pagination.Metadata `json:"pagination"`
}

func (s *Service) KeyCatalogAdmin(ctx context.Context, donationID, keyID int64, q string, page pagination.Request) (KeyCatalogPage, error) {
	return s.keyCatalogPage(ctx, reviewerAdmin, 0, donationID, keyID, q, page)
}

func (s *Service) KeyCatalogSteward(ctx context.Context, userID, donationID, keyID int64, q string, page pagination.Request) (KeyCatalogPage, error) {
	if ctx != nil {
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

	if err := tx.QueryRowContext(ctx, "SELECT CAST(manual_catalog_revision AS TEXT) FROM donation_keys WHERE id=?", keyID).Scan(&out.manualRevision); err != nil {
		return out, err
	}
	sources, err := readKeyCatalogSourcesTx(ctx, tx, keyID, now)
	if err != nil {
		return out, err
	}
	out.Sources = sources

	items, meta, err := readKeyCatalogItemsTx(ctx, tx, keyID, now, q, page)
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

// After removal or expiry the owner's personal catalog is private again,
// even before a cleanup job has materialized the end of membership.
// A deleted explicit source must never fall back to a different, newer source.
const reviewGrantJoins = `
 JOIN donation_key_memberships mbr ON mbr.donation_key_id=dk.id AND mbr.donation_id=dk.donation_id AND mbr.endpoint_key_id=dk.endpoint_key_id
 JOIN donations owner ON owner.id=dk.donation_id AND owner.terminal_at IS NULL
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id AND a.endpoint_key_id=dk.endpoint_key_id
  AND a.owner_user_id=owner.user_id AND a.relationship_valid=1 AND dk.ended_at IS NULL
  AND (dk.expires_at IS NULL OR dk.expires_at>?)`

var reviewSourceSQL = `CASE WHEN ur.source_discovery_revision_id IS NOT NULL THEN ur.discovery_source_revision_id ELSE ` + connectionstore.DiscoverySourceRevisionSQL + ` END`

// keySelection is a repository-owned query for already authorized donation keys.
func reviewUsesSQL(keySelection string, pendingOnly bool) string {
	pointer := "ur.id IN (u.current_pending_revision_id,u.current_approved_revision_id)"
	if pendingOnly {
		pointer = "ur.id=u.current_pending_revision_id"
	}
	return `WITH selected AS (` + keySelection + `), submitted AS (
 SELECT DISTINCT dk.id AS key_id,ur.review_state AS scope,a.endpoint_key_id,a.owner_user_id,a.credential_id,a.credential_version_id,` + reviewSourceSQL + ` AS sr_id
 FROM selected k JOIN donation_keys dk ON dk.id=k.key_id
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ` + pointer + ` AND ur.use_id=u.id` + reviewGrantJoins + `
), sources AS (
 SELECT DISTINCT sub.key_id,sub.scope,sr.source_id,sr.source_revision,COALESCE(cur.state,'unknown') AS state,
  succ.id AS run_id,succ.model_count,MAX(1,COALESCE(st.result_generation,0)) AS generation
 FROM submitted sub
 JOIN discovery_source_revisions sr ON sr.id=sub.sr_id AND sr.owner_user_id=sub.owner_user_id
  AND sr.credential_id=sub.credential_id AND sr.credential_version_id=sub.credential_version_id
 LEFT JOIN discovery_source_states st ON st.source_revision_id=sr.id
 LEFT JOIN discovery_runs cur ON cur.id=st.current_run_id AND cur.source_revision_id=sr.id
 LEFT JOIN discovery_runs succ ON succ.id=COALESCE(st.last_successful_run_id,st.current_run_id)
  AND succ.source_revision_id=sr.id AND succ.state='succeeded'
)`
}

var reviewUsesCTE = reviewUsesSQL("SELECT ?1 AS key_id", false)

func readKeyCatalogSourcesTx(ctx context.Context, tx *sql.Tx, keyID, now int64) ([]KeyCatalogSource, error) {
	sources := []KeyCatalogSource{}
	rows, err := tx.QueryContext(ctx, reviewUsesCTE+`
 SELECT scope,source_id,source_revision,state,run_id IS NOT NULL,COALESCE(model_count,0),generation
 FROM sources ORDER BY scope='pending' DESC,source_id,source_revision`, keyID, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var scope, state string
		var sourceID, sourceRev, generation int64
		var hasCount bool
		var count int
		if err := rows.Scan(&scope, &sourceID, &sourceRev, &state, &hasCount, &count, &generation); err != nil {
			return nil, err
		}
		switch state {
		case "unknown", "checking", "succeeded", "failed":
		default:
			return nil, ErrInvariant
		}
		item := KeyCatalogSource{
			Scope:                   scope,
			generation:              generation,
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

// Manual declarations belong to the submitted key. Attach them to every
// matching discovery origin without manufacturing automatic evidence for
// manual-only rows. Reduce repeated uses to distinct runs before reading models.
var keyCatalogMergedCTE = reviewUsesCTE + `,
automatic AS (
 SELECT c.normalized_model_id AS model_id,s.source_id,s.source_revision,
  MAX(s.scope='pending') AS in_pending,MAX(s.scope='approved') AS in_approved
 FROM sources s CROSS JOIN model_catalog_entries c INDEXED BY idx_catalog_run_model
  ON c.discovery_run_id=s.run_id AND c.source_type='automatic'
 GROUP BY c.normalized_model_id,s.source_id,s.source_revision
),
donor AS (
 SELECT c.normalized_model_id AS model_id
 FROM model_catalog_entries c WHERE c.endpoint_key_id IN (SELECT endpoint_key_id FROM submitted)
  AND c.source_type='manual'
),
names AS (
 SELECT model_id FROM automatic UNION SELECT model_id FROM donor
 UNION SELECT normalized_model_id FROM donation_key_manual_models WHERE donation_key_id=?1
),
merged AS (
 SELECT n.model_id,COALESCE(dm.display_name,n.model_id) AS display_name,
  COALESCE(a.in_pending,0) AS in_pending,COALESCE(a.in_approved,0) AS in_approved,
  d.model_id IS NOT NULL AS in_donor_manual,dm.id IS NOT NULL AS in_charity_manual,
  COALESCE(a.source_id,0) AS source_id,COALESCE(a.source_revision,0) AS source_revision,
  CAST(dm.id AS TEXT) AS manual_id,CAST(dm.revision AS TEXT) AS manual_revision
 FROM names n LEFT JOIN automatic a ON a.model_id=n.model_id
 LEFT JOIN donor d ON d.model_id=n.model_id
 LEFT JOIN donation_key_manual_models dm ON dm.donation_key_id=?1 AND dm.normalized_model_id=n.model_id
)`

func readKeyCatalogItemsTx(ctx context.Context, tx *sql.Tx, keyID, now int64, q string, page pagination.Request) ([]KeyCatalogItem, pagination.Metadata, error) {
	items := []KeyCatalogItem{}
	const filterSQL = ` WHERE (?='' OR instr(lower(model_id),lower(?))>0 OR instr(lower(display_name),lower(?))>0)`
	baseArgs := []any{keyID, now, q, q, q}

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
	rows, err := tx.QueryContext(ctx, keyCatalogMergedCTE+` SELECT model_id,display_name,in_pending,in_approved,in_donor_manual,in_charity_manual,source_id,source_revision,manual_id,manual_revision FROM merged`+filterSQL+` ORDER BY model_id,source_id,source_revision LIMIT ? OFFSET ?`, selectArgs...)
	if err != nil {
		return nil, pagination.Metadata{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var item KeyCatalogItem
		var sourceID, sourceRev int64
		if err := rows.Scan(&item.ModelID, &item.DisplayName, &item.InPendingDiscovery, &item.InApprovedDiscovery,
			&item.InDonorManual, &item.InCharityManual, &sourceID, &sourceRev, &item.manualID, &item.manualRevision); err != nil {
			return nil, pagination.Metadata{}, err
		}
		if sourceID > 0 {
			item.DiscoverySourceID = strconv.FormatInt(sourceID, 10)
			item.DiscoverySourceRevision = strconv.FormatInt(sourceRev, 10)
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
