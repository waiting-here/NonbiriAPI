package connector

import (
	"context"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/gemini"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/connector/responses"
)

func translatingCapabilities(kind contract.Type) contract.CapabilitySet {
	capabilities := contract.CapabilitySet(contract.CapabilityText | contract.CapabilitySystem | contract.CapabilityDeveloper | contract.CapabilityImages | contract.CapabilityTools | contract.CapabilityToolChoice | contract.CapabilityParallelTools | contract.CapabilityStream | contract.CapabilitySampling | contract.CapabilityModelDiscovery)
	if kind == contract.TypeGoogleGemini {
		capabilities |= contract.CapabilitySet(contract.CapabilityReasoningEffort)
	}
	if kind == contract.TypeOpenAIResponses {
		capabilities |= inferenceCapabilities(kind) | contract.CapabilitySet(contract.CapabilityReasoningEffort|contract.CapabilityStorage|contract.CapabilityPromptCache|contract.CapabilityUnknownOpenAIFields)
	}
	return capabilities
}
func translatingDescriptor(kind contract.Type) Descriptor {
	protocol := chatwire.Protocol{Type: kind, Header: "Authorization", Compile: responses.Compile, URL: responses.URL, Decoder: responses.NewDecoder, ErrorEvent: responses.ErrorEvent}
	var discoverer ModelDiscoverer = openai.ModelDiscoverer{ConnectorType: kind}
	supports := responses.SupportsRequest
	if kind == contract.TypeGoogleGemini {
		protocol.Header = "X-Goog-Api-Key"
		protocol.Compile = gemini.Compile
		protocol.URL = gemini.URL
		protocol.Decoder = gemini.NewDecoder
		protocol.ErrorEvent = nil
		protocol.LowercaseIdentity = true
		discoverer = gemini.ModelDiscoverer{}
		supports = gemini.SupportsRequest
	}
	return Descriptor{Type: kind, Capabilities: translatingCapabilities(kind), Discoverer: discoverer, Supports: supports,
		New: func(dependencies Dependencies) Connector {
			adapter, err := chatwire.New(dependencies.Backend, protocol)
			if err != nil {
				return nil
			}
			native, err := openai.NewAdapter(openai.AdapterConfig{Backend: dependencies.Backend})
			if err != nil {
				return nil
			}
			return &translatingConnector{adapter: adapter, kind: kind, inference: native}
		},
		CheckTarget: func(target contract.Target, request *openai.ChatRequest, policy contract.AttemptPolicy) error {
			if target.Type() != kind || kind == contract.TypeGoogleGemini && policy.ForceStoreFalse {
				return chatwire.Rejection("store")
			}
			body, err := protocol.Compile(request, target.UpstreamModel(), policy)
			clear(body)
			return err
		},
	}
}

type translatingConnector struct {
	adapter   *chatwire.Adapter
	inference *openai.Adapter
	kind      contract.Type
}

func (c *translatingConnector) Type() contract.Type { return c.kind }
func (c *translatingConnector) Capabilities() contract.CapabilitySet {
	return translatingCapabilities(c.kind)
}
func (c *translatingConnector) Attempt(ctx context.Context, input AttemptInput) contract.AttemptResult {
	defer input.Credential.Clear()
	if c != nil && input.Inference != nil {
		return attemptInference(ctx, input, c.kind, c.inference)
	}
	if c == nil || c.adapter == nil || ctx == nil || input.Sink == nil || input.Target.Type() != c.kind || input.Operation != contract.OperationChatCompletions || !input.validOperation() {
		return contract.AttemptResult{Failure: contract.FailureInternal, Diagnostic: "forwarding attempt unavailable"}
	}
	observation := Observation{Kind: ObservationAttemptStarted, Connector: c.kind, TraceID: input.TraceID, AttemptIndex: input.AttemptIndex, SafetyIdentifierApplied: input.Policy.SafetyIdentifier != ""}
	if input.Observer != nil {
		input.Observer.TryObserve(observation)
	}
	result := c.adapter.Attempt(ctx, input.Sink, input.Target, input.Credential, input.Ingress, input.Policy)
	if input.Observer != nil {
		observation.Kind = ObservationAttemptFinished
		observation.Success = result.Success
		observation.Committed = result.Committed
		observation.Failure = result.Failure
		observation.Usage = result.Usage
		observation.Diagnostic = result.Diagnostic
		input.Observer.TryObserve(observation)
	}
	return result
}

// A continuation stays on protocols that can preserve its wire representation.
func continuationCompatible(kind contract.Type, request *openai.ChatRequest) bool {
	return checkContinuation(kind, request) == nil
}

func checkContinuation(kind contract.Type, request *openai.ChatRequest) error {
	return request.CheckContinuation(kind)
}
