package forward

import (
	"context"
	"errors"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/charityrouting"
	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/debug"
	"github.com/waiting-here/NonbiriAPI/internal/diagnostic"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/returnmarker"
	"github.com/waiting-here/NonbiriAPI/internal/smartbackoff"
)

type attemptRun struct {
	dispatched      bool
	responseStarted bool
	result          connectorcontract.AttemptResult
	hasResult       bool
	failure         *wireFailure
	err             error
	terminalBlocked bool
}

func (service *Service) runAttempts(
	parent context.Context,
	executionContext context.Context,
	writer http.ResponseWriter,
	suppressor *debug.CallerSuppressor,
	trace *debug.TraceHandle,
	userID int64,
	request *validatedRequest,
	plan executionPlan,
	accepted claim.Request,
) attemptRun {
	var run attemptRun
	keyLimited := false
	retries := 0
	var skipped requestattempt.AdmissionCause
	var queueCandidates []claim.ClaimInput
	remaining := append([]RouteCandidate(nil), plan.candidates...)
	balancedPlan := plan.charity && plan.charityStrategy == charityrouting.RouteCacheBalanced ||
		!plan.charity && plan.strategy == "cache_balanced"
	safetyByBaseURL := make(map[string]string)
	if balancedPlan {
		for _, candidate := range plan.candidates {
			if _, present := safetyByBaseURL[candidate.CanonicalBaseURL]; present {
				continue
			}
			origin, err := canonicalOrigin(candidate.CanonicalBaseURL)
			if err != nil {
				return attemptRun{err: err}
			}
			safety, err := service.safety.Generate(userID, origin)
			if err != nil {
				return attemptRun{err: err}
			}
			safetyByBaseURL[candidate.CanonicalBaseURL] = safety
		}
	}
	for index := 0; index < len(plan.candidates); index++ {
		if executionContext.Err() != nil {
			break
		}
		balanced := balancedPlan
		if balanced && len(remaining) == 0 {
			break
		}
		candidate := plan.candidates[index]
		safety := safetyByBaseURL[candidate.CanonicalBaseURL]
		if !balanced {
			origin, err := canonicalOrigin(candidate.CanonicalBaseURL)
			if err != nil {
				run.err = err
				break
			}
			safety, err = service.safety.Generate(userID, origin)
			if err != nil {
				run.err = err
				break
			}
		}
		claimInput := claim.ClaimInput{
			RequestID: accepted.ID, ActorUserID: userID, AttemptSeq: index + 1, Purpose: plan.purpose,
			Candidate: claim.Candidate{
				Authorization: candidate.Authorization, IgnoredSampling: candidate.ignoredSampling,
				EndpointID: candidate.EndpointID, EndpointKeyID: candidate.EndpointKeyID,
				ConnectorType: candidate.ConnectorType, CanonicalBaseURL: candidate.CanonicalBaseURL,
				UpstreamModelID: candidate.UpstreamModelID, Policy: candidate.Policy,
			},
			DonationKeyID: candidate.DonationKeyID,
		}
		if plan.charity {
			claimInput.OutputTokenFloor = outputFloor(candidate)
		} else {
			claimInput.PersonalModelID = plan.modelID
		}
		if balanced {
			claimInput.Candidate = claim.Candidate{}
			claimInput.DonationKeyID = 0
			for _, choice := range remaining {
				var floor int64
				if plan.charity {
					floor = outputFloor(choice)
				}
				claimInput.BalancedCandidates = append(claimInput.BalancedCandidates, claim.BalancedCandidate{
					Candidate: claim.Candidate{Authorization: choice.Authorization, IgnoredSampling: choice.ignoredSampling, EndpointID: choice.EndpointID, EndpointKeyID: choice.EndpointKeyID,
						ConnectorType: choice.ConnectorType, CanonicalBaseURL: choice.CanonicalBaseURL,
						UpstreamModelID: choice.UpstreamModelID, Policy: choice.Policy},
					DonationKeyID:    choice.DonationKeyID,
					OutputTokenFloor: floor,
				})
			}
		}
		aggregateClaim := balanced
		recheckStage := "claim"
		handle, err := service.claims.Claim(executionContext, claimInput)
		if err != nil {
			skipped = skipped.Combine(claim.KeyQueueSkippedReason(err))
			queueCandidates = append(queueCandidates, claim.KeyQueueCandidates(err)...)
			if len(queueCandidates) > 0 && (balanced || index == len(plan.candidates)-1) &&
				(errors.Is(err, claim.ErrKeyRateLimited) || errors.Is(err, claim.ErrNotFound) || errors.Is(err, donationquota.ErrLimited)) {
				if queue, ok := service.claims.(interface {
					WaitForKey(context.Context, []claim.ClaimInput) (claim.Handle, error)
				}); ok {
					aggregateClaim = true
					recheckStage = "queue"
					if !balanced {
						observeClaimError(parent, candidate, "claim", err)
					}
					if len(claim.KeyQueueCandidates(err)) == 0 {
						skipped = skipped.Combine(claim.AdmissionReason(err))
					}
					handle, err = queue.WaitForKey(executionContext, queueCandidates)
					if executionContext.Err() != nil && err != nil {
						if claim.AdmissionReason(err) == requestattempt.AdmissionQueueTimeout && !run.dispatched {
							value := admissionFailure(httperr.CodeServiceUnavailable, requestattempt.AdmissionQueueTimeout)
							run.failure = &value
						}
						break
					}
					if errors.Is(err, claim.ErrDependencyUnavailable) {
						observeClaimError(parent, RouteCandidate{}, recheckStage, err)
						if !run.dispatched {
							value := failureForError(err, plan.charity)
							run.failure = &value
						}
						break
					}
					if err == nil && !balanced {
						index = handle.AttemptSeq() - 1
						if index < 0 || index >= len(plan.candidates) {
							run.handleDispatchFailure(parent, service, handle, claim.ErrInvariant)
							break
						}
						candidate = plan.candidates[index]
						origin, originErr := canonicalOrigin(candidate.CanonicalBaseURL)
						if originErr == nil {
							safety, originErr = service.safety.Generate(userID, origin)
						}
						if originErr != nil {
							run.handleDispatchFailure(parent, service, handle, originErr)
							break
						}
					}
				}
			}
		}
		if err != nil {
			// A balanced claim or wait can examine several bindings. Its result
			// cannot be attributed to the first candidate in the plan.
			scope := candidate
			if aggregateClaim {
				scope = RouteCandidate{}
			}
			observeClaimError(parent, scope, recheckStage, err)
			if errors.Is(err, claim.ErrForbidden) || errors.Is(err, claim.ErrModelUnavailable) {
				if plan.charity || !run.dispatched {
					value := failureForError(err, plan.charity)
					run.failure = &value
				}
				break
			}
			if errors.Is(err, claim.ErrKeyRateLimited) || errors.Is(err, donationquota.ErrLimited) {
				keyLimited = true
				if len(claim.KeyQueueCandidates(err)) == 0 || balanced || index == len(plan.candidates)-1 {
					skipped = skipped.Combine(claim.AdmissionReason(err))
				}
				if balanced {
					break
				}
				continue
			}
			if errors.Is(err, claim.ErrNotFound) {
				skipped = skipped.Combine(claim.AdmissionReason(err))
				if balanced {
					break
				}
				continue
			}
			if errors.Is(err, donationquota.ErrCapacity) || errors.Is(err, claim.ErrRoutingBusy) || errors.Is(err, claim.ErrDependencyUnavailable) {
				if !run.dispatched {
					value := failureForError(err, plan.charity)
					run.failure = &value
				}
				break
			}
			if cause := claim.AdmissionReason(err); cause == requestattempt.AdmissionLedgerBusy || cause == requestattempt.AdmissionLedgerSpace {
				if !run.dispatched {
					value := admissionFailure(httperr.CodeInternal, cause)
					run.failure = &value
				}
				break
			}
			run.err = err
			break
		}
		queueCandidates = nil
		if balanced {
			selected := -1
			for position, choice := range remaining {
				if choice.EndpointKeyID == handle.EndpointKeyID() && choice.DonationKeyID == handle.DonationKeyID() &&
					choice.UpstreamModelID == handle.Target().UpstreamModel() && choice.Authorization == handle.Authorization() {
					selected = position
					candidate = choice
					break
				}
			}
			if selected < 0 {
				run.handleDispatchFailure(parent, service, handle, claim.ErrInvariant)
				break
			}
			remaining = append(remaining[:selected], remaining[selected+1:]...)
			safety = safetyByBaseURL[candidate.CanonicalBaseURL]
		}

		dispatch, err := service.claims.TakeForDispatch(executionContext, handle)
		if err != nil {
			released := run.handleDispatchFailure(parent, service, handle, err)
			if released {
				observeClaimError(parent, candidate, "dispatch", err)
			}
			if released && (errors.Is(err, donationquota.ErrLimited) || errors.Is(err, claim.ErrKeyRateLimited) || (plan.charity && errors.Is(err, claim.ErrNotFound))) {
				skipped = skipped.Combine(claim.AdmissionReason(err))
				keyLimited = keyLimited || errors.Is(err, donationquota.ErrLimited) || errors.Is(err, claim.ErrKeyRateLimited)
				run.err = nil
				continue
			}
			break
		}
		if dispatch == nil {
			observeClaimError(parent, candidate, "dispatch", claim.ErrCredentialUnavailable)
			run.handleDispatchFailure(parent, service, handle, claim.ErrCredentialUnavailable)
			break
		}
		run.dispatched = true
		if stream, ok := writer.(*streamWriter); ok {
			stream.armHeartbeat()
		}
		prepared := candidate.prepared
		attemptRequest := candidate.borrowRequest(request)
		if attemptRequest == nil {
			dispatch.Clear()
			run.completeUndeliveredSynthetic(parent, service, handle, "request snapshot unavailable")
			break
		}
		backoffTrial := false
		if info, ok := dispatch.(interface {
			IsBackoffTrial() bool
		}); ok {
			backoffTrial = info.IsBackoffTrial()
		}
		policy := dispatch.Policy()
		policy.ContinuationID = candidate.Policy.ContinuationID
		policy.SafetyIdentifier = safety
		clearAdaptation := prepared.applyPolicy(&policy)
		if request.chat == nil {
			policy.ForceStoreFalse, policy.FlattenToolCalls = false, false
		}
		if suppressor != nil {
			if err := suppressor.MarkDispatched(); err != nil {
				clearAdaptation()
				attemptRequest.Clear()
				dispatch.Clear()
				run.completeUndeliveredSynthetic(parent, service, handle, "debug capture canceled")
				break
			}
			if trace == nil || trace.MarkDispatched() != nil {
				clearAdaptation()
				attemptRequest.Clear()
				dispatch.Clear()
				run.completeUndeliveredSynthetic(parent, service, handle, "debug capture canceled")
				break
			}
		}
		credential, ok := dispatch.TakeCredential()
		dispatch.Clear()
		if !ok || credential == nil {
			clearAdaptation()
			attemptRequest.Clear()
			if credential != nil {
				credential.Clear()
			}
			run.completeUndeliveredSynthetic(parent, service, handle, "credential unavailable")
			break
		}
		attemptContext := egress.WithCloudflareProxy(executionContext, plan.cloudflareProxyEnabled)
		attemptContext = diagnostic.WithRecorder(attemptContext)
		sink := writer
		if suppressor != nil {
			sink = suppressor.UpstreamWriter()
		}
		// Observe actual delivery, outside aggregation buffers and durable
		// accounting checkpoints, so HTTP acceptance is not counted as a write.
		sink, _ = diagnostic.ObserveWriter(sink, attemptContext)
		callerSink := sink
		var converted *transportResponse
		if request.chat != nil && attemptRequest.Stream != request.Stream {
			converted = newTransportResponse(attemptRequest.Stream)
			sink = converted
		}
		var responseStart *responseStartWriter
		if plan.charity || request.chat == nil {
			sink, responseStart = checkpointResponseWriter(sink, func() error {
				checkpointContext, cancel := context.WithTimeout(context.WithoutCancel(parent), service.settlement)
				defer cancel()
				return service.claims.MarkResponseStarted(checkpointContext, handle, responseStart.upstreamStatus)
			})
			responseStart.acceptedStreams = plan.charity
			responseStart.backoffTrial = backoffTrial
			responseStart.now = service.now
			responseStart.observe = func(observation connectorcontract.ResponseObservation) error {
				checkpointContext, cancel := context.WithTimeout(context.WithoutCancel(parent), service.settlement)
				defer cancel()
				return service.claims.ObserveResponseHeaders(checkpointContext, handle, observation)
			}
		}
		protocolConnector := service.connectors[candidate.ConnectorType]
		if protocolConnector == nil {
			clearAdaptation()
			credential.Clear()
			attemptRequest.Clear()
			run.completeUndeliveredSynthetic(parent, service, handle, "connector unavailable")
			break
		}
		attemptContext = returnmarker.WithSource(attemptContext, returnmarker.Source{
			RequestID: accepted.ID, EndpointID: candidate.EndpointID,
			EndpointKeyID: handle.EndpointKeyID(), DonationKeyID: handle.DonationKeyID(),
		})
		attemptContext = smartbackoff.WithCharityCall(attemptContext, plan.charity)
		var backoffRules []smartbackoff.Rule
		if info, ok := dispatch.(interface{ BackoffRules() []smartbackoff.Rule }); ok {
			backoffRules = info.BackoffRules()
		}
		attemptContext = smartbackoff.WithRules(attemptContext, backoffRules)
		if service.errorScope != nil {
			attemptContext = service.errorScope(attemptContext, accepted.ID, index+1)
		}
		observability.MarkInferenceAttempt(parent, run.result.UpstreamStatus)
		result := protocolConnector.Attempt(attemptContext, connector.AttemptInput{
			Operation: attemptRequest.operation,
			Target:    dispatch.Target(), Credential: credential, Ingress: attemptRequest.chat, Embedding: attemptRequest.embedding, Image: attemptRequest.image, Decision: attemptRequest.decision, Inference: attemptRequest.inference,
			Policy: policy, Sink: sink, Observer: service.observer,
			TraceID: traceID(trace, accepted.ID), AttemptIndex: index,
		})
		clearAdaptation()
		credential.Clear()
		attemptRequest.Clear()
		if converted != nil {
			if validAttemptResult(result) {
				result = converted.complete(attemptContext, callerSink, callerIncludesUsage(request.chat), result)
			}
			converted.clear()
		}
		result.Diagnostic = diagnostic.Bound(result.Diagnostic)
		if responseStart != nil && responseStart.started {
			run.responseStarted = true
		}
		if ctxErr := executionContext.Err(); ctxErr != nil && !result.Success {
			if ctxErr == context.DeadlineExceeded && parent.Err() == nil {
				observability.MarkInferenceAttemptDeadline(parent)
			}
			if !result.Committed && !run.responseStarted && !connectorcontract.ValidOutcome(result.StreakDisposition, result.FailureOrigin) {
				result = endedExecutionResult(parent, executionContext)
			}
		}
		if !validAttemptResult(result) {
			result = connectorcontract.AttemptResult{Failure: connectorcontract.FailureInternal, Diagnostic: "invalid connector result"}
		}
		run.result, run.hasResult = result, true
		settleContext, cancel := context.WithTimeout(context.WithoutCancel(attemptContext), service.settlement)
		outcome := attemptOutcome(result)
		if candidate.ignoredSampling != 0 {
			outcome.RequestWritten = diagnostic.RequestWritten(attemptContext)
		}
		diagnostic.ProtocolComplete(attemptContext, outcome.ProtocolSuccess)
		failureFacts := diagnostic.Finish(attemptContext, result.Success, result.Committed, result.Usage.Present, result.UpstreamStatus, result.Diagnostic, string(result.FailureOrigin))
		if failureFacts != nil {
			failureFacts.ProviderReason = result.ErrorDetail.ProviderReason()
		}
		outcome.ErrorDiagnostics = diagnostic.Encode(failureFacts)
		acceptedByCharityUpstream := plan.charity && result.UpstreamStatus == http.StatusOK
		if plan.charity && responseStart != nil && responseStart.retryAfterObserved && !outcome.ProtocolSuccess {
			outcome.StreakDisposition = connectorcontract.StreakNeutral
		}
		if acceptedByCharityUpstream {
			// Key availability follows HTTP acceptance. Protocol completion and
			// the durable billing checkpoint retain their own facts.
			outcome.StreakDisposition = connectorcontract.StreakSuccess
		}
		if responseStart != nil && (responseStart.started || responseStart.upstreamStatus == http.StatusOK) {
			outcome.ResponseStarted = true
		}
		_, completionErr := service.claims.CompleteAttempt(settleContext, handle, outcome)
		cancel()
		if completionErr != nil {
			run.err = completionErr
			run.terminalBlocked = true
			break
		}
		if acceptedByCharityUpstream || run.responseStarted || result.Success || !retryable(result, plan.silentRetry) || index == len(plan.candidates)-1 {
			break
		}
		// The candidate index also counts skipped and released claims. Only
		// failures that trigger a retry should increase its delay.
		if !service.backoff.wait(executionContext, retries) {
			run.result = endedExecutionResult(parent, executionContext)
			run.hasResult = true
			break
		}
		retries++
	}
	if !run.dispatched && run.err == nil && run.failure == nil {
		if executionContext.Err() != nil {
			if errors.Is(executionContext.Err(), context.DeadlineExceeded) {
				value := platformFailure(httperr.CodeServiceUnavailable, "service unavailable")
				run.failure = &value
			}
		} else {
			value := rejectionFailure(httperr.CodeUnboundModel, "model has no usable binding", "model", "no usable model resource is available for this request")
			if plan.charity {
				value = rejectionFailure(httperr.CodeRateLimited, "charity candidates are temporarily unavailable", "model", "no usable model resource is available for this request")
			}
			if keyLimited {
				value = admissionFailure(httperr.CodeRateLimited, skipped)
			} else if skipped == requestattempt.AdmissionMixed {
				value = admissionFailure(value.code, skipped)
			}
			if value.code == httperr.CodeRateLimited {
				observability.MarkInferenceModelDenial(parent, skipped)
			}
			run.failure = &value
		}
	}
	return run
}

