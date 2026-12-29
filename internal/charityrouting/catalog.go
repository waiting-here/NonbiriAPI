package charityrouting

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/charityaccess"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

type CatalogModel struct {
	CapabilityModel
	PublicDescription  string        `json:"public_description"`
	Enabled            bool          `json:"enabled"`
	AllowedLevels      []int         `json:"allowed_levels"`
	LevelAllowed       bool          `json:"level_allowed"`
	CurrentlyAvailable bool          `json:"currently_available"`
	AvailableTypes     modeltype.Set `json:"available_types"`
	UsableTypes        modeltype.Set `json:"usable_types"`
	AvailableForMe     bool          `json:"available_for_me"`
	Availability       string        `json:"availability"`
}

type Catalog struct {
	Models         []CatalogModel      `json:"models"`
	Pagination     pagination.Metadata `json:"pagination"`
	DonationIntake string              `json:"donation_intake"`
	ServerNow      int64               `json:"server_now"`
}

type CatalogFilter struct {
	Query              string
	AllowedForMe       *bool
	AllowedLevel       *int
	CurrentlyAvailable *bool
	AvailableForMe     *bool
	ModelType          *connectorcontract.Operation
}

const catalogTables = ` FROM charity_models cm JOIN charity_model_access a ON a.model_id=cm.id`
const catalogSupplyFrom = catalogTables + ` CROSS JOIN (SELECT ? AS decision_now,? AS token_reserve,? AS charity_enabled,
    ? AS operations,? AS caller_id,? AS caller_level) cx`

type catalogReader struct {
	capabilityAccess
	now, tokenReserve, userID int64
	suspended, excludeOwn     bool
}

func (r catalogReader) supplyArgs(bits string) []any {
	return []any{r.now, r.tokenReserve, r.enabled, bits, r.userID, r.level}
}

func (s *Service) catalogReaderTx(ctx context.Context, tx *sql.Tx, userID int64) (catalogReader, error) {
	now, err := s.nowUnix()
	if err != nil {
		return catalogReader{}, err
	}
	access, err := capabilityAccessTx(ctx, tx, userID)
	if err != nil {
		return catalogReader{}, err
	}
	var tokenReserveText sql.NullString
	var suspended, mayOwn bool
	if err := tx.QueryRowContext(ctx, `SELECT CASE WHEN EXISTS(SELECT 1 FROM charity_models WHERE pricing_mode IN ('per_token','per_search_unit'))
THEN (SELECT value FROM site_config WHERE key='charity_token_reserve_milli') ELSE '1' END,
 COALESCE((SELECT charity_suspended_until>? FROM users WHERE id=?),0),
 EXISTS(SELECT 1 FROM donations WHERE user_id=?)`, now, userID, userID).Scan(&tokenReserveText, &suspended, &mayOwn); err != nil {
		return catalogReader{}, fmt.Errorf("charity routing: read catalog reserve: %w", err)
	}
	var tokenReserve int64
	if tokenReserveText.Valid {
		tokenReserve, err = strconv.ParseInt(tokenReserveText.String, 10, 64)
		if err != nil || tokenReserve < 1 || tokenReserve > db.MaxMoneyMilli {
			return catalogReader{}, ErrInvariant
		}
	}
	// Most readers have no donations. Only the self-use restriction can
	// change which physical sources a reader with access can use.
	excludeOwn := mayOwn && access.level != 5 && access.level != 6
	return catalogReader{
		capabilityAccess: access, now: now, tokenReserve: tokenReserve, userID: userID,
		suspended: suspended, excludeOwn: excludeOwn,
	}, nil
}

