// Package routing builds immutable, owner-scoped logical-model snapshots.
// Snapshots contain no credential, ciphertext, secret reference, or catalog
// source row; one source-neutral binding contributes exactly one candidate.
package routing

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/connectionstore"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

var (
	ErrInvalidIdentity   = errors.New("routing: invalid model identity")
	ErrNotFound          = errors.New("routing: model not found")
	ErrAmbiguousIdentity = errors.New("routing: model identity is ambiguous")
	ErrUnbound           = errors.New("routing: model has no available bindings")
	ErrResourceLimit     = errors.New("routing: resource limit exceeded")
)

const (
	MaxSnapshotCandidates = 100
	MaxSnapshotTargets    = 256
	MaxRoutableModels     = 1000
)

type Store struct {
	db     *sql.DB
	readDB *sql.DB
}

func New(store *db.Store) (*Store, error) {
	if store == nil || store.DB() == nil || store.ReadDB() == nil {
		return nil, errors.New("routing: store is required")
	}
	return &Store{db: store.DB(), readDB: store.ReadDB()}, nil
}

type Identity struct {
	ModelID  string
	FullName string
}

// LogicalPreflight is the candidate-free owner-scoped routing decision. Its
// fields are safe logical-model facts only; no binding, endpoint, key, catalog
// row, or secret reference can be represented by this type.
type LogicalPreflight struct {
	autoIgnoreUnsupportedParameters bool
	cloudflareProxyEnabled          bool
	modelTypes                      modeltype.Set
	transportRule                   transportpolicy.Rule
	rolePolicy                      rolepolicy.Policy
	modelID                         int64
	ownerUserID                     int64
	provider                        string
	model                           string
	fullName                        string
	routeStrategy                   string
	silentRetry                     bool
	flattenToolCalls                bool
	revision                        int64
	bindingRevision                 int64
}

func (p LogicalPreflight) AutoIgnoreUnsupportedParameters() bool {
	return p.autoIgnoreUnsupportedParameters
}
func (p LogicalPreflight) CloudflareProxyEnabled() bool { return p.cloudflareProxyEnabled }

func (p LogicalPreflight) ModelTypes() modeltype.Set { return p.modelTypes.Clone() }

func (p LogicalPreflight) TransportRule() transportpolicy.Rule { return p.transportRule }

func (p LogicalPreflight) RolePolicy() rolepolicy.Policy { return p.rolePolicy.Clone() }

func (p LogicalPreflight) ModelID() int64         { return p.modelID }
func (p LogicalPreflight) OwnerUserID() int64     { return p.ownerUserID }
func (p LogicalPreflight) Provider() string       { return p.provider }
func (p LogicalPreflight) Model() string          { return p.model }
func (p LogicalPreflight) FullName() string       { return p.fullName }
func (p LogicalPreflight) RouteStrategy() string  { return p.routeStrategy }
func (p LogicalPreflight) SilentRetry() bool      { return p.silentRetry }
func (p LogicalPreflight) FlattenToolCalls() bool { return p.flattenToolCalls }
func (p LogicalPreflight) Revision() int64        { return p.revision }
func (p LogicalPreflight) BindingRevision() int64 { return p.bindingRevision }
func (LogicalPreflight) String() string           { return "[redacted logical route]" }
func (LogicalPreflight) GoString() string         { return "[redacted logical route]" }
func (LogicalPreflight) LogValue() slog.Value     { return slog.StringValue("[redacted logical route]") }

type RoutableModel struct {
	ModelID   int64
	Provider  string
	FullName  string
	CreatedAt int64
}

type Candidate struct {
	bindingID           int64
	targetID            int64
	targetRevision      int64
	targetOrder         int
	credentialID        int64
	credentialVersionID int64
	credentialVersion   int64
	grantRevisionID     int64
	grantRevision       int64
	nativeServices      connectorcontract.NativeServiceSet
	rerankPath          string
	rerankFormat        connectorcontract.RerankFormat
	endpointID          int64
	endpointKeyID       int64
	connectorType       string
	canonicalBaseURL    string
	upstreamModelID     string
	forceStoreFalse     bool
	endpointRevision    int64
	keyRevision         int64
	order               int
}

