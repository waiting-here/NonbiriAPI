package openai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/backend"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/tooltext"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
	"github.com/waiting-here/NonbiriAPI/internal/sessionheader"
	"github.com/waiting-here/NonbiriAPI/internal/smartbackoff"
	"github.com/waiting-here/NonbiriAPI/internal/upstreamerror"
)

const (
	DefaultMaxJSONResponseBytes int64 = 8 << 20
	DefaultMaxStreamBytes       int64 = 32 << 20
	DefaultMaxSSELineBytes            = 256 << 10
	DefaultMaxSSEEventBytes           = 1 << 20
	DefaultStreamWriteTimeout         = 15 * time.Second
)

// Compatibility aliases keep the protocol package's existing tests and
// callers source-compatible while forwarding and accounting consume the
// connector-neutral contract directly.
type FailureKind = connectorcontract.FailureKind

const (
	FailureNone     = connectorcontract.FailureNone
	FailureUpstream = connectorcontract.FailureUpstream
	FailureInternal = connectorcontract.FailureInternal
	FailureCanceled = connectorcontract.FailureCanceled
	FailureSink     = connectorcontract.FailureSink
)

// Credential carries short-lived copies consumed by Attempt. Bearer is the
// decrypted upstream key. Ciphertext is present only so the final response
// guard can fail closed if a hostile test/upstream reflects it. Both slices are
// cleared before the network call begins; Attempt also clears them on every
// earlier error path.
type Credential struct {
	bearer     []byte
	ciphertext []byte
}

// NewCredential transfers short-lived credential byte slices to the adapter.
// Attempt clears both slices on every path; callers keep only cleanup aliases.
func NewCredential(bearer, ciphertext []byte) Credential {
	return Credential{bearer: bearer, ciphertext: ciphertext}
}

func (c *Credential) clear() {
	if c == nil {
		return
	}
	clear(c.bearer)
	clear(c.ciphertext)
	c.bearer = nil
	c.ciphertext = nil
}

func (Credential) String() string   { return "[redacted upstream credential]" }
func (Credential) GoString() string { return "[redacted upstream credential]" }
func (Credential) LogValue() slog.Value {
	return slog.StringValue("[redacted upstream credential]")
}

// Target is a revalidated, caller-owned dispatch target. Connector selection
// happens outside the adapter; this type contains only OpenAI protocol inputs.
type Target struct {
	baseURL       string
	upstreamModel string
	rerankPath    string
	credential    Credential
}

// NewTarget transfers one revalidated endpoint/model/credential tuple to a
// single attempt. Fields stay private so generic JSON encoding cannot expose
// endpoint or credential material.
func NewTarget(baseURL, upstreamModel string, credential Credential) Target {
	return Target{baseURL: baseURL, upstreamModel: upstreamModel, credential: credential}
}

func (t Target) WithRerankPath(path string) Target { t.rerankPath = path; return t }

func (Target) String() string   { return "[redacted upstream target]" }
func (Target) GoString() string { return "[redacted upstream target]" }
func (Target) LogValue() slog.Value {
	return slog.StringValue("[redacted upstream target]")
}

type AttemptResult = connectorcontract.AttemptResult

// AdapterConfig sets finite protocol bounds. A zero value selects the default;
// configured values may tighten but never widen the shared egress body limit.
type AdapterConfig struct {
	// Backend is the shared outbound execution boundary. Production wiring
	// passes the single LocalBackend over the process-wide egress Stack.
	Backend backend.Backend

	MaxJSONResponseBytes      int64
	MaxEmbeddingResponseBytes int64
	MaxImageResponseBytes     int64
	MaxStreamBytes            int64
	MaxSSELineBytes           int
	MaxSSEEventBytes          int
	StreamWriteTimeout        time.Duration
}

// Adapter translates one OpenAI-compatible chat request/response attempt. It
// never owns routing, retries, persistence, or caller authentication.
type Adapter struct {
	backend                   backend.Backend
	maxJSONResponseBytes      int64
	maxEmbeddingResponseBytes int64
	maxImageResponseBytes     int64
	maxStreamBytes            int64
	maxSSELineBytes           int
	maxSSEEventBytes          int
	streamWriteTimeout        time.Duration
}

