// Package contract defines the connector-neutral execution values shared by
// forwarding, accounting, and protocol implementations. It deliberately
// contains no vendor JSON representation and no routing or persistence logic.
package contract

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sync"

	"github.com/waiting-here/NonbiriAPI/internal/backend"
	"github.com/waiting-here/NonbiriAPI/internal/upstreamerror"
)

// Type is one closed-world connector identifier admitted by the process
// registry. Persisted strings are accepted only after registry validation.
type Type string

const (
	TypeOpenAICompatible    Type = "openai-compatible"
	TypeAnthropicCompatible Type = "anthropic-compatible"
	TypeAISDKGatewayV3      Type = "ai-sdk-gateway-v3"
	TypeAISDKGatewayV4      Type = "ai-sdk-gateway-v4"
	TypeGoogleGemini        Type = "google-gemini"
	TypeOpenAIResponses     Type = "openai-responses"
	TypeOpenAIDecisions     Type = "openai-decisions"
)

// NativeChatCompletions identifies protocols that forward Chat Completions
// without converting its storage or tool fields to another wire format.
func (t Type) NativeChatCompletions() bool {
	return t == TypeOpenAICompatible || t == TypeOpenAIChatCompletions
}

// AISDKGateway identifies the explicitly versioned Gateway protocols.
func (t Type) AISDKGateway() bool {
	return t == TypeAISDKGatewayV3 || t == TypeAISDKGatewayV4
}

// Valid identifies protocol types supported by persisted connector records.
// Execution still requires a descriptor from the process registry.
func (t Type) Valid() bool {
	switch t {
	case TypeOpenAICompatible, TypeAnthropicCompatible, TypeAISDKGatewayV3, TypeAISDKGatewayV4,
		TypeGoogleGemini, TypeOpenAIResponses, TypeOpenAIDecisions,
		TypeCohereRerank, TypeJinaRerank, TypeSiliconFlowRerank, TypeVoyageRerank, TypeOpenAIChatCompletions, TypeTypeSafeSystemOne:
		return true
	default:
		return false
	}
}

// Operation selects an ingress protocol operation without classifying models.
type Operation string

const (
	OperationChatCompletions   Operation = "chat_completions"
	OperationEmbeddings        Operation = "embeddings"
	OperationImagesGenerations Operation = "images_generations"
	OperationDecisions         Operation = "decisions"
)

func (o Operation) Valid() bool {
	for _, operation := range AllOperations() {
		if o == operation {
			return true
		}
	}
	return false
}

// Capability is one fidelity guarantee made by a connector descriptor.
type Capability uint64

const (
	CapabilityText Capability = 1 << iota
	CapabilitySystem
	CapabilityDeveloper
	CapabilityImages
	CapabilityTools
	CapabilityToolChoice
	CapabilityParallelTools
	CapabilityStream
	CapabilitySampling
	CapabilityUnknownOpenAIFields
	CapabilityModelDiscovery
	CapabilityEmbeddings
	CapabilityReasoningEffort
	CapabilityStorage
	CapabilityPromptCache
	CapabilityImagesGenerations
	CapabilityDecisions
)

const KnownCapabilities = CapabilityText |
	CapabilitySystem |
	CapabilityDeveloper |
	CapabilityImages |
	CapabilityTools |
	CapabilityToolChoice |
	CapabilityParallelTools |
	CapabilityStream |
	CapabilitySampling |
	CapabilityUnknownOpenAIFields |
	CapabilityModelDiscovery |
	CapabilityImagesGenerations |
	CapabilityEmbeddings |
	CapabilityReasoningEffort |
	CapabilityStorage | CapabilityPromptCache | CapabilityDecisions | inferenceCapabilities

// CapabilitySet is an immutable bit set in a registry descriptor.
type CapabilitySet uint64

func (s CapabilitySet) Has(capability Capability) bool {
	return capability != 0 && uint64(s)&uint64(capability) == uint64(capability)
}

func (s CapabilitySet) HasAll(required CapabilitySet) bool {
	return uint64(s)&uint64(required) == uint64(required)
}

// FailureKind is a stable, connector-neutral failure classification. Only an
// uncommitted FailureUpstream is eligible for silent retry.
type FailureKind uint8