// Onboarding needs only the first usable operation, without listing models,
// computing their prices or reading recent request outcomes.
func (s *Service) hasUsableModel(ctx context.Context, userID int64) (usable bool, resultErr error) {
	if s == nil || s.readDB == nil || ctx == nil || userID <= 0 {
		return false, ErrInvalidRequest
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "catalog_check")
	if err != nil {
		return false, fmt.Errorf("charity routing: begin model check: %w", err)
	}
	defer func() { finish(resultErr) }()
	access, err := s.catalogReaderTx(ctx, tx, userID)
	if err != nil {
		return false, err
	}
	if access.enabled && !access.suspended {
		query := "SELECT EXISTS(SELECT 1" + catalogSupplyFrom + " WHERE (a.allowed_level_mask & ?)<>0 AND " + anyOperationSQL(access.excludeOwn) + ")"
		args := append(access.supplyArgs(allOperationBits), 1<<(access.level-1))
		if err := tx.QueryRowContext(ctx, query, args...).Scan(&usable); err != nil {
			return false, fmt.Errorf("charity routing: check usable model: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("charity routing: commit model check: %w", err)
	}
	return usable, nil
}

func (s *Service) Catalog(ctx context.Context, userID int64, filter CatalogFilter, page pagination.Request) (result Catalog, resultErr error) {
	if s == nil || s.readDB == nil || ctx == nil || userID <= 0 || !page.Valid() ||
		!utf8.ValidString(filter.Query) || utf8.RuneCountInString(filter.Query) > 128 ||
		len(filter.Query) > 512 || strings.ContainsRune(filter.Query, 0) ||
		(filter.AllowedLevel != nil && (*filter.AllowedLevel < 1 || *filter.AllowedLevel > 6)) ||
		(filter.ModelType != nil && !filter.ModelType.Valid()) {
		return Catalog{}, ErrInvalidRequest
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "catalog")
	if err != nil {
		return Catalog{}, fmt.Errorf("charity routing: begin catalog: %w", err)
	}
	defer func() { finish(resultErr) }()
	access, err := s.catalogReaderTx(ctx, tx, userID)
	if err != nil {
		return Catalog{}, err
	}
	now := access.now
	matchingBits := allOperationBits
	var requestedMask int64
	if filter.ModelType != nil {
		requestedMask, err = (modeltype.Set{*filter.ModelType}).Mask()
		if err != nil {
			return Catalog{}, ErrInvalidRequest
		}
		matchingBits = "[" + strconv.FormatInt(requestedMask, 10) + "]"
	}
	from := catalogSupplyFrom + " WHERE 1=1"
	args := access.supplyArgs(matchingBits)
	if filter.Query != "" {
		from += ` AND (instr(lower(cm.full_name),lower(?))>0 OR instr(lower(a.public_description),lower(?))>0)`
		args = append(args, filter.Query, filter.Query)
	}
	if requestedMask != 0 {
		from += ` AND (cm.model_types & ?)<>0`
		args = append(args, requestedMask)
	}
	if filter.AllowedForMe != nil {
		from += ` AND ((a.allowed_level_mask & ?)<>0)=?`
		args = append(args, 1<<(access.level-1), *filter.AllowedForMe)
	}
	if filter.AllowedLevel != nil {
		from += ` AND (a.allowed_level_mask & ?)<>0`
		args = append(args, 1<<(*filter.AllowedLevel-1))
	}
	var total int64
	var pageIDs string
	filterSupply := filter.CurrentlyAvailable != nil || filter.AvailableForMe != nil
	if !filterSupply {
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*)"+from, args...).Scan(&total); err != nil {
			return Catalog{}, fmt.Errorf("charity routing: count catalog: %w", err)
		}
	} else {
		// Apply supply before counting, with a single reference per filter.
		// Only the clamped page leaves SQLite.
		if filter.CurrentlyAvailable != nil {
			from += " AND " + anyOperationSQL(false) + "=?"
			args = append(args, *filter.CurrentlyAvailable)
		}
		if filter.AvailableForMe != nil {
			// Reuse the site filter only if removing the caller's donations
			// cannot change the candidate set. Level and suspension still apply.
			eligible := !access.suspended
			supply := ""
			if filter.CurrentlyAvailable != nil && !access.excludeOwn {
				eligible = eligible && *filter.CurrentlyAvailable
			} else {
				supply = " AND " + anyOperationSQL(access.excludeOwn)
			}
			from += " AND (? AND (a.allowed_level_mask & ?)<>0" + supply + ")=?"
			args = append(args, eligible, 1<<(access.level-1), *filter.AvailableForMe)
		}
		query := `WITH ranked AS (
 SELECT cm.id,ROW_NUMBER() OVER (ORDER BY cm.full_name,cm.id) AS pos,COUNT(*) OVER () AS total` + from + `)
SELECT COALESCE(MAX(total),0),json_group_array(id) FROM ranked
WHERE (pos-1)/?=MIN(?,(total-1)/?)`
		params := append(args, page.Size, page.Page-1, page.Size)
		if err := tx.QueryRowContext(ctx, query, params...).Scan(&total, &pageIDs); err != nil {
			return Catalog{}, fmt.Errorf("charity routing: select available catalog page: %w", err)
		}
		from = catalogTables + ` CROSS JOIN (SELECT ? AS decision_now,? AS token_reserve,? AS charity_enabled) cx WHERE cm.id IN (SELECT value FROM json_each(?))`
		args = []any{now, access.tokenReserve, access.enabled, pageIDs}
	}
	meta, offset, err := page.Window(total)
	if err != nil {
		return Catalog{}, ErrInvariant
	}
	if filterSupply {
		offset = 0 // The selected IDs already describe the clamped page.
	}
	// The page IDs and their availability were selected in this snapshot.
	// A positive match proves the whole mask for a single-operation model.
	// A negative match proves an empty mask only for an unrestricted search.
	maskSQL := siteOperationsSQL
	switch {
	case filter.CurrentlyAvailable != nil && !*filter.CurrentlyAvailable && requestedMask == 0:
		maskSQL = "0"
	case filter.CurrentlyAvailable != nil && *filter.CurrentlyAvailable,
		!access.excludeOwn && filter.AvailableForMe != nil && *filter.AvailableForMe:
		maskSQL = "CASE WHEN (cm.model_types & (cm.model_types-1))=0 THEN cm.model_types ELSE " + siteOperationsSQL + " END"
	}
	rows, err := tx.QueryContext(ctx, db.MaterializePage(`SELECT cm.id,cm.provider,cm.model,cm.full_name,cm.pricing_mode,
cm.request_user_price,cm.uncached_user_price,cm.cache_write_user_price,cm.cache_read_user_price,cm.output_user_price,
cm.discount_enabled,cm.discount_percent,cm.discount_start_at,cm.discount_end_at,
cm.enabled,a.allowed_level_mask,a.public_description,cm.model_types,cm.context_pricing,cm.recurring_discount,cm.auto_ignore_unsupported_parameters,`+maskSQL+from+` ORDER BY cm.full_name,cm.id LIMIT ? OFFSET ?`, `ORDER BY full_name,id`),
		append(args, page.Size, offset)...)
	if err != nil {
		return Catalog{}, fmt.Errorf("charity routing: read catalog page: %w", err)
	}
	models := make([]CatalogModel, 0, page.Size)
	modelIDs := make([]int64, 0, page.Size)
	for rows.Next() {
		model, modelID, err := scanCatalogModel(rows, access.level, now)
		if err != nil {
			_ = rows.Close()
			return Catalog{}, err
		}
		models = append(models, model)
		modelIDs = append(modelIDs, modelID)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return Catalog{}, fmt.Errorf("charity routing: iterate catalog: %w", err)
	}
	if err := rows.Close(); err != nil {
		return Catalog{}, fmt.Errorf("charity routing: close catalog: %w", err)
	}
	var personal map[int64]modeltype.Set
	var reuseSite map[int64]bool
	if access.enabled && access.excludeOwn && !access.suspended {
		allowed := make([]int64, 0, len(modelIDs))
		for index, model := range models {
			// A personal filter proves the whole set for a single-operation
			// model. A negative, unrestricted match proves it is empty.
			if f := filter.AvailableForMe; f != nil && (len(model.ModelTypes) == 1 || (!*f && filter.ModelType == nil)) {
				continue
			}
			if model.LevelAllowed && model.Enabled {
				allowed = append(allowed, modelIDs[index])
			}
		}
		reuseSite, err = catalogModelsWithoutOwnTx(ctx, tx, userID, allowed)
		if err != nil {
			return Catalog{}, err
		}
		if len(reuseSite) != 0 {
			allowed = slices.DeleteFunc(allowed, func(id int64) bool { return reuseSite[id] })
		}
		personal, err = availableOperationsTx(ctx, tx, allowed, now, userID, access.level)
		if err != nil {
			return Catalog{}, err
		}
		if filter.AvailableForMe != nil && *filter.AvailableForMe {
			for i, model := range models {
				if len(model.ModelTypes) == 1 && model.LevelAllowed && model.Enabled {
					personal[modelIDs[i]] = model.ModelTypes
				}
			}
		}
	}
	rates, err := observability.RecentSuccessBatchTx(ctx, tx, modelIDs, now)
	if err != nil {
		return Catalog{}, err
	}
	for index := range models {
		model := &models[index]
		id := modelIDs[index]
		model.RecentSuccess = rates[id]
		model.CurrentlyAvailable = model.AvailableTypes.Matches(filter.ModelType)
		model.UsableTypes = modeltype.Set{}
		if !access.suspended && model.LevelAllowed {
			model.UsableTypes = model.AvailableTypes
			if access.excludeOwn {
				if !reuseSite[id] {
					model.UsableTypes = personal[id]
				}
				model.UsableTypes = model.UsableTypes.Clone()
			}
		}
		model.AvailableForMe = model.UsableTypes.Matches(filter.ModelType)
		switch {
		case !access.enabled:
			model.Availability = "feature_disabled"
		case !model.Enabled:
			model.Availability = "model_disabled"
		case !model.LevelAllowed:
			model.Availability = "level_denied"
		case access.suspended:
			model.Availability = "charity_suspended"
		case model.AvailableForMe:
			model.Availability = "available"
		default:
			model.Availability = "no_usable_key"
		}
	}
	if err := tx.Commit(); err != nil {
		return Catalog{}, fmt.Errorf("charity routing: commit catalog: %w", err)
	}
	finish(nil)
	return Catalog{Models: models, Pagination: meta, DonationIntake: access.intake, ServerNow: now}, nil
}