func NewAdapter(config AdapterConfig) (*Adapter, error) {
	if backend.IsNil(config.Backend) {
		return nil, errors.New("openai connector: egress backend is required")
	}
	if config.MaxJSONResponseBytes < 0 || config.MaxEmbeddingResponseBytes < 0 || config.MaxImageResponseBytes < 0 || config.MaxStreamBytes < 0 || config.MaxSSELineBytes < 0 || config.MaxSSEEventBytes < 0 || config.StreamWriteTimeout < 0 {
		return nil, errors.New("openai connector: limits must not be negative")
	}
	if config.MaxJSONResponseBytes == 0 {
		config.MaxJSONResponseBytes = DefaultMaxJSONResponseBytes
	}
	if config.MaxStreamBytes == 0 {
		config.MaxStreamBytes = DefaultMaxStreamBytes
	}
	if config.MaxSSELineBytes == 0 {
		config.MaxSSELineBytes = DefaultMaxSSELineBytes
	}
	if config.MaxSSEEventBytes == 0 {
		config.MaxSSEEventBytes = DefaultMaxSSEEventBytes
	}
	if config.StreamWriteTimeout == 0 {
		config.StreamWriteTimeout = DefaultStreamWriteTimeout
	}
	if config.MaxJSONResponseBytes > DefaultMaxJSONResponseBytes {
		config.MaxJSONResponseBytes = DefaultMaxJSONResponseBytes
	}
	if config.MaxStreamBytes > DefaultMaxStreamBytes {
		config.MaxStreamBytes = DefaultMaxStreamBytes
	}
	if config.MaxSSELineBytes > DefaultMaxSSELineBytes {
		config.MaxSSELineBytes = DefaultMaxSSELineBytes
	}
	if config.MaxSSEEventBytes > DefaultMaxSSEEventBytes {
		config.MaxSSEEventBytes = DefaultMaxSSEEventBytes
	}
	if config.StreamWriteTimeout > DefaultStreamWriteTimeout {
		config.StreamWriteTimeout = DefaultStreamWriteTimeout
	}
	sharedMax := config.Backend.MaxResponseBytes()
	if config.MaxImageResponseBytes == 0 || config.MaxImageResponseBytes > DefaultMaxImageResponseBytes {
		config.MaxImageResponseBytes = DefaultMaxImageResponseBytes
	}
	config.MaxImageResponseBytes = min(config.MaxImageResponseBytes, sharedMax)
	if config.MaxEmbeddingResponseBytes == 0 || config.MaxEmbeddingResponseBytes > DefaultMaxEmbeddingResponseBytes {
		config.MaxEmbeddingResponseBytes = DefaultMaxEmbeddingResponseBytes
	}
	config.MaxEmbeddingResponseBytes = min(config.MaxEmbeddingResponseBytes, sharedMax)
	if config.MaxJSONResponseBytes > sharedMax {
		config.MaxJSONResponseBytes = sharedMax
	}
	if config.MaxStreamBytes > sharedMax {
		config.MaxStreamBytes = sharedMax
	}
	if config.MaxJSONResponseBytes < 1 || config.MaxStreamBytes < 1 || config.MaxSSELineBytes < 1 || config.MaxSSEEventBytes < 1 {
		return nil, errors.New("openai connector: response limits must be positive")
	}
	if int64(config.MaxSSELineBytes) > config.MaxStreamBytes {
		config.MaxSSELineBytes = int(config.MaxStreamBytes)
	}
	if int64(config.MaxSSEEventBytes) > config.MaxStreamBytes {
		config.MaxSSEEventBytes = int(config.MaxStreamBytes)
	}
	return &Adapter{
		backend:                   config.Backend,
		maxJSONResponseBytes:      config.MaxJSONResponseBytes,
		maxEmbeddingResponseBytes: config.MaxEmbeddingResponseBytes,
		maxImageResponseBytes:     config.MaxImageResponseBytes,
		maxStreamBytes:            config.MaxStreamBytes,
		maxSSELineBytes:           config.MaxSSELineBytes,
		maxSSEEventBytes:          config.MaxSSEEventBytes,
		streamWriteTimeout:        config.StreamWriteTimeout,
	}, nil
}

// ConnectorType ties the adapter to the single authoritative endpoint
// registry. Unknown persisted types never fall back to this adapter.
func (*Adapter) ConnectorType() connectorcontract.Type {
	return connectorcontract.TypeOpenAICompatible
}

// Attempt performs exactly one upstream attempt. All pre-commit failures are
// returned without writing a body, leaving the retry boundary available to a
// later routing layer. Once an SSE frame writes any byte, failures are emitted
// only as a bounded local SSE error frame and never as a second HTTP envelope.
func (a *Adapter) Attempt(ctx context.Context, writer http.ResponseWriter, target Target, request *ChatRequest, safetyIdentifier string) AttemptResult {
	return a.AttemptWithPolicy(ctx, writer, target, request, connectorcontract.AttemptPolicy{SafetyIdentifier: safetyIdentifier})
}

