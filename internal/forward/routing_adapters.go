package forward

import (
	"context"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/charityrouting"
	"github.com/waiting-here/NonbiriAPI/internal/claim"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/routing"
)

// ClaimServiceAdapter is the exact Generation 2 claim state-machine bridge.
// It adds no retry, credential access, or accounting behavior.
type ClaimServiceAdapter struct{ service *claim.Service }

func NewClaimServiceAdapter(service *claim.Service) (*ClaimServiceAdapter, error) {
	if service == nil {
		return nil, ErrInvalidConfiguration
	}
	return &ClaimServiceAdapter{service: service}, nil
}

func (adapter *ClaimServiceAdapter) Accept(ctx context.Context, input claim.AcceptInput) (claim.Request, error) {
	return adapter.service.Accept(ctx, input)
}

func (adapter *ClaimServiceAdapter) Claim(ctx context.Context, input claim.ClaimInput) (claim.Handle, error) {
	return adapter.service.Claim(ctx, input)
}

func (adapter *ClaimServiceAdapter) WaitForKey(ctx context.Context, candidates []claim.ClaimInput) (claim.Handle, error) {
	return adapter.service.WaitForKey(ctx, candidates)
}

func (adapter *ClaimServiceAdapter) StopKeyWaiters() { adapter.service.StopKeyWaiters() }

func (adapter *ClaimServiceAdapter) TakeForDispatch(ctx context.Context, handle claim.Handle) (DispatchGrant, error) {
	return adapter.service.TakeForDispatch(ctx, handle)
}

func (adapter *ClaimServiceAdapter) MarkResponseStarted(ctx context.Context, handle claim.Handle, status ...int) error {
	return adapter.service.MarkResponseStarted(ctx, handle, status...)
}

func (adapter *ClaimServiceAdapter) ReleaseUndispatched(ctx context.Context, handle claim.Handle) (claim.Attempt, error) {
	return adapter.service.ReleaseUndispatched(ctx, handle)
}

func (adapter *ClaimServiceAdapter) RevokeUndelivered(ctx context.Context, handle claim.Handle) error {
	return adapter.service.RevokeUndelivered(ctx, handle)
}

func (adapter *ClaimServiceAdapter) CompleteAttempt(ctx context.Context, handle claim.Handle, outcome claim.AttemptOutcome) (claim.Attempt, error) {
	return adapter.service.CompleteAttempt(ctx, handle, outcome)
}

func (adapter *ClaimServiceAdapter) CompleteRequest(ctx context.Context, input claim.CompleteRequestInput) (claim.Request, error) {
	return adapter.service.CompleteRequest(ctx, input)
}

// PersonalRoutingAdapter converts the resource owner's safe routing values to
// the forward-owned immutable projection.
type PersonalRoutingAdapter struct{ store *routing.Store }

func NewPersonalRoutingAdapter(store *routing.Store) (*PersonalRoutingAdapter, error) {
	if store == nil {
		return nil, ErrInvalidConfiguration
	}
	return &PersonalRoutingAdapter{store: store}, nil
}

func (adapter *PersonalRoutingAdapter) Preflight(ctx context.Context, userID int64, identifier string) (PersonalPreflight, error) {
	if adapter == nil || adapter.store == nil {
		return PersonalPreflight{}, ErrInternal
	}
	value, err := adapter.store.Preflight(ctx, userID, identifier)
	if err != nil {
		return PersonalPreflight{}, err
	}
	return PersonalPreflight{
		ModelTypes: value.ModelTypes(), TransportRule: value.TransportRule(), RolePolicy: value.RolePolicy(), ModelID: value.ModelID(), OwnerUserID: value.OwnerUserID(), Provider: value.Provider(),
		Model: value.Model(), FullName: value.FullName(), RouteStrategy: value.RouteStrategy(),
		SilentRetry: value.SilentRetry(), FlattenToolCalls: value.FlattenToolCalls(), AutoIgnoreUnsupportedParameters: value.AutoIgnoreUnsupportedParameters(), CloudflareProxyEnabled: value.CloudflareProxyEnabled(),
		Revision: value.Revision(), BindingRevision: value.BindingRevision(),
	}, nil
}

