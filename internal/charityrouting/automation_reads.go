package charityrouting

import (
	"context"
	"database/sql"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/connectionstore"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

type AutomationPage[T any] struct {
	Data       []T                  `json:"data"`
	Pagination *pagination.Metadata `json:"pagination"`
}

type AutomationBinding struct {
	AdminBinding
	State string `json:"state"`
}
type AutomationBindings struct {
	AutomationPage[AutomationBinding]
	BindingRevision string `json:"binding_revision"`
}

func (s *Service) AutomationBindings(ctx context.Context, userID, modelID int64, q string, page pagination.Request) (AutomationBindings, error) {
	out := AutomationBindings{AutomationPage: AutomationPage[AutomationBinding]{Data: []AutomationBinding{}}}
	tx, scope, err := s.beginManagementTx(ctx, roleSteward, userID, modelID, false, true)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	current, err := readAdminBindingsTx(ctx, tx, modelID)
	if err != nil {
		return out, err
	}
	now, err := s.nowUnix()
	if err != nil {
		return out, err
	}
	current, err = scopedBindingsTx(ctx, tx, scope, current, now)
	if err != nil {
		return out, err
	}
	out.BindingRevision = current.BindingRevision
	matching := make([]AdminBinding, 0, len(current.Bindings))
	for _, item := range current.Bindings {
		if q == "" || strings.Contains(strings.ToLower(item.UpstreamModelID+" "+item.Source.CanonicalBaseURL), strings.ToLower(q)) {
			matching = append(matching, item)
		}
	}
	meta, offset, err := page.Window(int64(len(matching)))
	if err != nil {
		return out, ErrInvalidRequest
	}
	out.Pagination = &meta
	gate, err := capabilityGateTx(ctx, tx, "charity_enabled")
	if err != nil {
		return out, err
	}
	var reserveText sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT value FROM site_config WHERE key='charity_token_reserve_milli'`).Scan(&reserveText)
	if err != nil && err != sql.ErrNoRows {
		return out, err
	}
	reserve := int64(0)
	if reserveText.Valid {
		reserve, err = strconv.ParseInt(reserveText.String, 10, 64)
		if err != nil {
			return out, err
		}
	}
	end := int(offset) + page.Size
	if end > len(matching) {
		end = len(matching)
	}
	for _, item := range matching[int(offset):end] {
		var state string
		query := `SELECT ` + keyModelStateSQL() + keyModelFrom + ` AND rb.id=?`
		err = tx.QueryRowContext(ctx, query, now, reserve, gate == "1", item.DonationID, item.DonationKeyID, item.ID).Scan(&state)
		if err != nil {
			return out, err
		}
		out.Data = append(out.Data, AutomationBinding{AdminBinding: item, State: state})
	}
	return out, tx.Commit()
}

// Automation keeps its established projection when web management adds markers.
type AutomationBindingCandidate struct {
	DonationKeyID   string          `json:"donation_key_id"`
	DonationID      string          `json:"donation_id"`
	Source          CandidateSource `json:"source"`
	UpstreamModelID string          `json:"upstream_model_id"`
	SourceTypes     []string        `json:"source_types"`
}

func (s *Service) AutomationCandidates(ctx context.Context, userID, modelID int64, q string, page pagination.Request) (AutomationPage[AutomationBindingCandidate], error) {
	value, err := s.candidatesPage(ctx, roleSteward, userID, modelID, CandidateQuery{Query: q, omitBindingMarkers: true}, page)
	out := AutomationPage[AutomationBindingCandidate]{Data: []AutomationBindingCandidate{}, Pagination: value.Pagination}
	for _, item := range value.Data {
		out.Data = append(out.Data, AutomationBindingCandidate{item.DonationKeyID, item.DonationID, item.Source, item.UpstreamModelID, item.SourceTypes})
	}
	return out, err
}

type AutomationCatalog struct {
	AutomationPage[ManualCandidate]
	ManualCatalogRevision string `json:"manual_catalog_revision"`
	DiscoveryRevision     string `json:"discovery_revision"`
	DiscoveryState        string `json:"discovery_state"`
}

func (s *Service) AutomationCatalog(ctx context.Context, userID, donationID, keyID int64, q string, page pagination.Request) (AutomationCatalog, error) {
	out := AutomationCatalog{}
	tx, scope, err := s.beginManagementTx(ctx, roleSteward, userID, 0, false, true)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	now, err := s.nowUnix()
	if err != nil {
		return out, err
	}
	if err = scope.RequireKey(ctx, tx, donationID, keyID, now, false); err != nil {
		return out, managementScopeError(err)
	}
	var owned bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM donation_keys WHERE id=? AND donation_id=?)`, keyID, donationID).Scan(&owned)
	if err != nil {
		return out, err
	}
	if !owned {
		return out, ErrNotFound
	}
	out.Data, out.Pagination, out.ManualCatalogRevision, err = readAutomationCatalogCandidatesTx(ctx, tx, donationID, keyID, q, page)
	if err != nil {
		return out, err
	}
	var revision int64
	err = tx.QueryRowContext(ctx, `SELECT
 COALESCE(e.revision, (
  SELECT MAX(COALESCE(st.result_generation,1))
  FROM donation_uses u
  JOIN donation_use_revisions ur ON ur.id IN (u.current_pending_revision_id,u.current_approved_revision_id) AND ur.use_id=u.id
  JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
  JOIN discovery_source_states st ON st.source_revision_id=`+connectionstore.DiscoverySourceRevisionSQL+`
  WHERE u.donation_key_id=dk.id
 ), 1),
 COALESCE(e.state, (
  SELECT cur.state
  FROM donation_uses u
  JOIN donation_use_revisions ur ON ur.id IN (u.current_pending_revision_id,u.current_approved_revision_id) AND ur.use_id=u.id
  JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
  JOIN discovery_source_states st ON st.source_revision_id=`+connectionstore.DiscoverySourceRevisionSQL+`
  JOIN discovery_runs cur ON cur.id=st.current_run_id AND cur.source_revision_id=st.source_revision_id
  WHERE u.donation_key_id=dk.id
  ORDER BY CASE WHEN ur.id=u.current_pending_revision_id THEN 0 ELSE 1 END, u.id ASC
  LIMIT 1
 ), 'unknown')
FROM donation_keys dk
LEFT JOIN model_discovery_evidence e ON e.endpoint_key_id=dk.endpoint_key_id
WHERE dk.id=?`, keyID).Scan(&revision, &out.DiscoveryState)
	if err != nil {
		return out, err
	}
	out.DiscoveryRevision = strconv.FormatInt(revision, 10)
	return out, tx.Commit()
}