// AttemptWithPolicy applies the immutable per-attempt OpenAI strategy
// projection. Store policy affects only the final serialized request; tool
// flattening affects only validated OpenAI responses after the shared guards.
func (a *Adapter) AttemptWithPolicy(ctx context.Context, writer http.ResponseWriter, target Target, request *ChatRequest, policy connectorcontract.AttemptPolicy) (result AttemptResult) {
	defer func() { result = connectorcontract.NormalizeOutcome(result) }()
	result = AttemptResult{Failure: FailureInternal, Diagnostic: "forwarding attempt unavailable"}
	defer target.credential.clear()
	if a == nil || a.backend == nil || ctx == nil || writer == nil || request == nil {
		return result
	}
	if request.Stream {
		if _, ok := writer.(http.Flusher); !ok {
			result.Diagnostic = "streaming response is not supported"
			return result
		}
	}

	client, err := a.backend.Open(target.baseURL)
	if err != nil {
		return connectorcontract.NormalizeOutcome(AttemptResult{Failure: connectorcontract.FailureUpstream, Diagnostic: "upstream endpoint was refused"})
	}
	body, err := request.marshalUpstreamWithPolicy(target.upstreamModel, policy.SafetyIdentifier, policy)
	if err != nil {
		return result
	}
	upload := egress.NewUploadBody(body)
	defer upload.Release()

	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodPost, chatCompletionsURL(client.BaseURL()), nil)
	if err != nil {
		return result
	}
	if requestadaptation.ApplyAddedHeaders(httpRequest.Header, policy.AdditionalHeaders) != nil || sessionheader.Apply(httpRequest, policy.ManagedHeaders, policy.OnRequestSent) != nil {
		return result
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	if request.Stream {
		httpRequest.Header.Set("Accept", "text/event-stream")
	} else {
		httpRequest.Header.Set("Accept", "application/json")
	}
	if len(target.credential.bearer) == 0 {
		return result
	}

	sentSecrets, err := requestadaptation.SentSecrets(policy.ResponseSecrets, httpRequest.Header, body)
	if err != nil {
		return result
	}
	materials := append([][]byte{target.credential.bearer, target.credential.ciphertext}, sentSecrets...)
	guard := newResponseGuard(materials...)
	defer guard.Clear()
	safetyMaterial := []byte(policy.SafetyIdentifier)
	errorGuard := newSensitiveGuard(append([][]byte{target.credential.bearer, target.credential.ciphertext, safetyMaterial}, sentSecrets...)...)
	clear(safetyMaterial)
	defer errorGuard.Clear()
	errorContext := upstreamerror.Context{CharityCall: smartbackoff.IsCharityCall(ctx), Rules: smartbackoff.RulesFromContext(ctx),
		BaseURL: target.baseURL, PrivateModel: target.upstreamModel,
		ContainsSecret: func(value []byte) bool {
			scanner := errorGuard.clone()
			defer scanner.Clear()
			return scanner.Contains(value)
		},
	}
	if policy.HasAdaptation || len(policy.ManagedHeaders) > 0 {
		// Configured values may be echoed by an upstream error. Suppress the
		// optional raw diagnostic instead of trying to infer every nesting.
		errorContext.ContainsSecret = func(value []byte) bool { return len(value) != 0 }
	}
	var sourceGuard *responseGuard
	if request.Stream {
		sourceGuard = newResponseGuard(materials...)
		defer sourceGuard.Clear()
	}
	httpRequest.Header.Set("Authorization", "Bearer "+string(target.credential.bearer))
	// The guard has irreversibly fingerprinted both values and the request
	// header now owns the transient wire copy. Clear caller-owned byte slices
	// before DNS/dial/response latency can extend their lifetime.
	target.credential.clear()

	httpRequest = egress.WithResponseLimits(httpRequest, egress.ResponseLimits{JSONBytes: a.maxJSONResponseBytes, StreamBytes: a.maxStreamBytes, LineBytes: a.maxSSELineBytes, EventBytes: a.maxSSEEventBytes})
	upload.Attach(httpRequest)
	response, err := client.Do(httpRequest)
	if response != nil {
		defer func() { result.UpstreamStatus = response.StatusCode }()
	}
	httpRequest.Header.Del("Authorization")
	upload.Release()
	if response != nil && response.Request != nil {
		response.Request.Header.Del("Authorization")
	}
	if response != nil && err != nil {
		if err := connectorcontract.ObserveUpstreamResponse(writer, response.StatusCode, request.Stream, response.Header); err != nil {
			return AttemptResult{Failure: connectorcontract.FailureInternal, Diagnostic: "upstream response checkpoint failed"}
		}
	}
	if err != nil {
		failed := upstreamFailure(classifyTransportFailure(err), 0)
		if ctx.Err() != nil {
			failed = canceledFailure()
		}
		return connectorcontract.TransportFailed(failed, err, ctx)
	}
	defer func() { _ = response.Body.Close() }()
	if err := connectorcontract.ObserveUpstreamResponse(writer, response.StatusCode, request.Stream, response.Header); err != nil {
		return AttemptResult{Failure: connectorcontract.FailureInternal, Diagnostic: "upstream response checkpoint failed"}
	}

	if response.StatusCode < http.StatusOK || response.StatusCode > 299 || request.Stream && response.StatusCode != http.StatusOK {
		result := connectorcontract.UpstreamFailed(upstreamFailure(statusDiagnostic(response.StatusCode), response.StatusCode), connectorcontract.OriginUpstreamResponse)
		result.ErrorDetail = errorContext.ReadResponse(ctx, response, a.maxJSONResponseBytes)
		return callerParameterFailure(result)
	}
	if request.Stream {
		if !validResponseMediaType(response, "text/event-stream") {
			_ = errorContext.ReadResponse(ctx, response)
			return upstreamFailure("upstream stream content type was invalid", response.StatusCode)
		}
		if policy.FlattenToolCalls {
			return a.flattenStream(ctx, writer, response, guard, sourceGuard, errorContext)
		}
		return a.stream(ctx, writer, response, guard, sourceGuard, errorContext)
	}

	if !validResponseMediaType(response, "application/json") {
		_ = errorContext.ReadResponse(ctx, response)
		return upstreamFailure("upstream response content type was invalid", response.StatusCode)
	}
	return a.nonStreamWithPolicy(ctx, writer, response, guard, policy, errorContext)
}

func (a *Adapter) nonStream(ctx context.Context, writer http.ResponseWriter, response *http.Response, guard *responseGuard) AttemptResult {
	return a.nonStreamWithPolicy(ctx, writer, response, guard, connectorcontract.AttemptPolicy{}, upstreamerror.Context{})
}

