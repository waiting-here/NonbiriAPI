package forward

import (
	"context"
	"errors"
	"log/slog"
	"math/big"
	"net/http"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/charityrouting"
	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/credits"
	"github.com/waiting-here/NonbiriAPI/internal/debug"
	"github.com/waiting-here/NonbiriAPI/internal/diagnostic"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/modelname"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/requestkind"
	"github.com/waiting-here/NonbiriAPI/internal/routing"
)

const (
	maxPersonalRunes = 129
	maxCharityRunes  = 133
	maxProviderRunes = 64
	maxUnixSecond    = int64(253402300799)
)

// Service owns one complete Generation 2 logical request. Its read lock is
// held for the whole operation so Close waits for every credential-bearing
// attempt and no new attempt can race safety-key zeroization.
type Service struct {
	errorScope func(context.Context, string, int) context.Context
	classify   func(context.Context, int64, string)
	lifecycle  sync.RWMutex
	closed     bool

	heartbeatInterval time.Duration
	jsonKeepalive     func() time.Duration

	personal       PersonalRouter
	charity        CharityRouter
	claims         ClaimRail
	charityCharges CharityChargeCalculator
	clientGuard    ClientCallGuard
	shortContent   ShortContentRecorder
	debug          DebugCapture
	registry       *connector.Registry
	connectors     map[connectorcontract.Type]connector.Connector
	safety         *SafetyIdentifierFactory
	observer       *connector.SafeObserver
	adaptations    AdaptationReader
	now            func() time.Time
	timeout        time.Duration
	settlement     time.Duration
	backoff        BackoffConfig
}

func NewService(config Config) (*Service, error) {
	if nilInterfaceValue(config.Personal) || nilInterfaceValue(config.Charity) ||
		nilInterfaceValue(config.Claims) || nilInterfaceValue(config.CharityCharges) ||
		nilInterfaceValue(config.Debug) || config.Registry == nil || config.Safety == nil {
		return nil, ErrInvalidConfiguration
	}
	if config.ForwardTimeout < 0 || config.ForwardTimeout > DefaultForwardTimeout ||
		config.Settlement < 0 || config.Settlement > DefaultSettlementLimit ||
		config.Backoff.Base < 0 || config.Backoff.Max < 0 ||
		(config.Backoff.Max != 0 && config.Backoff.Max < config.Backoff.Base) {
		return nil, ErrInvalidConfiguration
	}
	if config.ForwardTimeout == 0 {
		config.ForwardTimeout = DefaultForwardTimeout
	}
	if config.Settlement == 0 {
		config.Settlement = DefaultSettlementLimit
	}
	if config.Backoff.Base == 0 && config.Backoff.Max == 0 {
		config.Backoff = BackoffConfig{Base: DefaultBackoffBase, Max: DefaultBackoffMax}
	}
	if config.Now == nil {
		config.Now = time.Now
	}

	instances := make(map[connectorcontract.Type]connector.Connector, len(config.Connectors))
	for _, instance := range config.Connectors {
		if nilInterfaceValue(instance) {
			return nil, ErrInvalidConfiguration
		}
		descriptor, ok := config.Registry.Descriptor(instance.Type())
		if !ok || descriptor.Capabilities != instance.Capabilities() {
			return nil, ErrInvalidConfiguration
		}
		if _, duplicate := instances[instance.Type()]; duplicate {
			return nil, ErrInvalidConfiguration
		}
		instances[instance.Type()] = instance
	}
	for _, connectorType := range config.Registry.Types() {
		if instances[connectorType] == nil {
			return nil, ErrInvalidConfiguration
		}
	}

	return &Service{
		errorScope: config.ErrorScope, classify: config.Classify,
		personal: config.Personal, charity: config.Charity, claims: config.Claims,
		charityCharges: config.CharityCharges, debug: config.Debug, registry: config.Registry,
		clientGuard: config.ClientGuard, shortContent: config.ShortContent,
		connectors: instances, safety: config.Safety, observer: config.Observer,
		adaptations:   config.Adaptations,
		jsonKeepalive: config.JSONKeepalive,
		now:           config.Now, timeout: config.ForwardTimeout, settlement: config.Settlement,
		backoff: config.Backoff.normalized(),
	}, nil
}

func (service *Service) Close() error {
	if service == nil {
		return nil
	}
	service.BeginShutdown()
	service.lifecycle.Lock()
	defer service.lifecycle.Unlock()
	if service.closed {
		return nil
	}
	service.closed = true
	if service.safety != nil {
		return service.safety.Close()
	}
	return nil
}