// LEFT JOIN keeps at least one row per donation, key and target, even
// when unbound. LIMIT therefore bounds the history visited as well.
const catalogDonationModelsSQL = `SELECT b.charity_model_id FROM donations d
LEFT JOIN donation_keys dk ON dk.donation_id=d.id
LEFT JOIN charity_binding_targets t ON t.donation_key_id=dk.id
LEFT JOIN charity_model_bindings b ON b.id=t.binding_id
WHERE d.user_id=? LIMIT ?`

// catalogModelsWithoutOwnTx proves which page entries can reuse the site
// operation set. If the lookup needs more rows than the selection, discard
// the partial result and check every entry with the caller's restrictions.
func catalogModelsWithoutOwnTx(ctx context.Context, tx *sql.Tx, userID int64, ids []int64) (map[int64]bool, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := tx.QueryContext(ctx, catalogDonationModelsSQL, userID, len(ids)+1)
	if err != nil {
		return nil, fmt.Errorf("charity routing: read donor models: %w", err)
	}
	defer rows.Close()
	unrelated := make(map[int64]bool, len(ids))
	for _, id := range ids {
		unrelated[id] = true
	}
	for count := 0; rows.Next(); count++ {
		if count == len(ids) {
			return nil, nil
		}
		var modelID sql.NullInt64
		if err := rows.Scan(&modelID); err != nil {
			return nil, err
		}
		if modelID.Valid {
			delete(unrelated, modelID.Int64)
		}
	}
	return unrelated, rows.Err()
}