func (a *Adapter) nonStreamWithPolicy(ctx context.Context, writer http.ResponseWriter, response *http.Response, guard *responseGuard, policy connectorcontract.AttemptPolicy, errorContext upstreamerror.Context) (result AttemptResult) {
	if response.ContentLength > a.maxJSONResponseBytes {
		return upstreamFailure("upstream response exceeded its limit", response.StatusCode)
	}
	body, err := readResponseBody(response.Body, a.maxJSONResponseBytes)
	if err != nil {
		failed := upstreamFailure(classifyReadFailure(err), response.StatusCode)
		if ctx.Err() != nil {
			failed = canceledFailure()
		}
		return connectorcontract.ReadFailed(failed, err, ctx)
	}
	defer clear(body)
	if !validProtocolBytes(body) {
		upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
		return upstreamFailure("upstream response was invalid", response.StatusCode)
	}
	if upstreamerror.IsEvent(body) {
		upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
		result := connectorcontract.UpstreamFailed(upstreamFailure("upstream response reported an error", response.StatusCode), connectorcontract.OriginUpstreamResponse)
		result.ErrorDetail = errorContext.Parse(body)
		return result
	}
	usage, projected, err := validateCompletion(body)
	if err != nil {
		inner, wrapperErr := unwrapCompletion(body)
		if wrapperErr != nil {
			return upstreamFailure("upstream response was invalid", response.StatusCode)
		}
		// Scan the complete wrapper before dropping its outer representation.
		if guard.containsSourceJSON(body) {
			clear(inner)
			return upstreamFailure("upstream response was rejected", response.StatusCode)
		}
		clear(body)
		body = inner
		defer clear(body)
		usage, projected, err = validateCompletion(body)
	}
	if err != nil {
		upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
		return upstreamFailure("upstream response was invalid", response.StatusCode)
	}
	if projected != nil {
		defer clear(projected)
		// Scan the source independently: the wire guard sees the joined
		// strings and must not concatenate them with the original message.
		if guard.containsSourceJSON(body) {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
			return upstreamFailure("upstream response was rejected", response.StatusCode)
		}
		if int64(len(projected)) > a.maxJSONResponseBytes {
			return upstreamFailure("upstream response exceeded its limit", response.StatusCode)
		}
		body = projected
	}
	if policy.FlattenToolCalls {
		if guard.containsSourceJSON(body) {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
			return upstreamFailure("upstream response was rejected", response.StatusCode)
		}
		flattened, ferr := flattenCompletion(body)
		if ferr != nil {
			return upstreamFailure("upstream response was invalid", response.StatusCode)
		}
		clear(body)
		body = flattened
		defer clear(body)
		if int64(len(body)) > a.maxJSONResponseBytes {
			return upstreamFailure("upstream response exceeded its limit", response.StatusCode)
		}
	}
	if guard.ContainsJSON(body, body) {
		if projected == nil && !policy.FlattenToolCalls {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), body)
		}
		return upstreamFailure("upstream response was rejected", response.StatusCode)
	}
	defer func() {
		result = connectorcontract.ProtocolSucceeded(result)
		result.UpstreamStatus = response.StatusCode
	}()
	if err := connectorcontract.MarkResponseStarted(writer); err != nil {
		return sinkFailure(false, usage)
	}
	if ctx.Err() != nil {
		return canceledFailure()
	}

	setJSONResponseHeaders(writer.Header())
	n, writeErr := writer.Write(body)
	committed := n > 0
	if writeErr != nil || n != len(body) {
		return sinkFailure(committed, usage)
	}
	return AttemptResult{
		Success:        true,
		Committed:      committed,
		Failure:        FailureNone,
		UpstreamStatus: response.StatusCode,
		ClientStatus:   http.StatusOK,
		Usage:          usage,
	}
}

func (a *Adapter) stream(ctx context.Context, writer http.ResponseWriter, response *http.Response, guard, sourceGuard *responseGuard, errorContext upstreamerror.Context) AttemptResult {
	guards := newStreamGuards(sourceGuard, guard, false)
	// Do not drive parser delivery from response.Request.Context: the egress
	// managed body cancels that internal context on ordinary EOF to release its
	// permit. A caller-derived parser context lets already-parsed events drain
	// after clean EOF while the managed body still enforces timeout/close.
	streamCtx, cancelStream := context.WithCancel(ctx)
	defer cancelStream()
	events, errs := egress.StreamSSE(streamCtx, response.Body, egress.SSEOptions{
		MaxBytes:      a.maxStreamBytes,
		MaxLineBytes:  a.maxSSELineBytes,
		MaxEventBytes: a.maxSSEEventBytes,
		ReadBuffer:    min(a.maxSSELineBytes, 64<<10),
		EventBuffer:   1,
	})

	controller := http.NewResponseController(writer)
	defer func() { _ = controller.SetWriteDeadline(time.Time{}) }()
	committed := false
	seenChunk := false
	identity := streamResponseIdentity{}
	usage := Usage{}
	usageState := cumulativeUsage{}
	var prelude chatPrelude
	defer func() { clear(prelude.data) }()

	for {
		event, nextErr := egress.NextSSEEvent(streamCtx, events, errs)
		if nextErr != nil {
			if ctx.Err() != nil {
				result := connectorcontract.ReadFailed(canceledFailure(), ctx.Err(), ctx)
				result.Committed = committed
				result.ClientStatus = committedStatus(committed)
				result.Usage = usage
				return result
			}
			return connectorcontract.ReadFailed(a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream ended before completion"), nextErr, ctx)
		}
		if event.Event == "error" || event.Event == "message" && upstreamerror.IsEvent([]byte(event.Data)) {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), []byte(event.Data))
			return a.streamReportedFailure(writer, controller, committed, usage, guard, errorContext.Parse([]byte(event.Data)))
		}
		if event.Event != "message" && !(event.Event == "done" && event.Data == "[DONE]") {
			return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream event type was invalid")
		}
		if event.Data == "[DONE]" {
			if !seenChunk {
				return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream ended without a chunk")
			}
			frame := []byte("data: [DONE]\n\n")
			if guard.ContainsBytes(frame) {
				return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream was rejected")
			}
			wrote, writeErr := a.writeStreamFrame(writer, controller, frame)
			committed = committed || wrote
			if writeErr != nil {
				return connectorcontract.ConfirmedSuccess(sinkFailureWithCommit(committed, usage), response.StatusCode)
			}
			return AttemptResult{
				Success:        true,
				Committed:      committed,
				Failure:        FailureNone,
				UpstreamStatus: response.StatusCode,
				ClientStatus:   http.StatusOK,
				Usage:          usage,
			}
		}
		if len(event.Data) == 0 || len(event.Data) > a.maxSSEEventBytes || !validProtocolBytes([]byte(event.Data)) {
			return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream chunk exceeded protocol bounds")
		}
		compact, chunkUsage, chunkUsageMalformed, err := validateStreamChunk([]byte(event.Data), &identity, guards)
		if errors.Is(err, errStreamSourceRejected) {
			return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream was rejected")
		}
		if err != nil {
			return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream chunk was invalid")
		}
		if compact == nil {
			usage = usageState.observe(chunkUsage, chunkUsageMalformed)
			continue
		}
		if !identity.withinBounds(compact, a.maxSSEEventBytes, a.maxSSELineBytes, a.maxStreamBytes) {
			clear(compact)
			return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream chunk exceeded protocol bounds")
		}
		frame := append([]byte("data: "), compact...)
		frame = append(frame, '\n', '\n')
		rejected := guards.checkFrame(frame, compact)
		clear(compact)
		if rejected {
			clear(frame)
			return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream was rejected")
		}
		usage = usageState.observe(chunkUsage, chunkUsageMalformed)
		if !seenChunk && !identity.hasOutput {
			ok := prelude.add(frame, identity.filter, a.maxStreamBytes)
			clear(frame)
			if !ok {
				return a.streamProtocolFailure(writer, controller, committed, usage, "upstream stream annotations exceeded the stream limit")
			}
			continue
		}
		if len(prelude.data) != 0 {
			wrote, writeErr := a.writeStreamFrame(writer, controller, prelude.data)
			clear(prelude.data)
			prelude = chatPrelude{}
			committed = committed || wrote
			if writeErr != nil {
				clear(frame)
				return sinkFailureWithCommit(committed, usage)
			}
		}
		wrote, writeErr := a.writeStreamFrame(writer, controller, frame)
		clear(frame)
		committed = committed || wrote
		if writeErr != nil {
			return sinkFailureWithCommit(committed, usage)
		}
		seenChunk = true
	}
}