// BeginShutdown stops capacity waits before Close joins active request cleanup.
func (service *Service) BeginShutdown() {
	if service != nil {
		if queue, ok := service.claims.(interface{ StopKeyWaiters() }); ok {
			queue.StopKeyWaiters()
		}
	}
}

func (*Service) String() string { return "[forward service]" }

func (*Service) GoString() string { return "[forward service]" }

func (*Service) LogValue() slog.Value {
	return slog.StringValue("[forward service]")
}

// ListModels returns only currently routable personal models and currently
// available charity models. The two repositories return safe logical values;
// this layer deduplicates, stably sorts, and enforces the complete wire bound.
func (service *Service) ListModels(ctx context.Context, userID int64) (ModelList, error) {
	if service == nil || ctx == nil || userID <= 0 {
		return ModelList{}, ErrInternal
	}
	service.lifecycle.RLock()
	defer service.lifecycle.RUnlock()
	if service.closed || service.personal == nil || service.charity == nil {
		return ModelList{}, ErrClosed
	}
	now, err := service.nowUnix()
	if err != nil {
		return ModelList{}, err
	}
	personalModels, err := service.personal.ListRoutableModels(ctx, userID, MaxCallerModels)
	if err != nil {
		return ModelList{}, err
	}
	charityModels, err := service.charity.ListAvailableModels(ctx, userID, now, MaxCallerModels)
	if err != nil {
		return ModelList{}, err
	}
	if len(personalModels)+len(charityModels) > MaxCallerModels {
		return ModelList{}, routing.ErrResourceLimit
	}

	byID := make(map[string]Model, len(personalModels)+len(charityModels))
	for _, value := range personalModels {
		if !validListedModel(value, false) {
			return ModelList{}, ErrInternal
		}
		byID[value.FullName] = Model{ID: value.FullName, Object: "model", Created: value.CreatedAt, OwnedBy: value.Provider}
	}
	for _, value := range charityModels {
		if !validListedModel(value, true) {
			return ModelList{}, ErrInternal
		}
		if _, duplicate := byID[value.FullName]; duplicate {
			return ModelList{}, ErrInternal
		}
		byID[value.FullName] = Model{ID: value.FullName, Object: "model", Created: value.CreatedAt, OwnedBy: value.Provider}
	}
	models := make([]Model, 0, len(byID))
	for _, value := range byID {
		models = append(models, value)
	}
	sort.Slice(models, func(left, right int) bool { return models[left].ID < models[right].ID })
	response := ModelList{Object: "list", Data: models}
	if !modelListWithinLimit(response) {
		return ModelList{}, routing.ErrResourceLimit
	}
	return response, nil
}

// Chat performs the complete request rail and owns all terminal wire writes.
// The caller has already passed CallerKey and process-wide flow admission.
func (service *Service) Chat(
	ctx context.Context,
	writer http.ResponseWriter,
	userID int64,
	request *openai.ChatRequest,
	body []byte,
	mediaType string,
	language string,
) {
	service.execute(ctx, writer, userID, chatRequest(request), body, mediaType, language, nil)
}

// Images shares the same admission, dispatch, recovery and accounting rail.
func (service *Service) Images(ctx context.Context, writer http.ResponseWriter, userID int64, request *openai.ImageRequest, body []byte, mediaType, language string) {
	service.execute(ctx, writer, userID, imageRequest(request), body, mediaType, language, nil)
}

// Decisions shares the same admission, dispatch, recovery and accounting rail.
func (service *Service) Decisions(ctx context.Context, writer http.ResponseWriter, userID int64, request *openai.DecisionRequest, body []byte, mediaType, language string) {
	service.execute(ctx, writer, userID, decisionRequest(request), body, mediaType, language, nil)
}

// Embeddings shares the same admission, dispatch, recovery and accounting rail.
func (service *Service) Embeddings(ctx context.Context, writer http.ResponseWriter, userID int64, request *openai.EmbeddingRequest, body []byte, mediaType, language string) {
	service.execute(ctx, writer, userID, embeddingRequest(request), body, mediaType, language, nil)
}