func scanCatalogModel(scanner interface{ Scan(...any) error }, level int, now int64) (CatalogModel, int64, error) {
	var model CatalogModel
	var id, requestPrice, availableMask int64
	var mode, contextPricing, recurring string
	var tokenPrices [4]int64
	var enabled, discountEnabled, mask int
	var start, end sql.NullInt64
	if err := scanner.Scan(&id, &model.Provider, &model.Model, &model.FullName, &mode,
		&requestPrice, &tokenPrices[0], &tokenPrices[1], &tokenPrices[2], &tokenPrices[3],
		&discountEnabled, &model.Discount.Percent, &start, &end, &enabled, &mask, &model.PublicDescription, &model.ModelTypes, &contextPricing, &recurring, &model.AutoIgnoreUnsupportedParameters, &availableMask); err != nil {
		return CatalogModel{}, 0, fmt.Errorf("charity routing: scan catalog model: %w", err)
	}
	model.AvailableTypes = modeltype.Set{}
	if availableMask != 0 {
		if err := model.AvailableTypes.Scan(availableMask); err != nil {
			return CatalogModel{}, 0, ErrInvariant
		}
	}
	model.ID = strconv.FormatInt(id, 10)
	model.Enabled = enabled == 1
	model.Discount.Enabled = discountEnabled == 1
	if start.Valid {
		model.Discount.StartAt = &start.Int64
	}
	if end.Valid {
		model.Discount.EndAt = &end.Int64
	}
	var err error
	model.AllowedLevels, err = charityaccess.Levels(mask)
	if err != nil {
		return CatalogModel{}, 0, ErrInvariant
	}
	model.LevelAllowed = charityaccess.Allows(mask, level)
	if err := projectCapabilityDiscount(&model.CapabilityModel, recurring, now); err != nil {
		return CatalogModel{}, 0, err
	}
	model.Pricing, err = capabilityPricing(mode, requestPrice, tokenPrices, model.Discount.Percent, model.EffectiveDiscount.Percent.BasisPoints())
	if err != nil {
		return CatalogModel{}, 0, err
	}
	if err := capabilityContextPricing(&model.Pricing, contextPricing, model.Discount.Percent, model.EffectiveDiscount.Percent.BasisPoints()); err != nil {
		return CatalogModel{}, 0, err
	}
	return model, id, nil
}

