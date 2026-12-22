package forward

import (
	"context"
	"errors"
	"net/http"
	"sort"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/debug"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/requestkind"
	"github.com/waiting-here/NonbiriAPI/internal/routing"
)

type executionPlan struct {
	logicalAdmission
	candidates      []RouteCandidate
	charityStrategy string
	outputFloor     int64
	purpose         claim.Purpose
	route           claim.RouteKind
}

func (service *Service) snapshot(
	ctx context.Context,
	userID int64,
	identifier string,
	request *validatedRequest,
	admission logicalAdmission,
	decision debug.CaptureDecision,
	inbound http.Header,
) (executionPlan, error) {
	plan := executionPlan{logicalAdmission: admission, route: requestkind.ForOperation(request.operation, admission.charity)}
	if admission.charity {
		physical, err := request.withTransport(admission.transportRule)
		if err != nil {
			return executionPlan{}, err
		}
		connectorTypes := service.supportedCharityConnectorTypes(physical, admission.autoIgnoreUnsupportedParameters)
		if physical != request {
			physical.Clear()
		}
		if len(connectorTypes) == 0 {
			requestattempt.ObserveRoute(ctx, 0, "", "features_unsupported", "", "")
			return executionPlan{}, &openai.ValidationError{Detail: requestattempt.NewDetail("request", "no connector supports the required request features")}
		}
		value, err := service.charity.Snapshot(ctx, userID, admission.modelID, admission.decisionNow, connectorTypes, request.operation)
		if err != nil {
			return executionPlan{}, err
		}
		if !value.ModelTypes.Supports(request.operation) {
			return executionPlan{}, unsupportedModelType()
		}
		if !sameCharitySnapshot(admission, value) {
			return executionPlan{}, ErrInternal
		}
		plan.candidates = append([]RouteCandidate(nil), value.Candidates...)
		plan.charityStrategy = value.RouteStrategy
		plan.purpose = claim.PurposeCharity
	} else {
		value, err := service.personal.Snapshot(ctx, userID, identifier)
		if err != nil {
			if errors.Is(err, routing.ErrUnbound) {
				requestattempt.ObserveRoute(ctx, 0, "", "unavailable", "", "")
			}
			return executionPlan{}, err
		}
		if !value.ModelTypes.Supports(request.operation) {
			return executionPlan{}, unsupportedModelType()
		}
		if !samePersonalSnapshot(admission, value, userID) {
			return executionPlan{}, ErrInternal
		}
		plan.candidates = append([]RouteCandidate(nil), value.Candidates...)
		plan.purpose = claim.PurposeSelf
		if decision.Active {
			plan.purpose = claim.PurposeDebugLive
		}
	}
	if decision.Active && decision.ClaimPurpose != plan.purpose {
		return executionPlan{}, ErrInternal
	}
	if len(plan.candidates) == 0 {
		return executionPlan{}, routing.ErrUnbound
	}
	var expandErr error
	plan.candidates, expandErr = expandServiceTargets(ctx, plan.candidates, request.operation)
	if expandErr != nil {
		return executionPlan{}, expandErr
	}

	if err := service.freezeAdaptations(ctx, request, &plan, inbound); err != nil {
		plan.clearPrepared()
		return executionPlan{}, err
	}
	if err := freezeTransport(request, &plan); err != nil {
		plan.clearPrepared()
		return executionPlan{}, err
	}
	capable := make([]RouteCandidate, 0, len(plan.candidates))
	continuation, continuationErr := continuationID(request)
	if continuationErr != nil {
		plan.clearPrepared()
		return executionPlan{}, continuationErr
	}
	type continuationResult struct {
		id  string
		err error
	}
	continuations := map[*validatedRequest]continuationResult{request: {id: continuation}}
	var rejection error
	var alternatives []samplingAlternative
	for _, candidate := range plan.candidates {
		if !service.validCandidate(candidate, admission.charity) {
			plan.clearPrepared()
			return executionPlan{}, ErrInternal
		}
		if candidate.preparationError != nil {
			observeCandidate(ctx, candidate, "preparation_rejected", candidate.preparationError)
			if rejection == nil {
				rejection = candidate.preparationError
			}
			continue
		}
		candidateRequest := candidate.prepared.source(request)
		adapted, checked := continuations[candidateRequest]
		if !checked {
			adapted.id, adapted.err = continuationID(candidateRequest)
			continuations[candidateRequest] = adapted
		}
		if adapted.err != nil || continuation != adapted.id || continuation != "" && admission.flatten {
			observeCandidate(ctx, candidate, "continuation_mismatch", nil)
			rejection = continuationRejection()
			continue
		}
		binding, bindingErr := service.safety.ContinuationID(userID, candidate.EndpointKeyID, candidate.Authorization.CredentialVersionID, candidate.CanonicalBaseURL, candidate.UpstreamModelID, string(candidate.ConnectorType))
		if bindingErr != nil {
			plan.clearPrepared()
			return executionPlan{}, bindingErr
		}
		if continuation != "" && continuation != binding {
			observeCandidate(ctx, candidate, "continuation_mismatch", nil)
			rejection = continuationRejection()
			continue
		}
		candidate.Policy.ContinuationID = binding
		candidate.Policy.FlattenToolCalls = request.chat != nil && admission.flatten
		rejected := candidate.withParameterOrigin(request, candidate.checkRequest(service.registry, candidateRequest))
		if rejected == nil {
			capable = append(capable, candidate)
		} else {
			if admission.autoIgnoreUnsupportedParameters && unsupportedSampling(rejected) != 0 {
				alternatives = append(alternatives, samplingAlternative{candidate: candidate, rejection: rejected})
			} else {
				observeCandidate(ctx, candidate, "protocol_rejected", rejected)
			}
			if rejection == nil {
				rejection = rejected
			}
		}
	}
	// A later full-fidelity route outranks every lossy alternative, even
	// when the two targets share a binding or have different wire services.
	if len(alternatives) > 0 {
		var caller openai.SamplingFields
		if len(capable) == 0 {
			caller = request.samplingFields()
		}
		for _, alternative := range alternatives {
			if caller.Valid|caller.GatewayValid != 0 {
				selected, cause := alternative.check(service.registry, request, caller)
				if cause == nil {
					capable = append(capable, selected)
					continue
				}
				// Report the remaining blocker, not an earlier option that could be omitted.
				if cause != alternative.rejection {
					cause = alternative.candidate.withParameterOrigin(request, cause)
					if rejection == alternative.rejection {
						rejection = cause
					}
					alternative.rejection = cause
				}
			}
			observeCandidate(ctx, alternative.candidate, "protocol_rejected", alternative.rejection)
		}
	}
	capable = firstCapableBindings(capable)
	for _, candidate := range capable {
		observeCandidate(ctx, candidate, "eligible", nil)
	}
	plan.clearUnusedPrepared(capable)
	clear(plan.candidates)
	if len(capable) == 0 {
		if rejection != nil {
			return executionPlan{}, rejection
		}
		return executionPlan{}, &openai.ValidationError{Detail: requestattempt.NewDetail("request", "no connector supports the required request features")}
	}
	var ordered []RouteCandidate
	var err error
	if plan.charity {
		ordered, err = service.charity.OrderSelected(capable, plan.charityStrategy)
	} else {
		ordered, err = orderCandidates(plan.strategy, capable)
	}
	if err != nil {
		for _, candidate := range capable {
			if candidate.prepared != nil {
				candidate.prepared.clear()
			}
		}
	}
	clear(capable)
	if err != nil {
		return executionPlan{}, err
	}
	plan.candidates = ordered
	if plan.charity {
		for _, candidate := range ordered {
			if candidate.prepared != nil && candidate.prepared.outputFloor > plan.outputFloor {
				plan.outputFloor = candidate.prepared.outputFloor
			}
		}
		if plan.outputFloor > 0 {
			plan.reservedMilli, err = service.charity.ReserveForOutput(ctx, plan.modelID, plan.reservedMilli, plan.outputFloor)
			if err != nil {
				plan.clearPrepared()
				return executionPlan{}, err
			}
		}
	}
	return plan, nil
}

