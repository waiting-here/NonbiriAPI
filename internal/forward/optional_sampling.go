package forward

import (
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/connector"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
)

type samplingAlternative struct {
	candidate RouteCandidate
	rejection error
}

func (r *validatedRequest) samplingFields() openai.SamplingFields {
	if r.chat != nil {
		return r.chat.SamplingFields()
	}
	if r.inference != nil {
		return r.inference.SamplingFields()
	}
	return openai.SamplingFields{}
}

// The original prepared body is shared across some targets and remains frozen.
// Apply the selected mask to an independent field view for both local checks
// and dispatch. Manual exclusions do not consume the automatic field budget.
func (c RouteCandidate) borrowRequest(original *validatedRequest) *validatedRequest {
	source := c.prepared.source(original)
	if c.ignoredSampling == 0 {
		return source.borrowForAttempt()
	}
	if source.chat != nil {
		return chatRequest(source.chat.BorrowWithoutSampling(c.ignoredSampling))
	}
	if source.inference != nil && source.operation == contract.OperationResponses {
		return inferenceRequest(source.inference.BorrowWithoutSampling(c.ignoredSampling))
	}
	return nil
}

func (c RouteCandidate) checkRequest(registry *connector.Registry, r *validatedRequest) error {
	policy := c.Policy
	if r.chat == nil {
		policy.ForceStoreFalse = false
	}
	if c.prepared != nil {
		policy.NativeExtensions = c.prepared.native
	}
	target := contract.NewTarget(c.ConnectorType, c.CanonicalBaseURL, c.UpstreamModelID).WithRerankPath(c.Authorization.RerankPath)
	return r.checkTarget(registry, target, policy)
}

func unsupportedSampling(err error) contract.SamplingMask {
	var rejected *contract.RequestRejection
	if errors.As(err, &rejected) && rejected.UnsupportedSampling&contract.SamplingField(rejected.Field) != 0 {
		return rejected.UnsupportedSampling
	}
	return 0
}

// Only a local compiler can prove that it has no representation for a field.
// A conversion may encounter two such boundaries (e.g. Responses to Chat,
// then a model-specific compiler). Every pass must shrink the six-field set.
func (a samplingAlternative) check(registry *connector.Registry, original *validatedRequest, caller openai.SamplingFields) (RouteCandidate, error) {
	c := a.candidate
	source := c.prepared.source(original)
	effective := caller
	if source != original {
		effective = source.samplingFields()
	}
	eligible := caller.Valid & effective.Valid
	if c.ConnectorType.AISDKGateway() && source.chat != nil {
		eligible = caller.GatewayValid & effective.GatewayValid
	}
	if c.prepared != nil {
		for name := range c.prepared.configured {
			eligible &^= contract.SamplingField(name)
		}
	}
	reason := a.rejection
	for eligible != 0 {
		remove := eligible & unsupportedSampling(reason)
		if remove == 0 {
			break
		}
		c.ignoredSampling |= remove
		eligible &^= remove
		check := c.borrowRequest(original)
		if check == nil {
			break
		}
		reason = c.checkRequest(registry, check)
		check.Clear()
		if reason == nil {
			return c, nil
		}
	}
	return RouteCandidate{}, reason
}