func (adapter *PersonalRoutingAdapter) Snapshot(ctx context.Context, userID int64, identifier string) (PersonalSnapshot, error) {
	if adapter == nil || adapter.store == nil {
		return PersonalSnapshot{}, ErrInternal
	}
	identity := routing.Identity{FullName: identifier}
	if canonicalPositiveDecimal(identifier) {
		identity = routing.Identity{ModelID: identifier}
	}
	value, err := adapter.store.Snapshot(ctx, userID, identity)
	if err != nil {
		return PersonalSnapshot{}, err
	}
	out := PersonalSnapshot{PersonalPreflight: PersonalPreflight{
		ModelTypes: value.ModelTypes(), TransportRule: value.TransportRule(), RolePolicy: value.RolePolicy(), ModelID: value.ModelID(), OwnerUserID: value.OwnerUserID(), Provider: value.Provider(),
		Model: value.Model(), FullName: value.FullName(), RouteStrategy: value.RouteStrategy(),
		SilentRetry: value.SilentRetry(), FlattenToolCalls: value.FlattenToolCalls(), AutoIgnoreUnsupportedParameters: value.AutoIgnoreUnsupportedParameters(), CloudflareProxyEnabled: value.CloudflareProxyEnabled(),
		Revision: value.Revision(), BindingRevision: value.BindingRevision(),
	}}
	for _, candidate := range value.Candidates() {
		connectorType := connectorcontract.Type(candidate.ConnectorType())
		out.Candidates = append(out.Candidates, RouteCandidate{
			BindingID: candidate.BindingID(), Authorization: candidate.Authorization(),
			NativeServices: candidate.NativeServices(), TargetOrder: candidate.TargetOrder(),
			EndpointID: candidate.EndpointID(), EndpointKeyID: candidate.EndpointKeyID(),
			ConnectorType: connectorType, CanonicalBaseURL: candidate.CanonicalBaseURL(),
			UpstreamModelID: candidate.UpstreamModelID(), Order: candidate.Order(),
			Policy: connectorcontract.AttemptPolicy{
				ForceStoreFalse: candidate.ForceStoreFalse(), FlattenToolCalls: value.FlattenToolCalls(),
			},
		})
	}
	return out, nil
}

func (adapter *PersonalRoutingAdapter) ListRoutableModels(ctx context.Context, userID int64, limit int) ([]ListedModel, error) {
	if adapter == nil || adapter.store == nil {
		return nil, ErrInternal
	}
	values, err := adapter.store.ListRoutableModels(ctx, userID, limit)
	if err != nil {
		return nil, err
	}
	out := make([]ListedModel, len(values))
	for index, value := range values {
		out[index] = ListedModel{ModelID: value.ModelID, Provider: value.Provider, FullName: value.FullName, CreatedAt: value.CreatedAt}
	}
	return out, nil
}

type CharityRoutingAdapter struct{ service *charityrouting.Service }

func NewCharityRoutingAdapter(service *charityrouting.Service) (*CharityRoutingAdapter, error) {
	if service == nil {
		return nil, ErrInvalidConfiguration
	}
	return &CharityRoutingAdapter{service: service}, nil
}

func (adapter *CharityRoutingAdapter) Preflight(ctx context.Context, userID int64, fullName string, request *openai.ChatRequest, now int64) (CharityPreflight, error) {
	if adapter == nil || adapter.service == nil {
		return CharityPreflight{}, ErrInternal
	}
	value, err := adapter.service.Preflight(ctx, userID, fullName, request, now)
	if err != nil {
		return CharityPreflight{}, err
	}
	return CharityPreflight{
		ModelTypes: value.ModelTypes.Clone(), TransportRule: value.TransportRule, RolePolicy: value.RolePolicy.Clone(), Revision: value.Revision, ModelID: value.ModelID, Provider: value.Provider, Model: value.Model, FullName: value.FullName,
		CloudflareProxyEnabled: value.CloudflareProxyEnabled, FlattenToolCalls: value.FlattenToolCalls, ReservedMilli: value.ReservedMilli,
	}, nil
}