func (c Candidate) BindingID() int64                                   { return c.bindingID }
func (c Candidate) TargetID() int64                                    { return c.targetID }
func (c Candidate) TargetRevision() int64                              { return c.targetRevision }
func (c Candidate) TargetOrder() int                                   { return c.targetOrder }
func (c Candidate) CredentialID() int64                                { return c.credentialID }
func (c Candidate) CredentialVersionID() int64                         { return c.credentialVersionID }
func (c Candidate) CredentialVersion() int64                           { return c.credentialVersion }
func (c Candidate) GrantRevisionID() int64                             { return c.grantRevisionID }
func (c Candidate) GrantRevision() int64                               { return c.grantRevision }
func (c Candidate) NativeServices() connectorcontract.NativeServiceSet { return c.nativeServices }
func (c Candidate) RerankFormat() connectorcontract.RerankFormat       { return c.rerankFormat }
func (c Candidate) EndpointID() int64                                  { return c.endpointID }
func (c Candidate) EndpointKeyID() int64                               { return c.endpointKeyID }
func (c Candidate) ConnectorType() string                              { return c.connectorType }
func (c Candidate) CanonicalBaseURL() string                           { return c.canonicalBaseURL }
func (c Candidate) UpstreamModelID() string                            { return c.upstreamModelID }
func (c Candidate) ForceStoreFalse() bool                              { return c.forceStoreFalse }
func (c Candidate) EndpointRevision() int64                            { return c.endpointRevision }
func (c Candidate) EndpointKeyRevision() int64                         { return c.keyRevision }
func (c Candidate) Order() int                                         { return c.order }
func (Candidate) String() string                                       { return "[redacted routing candidate]" }
func (Candidate) GoString() string                                     { return "[redacted routing candidate]" }
func (Candidate) LogValue() slog.Value                                 { return slog.StringValue("[redacted routing candidate]") }

type Snapshot struct {
	autoIgnoreUnsupportedParameters bool
	cloudflareProxyEnabled          bool
	modelTypes                      modeltype.Set
	transportRule                   transportpolicy.Rule
	rolePolicy                      rolepolicy.Policy
	modelID                         int64
	ownerUserID                     int64
	provider                        string
	model                           string
	fullName                        string
	routeStrategy                   string
	silentRetry                     bool
	flattenToolCalls                bool
	revision                        int64
	bindingRevision                 int64
	candidates                      []Candidate
}

func (s Snapshot) AutoIgnoreUnsupportedParameters() bool { return s.autoIgnoreUnsupportedParameters }
func (s Snapshot) CloudflareProxyEnabled() bool          { return s.cloudflareProxyEnabled }

func (s Snapshot) ModelTypes() modeltype.Set { return s.modelTypes.Clone() }

func (s Snapshot) TransportRule() transportpolicy.Rule { return s.transportRule }

func (s Snapshot) RolePolicy() rolepolicy.Policy { return s.rolePolicy.Clone() }

func (s Snapshot) ModelID() int64         { return s.modelID }
func (s Snapshot) OwnerUserID() int64     { return s.ownerUserID }
func (s Snapshot) Provider() string       { return s.provider }
func (s Snapshot) Model() string          { return s.model }
func (s Snapshot) FullName() string       { return s.fullName }
func (s Snapshot) RouteStrategy() string  { return s.routeStrategy }
func (s Snapshot) SilentRetry() bool      { return s.silentRetry }
func (s Snapshot) FlattenToolCalls() bool { return s.flattenToolCalls }
func (s Snapshot) Revision() int64        { return s.revision }
func (s Snapshot) BindingRevision() int64 { return s.bindingRevision }
func (s Snapshot) CandidateCount() int {
	groups := make(map[int64]struct{})
	for _, candidate := range s.candidates {
		groups[candidate.bindingID] = struct{}{}
	}
	return len(groups)
}
func (s Snapshot) Candidates() []Candidate { return append([]Candidate(nil), s.candidates...) }
func (Snapshot) String() string            { return "[redacted routing snapshot]" }
func (Snapshot) GoString() string          { return "[redacted routing snapshot]" }
func (Snapshot) LogValue() slog.Value      { return slog.StringValue("[redacted routing snapshot]") }