// execute keeps admission and the route snapshot ahead of claim acceptance:
// admission rejection must not reserve funds or dispatch credentials. Keep new
// orchestration in focused helpers so the ordering remains visible here.
func (service *Service) execute(ctx context.Context, writer http.ResponseWriter, userID int64, request *validatedRequest, body []byte, mediaType, language string, inbound http.Header) {
	if service == nil || ctx == nil || writer == nil || userID <= 0 || !request.valid() {
		writeFailure(writer, platformFailure(httperr.CodeInternal, "internal error"))
		return
	}
	bound, filtered, cleanup, policyErr := service.bindDirectPolicy(ctx, userID, request, body)
	if policyErr != nil {
		service.writePreAcceptanceFailure(ctx, writer, nil, nil, policyErr, modelname.IsCharity(request.Model), language)
		return
	}
	if cleanup != nil {
		defer cleanup()
	}
	request, body = bound, filtered
	service.lifecycle.RLock()
	defer service.lifecycle.RUnlock()
	if service.closed {
		writeFailure(writer, platformFailure(httperr.CodeServiceUnavailable, "service unavailable"))
		return
	}

	parent := ctx
	bounded, cancel := context.WithTimeout(parent, service.timeout)
	defer cancel()

	admission, attemptRequest, clearAttempt, err := service.preflight(bounded, userID, request)
	if clearAttempt != nil {
		defer clearAttempt()
	}
	var short *charityrouting.ContentTooShortError
	if err != nil && !errors.As(err, &short) {
		service.writePreAcceptanceFailure(parent, writer, nil, nil, err, admission.charity, language)
		return
	}
	routeKind := requestkind.ForOperation(request.operation, admission.charity)
	// Identity, access and client rules have passed. A short-content rejection
	// is held until Debug freezes the mode, so dry capture never records a penalty.
	var warning *debug.ShortContentWarning
	if short != nil {
		warning = &debug.ShortContentWarning{Actual: short.Actual, Minimum: short.Minimum}
	}
	// Only the validated, post-exclusion caller request participates. No target
	// is resolved by a dry capture, so this is an upper bound, not a send log.
	var possible connectorcontract.SamplingMask
	if admission.autoIgnoreUnsupportedParameters || (short != nil && request.autoIgnoreUnsupportedParameters) {
		fields := request.samplingFields()
		possible = fields.Valid | fields.GatewayValid
	}
	decision, err := service.debug.DecideAfterAdmission(bounded, debug.CaptureInput{
		UserID: userID, RouteKind: routeKind, Model: request.Model, Stream: request.Stream,
		MediaType: mediaType, Body: body, Charity: admission.charity,
		IdentityCertain: true, Language: language, ShortContent: warning, PossibleSampling: possible,
	})
	if err != nil {
		service.writePreAcceptanceFailure(parent, writer, nil, nil, err, admission.charity, language)
		return
	}
	if decision.DryIntercepted() {
		decision.WriteDryResult(writer)
		return
	}

	executionContext := bounded
	var suppressor *debug.CallerSuppressor
	if decision.Active {
		if decision.Mode != debug.ModeLive || decision.Trace == nil {
			service.writePreAcceptanceFailure(parent, writer, nil, decision.Trace, ErrInternal, admission.charity, language)
			return
		}
		executionContext = decision.Trace.Context()
		suppressor, err = debug.NewCallerSuppressor(parent, writer, decision.Language)
		if err != nil {
			service.writePreAcceptanceFailure(parent, writer, nil, decision.Trace, err, admission.charity, language)
			return
		}
	}
	if short != nil {
		var rejection error = short
		if service.shortContent != nil {
			current, recordErr := service.shortContent.RecordShort(bounded, userID, request.Model, short.Actual)
			switch {
			case recordErr != nil:
				rejection = recordErr
			case current != nil:
				rejection = current
			default:
				// The administrator may have lowered the threshold since preflight.
				// Refresh admission while preserving this request's frozen debug mode.
				admission, attemptRequest, clearAttempt, rejection = service.preflight(bounded, userID, request)
				if clearAttempt != nil {
					defer clearAttempt()
				}
			}
		}
		if rejection != nil {
			service.writePreAcceptanceFailure(parent, writer, suppressor, decision.Trace, rejection, admission.charity, language)
			return
		}
	}

	// Freeze route capabilities and adaptations before reserving the request
	// budget, so dispatch uses the same terms that admission accepted.
	plan, err := service.snapshot(executionContext, userID, request.Model, attemptRequest, admission, decision, inbound)
	if err != nil {
		service.writePreAcceptanceFailure(parent, writer, suppressor, decision.Trace, err, admission.charity, language)
		return
	}
	defer plan.clearPrepared()
	acceptInput := claim.AcceptInput{
		UserID: userID, Route: plan.route, ModelSnapshot: plan.fullName,
		AttemptLimit: len(plan.candidates), ReservedMilli: plan.reservedMilli,
		CharityModelID:   charityModelID(plan),
		OutputTokenFloor: plan.outputFloor,
	}
	if plan.charity {
		decisionNow := plan.decisionNow
		acceptInput.CharityDecisionNow = &decisionNow
	}
	accepted, err := service.claims.Accept(executionContext, acceptInput)
	if err != nil {
		observeClaimError(parent, RouteCandidate{}, "accept", err)
		service.writePreAcceptanceFailure(parent, writer, suppressor, decision.Trace, err, admission.charity, language)
		return
	}
	// The accepted claim now owns the request identity. The HTTP error sink
	// must not create a second rejection record for a later execution failure.
	requestattempt.Handled(parent)

	var stream *streamWriter
	var jsonWriter *jsonKeepaliveWriter
	if suppressor == nil && supportsJSONKeepalive(request) && service.jsonKeepalive != nil {
		if interval := service.jsonKeepalive(); interval > 0 {
			if _, ok := writer.(http.Flusher); ok {
				jsonWriter, executionContext = newJSONKeepaliveWriter(executionContext, writer, interval)
				writer = jsonWriter
				jsonWriter.armHeartbeat()
				defer jsonWriter.stopHeartbeat()
				defer jsonWriter.cancel()
			}
		}
	}
	if request.Stream && suppressor == nil {
		if _, ok := writer.(http.Flusher); ok {
			interval := service.heartbeatInterval
			if interval == 0 {
				interval = streamHeartbeatInterval
			}
			stream, executionContext = newStreamWriter(executionContext, writer, interval, true)
			writer = stream
			defer stream.cancel()
		}
	}
	run := service.runAttempts(parent, executionContext, writer, suppressor, decision.Trace, userID, attemptRequest, plan, accepted)
	if stream != nil {
		stream.stopHeartbeat()
	}
	disposition := claim.AccountingRelease
	if run.dispatched {
		disposition = claim.AccountingCommit
	}
	actualCharge := int64(0)
	// A dispatched request keeps the conservative commit disposition even if
	// the caller leaves. Settlement has its own finite budget to finish
	// accounting after cancellation; failed completion remains recoverable.
	settleContext, settleCancel := context.WithTimeout(context.WithoutCancel(parent), service.settlement)
	defer settleCancel()
	if plan.charity && disposition == claim.AccountingCommit {
		actualCharge, err = service.charityCharges.CalculateRequestCharge(settleContext, accepted.ID, disposition)
		if err != nil {
			run.err = err
			run.terminalBlocked = true
		}
	}

	caller, failure := service.classifyCaller(parent, executionContext, plan, run)
	if (stream != nil || jsonWriter != nil) && parent.Err() == nil && run.hasResult &&
		run.result.Failure == connectorcontract.FailureCanceled && run.result.FailureOrigin == connectorcontract.OriginTimeout {
		result := run.result
		result.ClientStatus = http.StatusGatewayTimeout
		value := failureForAttempt(result, plan.charity)
		caller, failure = callerFromFailure(value), &value
	}
	if decision.Active && run.dispatched {
		caller, failure = service.completeDebugTrace(parent, decision, plan.route, run, actualCharge, caller, failure)
	} else if decision.Active {
		caller, failure = service.completeUndispatchedDebug(parent, executionContext, decision, caller, failure)
	}
	if run.err != nil && caller.Class != claim.ResultCancelled && !(decision.Active && run.dispatched) {
		caller = claim.CallerResult{Class: claim.ResultFailed, Status: http.StatusInternalServerError, ErrorCode: httperr.CodeInternal}
		value := platformFailure(httperr.CodeInternal, "internal error")
		failure = &value
	}

	// Failed attempt completion leaves recovery responsible for unresolved
	// accounting; do not mark the logical request terminal ahead of it.
	if !run.terminalBlocked {
		completion := claim.CompleteRequestInput{
			RequestID: accepted.ID, Caller: caller, Disposition: disposition, ActualChargeMilli: actualCharge,
		}
		if !run.dispatched && failure != nil {
			completion.RejectionDetail = failure.detail
		}
		_, completionErr := service.claims.CompleteRequest(settleContext, completion)
		if completionErr != nil {
			run.err = completionErr
			run.terminalBlocked = true
		} else if caller.Class == claim.ResultSuccess {
			observability.MarkInferenceSuccess(parent)
		} else if caller.Class == claim.ResultFailed {
			observability.MarkInferenceFailure(parent, caller.Status)
		}
	}

	if jsonWriter != nil {
		jsonWriter.stopHeartbeat()
	}
	if decision.Active {
		service.writeDebugTerminal(parent, suppressor, decision, run, caller, failure)
		return
	}
	if parent.Err() != nil || caller.Class == claim.ResultCancelled {
		return
	}
	if stream == nil && run.hasResult && run.result.Committed {
		return
	}
	if run.err != nil {
		value := platformFailure(httperr.CodeInternal, "internal error")
		if jsonWriter != nil {
			jsonWriter.finishFailure(value)
			return
		}
		if stream == nil || !stream.finishFailure(value) {
			writeFailure(writer, value)
		}
		return
	}
	if failure != nil {
		if jsonWriter != nil {
			jsonWriter.finishFailure(*failure)
			return
		}
		if stream != nil && stream.finishFailure(*failure) {
			return
		}
		if !run.hasResult || !run.result.Committed {
			writeFailure(writer, *failure)
		}
	}
}