func (adapter *CharityRoutingAdapter) PreflightEmbedding(ctx context.Context, userID int64, fullName string, request *openai.EmbeddingRequest, now int64) (CharityPreflight, error) {
	if adapter == nil || adapter.service == nil {
		return CharityPreflight{}, ErrInternal
	}
	value, err := adapter.service.PreflightEmbedding(ctx, userID, fullName, request, now)
	if err != nil {
		return CharityPreflight{}, err
	}
	return CharityPreflight{
		ModelTypes: value.ModelTypes.Clone(), TransportRule: value.TransportRule, RolePolicy: value.RolePolicy.Clone(), Revision: value.Revision, ModelID: value.ModelID, Provider: value.Provider, Model: value.Model, FullName: value.FullName,
		CloudflareProxyEnabled: value.CloudflareProxyEnabled, FlattenToolCalls: value.FlattenToolCalls, ReservedMilli: value.ReservedMilli,
	}, nil
}

func (adapter *CharityRoutingAdapter) PreflightImage(ctx context.Context, userID int64, fullName string, request *openai.ImageRequest, now int64) (CharityPreflight, error) {
	if adapter == nil || adapter.service == nil {
		return CharityPreflight{}, ErrInternal
	}
	value, err := adapter.service.PreflightImage(ctx, userID, fullName, request, now)
	if err != nil {
		return CharityPreflight{}, err
	}
	return CharityPreflight{
		ModelTypes: value.ModelTypes.Clone(), TransportRule: value.TransportRule, RolePolicy: value.RolePolicy.Clone(), Revision: value.Revision, ModelID: value.ModelID, Provider: value.Provider, Model: value.Model, FullName: value.FullName,
		CloudflareProxyEnabled: value.CloudflareProxyEnabled, FlattenToolCalls: value.FlattenToolCalls, ReservedMilli: value.ReservedMilli,
	}, nil
}

func (adapter *CharityRoutingAdapter) PreflightDecision(ctx context.Context, userID int64, fullName string, request *openai.DecisionRequest, now int64) (CharityPreflight, error) {
	if adapter == nil || adapter.service == nil {
		return CharityPreflight{}, ErrInternal
	}
	value, err := adapter.service.PreflightDecision(ctx, userID, fullName, request, now)
	if err != nil {
		return CharityPreflight{}, err
	}
	return CharityPreflight{CloudflareProxyEnabled: value.CloudflareProxyEnabled, ModelTypes: value.ModelTypes.Clone(), TransportRule: value.TransportRule, RolePolicy: value.RolePolicy.Clone(), Revision: value.Revision, ModelID: value.ModelID, Provider: value.Provider, Model: value.Model, FullName: value.FullName, ReservedMilli: value.ReservedMilli}, nil
}

func (adapter *CharityRoutingAdapter) RequestPolicy(ctx context.Context, userID int64, fullName string, now int64) (CharityRequestPolicy, error) {
	if adapter == nil || adapter.service == nil {
		return CharityRequestPolicy{}, ErrInternal
	}
	policy, err := adapter.service.RequestPolicy(ctx, userID, fullName, now)
	if err != nil {
		return CharityRequestPolicy{}, err
	}
	return CharityRequestPolicy{AutoIgnoreUnsupportedParameters: policy.AutoIgnoreUnsupportedParameters, ModelTypes: policy.ModelTypes.Clone(), TransportRule: policy.TransportRule, RolePolicy: policy.RolePolicy.Clone(), Revision: policy.Revision, ModelID: policy.ModelID, FullName: policy.FullName, ExcludedRequestFields: append([]string(nil), policy.ExcludedRequestFields...)}, nil
}