type modelFacts struct {
	autoIgnoreUnsupportedParameters       bool
	cloudflareProxyEnabled                bool
	modelTypes                            modeltype.Set
	transportRule                         transportpolicy.Rule
	rolePolicy                            rolepolicy.Policy
	id, userID, revision, bindingRevision int64
	provider, model, fullName, strategy   string
	silentRetry, flattenToolCalls         int
}

// Preflight resolves one caller-supplied model identifier under both legal
// interpretations. A decimal string may name a row id and may independently
// be a full name; disagreement is rejected instead of selecting one by
// precedence. This transaction never reads physical candidates.
func (s *Store) Preflight(ctx context.Context, ownerUserID int64, identifier string) (LogicalPreflight, error) {
	if s == nil || s.readDB == nil || ctx == nil || ownerUserID <= 0 || identifier == "" {
		return LogicalPreflight{}, ErrInvalidIdentity
	}
	modelID, hasID, idErr := parseModelID(identifier)
	hasName := validFullName(identifier)
	if !hasID && !hasName {
		if idErr != nil {
			return LogicalPreflight{}, ErrInvalidIdentity
		}
		return LogicalPreflight{}, ErrInvalidIdentity
	}
	tx, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return LogicalPreflight{}, fmt.Errorf("routing: begin preflight: %w", err)
	}
	defer tx.Rollback()
	facts, err := resolveIdentifier(ctx, tx, ownerUserID, modelID, hasID, identifier, hasName)
	if err != nil {
		return LogicalPreflight{}, err
	}
	if err := tx.Commit(); err != nil {
		return LogicalPreflight{}, fmt.Errorf("routing: commit preflight: %w", err)
	}
	return logicalPreflight(facts), nil
}