// Keep annotations in wire order until the first output choice. Consecutive
// leading usage snapshots retain only the latest cumulative value.
type chatPrelude struct {
	data  []byte
	fixed int
}

func (p *chatPrelude) add(frame []byte, annotation bool, limit int64) bool {
	if !annotation {
		clear(p.data[p.fixed:])
		p.data = p.data[:p.fixed]
	}
	if int64(len(frame)) > limit-int64(len(p.data)) {
		return false
	}
	p.data = append(p.data, frame...)
	if annotation {
		p.fixed = len(p.data)
	}
	return true
}

// flattenStream forwards ordinary content as soon as it has passed the
// protocol and leak guards, while retaining only tool deltas until a valid
// terminal marker proves that the whole call set is complete.
func (a *Adapter) flattenStream(ctx context.Context, writer http.ResponseWriter, response *http.Response, guard, sourceGuard *responseGuard, errorContext upstreamerror.Context) AttemptResult {
	guards := newStreamGuards(sourceGuard, guard, true)
	streamCtx, cancelStream := context.WithCancel(ctx)
	defer cancelStream()
	events, errs := egress.StreamSSE(streamCtx, response.Body, egress.SSEOptions{
		MaxBytes: a.maxStreamBytes, MaxLineBytes: a.maxSSELineBytes, MaxEventBytes: a.maxSSEEventBytes,
		ReadBuffer: min(a.maxSSELineBytes, 64<<10), EventBuffer: 1,
	})
	var usageFrame []byte
	defer func() {
		clear(usageFrame)
	}()
	states := make(map[int]*streamChoiceState)
	defer clearStreamStates(states)
	var firstRoot map[string]json.RawMessage
	defer func() {
		for _, value := range firstRoot {
			clear(value)
		}
	}()
	var usage Usage
	usageState := cumulativeUsage{}
	seenChunk := false
	identity := streamResponseIdentity{}
	hasToolsSeen := false
	var prelude chatPrelude
	defer func() { clear(prelude.data) }()
	controller := http.NewResponseController(writer)
	defer func() { _ = controller.SetWriteDeadline(time.Time{}) }()
	committed := false
	var written int64
	failure := func(diagnostic string) AttemptResult {
		return a.streamProtocolFailure(writer, controller, committed, usage, diagnostic)
	}
	writeChecked := func(frame []byte) (bool, error) {
		wrote, writeErr := a.writeStreamFrame(writer, controller, frame)
		committed = committed || wrote
		if writeErr == nil {
			written += int64(len(frame))
		}
		return wrote, writeErr
	}
	writeFrame := func(frame, jsonData []byte) (bool, error) {
		if (jsonData != nil && guard.ContainsJSON(frame, jsonData)) || (jsonData == nil && guard.ContainsBytes(frame)) {
			return false, errFlattenStreamRejected
		}
		return writeChecked(frame)
	}
	for {
		event, nextErr := egress.NextSSEEvent(streamCtx, events, errs)
		if nextErr != nil {
			if ctx.Err() != nil {
				result := connectorcontract.ReadFailed(canceledFailure(), ctx.Err(), ctx)
				result.Committed = committed
				result.ClientStatus = committedStatus(committed)
				result.Usage = usage
				return result
			}
			return connectorcontract.ReadFailed(failure("upstream stream ended before completion"), nextErr, ctx)
		}
		if event.Event == "error" || event.Event == "message" && upstreamerror.IsEvent([]byte(event.Data)) {
			upstreamerror.CaptureEvent(ctx, response.StatusCode, response.Header.Get("Content-Type"), []byte(event.Data))
			return a.streamReportedFailure(writer, controller, committed, usage, guard, errorContext.Parse([]byte(event.Data)))
		}
		if event.Event != "message" && !(event.Event == "done" && event.Data == "[DONE]") {
			return failure("upstream stream event type was invalid")
		}
		if event.Data == "[DONE]" {
			if !seenChunk {
				return failure("upstream stream ended without a chunk")
			}
			if hasToolsSeen {
				if firstRoot == nil {
					return connectorcontract.ReadFailed(failure("upstream stream ended before completion"), nextErr, ctx)
				}
				body, err := streamCompletionBodyAfter(firstRoot, states)
				if err != nil {
					return connectorcontract.ReadFailed(failure("upstream stream ended before completion"), nextErr, ctx)
				}
				transformed, flattenErr := flattenCompletion(body)
				clear(body)
				if flattenErr != nil {
					clear(transformed)
					return failure("upstream stream was invalid")
				}
				content, finish, frameErr := completionToStreamFrames(transformed)
				clear(transformed)
				if frameErr != nil || len(content) > a.maxSSEEventBytes || len(finish) > a.maxSSEEventBytes ||
					int64(len(content)) > a.maxStreamBytes || int64(len(finish)) > a.maxStreamBytes {
					clear(content)
					clear(finish)
					return failure("upstream stream chunk exceeded protocol bounds")
				}
				defer clear(content)
				defer clear(finish)
				finalBytes := int64(len(content) + len(finish) + 16 + len(usageFrame) + len("data: [DONE]\n\n"))
				maxFrame := min(a.maxSSEEventBytes+8, a.maxSSELineBytes+2)
				continuation, err := tooltext.StreamContinuationFrames(firstRoot, states, maxFrame, a.maxStreamBytes-written-finalBytes)
				if err != nil {
					return failure("upstream stream chunk exceeded protocol bounds")
				}
				defer func() {
					for _, data := range continuation {
						clear(data)
					}
				}()
				for _, data := range append(continuation, content, finish) {
					frame := append(append([]byte("data: "), data...), '\n', '\n')
					_, writeErr := writeFrame(frame, data)
					clear(frame)
					if writeErr != nil {
						if errors.Is(writeErr, errFlattenStreamRejected) {
							return failure("upstream stream was rejected")
						}
						return connectorcontract.ConfirmedSuccess(sinkFailureWithCommit(committed, usage), response.StatusCode)
					}
				}
			}
			if len(usageFrame) > 0 {
				if _, writeErr := writeFrame(usageFrame, streamFramePayload(usageFrame)); writeErr != nil {
					if errors.Is(writeErr, errFlattenStreamRejected) {
						return failure("upstream stream was rejected")
					}
					return connectorcontract.ConfirmedSuccess(sinkFailureWithCommit(committed, usage), response.StatusCode)
				}
			}
			final := []byte("data: [DONE]\n\n")
			_, writeErr := writeFrame(final, nil)
			if writeErr != nil {
				if errors.Is(writeErr, errFlattenStreamRejected) {
					return failure("upstream stream was rejected")
				}
				return connectorcontract.ConfirmedSuccess(sinkFailureWithCommit(committed, usage), response.StatusCode)
			}
			return AttemptResult{Success: true, Committed: committed, Failure: FailureNone, UpstreamStatus: response.StatusCode, ClientStatus: http.StatusOK, Usage: usage}
		}
		if len(event.Data) == 0 || len(event.Data) > a.maxSSEEventBytes || !validProtocolBytes([]byte(event.Data)) {
			return failure("upstream stream chunk exceeded protocol bounds")
		}
		compact, chunkUsage, chunkMalformed, err := validateStreamChunk([]byte(event.Data), &identity, guards)
		if errors.Is(err, errStreamSourceRejected) {
			return failure("upstream stream was rejected")
		}
		if err != nil {
			return failure("upstream stream chunk was invalid")
		}
		if compact == nil {
			usage = usageState.observe(chunkUsage, chunkMalformed)
			continue
		}
		if !identity.withinBounds(compact, a.maxSSEEventBytes, a.maxSSELineBytes, a.maxStreamBytes) {
			clear(compact)
			return failure("upstream stream chunk exceeded protocol bounds")
		}
		if identity.filter {
			if hasToolsSeen {
				projected, err := projectFilterOffsets(compact, states)
				if err != nil {
					clear(compact)
					return failure("upstream stream annotation was invalid")
				}
				if projected != nil {
					clear(compact)
					compact = projected
				}
			}
			frame := append([]byte("data: "), compact...)
			frame = append(frame, '\n', '\n')
			if guards.checkFrame(frame, compact) {
				clear(frame)
				clear(compact)
				return failure("upstream stream was rejected")
			}
			clear(compact)
			if !seenChunk {
				ok := prelude.add(frame, true, a.maxStreamBytes)
				clear(frame)
				if !ok {
					return failure("upstream stream annotations exceeded the stream limit")
				}
				continue
			}
			wrote, writeErr := a.writeStreamFrame(writer, controller, frame)
			committed = committed || wrote
			written += int64(len(frame))
			clear(frame)
			if writeErr != nil {
				return sinkFailureWithCommit(committed, usage)
			}
			continue
		}
		var root map[string]json.RawMessage
		if json.Unmarshal(compact, &root) != nil {
			clear(compact)
			return failure("upstream stream chunk was invalid")
		}
		var choices []json.RawMessage
		if json.Unmarshal(root["choices"], &choices) != nil {
			clear(compact)
			return failure("upstream stream chunk was invalid")
		}
		// Compatible providers normally emit usage in a terminal choices:[]
		// chunk. If one attaches a non-null usage object to a content/finish
		// chunk, retain the original usage value but move it to a bounded
		// usage-only chunk. A tool-bearing source frame cannot be forwarded as
		// is because it would expose the structured tool delta that flattening
		// promises to remove.
		if usageRaw, present := root["usage"]; present && !isJSONNull(usageRaw) && len(choices) != 0 {
			usagePayload, usageErr := isolatedUsageChunk(root, usageRaw)
			if usageErr != nil || len(usagePayload) > a.maxSSEEventBytes || int64(len(usagePayload)) > a.maxStreamBytes {
				clear(compact)
				clear(usagePayload)
				return failure("upstream stream chunk exceeded protocol bounds")
			}
			clear(usageFrame)
			usageFrame = append([]byte("data: "), usagePayload...)
			usageFrame = append(usageFrame, '\n', '\n')
			clear(usagePayload)

			delete(root, "usage")
			withoutUsage, marshalErr := json.Marshal(root)
			clear(compact)
			if marshalErr != nil || len(withoutUsage) > a.maxSSEEventBytes || int64(len(withoutUsage)) > a.maxStreamBytes {
				clear(withoutUsage)
				return failure("upstream stream chunk exceeded protocol bounds")
			}
			compact = withoutUsage
		}
		frame := append([]byte("data: "), compact...)
		frame = append(frame, '\n', '\n')
		if firstRoot == nil && len(choices) > 0 {
			firstRoot = root
		}
		_, toolsSeen, err := accumulateStreamChunk(compact, states)
		clear(compact)
		if err != nil {
			clear(frame)
			return failure("upstream stream chunk was invalid")
		}
		usage = usageState.observe(chunkUsage, chunkMalformed)
		if len(choices) == 0 {
			// Hold the latest usage until finish -> usage -> DONE. Empty
			// keepalive chunks must not erase a previously received snapshot.
			if raw, present := root["usage"]; present && !isJSONNull(raw) {
				clear(usageFrame)
				usageFrame = frame
			} else {
				clear(frame)
			}
			continue
		}
		seenChunk = true
		if err := connectorcontract.MarkResponseStarted(writer); err != nil {
			clear(frame)
			return sinkFailureWithCommit(committed, usage)
		}
		if len(prelude.data) != 0 {
			wrote, writeErr := a.writeStreamFrame(writer, controller, prelude.data)
			committed = committed || wrote
			written += int64(len(prelude.data))
			clear(prelude.data)
			prelude = chatPrelude{}
			if writeErr != nil {
				clear(frame)
				return sinkFailureWithCommit(committed, usage)
			}
		}
		if !toolsSeen && !hasToolsSeen {
			if guards.checkFrame(frame, streamFramePayload(frame)) {
				clear(frame)
				return failure("upstream stream was rejected")
			}
			if _, writeErr := writeChecked(frame); writeErr != nil {
				clear(frame)
				return sinkFailureWithCommit(committed, usage)
			}
			clear(frame)
			markStreamContentEmitted(states)
		} else {
			// Once a tool delta is observed, ordinary content is retained in
			// state and emitted with the generated blocks at the terminal. This
			// preserves the non-stream ordering of all content before tool tags.
			clear(frame)
		}
		hasToolsSeen = hasToolsSeen || toolsSeen
		guards.bufferingTools = hasToolsSeen
	}
}