func readAutomationCatalogCandidatesTx(ctx context.Context, tx *sql.Tx, donationID, keyID int64, q string, page pagination.Request) ([]ManualCandidate, *pagination.Metadata, string, error) {
	var revision int64
	if err := tx.QueryRowContext(ctx, `SELECT manual_catalog_revision FROM donation_keys WHERE id=?`, keyID).Scan(&revision); err != nil {
		return nil, nil, "", err
	}
	cte := `WITH raw AS (
 SELECT ac.normalized_model_id AS model_id,1 AS auto_src,0 AS donor_src,0 AS charity_src
 FROM donation_keys dk
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id IN (u.current_pending_revision_id,u.current_approved_revision_id) AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id
 JOIN discovery_source_states st ON st.source_revision_id=` + connectionstore.DiscoverySourceRevisionSQL + `
 JOIN discovery_runs r ON r.id=COALESCE(st.last_successful_run_id,st.current_run_id) AND r.source_revision_id=st.source_revision_id AND r.state='succeeded'
 JOIN model_catalog_entries ac INDEXED BY idx_catalog_run_model ON ac.discovery_run_id=r.id AND ac.source_type='automatic'
 WHERE dk.id=?
 UNION ALL
 SELECT dc.normalized_model_id,0,1,0
 FROM donation_keys dk
 JOIN donations d ON d.id=dk.donation_id
 JOIN donation_uses u ON u.donation_key_id=dk.id
 JOIN donation_use_revisions ur ON ur.id IN (u.current_pending_revision_id,u.current_approved_revision_id) AND ur.use_id=u.id
 JOIN endpoint_grant_authorizations a ON a.grant_revision_id=ur.grant_revision_id AND a.owner_user_id=d.user_id AND a.relationship_valid=1
 JOIN model_catalog_entries dc ON dc.endpoint_key_id=a.endpoint_key_id AND dc.source_type='manual'
 WHERE dk.id=? AND dk.donation_id=?
 UNION ALL
 SELECT dm.normalized_model_id,0,0,1
 FROM donation_key_manual_models dm
 WHERE dm.donation_key_id=?
),
grouped AS (
 SELECT r.model_id,COALESCE(dm.display_name,r.model_id) AS display_name,
  MAX(r.auto_src) AS auto_src,MAX(r.donor_src) AS donor_src,MAX(r.charity_src) AS charity_src,
  dm.id AS manual_id,dm.revision AS manual_rev
 FROM raw r
 LEFT JOIN donation_key_manual_models dm ON dm.donation_key_id=? AND dm.normalized_model_id=r.model_id
 WHERE r.model_id<>''
 GROUP BY r.model_id
)`
	filter := ""
	baseArgs := []any{keyID, keyID, donationID, keyID, keyID}
	if q != "" {
		filter = ` WHERE (instr(lower(model_id),lower(?))>0 OR instr(lower(display_name),lower(?))>0)`
		baseArgs = append(baseArgs, q, q)
	}
	var total int64
	if err := tx.QueryRowContext(ctx, cte+` SELECT COUNT(*) FROM grouped`+filter, baseArgs...).Scan(&total); err != nil {
		return nil, nil, "", err
	}
	meta, offset, err := page.Window(total)
	if err != nil {
		return nil, nil, "", ErrInvalidRequest
	}
	out := make([]ManualCandidate, 0)
	if total == 0 || offset >= total {
		return out, &meta, strconv.FormatInt(revision, 10), nil
	}
	selectArgs := append(append([]any{}, baseArgs...), page.Size, offset)
	rows, err := tx.QueryContext(ctx, cte+` SELECT model_id,display_name,auto_src,donor_src,charity_src,manual_id,manual_rev FROM grouped`+filter+` ORDER BY model_id ASC LIMIT ? OFFSET ?`, selectArgs...)
	if err != nil {
		return nil, nil, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var item ManualCandidate
		var autoSrc, donorSrc, charitySrc int
		var id, rev sql.NullInt64
		if err = rows.Scan(&item.UpstreamModelID, &item.DisplayName, &autoSrc, &donorSrc, &charitySrc, &id, &rev); err != nil {
			return nil, nil, "", err
		}
		switch {
		case autoSrc > 0 && (charitySrc > 0 || donorSrc > 0):
			item.Source = "both"
		case autoSrc > 0:
			item.Source = "automatic"
		case charitySrc > 0:
			item.Source = "manual"
		default:
			item.Source = "donor_manual"
		}
		item.Verified = autoSrc > 0
		if id.Valid {
			idText, revisionText := strconv.FormatInt(id.Int64, 10), strconv.FormatInt(rev.Int64, 10)
			item.ManualEntryID = &idText
			item.ManualEntryRevision = &revisionText
		}
		out = append(out, item)
	}
	return out, &meta, strconv.FormatInt(revision, 10), rows.Err()
}