func (service *Service) validCandidate(candidate RouteCandidate, charity bool) bool {
	if candidate.EndpointID <= 0 || candidate.EndpointKeyID <= 0 ||
		(charity != (candidate.DonationKeyID > 0)) ||
		!validBoundedText(candidate.CanonicalBaseURL, 4096, 4096) ||
		!validBoundedText(candidate.UpstreamModelID, 512, 4096) {
		return false
	}
	descriptor, ok := service.registry.Descriptor(candidate.ConnectorType)
	return ok && service.connectors[candidate.ConnectorType] != nil && descriptor.Capabilities == service.connectors[candidate.ConnectorType].Capabilities()
}

func (service *Service) nowUnix() (int64, error) {
	if service == nil || service.now == nil {
		return 0, ErrInternal
	}
	value := service.now().Unix()
	if value < 0 || value > maxUnixSecond {
		return 0, ErrInternal
	}
	return value, nil
}

func (service *Service) mustNowUnix() int64 {
	value, err := service.nowUnix()
	if err != nil {
		return 0
	}
	return value
}

func validAdmission(value logicalAdmission) bool {
	maxRunes := maxPersonalRunes
	if value.charity {
		maxRunes = maxCharityRunes
	}
	return value.transportRule.Valid() && value.modelID > 0 && validBoundedText(value.fullName, maxRunes, 4096) &&
		(value.strategy == "ordered" || value.strategy == "random" || !value.charity && value.strategy == "cache_balanced") &&
		value.reservedMilli >= 0 && value.reservedMilli <= claim.MaxMoneyMilli &&
		(!value.charity || value.decisionNow >= 0 && value.decisionNow <= maxUnixSecond) &&
		(value.charity == modelname.IsCharity(value.fullName))
}