func (adapter *CharityRoutingAdapter) Snapshot(ctx context.Context, userID, modelID, now int64, connectorTypes []connectorcontract.Type, operation connectorcontract.Operation) (CharitySnapshot, error) {
	if adapter == nil || adapter.service == nil {
		return CharitySnapshot{}, ErrInternal
	}
	value, err := adapter.service.SnapshotForCaller(ctx, userID, modelID, now, connectorTypes, operation)
	if err != nil {
		return CharitySnapshot{}, err
	}
	out := CharitySnapshot{CharityPreflight: CharityPreflight{
		ModelTypes: value.ModelTypes.Clone(), TransportRule: value.TransportRule, RolePolicy: value.RolePolicy.Clone(), Revision: value.Revision, ModelID: value.ModelID, Provider: value.Provider, Model: value.Model, FullName: value.FullName,
		CloudflareProxyEnabled: value.CloudflareProxyEnabled, FlattenToolCalls: value.FlattenToolCalls, ReservedMilli: value.ReservedMilli,
	}, RouteStrategy: value.RouteStrategy}
	for _, candidate := range value.Candidates() {
		out.Candidates = append(out.Candidates, RouteCandidate{
			Authorization: candidate.Authorization, NativeServices: candidate.NativeServices,
			TargetOrder: candidate.TargetOrder, WeightDenominator: candidate.WeightDenominator,
			BindingID:  candidate.BindingID,
			EndpointID: candidate.EndpointID, EndpointKeyID: candidate.EndpointKeyID,
			DonationKeyID: candidate.DonationKeyID, ConnectorType: candidate.ConnectorType,
			CanonicalBaseURL: candidate.CanonicalBaseURL, UpstreamModelID: candidate.UpstreamModelID,
			Policy: candidate.Policy, Order: candidate.Order,
		})
	}
	return out, nil
}

func (adapter *CharityRoutingAdapter) OrderSelected(candidates []RouteCandidate, strategy string) ([]RouteCandidate, error) {
	if adapter == nil || adapter.service == nil {
		return nil, ErrInternal
	}
	values := make([]charityrouting.RuntimeCandidate, len(candidates))
	byBinding := make(map[int64]RouteCandidate, len(candidates))
	for index, candidate := range candidates {
		if _, duplicate := byBinding[candidate.BindingID]; duplicate {
			return nil, ErrInternal
		}
		byBinding[candidate.BindingID] = candidate
		values[index] = charityrouting.RuntimeCandidate{BindingID: candidate.BindingID, WeightDenominator: candidate.WeightDenominator}
	}
	ordered, err := adapter.service.OrderSelected(values, strategy)
	if err != nil {
		return nil, err
	}
	result := make([]RouteCandidate, len(ordered))
	for index, candidate := range ordered {
		result[index] = byBinding[candidate.BindingID]
	}
	return result, nil
}

func (adapter *CharityRoutingAdapter) ReserveForOutput(ctx context.Context, modelID, currentReserve, outputFloor int64) (int64, error) {
	if adapter == nil || adapter.service == nil {
		return 0, ErrInternal
	}
	return adapter.service.ReserveForOutput(ctx, modelID, currentReserve, outputFloor)
}

func (adapter *CharityRoutingAdapter) ListAvailableModels(ctx context.Context, userID, now int64, limit int) ([]ListedModel, error) {
	if adapter == nil || adapter.service == nil {
		return nil, ErrInternal
	}
	values, err := adapter.service.ListAvailableModels(ctx, userID, now, limit)
	if err != nil {
		return nil, err
	}
	out := make([]ListedModel, len(values))
	for index, value := range values {
		out[index] = ListedModel{ModelID: value.ModelID, Provider: value.Provider, FullName: value.FullName, CreatedAt: value.CreatedAt}
	}
	return out, nil
}

func canonicalPositiveDecimal(value string) bool {
	if value == "" || value[0] == '0' {
		return false
	}
	for index := range value {
		if value[index] < '0' || value[index] > '9' {
			return false
		}
	}
	parsed, err := strconv.ParseInt(value, 10, 64)
	return err == nil && parsed > 0
}

var (
	_ ClaimRail      = (*ClaimServiceAdapter)(nil)
	_ PersonalRouter = (*PersonalRoutingAdapter)(nil)
	_ CharityRouter  = (*CharityRoutingAdapter)(nil)
)

func (adapter *ClaimServiceAdapter) ObserveResponseHeaders(ctx context.Context, handle claim.Handle, observation connectorcontract.ResponseObservation) error {
	return adapter.service.ObserveResponseHeaders(ctx, handle, observation)
}