func (s *Service) AutomationModels(ctx context.Context, actorID int64, query string, page pagination.Request) (AutomationPage[StewardCharityModel], error) {
	var empty AutomationPage[StewardCharityModel]
	if ctx == nil || !page.Valid() || !utf8.ValidString(query) || utf8.RuneCountInString(query) > 200 {
		return empty, ErrInvalidRequest
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := s.beginPageRead(ctx, roleSteward, actorID)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	scope, err := s.managementScope(ctx, tx, roleSteward, actorID, 0, true)
	if err != nil {
		return empty, err
	}
	selection := `SELECT id FROM charity_models WHERE 1=1`
	if scope.Trainee {
		selection += ` AND is_mainstream=1`
	}
	args := []any{}
	if query != "" {
		selection += ` AND (provider LIKE ? ESCAPE '\' OR model LIKE ? ESCAPE '\' OR full_name LIKE ? ESCAPE '\')`
		pattern := "%" + escapeLike(query) + "%"
		args = append(args, pattern, pattern, pattern)
	}
	metadata, offset, err := pageWindow(ctx, tx, selection, args, page)
	if err != nil {
		return empty, err
	}
	rows, err := tx.QueryContext(ctx, db.MaterializePage(selection+` ORDER BY id LIMIT ? OFFSET ?`, `ORDER BY id`), append(args, page.Size, offset)...)
	if err != nil {
		return empty, err
	}
	ids, err := scanIDs(rows)
	if err != nil {
		return empty, err
	}
	now, err := s.nowUnix()
	if err != nil {
		return empty, err
	}
	result := AutomationPage[StewardCharityModel]{Data: make([]StewardCharityModel, 0, len(ids)), Pagination: &metadata}
	models, err := getAdminModelsTx(ctx, tx, ids, now)
	if err != nil {
		return empty, err
	}
	s.attachModelCloudflareMode(models)
	for _, item := range models {
		result.Data = append(result.Data, stewardModel(item))
	}
	if err := tx.Commit(); err != nil {
		return empty, err
	}
	return result, nil
}