// Azure offsets refer to the provider's original text for that choice.
// Tool expansion writes a different text, while the filtering decision remains valid.
func projectFilterOffsets(compact []byte, states map[int]*streamChoiceState) ([]byte, error) {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(compact, &root); err != nil {
		return nil, err
	}
	var choices []json.RawMessage
	if err := json.Unmarshal(root["choices"], &choices); err != nil {
		return nil, err
	}
	changed := false
	for i, raw := range choices {
		var choice map[string]json.RawMessage
		if err := json.Unmarshal(raw, &choice); err != nil {
			return nil, err
		}
		var index int
		if choice["content_filter_offsets"] == nil || json.Unmarshal(choice["index"], &index) != nil {
			continue
		}
		if state := states[index]; state != nil && len(state.Tools) != 0 {
			delete(choice, "content_filter_offsets")
			value, err := marshalChatProjection(choice)
			if err != nil {
				return nil, err
			}
			choices[i] = value
			changed = true
		}
	}
	if !changed {
		return nil, nil
	}
	value, err := marshalChatProjection(choices)
	if err != nil {
		return nil, err
	}
	root["choices"] = value
	return marshalChatProjection(root)
}

func isolatedUsageChunk(root map[string]json.RawMessage, usage json.RawMessage) ([]byte, error) {
	if len(root) == 0 || len(usage) == 0 || isJSONNull(usage) {
		return nil, errToolFlatten
	}
	chunk := make(map[string]json.RawMessage, len(root))
	for name, value := range root {
		chunk[name] = value
	}
	chunk["choices"] = json.RawMessage(`[]`)
	chunk["usage"] = usage
	return json.Marshal(chunk)
}