func observeCandidate(ctx context.Context, candidate RouteCandidate, reason string, err error) {
	match := "conversion"
	if candidate.NativeMatch {
		match = "native"
	}
	var field string
	if err != nil {
		if d := failureForError(err, false).detail; d != nil {
			field = d.Field
		}
	}
	requestattempt.ObserveRoute(ctx, candidate.BindingID, candidate.Authorization.NativeService, reason, match, field)
}

func (service *Service) supportedCharityConnectorTypes(request *validatedRequest, autoIgnore bool) []connectorcontract.Type {
	if service == nil || service.registry == nil || request == nil {
		return nil
	}
	connectorTypes := make([]connectorcontract.Type, 0, len(service.connectors))
	for connectorType, instance := range service.connectors {
		if instance == nil || request.chat != nil && !request.chat.SupportsRolePassthrough(string(connectorType)) {
			continue
		}
		if service.adaptations != nil || autoIgnore {
			descriptor, ok := service.registry.Descriptor(connectorType)
			if ok && (request.chat == nil || descriptor.Capabilities.Has(connectorcontract.CapabilityText)) && (request.embedding == nil || descriptor.Capabilities.Has(connectorcontract.CapabilityEmbeddings)) && (request.image == nil || descriptor.Capabilities.Has(connectorcontract.CapabilityImagesGenerations)) && (request.decision == nil || descriptor.Capabilities.Has(connectorcontract.CapabilityDecisions)) && (request.inference == nil || descriptor.Capabilities.Has(connectorcontract.OperationCapability(request.operation))) {
				connectorTypes = append(connectorTypes, connectorType)
			}
		} else if request.supports(service.registry, connectorType) {
			connectorTypes = append(connectorTypes, connectorType)
		}
	}
	sort.Slice(connectorTypes, func(left, right int) bool { return connectorTypes[left] < connectorTypes[right] })
	return connectorTypes
}
