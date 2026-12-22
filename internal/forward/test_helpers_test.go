package forward

import (
	"bytes"
	"context"
	"sync"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/debug"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/routing"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

type fixedSubkeyDeriver struct{ key []byte }

func (deriver fixedSubkeyDeriver) DeriveGenerationTwoSubkey(_ []byte) ([]byte, error) {
	if len(deriver.key) == 0 {
		return bytes.Repeat([]byte{0x5a}, 32), nil
	}
	return append([]byte(nil), deriver.key...), nil
}

type fakePersonalRouter struct {
	preflight PersonalPreflight
	snapshot  PersonalSnapshot
	models    []ListedModel
	preErr    error
	snapErr   error
	listErr   error
	preCalls  int
	snapCalls int
	listCalls int
}

func (router *fakePersonalRouter) Preflight(_ context.Context, _ int64, _ string) (PersonalPreflight, error) {
	router.preCalls++
	return router.preflight, router.preErr
}

func (router *fakePersonalRouter) Snapshot(_ context.Context, _ int64, _ string) (PersonalSnapshot, error) {
	router.snapCalls++
	value := router.snapshot
	value.Candidates = authorizedFixtureCandidates(value.Candidates)
	return value, router.snapErr
}

func (router *fakePersonalRouter) ListRoutableModels(_ context.Context, _ int64, _ int) ([]ListedModel, error) {
	router.listCalls++
	return append([]ListedModel(nil), router.models...), router.listErr
}

type fakeCharityRouter struct {
	autoIgnore    bool
	policyFields  []string
	policyErr     error
	policyModelID int64
	policyCalls   int
	snapUsers     []int64
	preflight     CharityPreflight
	snapshot      CharitySnapshot
	models        []ListedModel
	preErr        error
	snapErr       error
	listErr       error
	preCalls      int
	snapCalls     int
	listCalls     int
	listUsers     []int64
	preTimes      []int64
	snapTimes     []int64
	snapTypes     [][]connectorcontract.Type
	outputFloors  []int64
}

func (router *fakeCharityRouter) RequestPolicy(_ context.Context, _ int64, model string, _ int64) (CharityRequestPolicy, error) {
	router.policyCalls++
	id := router.preflight.ModelID
	if router.policyModelID != 0 {
		id = router.policyModelID
	}
	return CharityRequestPolicy{AutoIgnoreUnsupportedParameters: router.autoIgnore, TransportRule: router.preflight.TransportRule, RolePolicy: router.preflight.RolePolicy.Clone(), Revision: router.preflight.Revision, ModelID: id, FullName: model, ExcludedRequestFields: append([]string(nil), router.policyFields...)}, router.policyErr
}

func (router *fakeCharityRouter) Preflight(_ context.Context, _ int64, _ string, _ *openai.ChatRequest, now int64) (CharityPreflight, error) {
	router.preCalls++
	router.preTimes = append(router.preTimes, now)
	return router.preflight, router.preErr
}

func (router *fakeCharityRouter) Snapshot(_ context.Context, userID int64, _ int64, now int64, connectorTypes []connectorcontract.Type, _ connectorcontract.Operation) (CharitySnapshot, error) {
	router.snapCalls++
	router.snapUsers = append(router.snapUsers, userID)
	router.snapTimes = append(router.snapTimes, now)
	router.snapTypes = append(router.snapTypes, append([]connectorcontract.Type(nil), connectorTypes...))
	value := router.snapshot
	value.Candidates = authorizedFixtureCandidates(value.Candidates)
	return value, router.snapErr
}

func (router *fakeCharityRouter) OrderSelected(candidates []RouteCandidate, _ string) ([]RouteCandidate, error) {
	return append([]RouteCandidate(nil), candidates...), nil
}

// Older forwarding cases describe a physical route. This fake now supplies the
// exact snapshot that the real routing adapters obtain from the database.
func authorizedFixtureCandidates(input []RouteCandidate) []RouteCandidate {
	output := append([]RouteCandidate(nil), input...)
	for i := range output {
		candidate := &output[i]
		if candidate.Authorization.TargetID != 0 {
			continue
		}
		if candidate.BindingID == 0 {
			candidate.BindingID = int64(i + 1)
		}
		candidate.Order = i
		candidate.Authorization = routing.TargetAuthorization{BindingID: candidate.BindingID, TargetID: candidate.EndpointKeyID,
			TargetRevision: 1, CredentialID: candidate.EndpointKeyID, CredentialVersionID: candidate.EndpointKeyID,
			CredentialVersion: 1, GrantRevisionID: candidate.EndpointKeyID, GrantRevision: 1, ConfiguredType: candidate.ConnectorType}
		if candidate.NativeServices.Empty() {
			candidate.NativeServices, _ = connectorcontract.DefaultNativeServices(candidate.ConnectorType)
		}
	}
	return output
}

func (router *fakeCharityRouter) ReserveForOutput(_ context.Context, _ int64, currentReserve, outputFloor int64) (int64, error) {
	router.outputFloors = append(router.outputFloors, outputFloor)
	return currentReserve, nil
}

func (router *fakeCharityRouter) PreflightEmbedding(ctx context.Context, userID int64, model string, _ *openai.EmbeddingRequest, now int64) (CharityPreflight, error) {
	return router.Preflight(ctx, userID, model, nil, now)
}

func (router *fakeCharityRouter) PreflightImage(ctx context.Context, userID int64, model string, _ *openai.ImageRequest, now int64) (CharityPreflight, error) {
	return router.Preflight(ctx, userID, model, nil, now)
}

func (router *fakeCharityRouter) PreflightDecision(ctx context.Context, userID int64, model string, _ *openai.DecisionRequest, now int64) (CharityPreflight, error) {
	return router.Preflight(ctx, userID, model, nil, now)
}

func (router *fakeCharityRouter) ListAvailableModels(_ context.Context, userID int64, _ int64, _ int) ([]ListedModel, error) {
	router.listCalls++
	router.listUsers = append(router.listUsers, userID)
	return append([]ListedModel(nil), router.models...), router.listErr
}

type fakeDebugCapture struct {
	possible connectorcontract.SamplingMask
	decision debug.CaptureDecision
	err      error
	calls    int
	body     []byte
}

func (capture *fakeDebugCapture) DecideAfterAdmission(_ context.Context, input debug.CaptureInput) (debug.CaptureDecision, error) {
	capture.calls++
	capture.body = append([]byte(nil), input.Body...)
	capture.possible = input.PossibleSampling
	return capture.decision, capture.err
}

type fakeChargeCalculator struct {
	charge int64
	err    error
	calls  int
}

func (calculator *fakeChargeCalculator) CalculateRequestCharge(_ context.Context, _ string, _ claim.AccountingDisposition) (int64, error) {
	calculator.calls++
	return calculator.charge, calculator.err
}

type fakeDispatchGrant struct {
	target     connectorcontract.Target
	policy     connectorcontract.AttemptPolicy
	credential *connectorcontract.ShortLivedSecret
}

func (grant *fakeDispatchGrant) Target() connectorcontract.Target { return grant.target }
func (grant *fakeDispatchGrant) Policy() connectorcontract.AttemptPolicy {
	return grant.policy
}
func (grant *fakeDispatchGrant) TakeCredential() (*connectorcontract.ShortLivedSecret, bool) {
	if grant == nil || grant.credential == nil {
		return nil, false
	}
	credential := grant.credential
	grant.credential = nil
	return credential, true
}
func (grant *fakeDispatchGrant) Clear() {
	if grant != nil && grant.credential != nil {
		grant.credential.Clear()
		grant.credential = nil
	}
}

type fakeClaimRail struct {
	mu sync.Mutex

	events         []string
	accepts        []claim.AcceptInput
	claims         []claim.ClaimInput
	outcomes       []claim.AttemptOutcome
	requestResults []claim.CompleteRequestInput
	dispatches     []DispatchGrant
	claimErrors    map[int]error
	takeErrors     map[int]error
	releaseErrors  map[int]error
	attemptErrors  map[int]error
	completeError  error
	acceptError    error
	acceptHook     func(context.Context)
	attemptHook    func(context.Context, int)
	claimCall      int
	takeCall       int
	releaseCall    int
	attemptCall    int
}

func (rail *fakeClaimRail) addEvent(value string) {
	rail.mu.Lock()
	rail.events = append(rail.events, value)
	rail.mu.Unlock()
}

func (rail *fakeClaimRail) Accept(ctx context.Context, input claim.AcceptInput) (claim.Request, error) {
	rail.mu.Lock()
	rail.events = append(rail.events, "accept")
	rail.accepts = append(rail.accepts, input)
	err := rail.acceptError
	hook := rail.acceptHook
	rail.mu.Unlock()
	if hook != nil {
		hook(ctx)
	}
	if err != nil {
		return claim.Request{}, err
	}
	return claim.Request{ID: "req_AAAAAAAAAAAAAAAAAAAAAA"}, nil
}

func (rail *fakeClaimRail) Claim(_ context.Context, input claim.ClaimInput) (claim.Handle, error) {
	rail.mu.Lock()
	index := rail.claimCall
	rail.claimCall++
	rail.events = append(rail.events, "claim")
	rail.claims = append(rail.claims, input)
	err := rail.claimErrors[index]
	rail.mu.Unlock()
	return claim.Handle{}, err
}

func (rail *fakeClaimRail) TakeForDispatch(_ context.Context, _ claim.Handle) (DispatchGrant, error) {
	rail.mu.Lock()
	index := rail.takeCall
	rail.takeCall++
	rail.events = append(rail.events, "dispatch")
	err := rail.takeErrors[index]
	var grant DispatchGrant
	if index < len(rail.dispatches) {
		grant = rail.dispatches[index]
	}
	rail.mu.Unlock()
	return grant, err
}

func (rail *fakeClaimRail) ReleaseUndispatched(_ context.Context, _ claim.Handle) (claim.Attempt, error) {
	rail.mu.Lock()
	index := rail.releaseCall
	rail.releaseCall++
	rail.events = append(rail.events, "release")
	err := rail.releaseErrors[index]
	rail.mu.Unlock()
	return claim.Attempt{}, err
}

func (rail *fakeClaimRail) RevokeUndelivered(context.Context, claim.Handle) error {
	return nil
}

func (rail *fakeClaimRail) MarkResponseStarted(context.Context, claim.Handle, ...int) error {
	return nil
}

func (rail *fakeClaimRail) CompleteAttempt(ctx context.Context, _ claim.Handle, outcome claim.AttemptOutcome) (claim.Attempt, error) {
	rail.mu.Lock()
	index := rail.attemptCall
	rail.attemptCall++
	rail.events = append(rail.events, "attempt_terminal")
	rail.outcomes = append(rail.outcomes, outcome)
	err := rail.attemptErrors[index]
	hook := rail.attemptHook
	rail.mu.Unlock()
	if hook != nil {
		hook(ctx, index)
	}
	return claim.Attempt{}, err
}

func (rail *fakeClaimRail) CompleteRequest(_ context.Context, input claim.CompleteRequestInput) (claim.Request, error) {
	rail.mu.Lock()
	rail.events = append(rail.events, "request_terminal")
	rail.requestResults = append(rail.requestResults, input)
	err := rail.completeError
	rail.mu.Unlock()
	return claim.Request{}, err
}

type fakeConnector struct {
	mu sync.Mutex

	connectorType connectorcontract.Type
	capabilities  connectorcontract.CapabilitySet
	results       []connectorcontract.AttemptResult
	bodies        [][]byte
	events        *[]string
	calls         int
	credentials   []*connectorcontract.ShortLivedSecret
	policies      []connectorcontract.AttemptPolicy
	targets       []connectorcontract.Target
	consume       bool
	attempt       func(context.Context, connector.AttemptInput) connectorcontract.AttemptResult
}

func (instance *fakeConnector) Type() connectorcontract.Type { return instance.connectorType }
func (instance *fakeConnector) Capabilities() connectorcontract.CapabilitySet {
	return instance.capabilities
}
func (instance *fakeConnector) Attempt(ctx context.Context, input connector.AttemptInput) connectorcontract.AttemptResult {
	instance.mu.Lock()
	index := instance.calls
	instance.calls++
	instance.credentials = append(instance.credentials, input.Credential)
	instance.policies = append(instance.policies, input.Policy)
	instance.targets = append(instance.targets, input.Target)
	if instance.events != nil {
		*instance.events = append(*instance.events, "connector")
	}
	var body []byte
	if index < len(instance.bodies) {
		body = append([]byte(nil), instance.bodies[index]...)
	}
	result := connectorcontract.AttemptResult{Failure: connectorcontract.FailureInternal}
	if index < len(instance.results) {
		result = instance.results[index]
	}
	consume := instance.consume
	attempt := instance.attempt
	instance.mu.Unlock()
	if consume && input.Credential != nil {
		plaintext, ciphertext, _ := input.Credential.Take()
		clear(plaintext)
		clear(ciphertext)
	}
	if len(body) != 0 {
		_, _ = input.Sink.Write(body)
	}
	if attempt != nil {
		return attempt(ctx, input)
	}
	return result
}

type serviceFixture struct {
	service   *Service
	personal  *fakePersonalRouter
	charity   *fakeCharityRouter
	claims    *fakeClaimRail
	debug     DebugCapture
	charges   *fakeChargeCalculator
	openAI    *fakeConnector
	anthropic *fakeConnector
	safety    *SafetyIdentifierFactory
}

func newServiceFixture(t *testing.T, capture DebugCapture) *serviceFixture {
	t.Helper()
	if capture == nil {
		capture = &fakeDebugCapture{}
	}
	personalCandidate := RouteCandidate{
		EndpointID: 11, EndpointKeyID: 12, ConnectorType: connectorcontract.TypeOpenAICompatible,
		CanonicalBaseURL: "https://upstream.example/v1", UpstreamModelID: "upstream-model",
	}
	personal := &fakePersonalRouter{
		preflight: PersonalPreflight{
			ModelTypes:    modeltype.Set{connectorcontract.OperationChatCompletions, connectorcontract.OperationEmbeddings, connectorcontract.OperationImagesGenerations},
			TransportRule: transportpolicy.Passthrough,
			RolePolicy:    rolepolicy.Default(),
			ModelID:       7, OwnerUserID: 1, Provider: "provider", Model: "model", FullName: "provider/model",
			RouteStrategy: "ordered", Revision: 1, BindingRevision: 1,
		},
	}
	personal.snapshot = PersonalSnapshot{PersonalPreflight: personal.preflight, Candidates: []RouteCandidate{personalCandidate}}
	charityCandidate := personalCandidate
	charityCandidate.EndpointID, charityCandidate.EndpointKeyID, charityCandidate.DonationKeyID = 21, 22, 23
	charity := &fakeCharityRouter{
		preflight: CharityPreflight{
			ModelTypes:    modeltype.Set{connectorcontract.OperationChatCompletions, connectorcontract.OperationEmbeddings, connectorcontract.OperationImagesGenerations},
			TransportRule: transportpolicy.Passthrough,
			RolePolicy:    rolepolicy.Default(), Revision: 1,
			ModelID: 8, Provider: "care", Model: "model", FullName: "[公益]care/model", ReservedMilli: 10,
		},
	}
	charity.snapshot = CharitySnapshot{CharityPreflight: charity.preflight, Candidates: []RouteCandidate{charityCandidate}}
	claims := &fakeClaimRail{}
	charges := &fakeChargeCalculator{charge: 10}
	registry := connector.NewDefaultRegistry()
	openAIDescriptor, _ := registry.Descriptor(connectorcontract.TypeOpenAICompatible)
	anthropicDescriptor, _ := registry.Descriptor(connectorcontract.TypeAnthropicCompatible)
	openAI := &fakeConnector{connectorType: connectorcontract.TypeOpenAICompatible, capabilities: openAIDescriptor.Capabilities, consume: true}
	anthropic := &fakeConnector{connectorType: connectorcontract.TypeAnthropicCompatible, capabilities: anthropicDescriptor.Capabilities, consume: true}
	gatewayDescriptor, _ := registry.Descriptor(connectorcontract.TypeAISDKGatewayV3)
	gateway := &fakeConnector{connectorType: connectorcontract.TypeAISDKGatewayV3, capabilities: gatewayDescriptor.Capabilities, consume: true}
	connectors := []connector.Connector{openAI, anthropic, gateway}
	for _, kind := range registry.Types() {
		if kind == connectorcontract.TypeOpenAICompatible || kind == connectorcontract.TypeAnthropicCompatible || kind == connectorcontract.TypeAISDKGatewayV3 {
			continue
		}
		descriptor, _ := registry.Descriptor(kind)
		connectors = append(connectors, &fakeConnector{connectorType: kind, capabilities: descriptor.Capabilities, consume: true})
	}
	safety, err := NewSafetyIdentifierFactory(fixedSubkeyDeriver{})
	if err != nil {
		t.Fatalf("NewSafetyIdentifierFactory: %v", err)
	}
	service, err := NewService(Config{
		Personal: personal, Charity: charity, Claims: claims, CharityCharges: charges,
		Debug: capture, Registry: registry, Connectors: connectors, Safety: safety,
		Now:            func() time.Time { return time.Unix(2_000, 0) },
		ForwardTimeout: time.Minute, Settlement: time.Second,
		Backoff: BackoffConfig{Max: time.Nanosecond},
	})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	t.Cleanup(func() { _ = service.Close() })
	return &serviceFixture{
		service: service, personal: personal, charity: charity, claims: claims, debug: capture,
		charges: charges, openAI: openAI, anthropic: anthropic, safety: safety,
	}
}

func (fixture *serviceFixture) addDispatch(candidate RouteCandidate) *connectorcontract.ShortLivedSecret {
	credential := connectorcontract.NewShortLivedSecret([]byte("secret-value"), []byte("ciphertext-value"))
	fixture.claims.dispatches = append(fixture.claims.dispatches, &fakeDispatchGrant{
		target: connectorcontract.NewTarget(candidate.ConnectorType, candidate.CanonicalBaseURL, candidate.UpstreamModelID),
		policy: candidate.Policy, credential: credential,
	})
	return credential
}

func decodeChatForTest(t *testing.T, body string) *openai.ChatRequest {
	t.Helper()
	request, err := openai.DecodeChatRequest(bytes.NewBufferString(body), openai.MaxRequestBodyBytes)
	if err != nil {
		t.Fatalf("DecodeChatRequest: %v", err)
	}
	t.Cleanup(request.Clear)
	return request
}

func requireEvents(t *testing.T, got []string, want ...string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("events=%v, want %v", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("events=%v, want %v", got, want)
		}
	}
}

type activeIdentityVerifier struct{}

func (activeIdentityVerifier) VerifyDebugIdentity(context.Context, int64, string) (debug.IdentityState, error) {
	return debug.IdentityActive, nil
}

func (activeIdentityVerifier) VerifyDebugBrowserIdentity(context.Context, int64, string) (debug.IdentityState, error) {
	return debug.IdentityActive, nil
}

var (
	_ PersonalRouter             = (*fakePersonalRouter)(nil)
	_ CharityRouter              = (*fakeCharityRouter)(nil)
	_ DebugCapture               = (*fakeDebugCapture)(nil)
	_ ClaimRail                  = (*fakeClaimRail)(nil)
	_ connector.Connector        = (*fakeConnector)(nil)
	_ GenerationTwoSubkeyDeriver = fixedSubkeyDeriver{}
)

func (rail *fakeClaimRail) ObserveResponseHeaders(context.Context, claim.Handle, connectorcontract.ResponseObservation) error {
	return nil
}