func streamFramePayload(frame []byte) []byte {
	trimmed := bytes.TrimSpace(frame)
	trimmed = bytes.TrimSpace(bytes.TrimSuffix(trimmed, []byte("\n\n")))
	if bytes.HasPrefix(trimmed, []byte("data:")) {
		return bytes.TrimSpace(bytes.TrimPrefix(trimmed, []byte("data:")))
	}
	return trimmed
}

// accumulateStreamState reconstructs the buffered deltas once more to retain
// a single source of truth for the bounded stream parser. It returns whether
// any structured tool delta was observed.
func accumulateStreamState(frames [][]byte, states map[int]*streamChoiceState) (map[string]json.RawMessage, bool, error) {
	var first map[string]json.RawMessage
	hasTools := false
	for _, frame := range frames {
		data := bytes.TrimSpace(frame)
		if !bytes.HasPrefix(data, []byte("data:")) {
			return nil, false, errToolFlatten
		}
		data = bytes.TrimSpace(bytes.TrimPrefix(data, []byte("data:")))
		root, tools, err := accumulateStreamChunk(data, states)
		if err != nil {
			return nil, false, err
		}
		if first == nil {
			first = root
		}
		hasTools = hasTools || tools
	}
	return first, hasTools, nil
}

func (a *Adapter) streamReportedFailure(writer http.ResponseWriter, controller *http.ResponseController, committed bool, usage Usage, guard *responseGuard, detail upstreamerror.Detail) AttemptResult {
	result := connectorcontract.UpstreamFailed(upstreamFailure("upstream stream reported an error", http.StatusOK), connectorcontract.OriginUpstreamResponse)
	result.Usage, result.ErrorDetail = usage, detail
	if !committed {
		return result
	}
	message := detail.Message()
	if message == "" {
		message = "upstream stream failed"
	}
	frame := httperr.SSEUpstreamErrorFrame(httperr.New(httperr.CodeUpstream, message).WithUpstreamCode(detail.Code()))
	if guard.ContainsJSON(frame, frame[6:len(frame)-2]) {
		result.ErrorDetail = upstreamerror.Detail{}
		frame = httperr.SSEErrorFrame(httperr.New(httperr.CodeUpstream, "upstream stream failed"))
	}
	if _, err := a.writeStreamFrame(writer, controller, frame); err != nil {
		return connectorcontract.UpstreamFailed(sinkFailureWithCommit(true, usage), connectorcontract.OriginUpstreamResponse)
	}
	result.Committed, result.ClientStatus = true, http.StatusOK
	return result
}