const (
	FailureNone FailureKind = iota
	FailureUpstream
	FailureInternal
	FailureCanceled
	FailureSink
)

// Usage is the normalized four-bucket token report. Present distinguishes an
// absent/malformed report from a valid report containing four zero values.
type Usage struct {
	UncachedInputTokens   int64
	CacheWriteInputTokens int64
	CacheReadInputTokens  int64
	OutputTokens          int64
	Present               bool
	// TotalMismatch records a comparable upstream total that disagreed with
	// independently validated buckets. It remains meaningful when Present is
	// false because another usage defect made the buckets unbillable.
	TotalMismatch      bool
	Modalities         ModalityUsage
	SearchUnitsMicros  int64
	SearchUnitsPresent bool
}

// AttemptResult contains only bounded metadata. Diagnostic is a locally
// generated safe category; it must never contain an upstream body, URL,
// request value, credential, or raw transport error.
type AttemptResult struct {
	StreakDisposition          StreakDisposition
	FailureOrigin              FailureOrigin
	GatewayUserAttributionSent *bool
	Success                    bool
	Committed                  bool
	SinkFailed                 bool
	Failure                    FailureKind
	Diagnostic                 string
	ErrorDetail                upstreamerror.Detail
	UpstreamStatus             int
	ClientStatus               int
	EndpointBaseURL            string
	Usage                      Usage
}

// Target is the final revalidated physical target of one attempt. Fields are
// private so generic encoding and routine formatting cannot disclose the
// owner-visible base URL or upstream model through an observer or log hook.
type Target struct {
	connectorType Type
	baseURL       string
	upstreamModel string
	rerankPath    string
}

func NewTarget(connectorType Type, baseURL, upstreamModel string) Target {
	return Target{connectorType: connectorType, baseURL: baseURL, upstreamModel: upstreamModel}
}

func (t Target) WithRerankPath(path string) Target { t.rerankPath = path; return t }
func (t Target) RerankPath() string                { return t.rerankPath }

func (t Target) Type() Type            { return t.connectorType }
func (t Target) BaseURL() string       { return t.baseURL }
func (t Target) UpstreamModel() string { return t.upstreamModel }
func (Target) String() string          { return "[redacted upstream target]" }
func (Target) GoString() string        { return "[redacted upstream target]" }
func (Target) LogValue() slog.Value {
	return slog.StringValue("[redacted upstream target]")
}

// AttemptPolicy is the immutable policy projection for exactly one attempt.
// Additional fields belong here only when their policy implementation needs
// them; the initial projection carries the existing origin-scoped identifier.
type AttemptPolicy struct {
	// ContinuationID binds opaque provider history to a permitted physical source.
	ContinuationID    string
	ManagedHeaders    http.Header
	OnRequestSent     func()
	SafetyIdentifier  string
	ForceStoreFalse   bool
	FlattenToolCalls  bool
	AdditionalHeaders http.Header
	NativeExtensions  map[string]json.RawMessage
	ResponseSecrets   [][]byte
	HasAdaptation     bool
}

func (AttemptPolicy) String() string   { return "[redacted attempt policy]" }
func (AttemptPolicy) GoString() string { return "[redacted attempt policy]" }
func (AttemptPolicy) LogValue() slog.Value {
	return slog.StringValue("[redacted attempt policy]")
}

// ShortLivedSecret owns the plaintext and ciphertext guard aliases handed to
// one attempt. Take transfers them exactly once; Clear is an idempotent
// backstop for every pre-dispatch/error path.
type ShortLivedSecret struct {
	mu         sync.Mutex
	plaintext  []byte
	ciphertext []byte
	taken      bool
}

func NewShortLivedSecret(plaintext, ciphertext []byte) *ShortLivedSecret {
	return &ShortLivedSecret{plaintext: plaintext, ciphertext: ciphertext}
}