func observeClaimError(ctx context.Context, candidate RouteCandidate, stage string, err error) {
	cause := claim.AdmissionReason(err)
	var reason string
	var quota *claim.ModelQuotaLimit
	switch {
	case cause != requestattempt.AdmissionMixed && errors.As(err, &quota):
		requestattempt.ObserveRecheck(ctx, quota.BindingID, quota.NativeService, quota.Reason, stage)
		return
	case cause != "":
		reason = cause.RouteReason()
	case errors.Is(err, claim.ErrForbidden):
		reason = "caller_level"
	case errors.Is(err, claim.ErrCredentialUnavailable):
		reason = "credential_unavailable"
	case errors.Is(err, claim.ErrDependencyUnavailable):
		reason = "dependency_unavailable"
	case errors.Is(err, claim.ErrNotFound), errors.Is(err, claim.ErrModelUnavailable):
		reason = "unavailable"
	default:
		return
	}
	requestattempt.ObserveRecheck(ctx, candidate.BindingID, candidate.Authorization.NativeService, reason, stage)
}

func (run *attemptRun) handleDispatchFailure(parent context.Context, service *Service, handle claim.Handle, dispatchErr error) bool {
	settleContext, cancel := context.WithTimeout(context.WithoutCancel(parent), service.settlement)
	defer cancel()
	_, releaseErr := service.claims.ReleaseUndispatched(settleContext, handle)
	if releaseErr == nil {
		if errors.Is(dispatchErr, claim.ErrForbidden) || errors.Is(dispatchErr, claim.ErrModelUnavailable) {
			value := failureForError(dispatchErr, true)
			run.failure = &value
			return true
		}
		if cause := claim.AdmissionReason(dispatchErr); cause == requestattempt.AdmissionRouting || cause == requestattempt.AdmissionLedgerBusy || cause == requestattempt.AdmissionLedgerSpace {
			// This dispatch-stage path historically returns an internal error.
			// Keep the wire code and retain an earlier, actually dispatched result.
			if !run.dispatched {
				value := admissionFailure(httperr.CodeInternal, cause)
				run.failure = &value
			}
			return true
		}
		if errors.Is(dispatchErr, donationquota.ErrCapacity) {
			if !run.dispatched {
				value := failureForError(dispatchErr, true)
				run.failure = &value
			}
			return true
		}
		run.err = dispatchErr
		return true
	}
	if errors.Is(releaseErr, claim.ErrAlreadyDispatched) {
		run.dispatched = true
		result := connectorcontract.AttemptResult{Failure: connectorcontract.FailureInternal, Diagnostic: "credential unavailable"}
		run.result, run.hasResult = result, true
		_, completionErr := service.claims.CompleteAttempt(settleContext, handle, attemptOutcome(result))
		if completionErr != nil {
			run.err = completionErr
			run.terminalBlocked = true
		} else {
			run.err = dispatchErr
		}
		return false
	}
	run.err = releaseErr
	run.terminalBlocked = true
	return false
}

func (run *attemptRun) completeSynthetic(parent context.Context, service *Service, handle claim.Handle, diagnosticText string) {
	result := connectorcontract.AttemptResult{Failure: connectorcontract.FailureInternal, Diagnostic: diagnosticText}
	run.result, run.hasResult, run.dispatched = result, true, true
	settleContext, cancel := context.WithTimeout(context.WithoutCancel(parent), service.settlement)
	defer cancel()
	_, run.err = service.claims.CompleteAttempt(settleContext, handle, attemptOutcome(result))
	run.terminalBlocked = run.err != nil
}

func (run *attemptRun) completeUndeliveredSynthetic(parent context.Context, service *Service, handle claim.Handle, diagnosticText string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), service.settlement)
	revokeErr := service.claims.RevokeUndelivered(ctx, handle)
	cancel()
	run.completeSynthetic(parent, service, handle, diagnosticText)
	if revokeErr != nil {
		run.err = errors.Join(run.err, revokeErr)
		run.terminalBlocked = true
	}
}