func samePersonalSnapshot(preflight logicalAdmission, snapshot PersonalSnapshot, userID int64) bool {
	return !preflight.charity && snapshot.ModelID == preflight.modelID && snapshot.OwnerUserID == userID &&
		snapshot.FullName == preflight.fullName && snapshot.RouteStrategy == preflight.strategy &&
		snapshot.SilentRetry == preflight.silentRetry && snapshot.CloudflareProxyEnabled == preflight.cloudflareProxyEnabled && snapshot.FlattenToolCalls == preflight.flatten
}

func sameCharitySnapshot(preflight logicalAdmission, snapshot CharitySnapshot) bool {
	return preflight.charity && snapshot.ModelID == preflight.modelID && snapshot.FullName == preflight.fullName &&
		snapshot.CloudflareProxyEnabled == preflight.cloudflareProxyEnabled && snapshot.FlattenToolCalls == preflight.flatten && snapshot.ReservedMilli == preflight.reservedMilli
}

func charityModelID(plan executionPlan) int64 {
	if plan.charity {
		return plan.modelID
	}
	return 0
}

func attemptOutcome(result connectorcontract.AttemptResult) claim.AttemptOutcome {
	result = connectorcontract.NormalizeOutcome(result)
	kind := claim.ResultSynthetic
	if result.UpstreamStatus != 0 {
		kind = claim.ResultResponse
	}
	return claim.AttemptOutcome{
		CallerFault:       result.ErrorDetail.CallerFault(),
		StreakDisposition: result.StreakDisposition, FailureOrigin: result.FailureOrigin,
		Kind: kind, UpstreamStatus: result.UpstreamStatus, Diagnostic: result.Diagnostic,
		UpstreamCode: result.ErrorDetail.Code(), Backoff: result.ErrorDetail.Backoff(), TemporaryBackoff: result.ErrorDetail.TemporaryBackoff(),
		Usage: result.Usage, ProtocolSuccess: result.StreakDisposition == connectorcontract.StreakSuccess && result.FailureOrigin == connectorcontract.OriginNone, ResponseStarted: result.Committed,
	}
}