func (s *ShortLivedSecret) Take() (plaintext, ciphertext []byte, ok bool) {
	if s == nil {
		return nil, nil, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.taken || len(s.plaintext) == 0 {
		return nil, nil, false
	}
	s.taken = true
	plaintext, ciphertext = s.plaintext, s.ciphertext
	s.plaintext, s.ciphertext = nil, nil
	return plaintext, ciphertext, true
}

func (s *ShortLivedSecret) Clear() {
	if s == nil {
		return
	}
	s.mu.Lock()
	clear(s.plaintext)
	clear(s.ciphertext)
	s.plaintext, s.ciphertext = nil, nil
	s.taken = true
	s.mu.Unlock()
}

func (*ShortLivedSecret) String() string   { return "[redacted upstream credential]" }
func (*ShortLivedSecret) GoString() string { return "[redacted upstream credential]" }
func (*ShortLivedSecret) LogValue() slog.Value {
	return slog.StringValue("[redacted upstream credential]")
}

// StreamEventKind describes connector-neutral stream progress. It carries no
// vendor frame or body bytes and is safe to use as bounded observer metadata.
type StreamEventKind uint8

const (
	StreamEventStarted StreamEventKind = iota + 1
	StreamEventChunk
	StreamEventUsage
	StreamEventTerminal
	StreamEventFailed
)

type StreamEvent struct {
	Kind      StreamEventKind
	Bytes     int64
	Usage     Usage
	Committed bool
}

// OpenAIModelListBytes bounds the complete OpenAI-compatible catalog response.
const OpenAIModelListBytes = 1 << 20

// DiscoveredModel is the connector-neutral cache input returned by an
// optional ModelDiscoverer. Sorting and persistence remain fetch-owned.
type DiscoveredModel struct {
	NativeServices NativeServiceSet
	ID             string
	Provider       string
}

// DiscoveryInput transfers one fetch-owned, already revalidated target and
// short-lived credential to a protocol discoverer. The discoverer performs
// network I/O only through Backend and owns no cache or database writes.
type DiscoveryInput struct {
	Backend    backend.Backend
	Target     Target
	Credential *ShortLivedSecret
}

// DiscoveryFailureKind is the closed connector-neutral classification for a
// model-discovery failure. The string values are the safe evidence classes
// consumed by the discovery state rail; arbitrary upstream values must never
// be converted into this type.
type DiscoveryFailureKind string

const (
	DiscoveryFailureNone        DiscoveryFailureKind = "none"
	DiscoveryFailureRegion      DiscoveryFailureKind = "region"
	DiscoveryFailureUnavailable DiscoveryFailureKind = "unavailable"
	DiscoveryFailureAuth        DiscoveryFailureKind = "auth"
	DiscoveryFailureRateLimit   DiscoveryFailureKind = "rate_limit"
	DiscoveryFailureTimeout     DiscoveryFailureKind = "timeout"
	DiscoveryFailureProtocol    DiscoveryFailureKind = "protocol"
	DiscoveryFailureTransport   DiscoveryFailureKind = "transport"
	DiscoveryFailureInterrupted DiscoveryFailureKind = "interrupted"
)

// DiscoveryResult contains only bounded catalog rows and typed attempt facts.
// UpstreamStatus is the real status of the response that determined the
// result, or zero when no response was received. Diagnostic is always a local
// connector-safe string and never contains an upstream body, URL, header,
// credential, or raw transport error.
type DiscoveryResult struct {
	Models           []DiscoveredModel
	Failure          DiscoveryFailureKind
	UpstreamStatus   int
	ResponseReceived bool
	Diagnostic       string
}

// Succeeded is the complete fail-closed success predicate. In particular, a
// zero value or an unknown failure kind cannot be mistaken for a successful
// empty discovery result.
func (r DiscoveryResult) Succeeded() bool {
	return r.Failure == DiscoveryFailureNone &&
		r.ResponseReceived &&
		r.UpstreamStatus >= 200 && r.UpstreamStatus <= 299 &&
		r.Diagnostic == ""
}

// AnthropicDefaultMaxTokensProvider exposes the nullable raw site override to
// the Anthropic connector without coupling protocol code to site-config
// persistence. A nil value means "not configured" and resolves to the
// built-in 65536 fallback. Implementations must never return request data.
type AnthropicDefaultMaxTokensProvider interface {
	RawAnthropicDefaultMaxTokens(context.Context) (*int64, error)
}