func (a *Adapter) streamProtocolFailure(writer http.ResponseWriter, controller *http.ResponseController, committed bool, usage Usage, diagnostic string) AttemptResult {
	if !committed {
		result := upstreamFailure(diagnostic, http.StatusOK)
		result.Usage = usage
		return result
	}
	// Once any byte is committed, the response status and headers are already
	// written, so the failure can only be emitted as an in-stream SSE error
	// frame — never a second HTTP envelope. The frame uses the same stable
	// {error:{code,source,message}} shape as the JSON envelope, with source
	// derived at the shared wire sink (upstream for an upstream stream
	// failure), so a client never has to infer attribution from a prefix.
	frame := httperr.SSEErrorFrame(httperr.New(httperr.CodeUpstream, "upstream stream failed"))
	_, err := a.writeStreamFrame(writer, controller, frame)
	if err != nil {
		return connectorcontract.UpstreamFailed(sinkFailureWithCommit(true, usage), connectorcontract.OriginUpstreamProtocol)
	}
	return AttemptResult{StreakDisposition: connectorcontract.StreakUpstreamFailure, FailureOrigin: connectorcontract.OriginUpstreamProtocol,
		Committed:      true,
		Failure:        FailureUpstream,
		Diagnostic:     diagnostic,
		UpstreamStatus: http.StatusOK,
		ClientStatus:   http.StatusOK,
		Usage:          usage,
	}
}

func (a *Adapter) writeStreamFrame(writer http.ResponseWriter, controller *http.ResponseController, frame []byte) (bool, error) {
	setSSEHeaders(writer.Header())
	if a.streamWriteTimeout > 0 {
		if err := controller.SetWriteDeadline(time.Now().Add(a.streamWriteTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
			return false, err
		} else if err == nil {
			defer func() { _ = controller.SetWriteDeadline(time.Time{}) }()
		}
	}
	n, err := writer.Write(frame)
	committed := n > 0
	if err != nil {
		return committed, err
	}
	if n != len(frame) {
		return committed, io.ErrShortWrite
	}
	if err := controller.Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return committed, err
	}
	return committed, nil
}

func readResponseBody(reader io.Reader, limit int64) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		clear(body)
		return nil, err
	}
	if int64(len(body)) > limit {
		clear(body)
		return nil, &egress.ResponseTooLargeError{Limit: limit}
	}
	return body, nil
}

func validResponseMediaType(response *http.Response, expected string) bool {
	if response == nil || response.Header.Get("Content-Encoding") != "" {
		return false
	}
	values := response.Header.Values("Content-Type")
	if len(values) != 1 {
		return false
	}
	mediaType, params, err := mime.ParseMediaType(values[0])
	if err != nil || !strings.EqualFold(mediaType, expected) {
		return false
	}
	for key, value := range params {
		if !strings.EqualFold(key, "charset") || !strings.EqualFold(value, "utf-8") {
			return false
		}
	}
	return true
}

// chatCompletionsURL appends the chat-completions resource path to a canonical
// endpoint base URL. The base URL carries the provider's full API mount up to
// and including the version segment (for example https://host/v1 or
// https://host/api/v1); only the resource path is appended, so a base already
// ending in /v1 never becomes /v1/v1/chat/completions. Callers must supply the
// version segment as part of the endpoint base URL.
func chatCompletionsURL(baseURL string) string {
	return strings.TrimSuffix(baseURL, "/") + "/chat/completions"
}

func setJSONResponseHeaders(header http.Header) {
	clearUnsafeResponseHeaders(header)
	header.Set("Content-Type", "application/json; charset=utf-8")
	header.Set("Cache-Control", "no-store")
}

func setSSEHeaders(header http.Header) {
	clearUnsafeResponseHeaders(header)
	header.Set("Content-Type", "text/event-stream")
	header.Set("Cache-Control", "no-store")
	header.Set("X-Accel-Buffering", "no")
}

func clearUnsafeResponseHeaders(header http.Header) {
	for _, name := range []string{
		"Connection", "Content-Encoding", "Content-Length", "Keep-Alive",
		"Location", "Proxy-Authenticate", "Proxy-Authorization", "Set-Cookie",
		"TE", "Trailer", "Transfer-Encoding", "Upgrade",
	} {
		header.Del(name)
	}
}

func upstreamFailure(diagnostic string, status int) AttemptResult {
	return AttemptResult{StreakDisposition: connectorcontract.StreakUpstreamFailure, FailureOrigin: connectorcontract.OriginUpstreamProtocol,
		Failure:        FailureUpstream,
		Diagnostic:     diagnostic,
		UpstreamStatus: status,
	}
}

func canceledFailure() AttemptResult {
	return AttemptResult{Failure: FailureCanceled, Diagnostic: "request canceled"}
}

func sinkFailure(committed bool, usage Usage) AttemptResult {
	return sinkFailureWithCommit(committed, usage)
}

func sinkFailureWithCommit(committed bool, usage Usage) AttemptResult {
	return AttemptResult{
		Committed:    committed,
		SinkFailed:   true,
		Failure:      FailureSink,
		Diagnostic:   "client response write failed",
		ClientStatus: committedStatus(committed),
		Usage:        usage,
	}
}

func committedStatus(committed bool) int {
	if committed {
		return http.StatusOK
	}
	return 0
}

func statusDiagnostic(status int) string {
	if status < 100 || status > 999 {
		return "upstream returned an invalid status"
	}
	return fmt.Sprintf("upstream returned HTTP %d", status)
}

func classifyTransportFailure(err error) string {
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return "upstream request timed out"
	case errors.Is(err, egress.ErrRedirectBlocked):
		return "upstream redirect was refused"
	default:
		return "upstream request failed"
	}
}

func classifyReadFailure(err error) string {
	var tooLarge *egress.ResponseTooLargeError
	if errors.As(err, &tooLarge) {
		return "upstream response exceeded its limit"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "upstream response timed out"
	}
	return "upstream response was truncated"
}