func endedExecutionResult(parent, executionContext context.Context) connectorcontract.AttemptResult {
	if parent != nil && parent.Err() == nil && executionContext != nil && errors.Is(executionContext.Err(), context.DeadlineExceeded) {
		return connectorcontract.AttemptResult{
			Failure: connectorcontract.FailureUpstream, ClientStatus: http.StatusGatewayTimeout,
			Diagnostic: "forward request timed out",
		}
	}
	return connectorcontract.AttemptResult{Failure: connectorcontract.FailureCanceled, Diagnostic: "request canceled"}
}

func executionCancelled(parent, executionContext context.Context) bool {
	if parent != nil && parent.Err() != nil {
		return true
	}
	if executionContext == nil || executionContext.Err() == nil {
		return false
	}
	return !errors.Is(executionContext.Err(), context.DeadlineExceeded)
}

func traceID(trace *debug.TraceHandle, fallback string) string {
	if trace != nil && trace.TraceID() != "" {
		return trace.TraceID()
	}
	return fallback
}

func debugUpstreamResult(result connectorcontract.AttemptResult, route claim.RouteKind, chargeMilli, completedAt int64) debug.DebugUpstreamResult {
	kind := debug.ResultSynthetic
	var status *int
	if result.UpstreamStatus != 0 {
		kind = debug.ResultResponse
		value := result.UpstreamStatus
		status = &value
	}
	usage := result.Usage
	total := new(big.Int)
	for _, value := range []int64{usage.UncachedInputTokens, usage.CacheWriteInputTokens, usage.CacheReadInputTokens, usage.OutputTokens} {
		total.Add(total, big.NewInt(value))
	}
	projection := debug.DebugUpstreamResult{
		ResultKind: kind, StatusCode: status,
		GatewayUserAttributionSent: result.GatewayUserAttributionSent,
		Usage: debug.LogUsage{
			UncachedInputTokens:   strconv.FormatInt(usage.UncachedInputTokens, 10),
			CacheWriteInputTokens: strconv.FormatInt(usage.CacheWriteInputTokens, 10),
			CacheReadInputTokens:  strconv.FormatInt(usage.CacheReadInputTokens, 10),
			OutputTokens:          strconv.FormatInt(usage.OutputTokens, 10), TotalTokens: total.String(),
			UsageUnknown: !usage.Present, Charge: credits.FormatAmount(chargeMilli),
		},
		CompletedAt: completedAt,
	}
	if route.IsCharity() {
		status := http.StatusBadGateway
		if result.Success {
			status = http.StatusOK
		}
		projection.ResultKind = debug.ResultSynthetic
		projection.StatusCode = &status
		return projection
	}
	if result.Diagnostic != "" {
		value := diagnostic.Bound(result.Diagnostic)
		projection.Diag = &value
	}
	return projection
}

func validListedModel(value ListedModel, charity bool) bool {
	maxRunes := maxPersonalRunes
	if charity {
		maxRunes = maxCharityRunes
	}
	return value.ModelID > 0 && value.CreatedAt >= 0 &&
		validBoundedText(value.Provider, maxProviderRunes, 4096) &&
		validBoundedText(value.FullName, maxRunes, 4096) &&
		(charity == modelname.IsCharity(value.FullName))
}

func validBoundedText(value string, maxRunes, maxBytes int) bool {
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes || len(value) > maxBytes {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || r == 0x7f {
			return false
		}
	}
	first, _ := utf8.DecodeRuneInString(value)
	last, _ := utf8.DecodeLastRuneInString(value)
	return !unicode.IsSpace(first) && !unicode.IsSpace(last)
}

func nilInterfaceValue(value any) bool {
	if value == nil {
		return true
	}
	reflected := reflect.ValueOf(value)
	switch reflected.Kind() {
	case reflect.Chan, reflect.Func, reflect.Interface, reflect.Map, reflect.Pointer, reflect.Slice:
		return reflected.IsNil()
	default:
		return false
	}
}

type accountBannedError struct{ until *int64 }

func (*accountBannedError) Error() string { return "account is banned" }