func (api *httpAPI) catalog(writer http.ResponseWriter, request *http.Request, principal UserPrincipal) {
	values, ok := requestQuery(writer, request)
	if !ok {
		return
	}
	if values.Get("view") == "has_usable_model" && exactQuery(values, "view") {
		usable, err := api.service.hasUsableModel(request.Context(), principal.UserID)
		if err != nil {
			writeRoutingError(writer, err)
			return
		}
		writeJSON(writer, map[string]bool{"has_usable_model": usable})
		return
	}
	if values.Get("view") == "donation_intake" && exactQuery(values, "view") {
		intake, err := api.service.DonationIntake(request.Context(), principal.UserID)
		if err != nil {
			writeRoutingError(writer, err)
			return
		}
		writeJSON(writer, map[string]string{"donation_intake": intake})
		return
	}
	if !exactQuery(values, "view", "page", "page_size", "q", "allowed_for_me", "allowed_level", "currently_available", "available_for_me", "model_type") || values.Get("view") != "catalog" {
		writeRoutingError(writer, ErrInvalidRequest)
		return
	}
	page, _, err := pagination.Parse(values)
	if err != nil {
		writeRoutingError(writer, ErrInvalidRequest)
		return
	}
	_, present := values["allowed_for_me"]
	allowed, err := parseEnabledFilter(values.Get("allowed_for_me"), present)
	if err != nil {
		writeRoutingError(writer, err)
		return
	}
	_, present = values["currently_available"]
	available, err := parseEnabledFilter(values.Get("currently_available"), present)
	if err != nil {
		writeRoutingError(writer, err)
		return
	}
	_, present = values["available_for_me"]
	personal, err := parseEnabledFilter(values.Get("available_for_me"), present)
	if err != nil {
		writeRoutingError(writer, err)
		return
	}
	filter := CatalogFilter{Query: values.Get("q"), AllowedForMe: allowed, CurrentlyAvailable: available, AvailableForMe: personal}
	if entries, present := values["model_type"]; present {
		if len(entries) != 1 {
			writeRoutingError(writer, ErrInvalidRequest)
			return
		}
		modelType := connectorcontract.Operation(entries[0])
		if !modelType.Valid() {
			writeRoutingError(writer, ErrInvalidRequest)
			return
		}
		filter.ModelType = &modelType
	}
	if entries, present := values["allowed_level"]; present {
		if len(entries) != 1 || len(entries[0]) != 1 || entries[0][0] < '1' || entries[0][0] > '6' {
			writeRoutingError(writer, ErrInvalidRequest)
			return
		}
		level := int(entries[0][0] - '0')
		filter.AllowedLevel = &level
	}
	value, err := api.service.Catalog(request.Context(), principal.UserID, filter, page)
	if err != nil {
		writeRoutingError(writer, err)
		return
	}
	writeJSON(writer, value)
}
