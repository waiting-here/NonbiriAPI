package resources

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/modelname"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/sessionheader"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

const (
	maxPersonalModels      = 10000
	routeModelAdaptation   = "/api/models/{id}/request-adaptation"
	routeModels            = "/api/models"
	routeModel             = "/api/models/{id}"
	routeBindingCandidates = "/api/models/{id}/binding-candidates"
	routeBindings          = "/api/models/{id}/bindings"
	routeBindingBatch      = "/api/models/{id}/bindings/batch"
	routeBindingOrder      = "/api/models/{id}/bindings/order"
	routeBinding           = "/api/models/{id}/bindings/{bId}"
)

type modelRow struct {
	sessionHeaders                                                    string
	autoIgnoreUnsupportedParameters                                   bool
	cloudflareProxyEnabled                                            bool
	modelTypes                                                        modeltype.Set
	transportRule                                                     transportpolicy.Rule
	rolePolicy                                                        string
	id, revision, bindingRevision, bindingCount, createdAt, updatedAt int64
	provider, model, fullName, routeStrategy                          string
	silentRetry, flattenToolCalls                                     int
}

func (row modelRow) dto() (Model, error) {
	headers, headerErr := sessionheader.Decode(row.sessionHeaders)
	if headerErr != nil {
		return Model{}, ErrUnavailable
	}
	policy, policyErr := rolepolicy.Decode(row.rolePolicy)
	if policyErr != nil || !row.transportRule.Valid() {
		return Model{}, ErrUnavailable
	}
	id, err := decimalID(row.id)
	if err != nil || row.revision < 1 || row.bindingRevision < 0 || row.bindingCount < 0 ||
		row.silentRetry < 0 || row.silentRetry > 1 || row.flattenToolCalls < 0 || row.flattenToolCalls > 1 ||
		!validRouteStrategy(row.routeStrategy) || row.fullName != row.provider+"/"+row.model {
		return Model{}, ErrUnavailable
	}
	return Model{
		AutoIgnoreUnsupportedParameters: row.autoIgnoreUnsupportedParameters,
		SessionHeaders:                  headers, CloudflareProxyEnabled: row.cloudflareProxyEnabled, CloudflareProxyMode: "direct",
		ModelTypes: row.modelTypes.Clone(), TransportRule: row.transportRule, RolePolicy: policy, ID: id, Provider: row.provider, Model: row.model, FullName: row.fullName,
		RouteStrategy: row.routeStrategy, SilentRetry: row.silentRetry == 1,
		FlattenToolCalls: row.flattenToolCalls == 1, Revision: strconv.FormatInt(row.revision, 10),
		BindingRevision: strconv.FormatInt(row.bindingRevision, 10), BindingCount: strconv.FormatInt(row.bindingCount, 10),
		CreatedAt: row.createdAt, UpdatedAt: row.updatedAt,
	}, nil
}

func scanModel(scanner interface{ Scan(...any) error }) (Model, error) {
	var row modelRow
	if err := scanner.Scan(&row.id, &row.provider, &row.model, &row.fullName, &row.routeStrategy,
		&row.silentRetry, &row.flattenToolCalls, &row.revision, &row.bindingRevision, &row.bindingCount,
		&row.createdAt, &row.updatedAt, &row.rolePolicy, &row.transportRule, &row.modelTypes, &row.cloudflareProxyEnabled, &row.autoIgnoreUnsupportedParameters, &row.sessionHeaders); err != nil {
		return Model{}, err
	}
	return row.dto()
}

const modelSelect = `
SELECT m.id,m.provider,m.model,m.full_name,m.route_strategy,m.silent_retry,m.flatten_tool_calls,
       m.revision,m.binding_revision,(SELECT count(*) FROM model_bindings b WHERE b.model_id=m.id),
       m.created_at,m.updated_at,m.role_policy,m.transport_rule,m.model_types,m.cloudflare_proxy_enabled,m.auto_ignore_unsupported_parameters,m.session_headers
FROM models m`