func failureForError(err error, charity bool) wireFailure {
	var rejected *connectorcontract.RequestRejection
	if errors.As(err, &rejected) {
		failure := platformFailure(httperr.CodeInvalidRequest, rejected.Field+": "+rejected.Reason)
		failure.diagnostic = rejected.Error()
		failure.detail = requestattempt.NewDetail(rejected.Field, rejected.Reason)
		var parameter *parameterRejection
		if failure.detail != nil && errors.As(err, &parameter) {
			failure.detail.ParameterSource = parameter.source
			failure.detail = requestattempt.NormalizeDetail(failure.detail)
		}
		return failure
	}
	var validation *openai.ValidationError
	if errors.As(err, &validation) {
		failure := platformFailure(httperr.CodeInvalidRequest, "invalid request")
		failure.detail = validation.Detail
		return failure
	}
	var banned *accountBannedError
	switch {
	case err == nil:
		return platformFailure(httperr.CodeInternal, "internal error")
	case errors.Is(err, context.Canceled):
		return platformFailure(httperr.CodeServiceUnavailable, "service unavailable")
	case errors.Is(err, context.DeadlineExceeded):
		return platformFailure(httperr.CodeServiceUnavailable, "service unavailable")
	case errors.Is(err, maintenance.ErrMaintenanceOn):
		return platformFailure(httperr.CodeMaintenance, "maintenance mode is active")
	case errors.Is(err, requestadaptation.ErrInvalid):
		return rejectionFailure(httperr.CodeInvalidRequest, "request adaptation contains an unsupported field or value", "request", "request adaptation contains an unsupported field or value")
	case errors.Is(err, requestadaptation.ErrConflict):
		return platformFailure(httperr.CodeConflict, "request adaptation conflicts with the current model configuration")
	case errors.Is(err, requestadaptation.ErrUnavailable):
		return platformFailure(httperr.CodeServiceUnavailable, "request adaptation is temporarily unavailable")
	case errors.As(err, &banned):
		failure := platformFailure(httperr.CodeForbidden, "account is banned")
		failure.chineseMessage = "账号已被封禁。"
		if banned.until != nil {
			until := time.Unix(*banned.until, 0).UTC().Format(time.RFC3339)
			failure.message += " until " + until
			failure.chineseMessage = "账号已被封禁，解封时间为 " + until + "。"
		}
		return failure
	case errors.Is(err, routing.ErrNotFound), errors.Is(err, charityrouting.ErrNotFound), errors.Is(err, claim.ErrModelUnavailable):
		return rejectionFailure(httperr.CodeNotFound, "model not found", "model", "model was not found or is unavailable")
	case errors.Is(err, charityrouting.ErrForbidden), errors.Is(err, claim.ErrForbidden):
		return rejectionFailure(httperr.CodeForbidden, "your account level is not allowed to call this model", "model", "account level does not allow this model")
	case errors.Is(err, routing.ErrAmbiguousIdentity), errors.Is(err, routing.ErrInvalidIdentity):
		return rejectionFailure(httperr.CodeInvalidRequest, "invalid request", "model", "model identity is invalid or ambiguous")
	case errors.Is(err, openai.ErrInvalidRequest), errors.Is(err, charityrouting.ErrInvalidRequest):
		return rejectionFailure(httperr.CodeInvalidRequest, "invalid request", "request", "request validation failed without a recorded field")
	case errors.Is(err, openai.ErrPayloadTooLarge):
		return platformFailure(httperr.CodePayloadTooLarge, "request body too large")
	case errors.Is(err, charityrouting.ErrEntropyUnavailable):
		return platformFailure(httperr.CodeServiceUnavailable, "service unavailable")
	case errors.Is(err, donationquota.ErrLimited):
		return admissionFailure(httperr.CodeRateLimited, claim.AdmissionReason(err))
	case errors.Is(err, routing.ErrUnbound), errors.Is(err, charityrouting.ErrUnavailable):
		if cause := requestattempt.AdmissionCauseOf(err); cause == requestattempt.AdmissionBudget || cause == requestattempt.AdmissionMixed {
			return admissionFailure(httperr.CodeUnboundModel, cause)
		}
		return rejectionFailure(httperr.CodeUnboundModel, "model has no usable binding", "model", "no usable model resource is available for this request")
	case errors.Is(err, routing.ErrResourceLimit), errors.Is(err, charityrouting.ErrResourceLimit):
		return platformFailure(httperr.CodeResourceLimitExceeded, "resource limit exceeded")
	case errors.Is(err, charityrouting.ErrFeatureDisabled):
		return platformFailure(httperr.CodeFeatureDisabled, "charity is disabled")
	case errors.Is(err, charityrouting.ErrCharitySuspended):
		return platformFailure(httperr.CodeCharitySuspended, "charity eligibility is suspended")
	case errors.Is(err, charityrouting.ErrInsufficientCredits):
		return platformFailure(httperr.CodeInsufficientCredits, "insufficient credits")
	case errors.Is(err, ledger.ErrInsufficientBalance):
		return platformFailure(httperr.CodeInsufficientCredits, "insufficient credits")
	case errors.Is(err, ledger.ErrCapacityExhausted), errors.Is(err, ledger.ErrRetryable), errors.Is(err, donationquota.ErrCapacity), errors.Is(err, claim.ErrRoutingBusy):
		return admissionFailure(httperr.CodeServiceUnavailable, claim.AdmissionReason(err))
	case errors.Is(err, charityrouting.ErrContentTooShort):
		failure := platformFailure(httperr.CodeContentTooShort, "charity content is too short")
		var tooShort *charityrouting.ContentTooShortError
		if errors.As(err, &tooShort) && tooShort != nil && tooShort.Actual >= 0 && tooShort.Minimum >= 0 {
			counts := strconv.Itoa(tooShort.Actual) + " < " + strconv.Itoa(tooShort.Minimum)
			failure.message += ": " + counts
			failure.chineseMessage = "请求内容未达到公益模型的最低长度要求（" + counts + "）。为保护共享资源，请补充完整的请求内容后重试。"
		}
		failure.message += ". Charity models require a minimum input length to protect shared resources. Please provide a complete request."
		return failure
	case errors.Is(err, claim.ErrNotFound):
		return platformFailure(httperr.CodeUnauthorized, "authentication required")
	case errors.Is(err, charityrouting.ErrUnauthorized):
		return platformFailure(httperr.CodeUnauthorized, "authentication required")
	case errors.Is(err, claim.ErrDependencyUnavailable), errors.Is(err, debug.ErrClosed), errors.Is(err, debug.ErrCapacity):
		return platformFailure(httperr.CodeServiceUnavailable, "service unavailable")
	case errors.Is(err, ErrClosed):
		return platformFailure(httperr.CodeServiceUnavailable, "service unavailable")
	default:
		_ = charity
		return platformFailure(httperr.CodeInternal, "internal error")
	}
}