// ListRoutableModels returns only logical rows for which at least one current
// usable binding exists. The EXISTS predicate does not materialize candidates,
// and limit+1 turns a damaged/oversized projection into an explicit failure.
func (s *Store) ListRoutableModels(ctx context.Context, ownerUserID int64, limit int) (result []RoutableModel, resultErr error) {
	if s == nil || s.readDB == nil || ctx == nil || ownerUserID <= 0 || limit < 1 || limit > MaxRoutableModels {
		return nil, ErrInvalidIdentity
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.readDB, &sql.TxOptions{ReadOnly: true}, "personal_models")
	if err != nil {
		return nil, fmt.Errorf("routing: begin routable models: %w", err)
	}
	defer func() { finish(resultErr) }()
	rows, err := tx.QueryContext(ctx, `SELECT m.id,m.provider,m.full_name,m.created_at
FROM models m
WHERE m.user_id=? AND EXISTS(
 SELECT 1 FROM model_bindings b
 JOIN model_binding_targets t ON t.binding_id=b.id
 JOIN endpoint_keys k ON k.id=t.endpoint_key_id
 JOIN endpoints e ON e.id=k.endpoint_id
 JOIN self_grant_availability a ON a.endpoint_key_id=k.id AND a.owner_user_id=m.user_id
 WHERE b.model_id=m.id AND e.user_id=m.user_id AND e.enabled=1 AND k.enabled=1
   AND NOT EXISTS(SELECT 1 FROM endpoint_key_suspensions s WHERE s.endpoint_key_id=k.id)
   AND (a.native_service_mask & t.native_service_mask)<>0
)
ORDER BY m.full_name,m.id LIMIT ?`, ownerUserID, limit+1)
	if err != nil {
		return nil, fmt.Errorf("routing: list routable models: %w", err)
	}
	defer rows.Close()
	models := make([]RoutableModel, 0, limit)
	for rows.Next() {
		var model RoutableModel
		if err := rows.Scan(&model.ModelID, &model.Provider, &model.FullName, &model.CreatedAt); err != nil {
			return nil, fmt.Errorf("routing: scan routable model: %w", err)
		}
		if model.ModelID <= 0 || model.CreatedAt < 0 || !validFullName(model.FullName) {
			return nil, errors.New("routing: invalid persisted routable model")
		}
		models = append(models, model)
		if len(models) > limit {
			return nil, ErrResourceLimit
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("routing: iterate routable models: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("routing: close routable models: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("routing: commit routable models: %w", err)
	}
	return models, nil
}

func (s *Store) Snapshot(ctx context.Context, ownerUserID int64, identity Identity) (Snapshot, error) {
	if s == nil || s.readDB == nil || ctx == nil || ownerUserID <= 0 {
		return Snapshot{}, ErrInvalidIdentity
	}
	modelID, hasID, err := parseModelID(identity.ModelID)
	if err != nil || (identity.FullName != "" && !validFullName(identity.FullName)) || (!hasID && identity.FullName == "") {
		return Snapshot{}, ErrInvalidIdentity
	}
	tx, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Snapshot{}, fmt.Errorf("routing: begin snapshot: %w", err)
	}
	defer tx.Rollback()
	facts, err := resolveIdentifier(ctx, tx, ownerUserID, modelID, hasID, identity.FullName, identity.FullName != "")
	if err != nil {
		return Snapshot{}, err
	}
	candidates, err := readCandidates(ctx, tx, ownerUserID, facts.id)
	if err != nil {
		return Snapshot{}, err
	}
	if len(candidates) == 0 {
		return Snapshot{}, ErrUnbound
	}
	if err := tx.Commit(); err != nil {
		return Snapshot{}, fmt.Errorf("routing: commit snapshot read: %w", err)
	}
	return Snapshot{
		modelTypes: facts.modelTypes.Clone(), transportRule: facts.transportRule, rolePolicy: facts.rolePolicy.Clone(), modelID: facts.id, ownerUserID: facts.userID, provider: facts.provider,
		model: facts.model, fullName: facts.fullName, routeStrategy: facts.strategy,
		silentRetry: facts.silentRetry == 1, flattenToolCalls: facts.flattenToolCalls == 1, autoIgnoreUnsupportedParameters: facts.autoIgnoreUnsupportedParameters, cloudflareProxyEnabled: facts.cloudflareProxyEnabled,
		revision: facts.revision, bindingRevision: facts.bindingRevision,
		candidates: append([]Candidate(nil), candidates...),
	}, nil
}

func resolveIdentifier(ctx context.Context, tx *sql.Tx, ownerUserID, modelID int64, hasID bool, fullName string, hasName bool) (modelFacts, error) {
	var byID, byName modelFacts
	var idFound, nameFound bool
	if hasID {
		var err error
		byID, err = readModelByID(ctx, tx, ownerUserID, modelID)
		if err == nil {
			idFound = true
		} else if !errors.Is(err, ErrNotFound) {
			return modelFacts{}, err
		}
	}
	if hasName {
		var err error
		byName, err = readModelByName(ctx, tx, ownerUserID, fullName)
		if err == nil {
			nameFound = true
		} else if !errors.Is(err, ErrNotFound) {
			return modelFacts{}, err
		}
	}
	if idFound && nameFound && byID.id != byName.id {
		return modelFacts{}, ErrAmbiguousIdentity
	}
	if idFound {
		return byID, nil
	}
	if nameFound {
		return byName, nil
	}
	return modelFacts{}, ErrNotFound
}

func logicalPreflight(facts modelFacts) LogicalPreflight {
	return LogicalPreflight{
		modelTypes: facts.modelTypes.Clone(), transportRule: facts.transportRule, rolePolicy: facts.rolePolicy.Clone(), modelID: facts.id, ownerUserID: facts.userID, provider: facts.provider, model: facts.model,
		fullName: facts.fullName, routeStrategy: facts.strategy, silentRetry: facts.silentRetry == 1,
		flattenToolCalls: facts.flattenToolCalls == 1, autoIgnoreUnsupportedParameters: facts.autoIgnoreUnsupportedParameters, cloudflareProxyEnabled: facts.cloudflareProxyEnabled, revision: facts.revision,
		bindingRevision: facts.bindingRevision,
	}
}

func validFullName(value string) bool {
	if !utf8.ValidString(value) {
		return false
	}
	count := utf8.RuneCountInString(value)
	if count < 3 || count > 129 {
		return false
	}
	first, _ := utf8.DecodeRuneInString(value)
	last, _ := utf8.DecodeLastRuneInString(value)
	if unicode.IsSpace(first) || unicode.IsSpace(last) {
		return false
	}
	for _, runeValue := range value {
		if unicode.IsControl(runeValue) || runeValue == 0x7f {
			return false
		}
	}
	return true
}

func parseModelID(value string) (int64, bool, error) {
	if value == "" {
		return 0, false, nil
	}
	if len(value) > 1 && value[0] == '0' {
		return 0, false, ErrInvalidIdentity
	}
	for i := range value {
		if value[i] < '0' || value[i] > '9' {
			return 0, false, ErrInvalidIdentity
		}
	}
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id <= 0 {
		return 0, false, ErrInvalidIdentity
	}
	return id, true, nil
}

func readModelByID(ctx context.Context, tx *sql.Tx, ownerUserID, modelID int64) (modelFacts, error) {
	return scanModelFacts(tx.QueryRowContext(ctx, `
SELECT id,user_id,provider,model,full_name,route_strategy,silent_retry,flatten_tool_calls,revision,binding_revision,role_policy,transport_rule,model_types,cloudflare_proxy_enabled,auto_ignore_unsupported_parameters
FROM models WHERE id=? AND user_id=?`, modelID, ownerUserID))
}

func readModelByName(ctx context.Context, tx *sql.Tx, ownerUserID int64, fullName string) (modelFacts, error) {
	return scanModelFacts(tx.QueryRowContext(ctx, `
SELECT id,user_id,provider,model,full_name,route_strategy,silent_retry,flatten_tool_calls,revision,binding_revision,role_policy,transport_rule,model_types,cloudflare_proxy_enabled,auto_ignore_unsupported_parameters
FROM models WHERE full_name=? AND user_id=?`, fullName, ownerUserID))
}

func scanModelFacts(row *sql.Row) (modelFacts, error) {
	var facts modelFacts
	var encodedPolicy string
	err := row.Scan(&facts.id, &facts.userID, &facts.provider, &facts.model, &facts.fullName,
		&facts.strategy, &facts.silentRetry, &facts.flattenToolCalls, &facts.revision, &facts.bindingRevision, &encodedPolicy, &facts.transportRule, &facts.modelTypes, &facts.cloudflareProxyEnabled, &facts.autoIgnoreUnsupportedParameters)
	if errors.Is(err, sql.ErrNoRows) {
		return modelFacts{}, ErrNotFound
	}
	if err != nil {
		return modelFacts{}, fmt.Errorf("routing: read model: %w", err)
	}
	if !facts.transportRule.Valid() || facts.id <= 0 || facts.userID <= 0 || facts.revision < 1 || facts.bindingRevision < 0 ||
		(facts.strategy != "ordered" && facts.strategy != "random" && facts.strategy != "cache_balanced") || facts.fullName != facts.provider+"/"+facts.model ||
		facts.silentRetry < 0 || facts.silentRetry > 1 || facts.flattenToolCalls < 0 || facts.flattenToolCalls > 1 {
		return modelFacts{}, errors.New("routing: invalid persisted model")
	}
	facts.rolePolicy, err = rolepolicy.Decode(encodedPolicy)
	if err != nil {
		return modelFacts{}, errors.New("routing: invalid persisted role policy")
	}
	return facts, nil
}

func readCandidates(ctx context.Context, tx *sql.Tx, ownerUserID, modelID int64) ([]Candidate, error) {
	rows, err := tx.QueryContext(ctx, `
SELECT b.id,t.id,t.revision,t.ord,t.native_service_mask,e.id,k.id,e.connector_type,e.base_url,t.upstream_model_id,k.force_store_false,e.revision,k.revision,b.ord
FROM model_bindings b
JOIN models m ON m.id=b.model_id
JOIN model_binding_targets t ON t.binding_id=b.id
JOIN endpoint_keys k ON k.id=t.endpoint_key_id
JOIN endpoints e ON e.id=k.endpoint_id
WHERE m.id=? AND m.user_id=? AND e.user_id=? AND e.enabled=1 AND k.enabled=1
  AND NOT EXISTS(SELECT 1 FROM endpoint_key_suspensions s WHERE s.endpoint_key_id=k.id)
ORDER BY b.ord,b.id,t.ord,t.id LIMIT ?`, modelID, ownerUserID, ownerUserID, MaxSnapshotTargets+1)
	if err != nil {
		return nil, fmt.Errorf("routing: read candidates: %w", err)
	}
	defer rows.Close()
	var candidates []Candidate
	var keyIDs []int64
	for rows.Next() {
		var candidate Candidate
		var forceStore int
		var mask int64
		if err := rows.Scan(&candidate.bindingID, &candidate.targetID, &candidate.targetRevision, &candidate.targetOrder, &mask, &candidate.endpointID, &candidate.endpointKeyID,
			&candidate.connectorType, &candidate.canonicalBaseURL, &candidate.upstreamModelID,
			&forceStore, &candidate.endpointRevision, &candidate.keyRevision, &candidate.order); err != nil {
			return nil, fmt.Errorf("routing: scan candidate: %w", err)
		}
		if forceStore < 0 || forceStore > 1 || candidate.bindingID <= 0 || candidate.endpointID <= 0 ||
			candidate.endpointKeyID <= 0 || candidate.endpointRevision < 1 || candidate.keyRevision < 1 ||
			candidate.targetID <= 0 || candidate.targetRevision <= 0 || candidate.targetOrder < 0 || candidate.targetOrder > 511 ||
			candidate.order < 0 || candidate.order > 511 {
			return nil, errors.New("routing: invalid persisted candidate")
		}
		if forceStore == 1 && !connectorcontract.Type(candidate.connectorType).OpenAIServiceFamily() {
			return nil, errors.New("routing: incompatible persisted candidate policy")
		}
		candidate.nativeServices, err = connectorcontract.NativeServicesFromMask(mask)
		if err != nil || candidate.nativeServices.Empty() {
			return nil, errors.New("routing: invalid persisted target services")
		}
		candidate.forceStoreFalse = forceStore == 1
		candidates = append(candidates, candidate)
		keyIDs = append(keyIDs, candidate.endpointKeyID)
		if len(candidates) > MaxSnapshotTargets {
			return nil, ErrResourceLimit
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("routing: read candidates: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	grants, err := connectionstore.LoadSelfGrantsTx(ctx, tx, ownerUserID, keyIDs)
	if err != nil {
		return nil, err
	}
	result := make([]Candidate, 0, len(candidates))
	groups := make(map[int64]struct{})
	for _, candidate := range candidates {
		grant, ok := grants[candidate.endpointKeyID]
		if !ok {
			continue
		}
		candidate.nativeServices = candidate.nativeServices.Intersect(grant.EffectiveServices)
		if candidate.nativeServices.Empty() {
			continue
		}
		candidate.credentialID, candidate.credentialVersionID, candidate.credentialVersion = grant.CredentialID, grant.CredentialVersionID, grant.CredentialVersion
		candidate.grantRevisionID, candidate.grantRevision, candidate.rerankFormat = grant.GrantRevisionID, grant.GrantRevision, grant.RerankFormat
		candidate.rerankPath = grant.RerankPath
		result = append(result, candidate)
		groups[candidate.bindingID] = struct{}{}
	}
	if len(groups) > MaxSnapshotCandidates {
		return nil, ErrResourceLimit
	}
	return result, nil
}