func (r *Repository) ListModels(ctx context.Context, userID int64, limit int, cursor string) (Page[Model], error) {
	limit = normalizePageLimit(limit)
	if r == nil || userID <= 0 || !validPageLimit(limit) {
		return Page[Model]{}, ErrInvalidRequest
	}
	now, err := r.nowUnix()
	if err != nil {
		return Page[Model]{}, err
	}
	var afterUpdated, afterID uint64
	if cursor != "" {
		atoms, err := r.cursors.decode(cursor, "user-models", strconv.FormatInt(userID, 10), uint64(now), db.CursorUint, db.CursorUint)
		if err != nil {
			return Page[Model]{}, err
		}
		afterUpdated, afterID = atoms[0].Uint, atoms[1].Uint
		if afterID == 0 || afterID > uint64(^uint64(0)>>1) || afterUpdated > uint64(maxUnixSecond) {
			return Page[Model]{}, ErrInvalidRequest
		}
	}
	rows, err := r.readDB.QueryContext(ctx, modelSelect+`
WHERE m.user_id=? AND (?=0 OR m.updated_at<? OR (m.updated_at=? AND m.id<?))
ORDER BY m.updated_at DESC,m.id DESC LIMIT ?`, userID, afterID, afterUpdated, afterUpdated, afterID, limit+1)
	if err != nil {
		return Page[Model]{}, fmt.Errorf("resources: list models: %w", err)
	}
	defer rows.Close()
	items := make([]Model, 0, limit+1)
	for rows.Next() {
		item, err := scanModel(rows)
		if err != nil {
			return Page[Model]{}, fmt.Errorf("resources: scan model: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return Page[Model]{}, fmt.Errorf("resources: list models: %w", err)
	}
	if err := rows.Close(); err != nil {
		return Page[Model]{}, err
	}
	page := Page[Model]{Data: items}
	if len(items) > limit {
		last := items[limit-1]
		lastID, _ := parseDecimalID(last.ID)
		next, err := r.cursors.encode("user-models", strconv.FormatInt(userID, 10), uint64(now+cursorLifetime), []db.CursorAtom{
			{Kind: db.CursorUint, Uint: uint64(last.UpdatedAt)}, {Kind: db.CursorUint, Uint: uint64(lastID)},
		})
		if err != nil {
			return Page[Model]{}, err
		}
		page.Data = items[:limit]
		page.NextCursor = &next
	}
	r.attachModelCloudflareMode(page.Data)
	return page, nil
}

func (r *Repository) GetModel(ctx context.Context, userID, modelID int64) (Model, error) {
	if r == nil || userID <= 0 || modelID <= 0 {
		return Model{}, ErrNotFound
	}
	model, err := scanModel(r.readDB.QueryRowContext(ctx, modelSelect+` WHERE m.user_id=? AND m.id=?`, userID, modelID))
	if errors.Is(err, sql.ErrNoRows) {
		return Model{}, ErrNotFound
	}
	if err != nil {
		return Model{}, fmt.Errorf("resources: get model: %w", err)
	}
	return r.modelWithCloudflareMode(model), nil
}

func getModelTx(ctx context.Context, tx *sql.Tx, userID, modelID int64) (Model, error) {
	model, err := scanModel(tx.QueryRowContext(ctx, modelSelect+` WHERE m.user_id=? AND m.id=?`, userID, modelID))
	if errors.Is(err, sql.ErrNoRows) {
		return Model{}, ErrNotFound
	}
	if err != nil {
		return Model{}, fmt.Errorf("resources: read model: %w", err)
	}
	return model, nil
}

func validPersonalModelProvider(provider string) bool {
	return validateExactText(provider, 1, maxModelNameRunes) && !modelname.IsCharity(provider)
}

func validModelIdentity(provider, model string) bool {
	return validPersonalModelProvider(provider) && validateExactText(model, 1, maxModelNameRunes)
}

func validRouteStrategy(strategy string) bool {
	return strategy == "ordered" || strategy == "random" || strategy == "cache_balanced"
}

func (r *Repository) CreateModel(ctx context.Context, userID int64, mutation ControlMutation, input CreateModelInput) (MutationResult[Model], error) {
	encodedHeaders, headersErr := sessionheader.Encode(input.SessionHeaders)
	if headersErr != nil {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	if input.ModelTypes == nil {
		input.ModelTypes = modeltype.Default()
	}
	if !input.ModelTypes.Valid() {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	policy := rolepolicy.Default()
	if input.RolePolicy != nil {
		policy = input.RolePolicy.Clone()
	}
	encodedPolicy, policyErr := policy.Canonical()
	if policyErr != nil {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	if input.TransportRule == "" {
		input.TransportRule = transportpolicy.Passthrough
	}
	if input.RouteStrategy == "" {
		input.RouteStrategy = "cache_balanced"
	}
	if r == nil || userID <= 0 || mutation.Route != routeModels || mutation.Method != http.MethodPost || !mutationPathIDs(mutation) || mutation.Query != "" ||
		!input.TransportRule.Valid() || !validModelIdentity(input.Provider, input.Model) || !validRouteStrategy(input.RouteStrategy) {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	now, err := r.nowUnix()
	if err != nil {
		return MutationResult[Model]{}, err
	}
	tx, err := r.beginAuthorizedTx(ctx, userID)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	committed := false
	defer finishTx(tx, &committed)
	decision, err := beginControlMutation(ctx, tx, userID, mutation, now)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	if decision.Kind == idempotency.Replay {
		return r.replayModelMutation(decision)
	}
	modelLimit, err := readSiteLimitTx(ctx, tx, "default_model_limit", 1, maxPersonalModels)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	modelCount, err := countTx(ctx, tx, `SELECT count(*) FROM models WHERE user_id=?`, userID)
	if err != nil {
		return MutationResult[Model]{}, fmt.Errorf("resources: count models: %w", err)
	}
	if modelCount >= modelLimit {
		return MutationResult[Model]{}, ErrResourceLimit
	}
	cloudflareProxyEnabled := input.CloudflareProxyEnabled == nil || *input.CloudflareProxyEnabled
	result, err := tx.ExecContext(ctx, `
INSERT INTO models(user_id,provider,model,full_name,route_strategy,silent_retry,flatten_tool_calls,role_policy,transport_rule,model_types,cloudflare_proxy_enabled,auto_ignore_unsupported_parameters,session_headers,revision,binding_revision,created_at,updated_at)
SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND is_admin=0)`,
		userID, input.Provider, input.Model, input.Provider+"/"+input.Model, input.RouteStrategy,
		boolInt(input.SilentRetry), boolInt(input.FlattenToolCalls), encodedPolicy, input.TransportRule, input.ModelTypes, cloudflareProxyEnabled, input.AutoIgnoreUnsupportedParameters != nil && *input.AutoIgnoreUnsupportedParameters, encodedHeaders, now, now, userID)
	if err != nil {
		return MutationResult[Model]{}, conflictOrError("create model", err)
	}
	inserted, _ := result.RowsAffected()
	if inserted != 1 {
		return MutationResult[Model]{}, ErrNotFound
	}
	modelID, err := result.LastInsertId()
	if err != nil {
		return MutationResult[Model]{}, fmt.Errorf("resources: create model identity: %w", err)
	}
	if input.FlattenToolCalls {
		if err := writePolicyAudit(ctx, tx, userID, "model", modelID, "flatten_tool_calls", false, true, now); err != nil {
			return MutationResult[Model]{}, err
		}
	}
	defaultPolicy, _ := rolepolicy.Default().Canonical()
	if encodedPolicy != defaultPolicy {
		if err := rolepolicy.RecordAudit(ctx, tx, userID, "owner", "model", modelID, 0, 1, now); err != nil {
			return MutationResult[Model]{}, err
		}
	}
	model, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	if err := r.projection.ReconcileRoutingProjection(ctx, tx, userID, modelID); err != nil {
		return MutationResult[Model]{}, fmt.Errorf("resources: project new model routing: %w", err)
	}
	out, err := finishJSONMutation(ctx, tx, decision, http.StatusCreated, model)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	if err := recordResourceOperation(ctx, tx, userID, mutation, idempotency.ScopeControlMutation, "model", ResourceOperationResult{ModelID: model.ID}); err != nil {
		return MutationResult[Model]{}, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return MutationResult[Model]{}, err
	}
	return out, nil
}

func (r *Repository) PatchModel(ctx context.Context, userID, modelID int64, mutation ControlMutation, input PatchModelInput) (MutationResult[Model], error) {
	if r == nil || userID <= 0 || modelID <= 0 || mutation.Route != routeModel || mutation.Method != http.MethodPatch || !mutationPathIDs(mutation, modelID) || mutation.Query != "" || input.ExpectedRevision < 1 ||
		(input.Provider == nil && input.Model == nil && input.RouteStrategy == nil && input.SilentRetry == nil && input.FlattenToolCalls == nil && input.RolePolicy == nil && input.TransportRule == nil && input.ModelTypes == nil && input.CloudflareProxyEnabled == nil && input.AutoIgnoreUnsupportedParameters == nil && input.SessionHeaders == nil) ||
		(input.Provider != nil && !validPersonalModelProvider(*input.Provider)) ||
		(input.Model != nil && !validateExactText(*input.Model, 1, maxModelNameRunes)) ||
		(input.TransportRule != nil && !input.TransportRule.Valid()) ||
		(input.ModelTypes != nil && !input.ModelTypes.Valid()) ||
		(input.RouteStrategy != nil && !validRouteStrategy(*input.RouteStrategy)) {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	now, err := r.nowUnix()
	if err != nil {
		return MutationResult[Model]{}, err
	}
	tx, err := r.beginAuthorizedTx(ctx, userID)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	committed := false
	defer finishTx(tx, &committed)
	decision, err := beginControlMutation(ctx, tx, userID, mutation, now)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	if decision.Kind == idempotency.Replay {
		return r.replayModelMutation(decision)
	}
	current, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	revision, _ := strconv.ParseInt(current.Revision, 10, 64)
	if revision != input.ExpectedRevision || revision == int64(^uint64(0)>>1) {
		return MutationResult[Model]{}, ErrConflict
	}
	policy := current.RolePolicy.Clone()
	if input.RolePolicy != nil {
		policy = input.RolePolicy.Clone()
	}
	encodedPolicy, policyErr := policy.Canonical()
	if policyErr != nil {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	headers := current.SessionHeaders
	if input.SessionHeaders != nil {
		headers = *input.SessionHeaders
	}
	encodedHeaders, headersErr := sessionheader.Encode(headers)
	if headersErr != nil {
		return MutationResult[Model]{}, ErrInvalidRequest
	}
	provider, modelName, strategy := current.Provider, current.Model, current.RouteStrategy
	silentRetry, flatten := current.SilentRetry, current.FlattenToolCalls
	autoIgnoreUnsupportedParameters := current.AutoIgnoreUnsupportedParameters
	if input.AutoIgnoreUnsupportedParameters != nil {
		autoIgnoreUnsupportedParameters = *input.AutoIgnoreUnsupportedParameters
	}
	cloudflareProxyEnabled := current.CloudflareProxyEnabled
	if input.CloudflareProxyEnabled != nil {
		cloudflareProxyEnabled = *input.CloudflareProxyEnabled
	}
	types := current.ModelTypes.Clone()
	if input.ModelTypes != nil {
		types = input.ModelTypes.Clone()
	}
	transportRule := current.TransportRule
	if input.TransportRule != nil {
		transportRule = *input.TransportRule
	}
	if input.Provider != nil {
		provider = *input.Provider
	}
	if input.Model != nil {
		modelName = *input.Model
	}
	if input.RouteStrategy != nil {
		strategy = *input.RouteStrategy
	}
	if input.SilentRetry != nil {
		silentRetry = *input.SilentRetry
	}
	if input.FlattenToolCalls != nil {
		flatten = *input.FlattenToolCalls
	}
	result, err := tx.ExecContext(ctx, `
UPDATE models SET provider=?,model=?,full_name=?,route_strategy=?,silent_retry=?,flatten_tool_calls=?,role_policy=?,transport_rule=?,model_types=?,cloudflare_proxy_enabled=?,auto_ignore_unsupported_parameters=?,session_headers=?,revision=revision+1,updated_at=?
WHERE id=? AND user_id=? AND revision=?`, provider, modelName, provider+"/"+modelName, strategy,
		boolInt(silentRetry), boolInt(flatten), encodedPolicy, transportRule, types, cloudflareProxyEnabled, autoIgnoreUnsupportedParameters, encodedHeaders, now, modelID, userID, input.ExpectedRevision)
	if err != nil {
		return MutationResult[Model]{}, conflictOrError("patch model", err)
	}
	updated, _ := result.RowsAffected()
	if updated != 1 {
		return MutationResult[Model]{}, ErrConflict
	}
	if current.FlattenToolCalls != flatten {
		if err := writePolicyAudit(ctx, tx, userID, "model", modelID, "flatten_tool_calls", current.FlattenToolCalls, flatten, now); err != nil {
			return MutationResult[Model]{}, err
		}
	}
	oldPolicy, _ := current.RolePolicy.Canonical()
	if encodedPolicy != oldPolicy {
		if err := rolepolicy.RecordAudit(ctx, tx, userID, "owner", "model", modelID, revision, revision+1, now); err != nil {
			return MutationResult[Model]{}, err
		}
	}
	model, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	out, err := finishJSONMutation(ctx, tx, decision, http.StatusOK, model)
	if err != nil {
		return MutationResult[Model]{}, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return MutationResult[Model]{}, err
	}
	return out, nil
}

func (r *Repository) DeleteModel(ctx context.Context, userID, modelID int64, mutation ControlMutation, expectedRevision int64, expectedBindingRevision *int64) (MutationResult[struct{}], error) {
	if r == nil || userID <= 0 || modelID <= 0 || expectedRevision < 1 || (expectedBindingRevision != nil && *expectedBindingRevision < 0) || mutation.Route != routeModel || mutation.Method != http.MethodDelete || !mutationPathIDs(mutation, modelID) || mutation.Query != "" {
		return MutationResult[struct{}]{}, ErrInvalidRequest
	}
	now, err := r.nowUnix()
	if err != nil {
		return MutationResult[struct{}]{}, err
	}
	tx, err := r.beginAuthorizedTx(ctx, userID)
	if err != nil {
		return MutationResult[struct{}]{}, err
	}
	committed := false
	defer finishTx(tx, &committed)
	decision, err := beginControlMutation(ctx, tx, userID, mutation, now)
	if err != nil {
		return MutationResult[struct{}]{}, err
	}
	if decision.Kind == idempotency.Replay {
		return replayMutation[struct{}](decision)
	}
	current, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[struct{}]{}, err
	}
	if current.Revision != strconv.FormatInt(expectedRevision, 10) ||
		(expectedBindingRevision != nil && current.BindingRevision != strconv.FormatInt(*expectedBindingRevision, 10)) {
		return MutationResult[struct{}]{}, ErrConflict
	}
	if err := r.projection.PrepareModelDeletion(ctx, tx, userID, modelID, now); err != nil {
		return MutationResult[struct{}]{}, fmt.Errorf("resources: prepare model projection deletion: %w", err)
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM models WHERE id=? AND user_id=? AND revision=?`, modelID, userID, expectedRevision)
	if err != nil {
		return MutationResult[struct{}]{}, fmt.Errorf("resources: delete model: %w", err)
	}
	deleted, _ := result.RowsAffected()
	if deleted != 1 {
		return MutationResult[struct{}]{}, ErrConflict
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM request_adaptation_audits WHERE scope='personal_model' AND resource_id=?", modelID); err != nil {
		return MutationResult[struct{}]{}, ErrUnavailable
	}
	out, err := finishEmptyMutation(ctx, tx, decision, http.StatusNoContent)
	if err != nil {
		return MutationResult[struct{}]{}, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return MutationResult[struct{}]{}, err
	}
	return out, nil
}

func (r *Repository) ListBindings(ctx context.Context, userID, modelID int64) (BindingsResponse, error) {
	if r == nil || userID <= 0 || modelID <= 0 {
		return BindingsResponse{}, ErrNotFound
	}
	tx, err := beginTx(ctx, r.readDB)
	if err != nil {
		return BindingsResponse{}, err
	}
	defer tx.Rollback()
	model, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return BindingsResponse{}, err
	}
	bindings, err := readBindingsTx(ctx, tx, userID, modelID, true)
	if err != nil {
		return BindingsResponse{}, err
	}
	return BindingsResponse{Bindings: bindings, BindingRevision: model.BindingRevision}, nil
}

func (r *Repository) AddBindings(ctx context.Context, userID, modelID int64, mutation ControlMutation, expectedBindingRevision int64, selections []BindingSelection) (MutationResult[BindingsResponse], error) {
	return r.addBindings(ctx, userID, modelID, mutation, expectedBindingRevision, selections, false)
}

func (r *Repository) addBindings(ctx context.Context, userID, modelID int64, mutation ControlMutation, expectedBindingRevision int64, selections []BindingSelection, compact bool) (MutationResult[BindingsResponse], error) {
	expectedRoute := routeBindingBatch
	if compact {
		expectedRoute = routeBindingBatchReceipt
	}
	if r == nil || userID <= 0 || modelID <= 0 || expectedBindingRevision < 0 || mutation.Route != expectedRoute || mutation.Method != http.MethodPost || !mutationPathIDs(mutation, modelID) || mutation.Query != "" || len(selections) == 0 || len(selections) > maxBindingBatch || !validBindingSelections(selections) {
		return MutationResult[BindingsResponse]{}, ErrInvalidRequest
	}
	now, err := r.nowUnix()
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	tx, err := r.beginAuthorizedTx(ctx, userID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	committed := false
	defer finishTx(tx, &committed)
	decision, err := beginControlMutation(ctx, tx, userID, mutation, now)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if decision.Kind == idempotency.Replay {
		return replayMutation[BindingsResponse](decision)
	}
	model, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	currentRevision, _ := strconv.ParseInt(model.BindingRevision, 10, 64)
	currentCount, _ := strconv.ParseInt(model.BindingCount, 10, 64)
	if currentRevision != expectedBindingRevision || currentRevision == int64(^uint64(0)>>1) {
		return MutationResult[BindingsResponse]{}, ErrConflict
	}
	bindingLimit, err := readSiteLimitTx(ctx, tx, "default_binding_limit", 1, 10000)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if bindingLimit > maxBindingBatch {
		bindingLimit = maxBindingBatch
	}

	groups, newCount, err := normalizeBindingGroupsTx(ctx, tx, userID, selections)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	existingTargets, err := countTx(ctx, tx, "SELECT count(*) FROM model_binding_targets t JOIN model_bindings b ON b.id=t.binding_id WHERE b.model_id=?", modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if existingTargets+int64(newCount) > bindingLimit {
		return MutationResult[BindingsResponse]{}, ErrResourceLimit
	}
	createdIDs := make([]string, 0, len(groups))
	for index, targets := range groups {
		result, err := tx.ExecContext(ctx, "INSERT INTO model_bindings(model_id,ord,created_at,updated_at) VALUES(?,?,?,?)", modelID, currentCount+int64(index), now, now)
		if err != nil {
			return MutationResult[BindingsResponse]{}, conflictOrError("create binding", err)
		}
		bindingID, err := result.LastInsertId()
		if err != nil {
			return MutationResult[BindingsResponse]{}, err
		}
		createdIDs = append(createdIDs, strconv.FormatInt(bindingID, 10))
		for ord, target := range targets {
			if err := insertBindingTargetTx(ctx, tx, userID, modelID, bindingID, target, ord, now); err != nil {
				return MutationResult[BindingsResponse]{}, err
			}
		}
	}
	if err := advanceBindingRevisionTx(ctx, tx, userID, modelID, expectedBindingRevision, now); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := r.projection.ReconcileRoutingProjection(ctx, tx, userID, modelID); err != nil {
		return MutationResult[BindingsResponse]{}, fmt.Errorf("resources: project added bindings: %w", err)
	}
	if compact {
		revision := strconv.FormatInt(expectedBindingRevision+1, 10)
		receipt := BindingBatchReceipt{ModelID: model.ID, BindingRevision: revision, AddedCount: strconv.Itoa(len(groups)), BindingCount: strconv.FormatInt(currentCount+int64(len(groups)), 10)}
		out, err := finishBindingReceipt(ctx, tx, decision, http.StatusCreated, revision, receipt)
		if err != nil {
			return out, err
		}
		if err := recordResourceOperation(ctx, tx, userID, mutation, idempotency.ScopeControlMutation, "binding_batch", ResourceOperationResult{ModelID: model.ID, BindingIDs: createdIDs}); err != nil {
			return MutationResult[BindingsResponse]{}, err
		}
		if err := commitTx(tx, &committed); err != nil {
			return MutationResult[BindingsResponse]{}, err
		}
		return out, nil
	}
	bindings, err := listBindingsTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	response := BindingsResponse{Bindings: bindings, BindingRevision: strconv.FormatInt(expectedBindingRevision+1, 10)}
	out, err := finishJSONMutation(ctx, tx, decision, http.StatusCreated, response)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := recordResourceOperation(ctx, tx, userID, mutation, idempotency.ScopeControlMutation, "binding_batch", ResourceOperationResult{ModelID: model.ID, BindingIDs: createdIDs}); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	return out, nil
}

func validBindingSelections(selections []BindingSelection) bool {
	total := 0
	seen := map[string]bool{}
	for _, selection := range selections {
		targets := selection.Targets
		if targets != nil {
			if selection.EndpointKeyID != 0 || selection.UpstreamModelID != "" || !validTargetSelections(targets) {
				return false
			}
		} else {
			if selection.EndpointKeyID <= 0 || !validateCatalogText(selection.UpstreamModelID, 1, 512) {
				return false
			}
			targets = []BindingTargetSelection{{EndpointKeyID: selection.EndpointKeyID, UpstreamModelID: selection.UpstreamModelID}}
		}
		total += len(targets)
		if total > maxBindingBatch {
			return false
		}
		for _, target := range targets {
			key := strconv.FormatInt(target.EndpointKeyID, 10) + "/" + target.UpstreamModelID
			if seen[key] {
				return false
			}
			seen[key] = true
		}
	}
	return total > 0
}

func bindingSelectionConnectorTx(ctx context.Context, tx *sql.Tx, userID, keyID int64, upstreamModelID string) (string, bool, error) {
	var connectorType string
	err := tx.QueryRowContext(ctx, `
SELECT e.connector_type
FROM model_pair_catalog p
JOIN endpoint_key_current_credentials k ON k.id=p.endpoint_key_id
JOIN endpoints e ON e.id=k.endpoint_id
JOIN model_discovery_evidence d ON d.endpoint_key_id=k.id
WHERE e.user_id=? AND k.id=? AND p.normalized_model_id=?
  AND e.enabled=1 AND k.enabled=1
  AND NOT EXISTS(SELECT 1 FROM endpoint_key_suspensions s WHERE s.endpoint_key_id=k.id)
  AND (p.manual_supports>0 OR (p.automatic_supports>0 AND d.state='succeeded' AND d.revision=p.automatic_revision))`,
		userID, keyID, upstreamModelID).Scan(&connectorType)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("resources: verify binding candidate: %w", err)
	}
	return connectorType, true, nil
}

func advanceBindingRevisionTx(ctx context.Context, tx *sql.Tx, userID, modelID, expectedRevision, now int64) error {
	result, err := tx.ExecContext(ctx, `
UPDATE models SET binding_revision=binding_revision+1,updated_at=?
WHERE id=? AND user_id=? AND binding_revision=? AND binding_revision<9223372036854775807`,
		now, modelID, userID, expectedRevision)
	if err != nil {
		return fmt.Errorf("resources: advance model binding revision: %w", err)
	}
	updated, _ := result.RowsAffected()
	if updated != 1 {
		return ErrConflict
	}
	return nil
}

type bindingStorageRow struct {
	id, keyID, ord, createdAt, updatedAt int64
	upstreamModelID                      string
}

func readBindingStorageTx(ctx context.Context, tx *sql.Tx, userID, modelID int64) ([]bindingStorageRow, error) {
	rows, err := tx.QueryContext(ctx, `
SELECT b.id,p.endpoint_key_id,p.upstream_model_id,b.ord,b.created_at,b.updated_at
FROM model_bindings b JOIN models m ON m.id=b.model_id JOIN model_binding_primary_targets p ON p.binding_id=b.id
WHERE m.user_id=? AND m.id=? ORDER BY b.ord,b.id`, userID, modelID)
	if err != nil {
		return nil, fmt.Errorf("resources: read binding storage: %w", err)
	}
	defer rows.Close()
	var items []bindingStorageRow
	for rows.Next() {
		var item bindingStorageRow
		if err := rows.Scan(&item.id, &item.keyID, &item.upstreamModelID, &item.ord, &item.createdAt, &item.updatedAt); err != nil {
			return nil, fmt.Errorf("resources: scan binding storage: %w", err)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func rebuildBindingOrderTx(ctx context.Context, tx *sql.Tx, modelID int64, rows []bindingStorageRow, order []int64, now int64) error {
	byID := make(map[int64]bindingStorageRow, len(rows))
	for _, row := range rows {
		byID[row.id] = row
	}
	if len(order) != len(rows) {
		return ErrConflict
	}
	seen := make(map[int64]struct{}, len(order))
	for _, id := range order {
		if _, duplicate := seen[id]; duplicate {
			return ErrConflict
		}
		if _, exists := byID[id]; !exists {
			return ErrConflict
		}
		seen[id] = struct{}{}
	}
	return db.ReorderBindingsTx(ctx, tx, false, modelID, order, now)
}

func (r *Repository) OrderBindings(ctx context.Context, userID, modelID int64, mutation ControlMutation, expectedBindingRevision int64, order []int64) (MutationResult[BindingsResponse], error) {
	return r.orderBindings(ctx, userID, modelID, mutation, expectedBindingRevision, order, false)
}

func (r *Repository) orderBindings(ctx context.Context, userID, modelID int64, mutation ControlMutation, expectedBindingRevision int64, order []int64, compact bool) (MutationResult[BindingsResponse], error) {
	if r == nil || userID <= 0 || modelID <= 0 || expectedBindingRevision < 0 || mutation.Route != routeBindingOrder || mutation.Method != http.MethodPut || !mutationPathIDs(mutation, modelID) || mutation.Query != "" || len(order) > maxBindingBatch {
		return MutationResult[BindingsResponse]{}, ErrInvalidRequest
	}
	for _, id := range order {
		if id <= 0 {
			return MutationResult[BindingsResponse]{}, ErrInvalidRequest
		}
	}
	now, err := r.nowUnix()
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	tx, err := r.beginAuthorizedTx(ctx, userID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	committed := false
	defer finishTx(tx, &committed)
	decision, err := beginControlMutation(ctx, tx, userID, mutation, now)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if decision.Kind == idempotency.Replay {
		return replayMutation[BindingsResponse](decision)
	}
	model, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	currentRevision, _ := strconv.ParseInt(model.BindingRevision, 10, 64)
	if currentRevision != expectedBindingRevision || currentRevision == int64(^uint64(0)>>1) {
		return MutationResult[BindingsResponse]{}, ErrConflict
	}
	rows, err := readBindingStorageTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := rebuildBindingOrderTx(ctx, tx, modelID, rows, order, now); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := advanceBindingRevisionTx(ctx, tx, userID, modelID, expectedBindingRevision, now); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if compact {
		revision := strconv.FormatInt(expectedBindingRevision+1, 10)
		out, err := finishBindingReceipt(ctx, tx, decision, http.StatusOK, revision, BindingRevisionReceipt{BindingRevision: revision})
		if err != nil {
			return out, err
		}
		if err := commitTx(tx, &committed); err != nil {
			return MutationResult[BindingsResponse]{}, err
		}
		return out, nil
	}
	bindings, err := listBindingsTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	response := BindingsResponse{Bindings: bindings, BindingRevision: strconv.FormatInt(expectedBindingRevision+1, 10)}
	out, err := finishJSONMutation(ctx, tx, decision, http.StatusOK, response)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	return out, nil
}

func (r *Repository) DeleteBinding(ctx context.Context, userID, modelID, bindingID int64, mutation ControlMutation, expectedBindingRevision int64) (MutationResult[BindingsResponse], error) {
	return r.deleteBinding(ctx, userID, modelID, bindingID, mutation, expectedBindingRevision, false)
}

func (r *Repository) deleteBinding(ctx context.Context, userID, modelID, bindingID int64, mutation ControlMutation, expectedBindingRevision int64, compact bool) (MutationResult[BindingsResponse], error) {
	if r == nil || userID <= 0 || modelID <= 0 || bindingID <= 0 || expectedBindingRevision < 0 || mutation.Route != routeBinding || mutation.Method != http.MethodDelete || !mutationPathIDs(mutation, modelID, bindingID) || mutation.Query != "" {
		return MutationResult[BindingsResponse]{}, ErrInvalidRequest
	}
	now, err := r.nowUnix()
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	tx, err := r.beginAuthorizedTx(ctx, userID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	committed := false
	defer finishTx(tx, &committed)
	decision, err := beginControlMutation(ctx, tx, userID, mutation, now)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if decision.Kind == idempotency.Replay {
		return replayMutation[BindingsResponse](decision)
	}
	model, err := r.getModelTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	currentRevision, _ := strconv.ParseInt(model.BindingRevision, 10, 64)
	if currentRevision != expectedBindingRevision || currentRevision == int64(^uint64(0)>>1) {
		return MutationResult[BindingsResponse]{}, ErrConflict
	}
	rows, err := readBindingStorageTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	found := false
	remainingCapacity := len(rows)
	if remainingCapacity > 0 {
		remainingCapacity--
	}
	remaining := make([]bindingStorageRow, 0, remainingCapacity)
	order := make([]int64, 0, remainingCapacity)
	for _, row := range rows {
		if row.id == bindingID {
			found = true
			continue
		}
		remaining = append(remaining, row)
		order = append(order, row.id)
	}
	if !found {
		return MutationResult[BindingsResponse]{}, ErrNotFound
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM model_bindings WHERE id=? AND model_id=?`, bindingID, modelID); err != nil {
		return MutationResult[BindingsResponse]{}, fmt.Errorf("resources: delete binding: %w", err)
	}
	if err := rebuildBindingOrderTx(ctx, tx, modelID, remaining, order, now); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := advanceBindingRevisionTx(ctx, tx, userID, modelID, expectedBindingRevision, now); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := r.projection.ReconcileRoutingProjection(ctx, tx, userID, modelID); err != nil {
		return MutationResult[BindingsResponse]{}, fmt.Errorf("resources: project deleted binding: %w", err)
	}
	if compact {
		revision := strconv.FormatInt(expectedBindingRevision+1, 10)
		out, err := finishBindingReceipt(ctx, tx, decision, http.StatusOK, revision, BindingRevisionReceipt{BindingRevision: revision})
		if err != nil {
			return out, err
		}
		if err := commitTx(tx, &committed); err != nil {
			return MutationResult[BindingsResponse]{}, err
		}
		return out, nil
	}
	bindings, err := listBindingsTx(ctx, tx, userID, modelID)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	response := BindingsResponse{Bindings: bindings, BindingRevision: strconv.FormatInt(expectedBindingRevision+1, 10)}
	out, err := finishJSONMutation(ctx, tx, decision, http.StatusOK, response)
	if err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	if err := commitTx(tx, &committed); err != nil {
		return MutationResult[BindingsResponse]{}, err
	}
	return out, nil
}

func (r *Repository) BindingCandidates(ctx context.Context, userID, modelID int64, query CandidateQuery) (Page[BindingCandidate], error) {
	query.Limit = normalizePageLimit(query.Limit)
	if r == nil || userID <= 0 || modelID <= 0 || !validPageLimit(query.Limit) ||
		(query.Source != "" && query.Source != "automatic" && query.Source != "manual") ||
		!validateSearchText(query.Query) {
		return Page[BindingCandidate]{}, ErrInvalidRequest
	}
	if _, err := r.GetModel(ctx, userID, modelID); err != nil {
		return Page[BindingCandidate]{}, err
	}
	if err := r.validateCandidateParents(ctx, userID, query.EndpointID, query.KeyID); err != nil {
		return Page[BindingCandidate]{}, err
	}
	now, err := r.nowUnix()
	if err != nil {
		return Page[BindingCandidate]{}, err
	}
	var afterEndpoint, afterKey, afterPair uint64
	if query.Cursor != "" {
		atoms, err := r.cursors.decode(query.Cursor, "binding-candidates", candidateCursorOwner(userID, modelID, query), uint64(now), db.CursorUint, db.CursorUint, db.CursorUint)
		if err != nil {
			return Page[BindingCandidate]{}, err
		}
		afterEndpoint, afterKey, afterPair = atoms[0].Uint, atoms[1].Uint, atoms[2].Uint
		if afterEndpoint == 0 || afterKey == 0 || afterPair == 0 || afterEndpoint > uint64(^uint64(0)>>1) || afterKey > uint64(^uint64(0)>>1) || afterPair > uint64(^uint64(0)>>1) {
			return Page[BindingCandidate]{}, ErrInvalidRequest
		}
	}
	rows, err := r.readDB.QueryContext(ctx, candidatePageSelect+`
  AND (?=0 OR e.id>? OR (e.id=? AND (k.id>? OR (k.id=? AND p.rowid>?))))
ORDER BY e.id,k.id,p.rowid LIMIT ?`,
		userID, query.EndpointID, query.EndpointID, query.KeyID, query.KeyID,
		query.Query, query.Query, query.Source, query.Source, query.Source,
		afterPair, afterEndpoint, afterEndpoint, afterKey, afterKey, afterPair, query.Limit+1)
	if err != nil {
		return Page[BindingCandidate]{}, fmt.Errorf("resources: list binding candidates: %w", err)
	}
	defer rows.Close()
	type candidateWithSort struct {
		candidate         BindingCandidate
		endpointID, keyID int64
		pairRowID         int64
	}
	items := make([]candidateWithSort, 0, query.Limit+1)
	for rows.Next() {
		var item candidateWithSort
		var automatic, manual int
		var services int64
		var format string
		if err := rows.Scan(&item.endpointID, &item.keyID, &item.pairRowID, &item.candidate.EndpointBaseURL, &item.candidate.ConnectorType,
			&item.candidate.EndpointNote, &item.candidate.EndpointKeyDisplayHead, &item.candidate.EndpointKeyDisplayTail,
			&item.candidate.EndpointKeyNote, &item.candidate.UpstreamModelID, &automatic, &manual, &services, &format); err != nil {
			return Page[BindingCandidate]{}, fmt.Errorf("resources: scan binding candidate: %w", err)
		}
		item.candidate.EndpointKeyID, err = decimalID(item.keyID)
		if err != nil {
			return Page[BindingCandidate]{}, err
		}
		item.candidate.SourceTypes = []string{}
		if automatic == 1 {
			item.candidate.SourceTypes = append(item.candidate.SourceTypes, "automatic")
		}
		if manual == 1 {
			item.candidate.SourceTypes = append(item.candidate.SourceTypes, "manual")
		}
		if err := applyCandidateServiceProjection(&item.candidate, services, format); err != nil {
			return Page[BindingCandidate]{}, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return Page[BindingCandidate]{}, fmt.Errorf("resources: list binding candidates: %w", err)
	}
	page := Page[BindingCandidate]{Data: make([]BindingCandidate, 0, min(len(items), query.Limit))}
	visible := items
	if len(items) > query.Limit {
		visible = items[:query.Limit]
		last := visible[len(visible)-1]
		next, err := r.cursors.encode("binding-candidates", candidateCursorOwner(userID, modelID, query), uint64(now+cursorLifetime), []db.CursorAtom{
			{Kind: db.CursorUint, Uint: uint64(last.endpointID)}, {Kind: db.CursorUint, Uint: uint64(last.keyID)},
			{Kind: db.CursorUint, Uint: uint64(last.pairRowID)},
		})
		if err != nil {
			return Page[BindingCandidate]{}, err
		}
		page.NextCursor = &next
	}
	for _, item := range visible {
		page.Data = append(page.Data, item.candidate)
	}
	return page, nil
}

func (r *Repository) validateCandidateParents(ctx context.Context, userID, endpointID, keyID int64) error {
	if endpointID < 0 || keyID < 0 {
		return ErrInvalidRequest
	}
	if endpointID == 0 && keyID == 0 {
		return nil
	}
	var count int
	if keyID != 0 {
		query := `SELECT count(*) FROM endpoint_key_current_credentials k JOIN endpoints e ON e.id=k.endpoint_id WHERE e.user_id=? AND k.id=?`
		args := []any{userID, keyID}
		if endpointID != 0 {
			query += ` AND e.id=?`
			args = append(args, endpointID)
		}
		if err := r.readDB.QueryRowContext(ctx, query, args...).Scan(&count); err != nil {
			return fmt.Errorf("resources: verify candidate key: %w", err)
		}
	} else {
		if err := r.readDB.QueryRowContext(ctx, `SELECT count(*) FROM endpoints WHERE user_id=? AND id=?`, userID, endpointID).Scan(&count); err != nil {
			return fmt.Errorf("resources: verify candidate endpoint: %w", err)
		}
	}
	if count != 1 {
		return ErrNotFound
	}
	return nil
}

func candidateCursorOwner(userID, modelID int64, query CandidateQuery) string {
	identity := strings.Join([]string{
		strconv.FormatInt(userID, 10), strconv.FormatInt(modelID, 10),
		strconv.FormatInt(query.EndpointID, 10), strconv.FormatInt(query.KeyID, 10), query.Source, query.Query,
	}, "\x00")
	digest := sha256.Sum256([]byte(identity))
	return hex.EncodeToString(digest[:])
}

func validateSearchText(value string) bool {
	return validateFreeText(value, 0, 512)
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