func failureForAttempt(result connectorcontract.AttemptResult, charity bool) wireFailure {
	if result.Failure == connectorcontract.FailureInternal {
		if charity {
			return upstreamWireFailure(http.StatusBadGateway, "upstream request failed", "", false)
		}
		return platformFailure(httperr.CodeInternal, "internal error")
	}
	status := http.StatusBadGateway
	if result.UpstreamStatus >= http.StatusBadRequest && result.UpstreamStatus <= 599 {
		status = result.UpstreamStatus
	} else if result.ClientStatus == http.StatusGatewayTimeout || isTimeoutResult(result) {
		status = http.StatusGatewayTimeout
	}
	message := result.ErrorDetail.Message()
	if message == "" {
		message = "upstream request failed"
	}
	diagnostic := result.Diagnostic
	if charity {
		diagnostic = ""
	}
	failure := upstreamWireFailure(status, message, diagnostic, true)
	if result.UpstreamStatus == http.StatusBadRequest && result.ErrorDetail.Message() == "" {
		failure.message = "The provider rejected the request. Check the model and options in your client or share the request ID with an operator."
		failure.chineseMessage = "上游服务商拒绝了请求。请检查客户端选用的模型和参数，或将请求编号交给站务核对。"
	}
	failure.upstreamCode = result.ErrorDetail.Code()
	return failure
}

func callerFromFailure(failure wireFailure) claim.CallerResult {
	return claim.CallerResult{Class: claim.ResultFailed, Status: failure.status, ErrorCode: failure.code}
}

func debugCallerResult(failure wireFailure, completedAt int64) debug.DebugCallerResult {
	code := failure.code
	message := failure.message
	if failure.code == httperr.CodeInvalidRequest && failure.diagnostic != "" {
		message = failure.diagnostic
	}
	return debug.DebugCallerResult{
		HTTPStatus: failure.status, ErrorCode: &code, Source: debug.SourcePlatform,
		Message: "[NonbiriAPI] " + strings.ReplaceAll(message, "[NonbiriAPI] ", ""), CompletedAt: completedAt,
	}
}
