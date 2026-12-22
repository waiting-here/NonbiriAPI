package claim

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/requestattempt"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/internal/sessionheader"
	"github.com/waiting-here/NonbiriAPI/internal/smartbackoff"
)

const maxUnixSecond = int64(253402300799)

type Service struct {
	keyQueue     keyQueue
	completion   completionQueue
	performance  *observability.Performance
	observations *observability.Repository
	db           *sql.DB
	readDB       *sql.DB
	secrets      secret.GenerationTwoContextCodec
	accounting   Accounting
	charity      Charity
	acceptance   AcceptanceGate
	now          func() time.Time
}

func New(dependencies Dependencies) (*Service, error) {
	if dependencies.DB == nil || nilInterface(dependencies.Secrets) {
		return nil, ErrDependencyUnavailable
	}
	if dependencies.ReadDB == nil {
		dependencies.ReadDB = dependencies.DB
	}
	if dependencies.Now == nil {
		dependencies.Now = time.Now
	}
	if nilInterface(dependencies.Accounting) {
		dependencies.Accounting = nil
	}
	if nilInterface(dependencies.Charity) {
		dependencies.Charity = nil
	}
	return &Service{
		performance:  dependencies.Performance,
		observations: dependencies.Observations,
		db:           dependencies.DB,
		readDB:       dependencies.ReadDB,
		secrets:      dependencies.Secrets,
		accounting:   dependencies.Accounting,
		charity:      dependencies.Charity,
		acceptance:   dependencies.Acceptance,
		now:          dependencies.Now,
	}, nil
}

// Accept freezes one economic logical request and its maximum future ledger
// row count in the same transaction as the domain and accounting adapters.
func (s *Service) Accept(ctx context.Context, input AcceptInput) (_ Request, resultErr error) {
	if s == nil || s.db == nil || ctx == nil || !validAcceptInput(input) {
		return Request{}, ErrInvalidInput
	}
	if s.accounting == nil || s.acceptance == nil || (input.Route.IsCharity() && s.charity == nil) {
		return Request{}, ErrDependencyUnavailable
	}
	requestID, err := requestattempt.Identity(ctx, input.UserID)
	if err != nil {
		return Request{}, fmt.Errorf("claim: generate request identity: %w", err)
	}
	var at int64
	if input.CharityDecisionNow != nil {
		at = *input.CharityDecisionNow
	} else {
		at, err = s.nowUnix()
		if err != nil {
			return Request{}, err
		}
	}

	tx, finish, err := observability.BeginMeasuredTx(ctx, s.db, nil, "claim_accept")
	if err != nil {
		return Request{}, fmt.Errorf("claim: begin request acceptance: %w", err)
	}
	defer func() { finish(resultErr) }()
	if err := requireActiveUser(ctx, tx, input.UserID, at, input.Route.IsCharity()); err != nil {
		return Request{}, err
	}
	if err := s.acceptance.AuthorizeChatAcceptance(ctx, tx, input.UserID, at); err != nil {
		return Request{}, fmt.Errorf("claim: authorize chat acceptance: %w", err)
	}
	futureRows := 1
	if input.Route.IsCharity() {
		futureRows += input.AttemptLimit
	}
	rows := u128Small(uint64(futureRows))
	persist := func(callbackCtx context.Context, callbackTx *sql.Tx) error {
		if callbackCtx == nil || callbackTx == nil {
			return ErrInvariant
		}
		if _, err := callbackTx.ExecContext(callbackCtx, `INSERT INTO logical_requests(
id,user_id,route_kind,model_snapshot,state,attempt_limit,accounting_state,
account_reserved_milli,settlement_destination,ledger_rows_remaining,created_at)
VALUES(?,?,?,?,'accepted',?,'reserved',?,'user',?,?)`,
			requestID, input.UserID, input.Route, input.ModelSnapshot, input.AttemptLimit,
			input.ReservedMilli, rows, at); err != nil {
			return fmt.Errorf("claim: persist request acceptance: %w", err)
		}
		if err := s.createRequestLogTx(callbackCtx, callbackTx, requestID); err != nil {
			return err
		}
		if input.Route.IsCharity() {
			if err := s.charity.AcceptRequest(callbackCtx, callbackTx, CharityAcceptance{
				RequestID:        requestID,
				UserID:           input.UserID,
				CharityModelID:   input.CharityModelID,
				ModelSnapshot:    input.ModelSnapshot,
				ReservedMilli:    input.ReservedMilli,
				OutputTokenFloor: input.OutputTokenFloor,
				AttemptLimit:     input.AttemptLimit,
				AcceptedAt:       at,
			}); err != nil {
				return fmt.Errorf("claim: accept charity request: %w", err)
			}
		}
		return nil
	}
	if err := s.accounting.ReserveRequest(ctx, tx, RequestReservation{
		RequestID:     requestID,
		UserID:        input.UserID,
		Route:         input.Route,
		ReservedMilli: input.ReservedMilli,
		FutureRows:    uint16(futureRows),
	}, persist); err != nil {
		return Request{}, fmt.Errorf("claim: reserve request accounting: %w", err)
	}
	var persisted int
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM logical_requests WHERE id=?)`, requestID).Scan(&persisted); err != nil {
		return Request{}, fmt.Errorf("claim: verify request acceptance: %w", err)
	}
	if persisted == 0 {
		return Request{}, ErrInvariant
	}
	if err := tx.Commit(); err != nil {
		return Request{}, fmt.Errorf("claim: commit request acceptance: %w", err)
	}
	requestattempt.Handled(ctx)
	userID := input.UserID
	return Request{
		ID:                    requestID,
		UserID:                &userID,
		Route:                 input.Route,
		ModelSnapshot:         input.ModelSnapshot,
		State:                 RequestAccepted,
		AttemptLimit:          input.AttemptLimit,
		AccountingDisposition: AccountingReserved,
		ReservedMilli:         input.ReservedMilli,
		Destination:           DestinationUser,
		CreatedAt:             at,
	}, nil
}

// Claim atomically wins one attempt sequence and freezes the physical secret
// reference. It returns no credential bytes.
func (s *Service) Claim(ctx context.Context, input ClaimInput) (_ Handle, resultErr error) {
	if s == nil || s.db == nil || ctx == nil || !validClaimInput(input) {
		return Handle{}, ErrInvalidInput
	}
	committed := false
	defer func() { s.finishKeyClaim(input.queueTicket, committed) }()
	claimID, err := db.GenerateOpaqueID("clm_")
	if err != nil {
		return Handle{}, fmt.Errorf("claim: generate claim identity: %w", err)
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.db, nil, "claim_prepare")
	if err != nil {
		return Handle{}, fmt.Errorf("claim: begin claim: %w", err)
	}
	defer func() { finish(resultErr) }()
	// Use the clock after acquiring the connection for the rolling window.
	at, err := s.nowUnix()
	if err != nil {
		return Handle{}, err
	}
	var handle Handle
	if len(input.BalancedCandidates) > 0 {
		if input.Purpose == PurposeCharity {
			handle, err = s.claimBalancedTx(ctx, tx, claimID, at, input)
		} else {
			handle, err = s.claimPersonalBalancedTx(ctx, tx, claimID, at, input)
		}
	} else {
		handle, err = s.claimTx(ctx, tx, claimID, at, input)
	}
	if err != nil {
		return Handle{}, s.quotaCapacityFailure(ctx, tx, at, err, finish)
	}
	if err := tx.Commit(); err != nil {
		return Handle{}, fmt.Errorf("claim: commit claim: %w", err)
	}
	committed = true
	handle.keyWaiter = input.queueTicket
	return handle, nil
}

// ClaimDiscovery creates a zero-reservation logical request and its sole
// discovery claim in one transaction. The returned handle is the only path to
// the credential and can be consumed by a registered discoverer.
func (s *Service) ClaimDiscovery(ctx context.Context, input DiscoveryClaimInput) (Request, Handle, error) {
	if s == nil || s.db == nil || ctx == nil || input.ActorUserID <= 0 || !validDiscoveryCandidate(input.Candidate) {
		return Request{}, Handle{}, ErrInvalidInput
	}
	requestID, err := db.GenerateOpaqueID("req_")
	if err != nil {
		return Request{}, Handle{}, fmt.Errorf("claim: generate discovery request identity: %w", err)
	}
	claimID, err := db.GenerateOpaqueID("clm_")
	if err != nil {
		return Request{}, Handle{}, fmt.Errorf("claim: generate discovery claim identity: %w", err)
	}
	at, err := s.nowUnix()
	if err != nil {
		return Request{}, Handle{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Request{}, Handle{}, fmt.Errorf("claim: begin discovery claim: %w", err)
	}
	defer tx.Rollback()
	if input.Authorize != nil {
		if err := input.Authorize(ctx, tx); err != nil {
			return Request{}, Handle{}, err
		}
	}
	if err := requireActiveUser(ctx, tx, input.ActorUserID, at, false); err != nil {
		return Request{}, Handle{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO logical_requests(
id,user_id,route_kind,model_snapshot,state,attempt_limit,accounting_state,
account_reserved_milli,settlement_destination,ledger_rows_remaining,created_at)
VALUES(?,?,? ,?,'accepted',1,'none',0,'user',?,?)`,
		requestID, input.ActorUserID, RouteDiscovery, "", u128Small(0), at); err != nil {
		return Request{}, Handle{}, fmt.Errorf("claim: persist discovery request: %w", err)
	}
	if err := s.createRequestLogTx(ctx, tx, requestID); err != nil {
		return Request{}, Handle{}, err
	}
	handle, err := s.claimTx(ctx, tx, claimID, at, ClaimInput{
		discovery:   &input,
		RequestID:   requestID,
		ActorUserID: input.ActorUserID,
		AttemptSeq:  1,
		Purpose:     PurposeDiscovery,
		Candidate:   input.Candidate,
	})
	if err != nil {
		return Request{}, Handle{}, err
	}
	if err := tx.Commit(); err != nil {
		return Request{}, Handle{}, fmt.Errorf("claim: commit discovery claim: %w", err)
	}
	handle.discoveryAuthorize = input.Authorize
	userID := input.ActorUserID
	request := Request{
		ID:                    requestID,
		UserID:                &userID,
		Route:                 RouteDiscovery,
		ModelSnapshot:         "",
		State:                 RequestRunning,
		AttemptLimit:          1,
		AccountingDisposition: AccountingNone,
		Destination:           DestinationUser,
		CreatedAt:             at,
	}
	return request, handle, nil
}

func (s *Service) claimTx(ctx context.Context, tx *sql.Tx, claimID string, at int64, input ClaimInput) (Handle, error) {
	var (
		requestUserID sql.NullInt64
		routeText     string
		stateText     string
		attemptLimit  int
	)
	if err := tx.QueryRowContext(ctx, `SELECT user_id,route_kind,state,attempt_limit
FROM logical_requests WHERE id=?`, input.RequestID).Scan(&requestUserID, &routeText, &stateText, &attemptLimit); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Handle{}, ErrNotFound
		}
		return Handle{}, fmt.Errorf("claim: read logical request: %w", err)
	}
	if !requestUserID.Valid || requestUserID.Int64 != input.ActorUserID {
		return Handle{}, ErrNotFound
	}
	if RequestState(stateText) == RequestTerminal {
		return Handle{}, ErrTerminal
	}
	if input.AttemptSeq > attemptLimit || !purposeMatchesRoute(input.Purpose, RouteKind(routeText)) {
		return Handle{}, ErrConflict
	}
	if err := requireActiveUser(ctx, tx, input.ActorUserID, at, input.Purpose == PurposeCharity); err != nil {
		return Handle{}, err
	}
	var duplicate int
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(
SELECT 1 FROM dispatch_claims WHERE logical_request_id=? AND attempt_seq=?)`,
		input.RequestID, input.AttemptSeq).Scan(&duplicate); err != nil {
		return Handle{}, fmt.Errorf("claim: check attempt identity: %w", err)
	}
	if duplicate != 0 {
		return Handle{}, ErrConflict
	}

	// Authorization is the current self grant or the exact approved use, never
	// the historical destination stored beside encrypted credential bytes.
	var target authorizedTarget
	var targetErr error
	if input.Purpose == PurposeDiscovery {
		if input.discovery == nil {
			return Handle{}, ErrInvalidInput
		}
		target, targetErr = resolveDiscoveryTargetTx(ctx, tx, *input.discovery)
	} else {
		target, targetErr = resolveInferenceTargetTx(ctx, tx, input, RouteKind(routeText).Operation())
	}
	if targetErr != nil {
		return Handle{}, targetErr
	}
	if RouteKind(routeText).Operation() == connectorcontract.OperationChatCompletions && target.forceStoreFalse != input.Candidate.Policy.ForceStoreFalse {
		return Handle{}, ErrNotFound
	}

	reservation := CharityReservation{}
	donationKey := any(nil)
	receiverUser := any(nil)
	streakGeneration := any(nil)
	donorState := RewardNotApplicable
	if input.Purpose == PurposeCharity {
		if s.charity == nil {
			return Handle{}, ErrDependencyUnavailable
		}
		var err error
		reservation, err = s.charity.Claim(ctx, tx, CharityClaimInput{
			Authorization:    input.Candidate.Authorization,
			RequestID:        input.RequestID,
			ClaimID:          claimID,
			ActorUserID:      input.ActorUserID,
			AttemptSeq:       input.AttemptSeq,
			DonationKeyID:    input.DonationKeyID,
			EndpointID:       target.grant.EndpointID,
			EndpointKeyID:    input.Candidate.EndpointKeyID,
			UpstreamModelID:  input.Candidate.UpstreamModelID,
			ClaimedAt:        at,
			OutputTokenFloor: input.OutputTokenFloor,
		})
		if err != nil {
			return Handle{}, fmt.Errorf("claim: reserve charity attempt: %w", err)
		}
		if !validCharityReservation(reservation, input.DonationKeyID) {
			return Handle{}, ErrInvariant
		}
		donationKey = reservation.DonationKeyID
		receiverUser = reservation.ReceiverUserID
		streakGeneration = reservation.StreakGeneration
		donorState = RewardPending
	}
	if input.Candidate.EndpointKeyID > 0 {
		if err := s.checkKeyLimitsTx(ctx, tx, input, at); err != nil {
			return Handle{}, err
		}
	}
	var endpointKeyID any
	if input.Candidate.EndpointKeyID > 0 {
		endpointKeyID = input.Candidate.EndpointKeyID
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO dispatch_claims(
id,logical_request_id,attempt_seq,purpose,endpoint_key_id,secret_ref_id,donation_key_id,
streak_generation,claim_now,state,frozen_price_milli,frozen_reward_milli,receiver_user_id,
reserved_price_milli,reserved_calls,reserved_tokens,donor_reward_state,reserved_input_tokens,reserved_output_tokens)
VALUES(?,?,?,?,?,?,?,?,?,'claimed',?,?,?,?,?,?,?,?,?)`,
		claimID, input.RequestID, input.AttemptSeq, input.Purpose, endpointKeyID,
		target.grant.SecretRefID, donationKey, streakGeneration, at, reservation.FrozenPriceMilli,
		reservation.FrozenRewardMilli, receiverUser, reservation.ReservedPriceMilli,
		reservation.ReservedCalls, reservation.ReservedTokens, donorState, reservation.ReservedInputTokens, reservation.ReservedOutputTokens); err != nil {
		return Handle{}, fmt.Errorf("claim: persist dispatch claim: %w", err)
	}
	if input.Purpose == PurposeDiscovery {
		if err := persistDiscoveryTargetTx(ctx, tx, claimID, *input.discovery, target); err != nil {
			return Handle{}, err
		}
	} else if err := persistInferenceTargetTx(ctx, tx, claimID, input, target); err != nil {
		return Handle{}, err
	}
	if input.Purpose == PurposeCharity {
		if err := reserveServiceHealthTx(ctx, tx, claimID, at); err != nil {
			return Handle{}, err
		}
		if err := donationquota.Reserve(ctx, tx, claimID, at); err != nil {
			return Handle{}, fmt.Errorf("claim: reserve recurring limits: %w", err)
		}
		if err := reserveCharityDispatchTx(ctx, tx, claimID, input, target.grant.SecretRefID, target.grant.CanonicalBaseURL, at); err != nil {
			return Handle{}, err
		}
	} else if input.PersonalModelID > 0 {
		if err := reservePersonalDispatchTx(ctx, tx, claimID, input, target.grant.SecretRefID, target.grant.CanonicalBaseURL, at); err != nil {
			return Handle{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE logical_requests SET state='running'
WHERE id=? AND state='accepted'`, input.RequestID); err != nil {
		return Handle{}, fmt.Errorf("claim: mark request running: %w", err)
	}
	if err := s.ensureRequestLogTx(ctx, tx, input.RequestID); err != nil {
		return Handle{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE request_logs
SET endpoint_key_id=?,upstream_model_id=?,endpoint_base_url=?
WHERE logical_request_id=?`, endpointKeyID, input.Candidate.UpstreamModelID,
		target.grant.CanonicalBaseURL, input.RequestID); err != nil {
		return Handle{}, fmt.Errorf("claim: freeze request log target: %w", err)
	}
	candidate := input.Candidate
	candidate.Policy.ForceStoreFalse = RouteKind(routeText).Operation() == connectorcontract.OperationChatCompletions && target.forceStoreFalse
	return Handle{
		claimID:       claimID,
		requestID:     input.RequestID,
		attemptSeq:    input.AttemptSeq,
		purpose:       input.Purpose,
		candidate:     candidate,
		donationKeyID: input.DonationKeyID,
	}, nil
}

// TakeForDispatch commits claimed -> dispatched before it decrypts the
// credential. Consequently, no connector can receive a usable credential
// while the database still describes an undispatched attempt.
func (s *Service) TakeForDispatch(ctx context.Context, handle Handle) (_ *Dispatch, resultErr error) {
	if s == nil || s.db == nil || ctx == nil || !validHandle(handle) {
		return nil, ErrInvalidInput
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, s.db, nil, "claim_dispatch")
	if err != nil {
		return nil, fmt.Errorf("claim: begin dispatch: %w", err)
	}
	defer func() { finish(resultErr) }()
	if handle.discoveryAuthorize != nil {
		if handle.purpose != PurposeDiscovery {
			return nil, ErrInvalidInput
		}
		if err := handle.discoveryAuthorize(ctx, tx); err != nil {
			return nil, err
		}
	}
	at, err := s.nowUnix()
	if err != nil {
		return nil, err
	}
	var (
		stateText     string
		requestID     string
		attemptSeq    int
		purposeText   string
		contextID     []byte
		encrypted     []byte
		connectorText string
		baseURL       string
		loggedModel   string
		requestRoute  string
		callerID      sql.NullInt64
	)
	if err := tx.QueryRowContext(ctx, `SELECT c.state,c.logical_request_id,c.attempt_seq,c.purpose,
s.context_id,s.encrypted_secret,t.wire_type,t.canonical_base_url,
COALESCE(l.upstream_model_id,''),lr.route_kind,lr.user_id
FROM dispatch_claims c
JOIN endpoint_key_secrets s ON s.id=c.secret_ref_id
JOIN dispatch_claim_targets t ON t.claim_id=c.id
LEFT JOIN request_logs l ON l.logical_request_id=c.logical_request_id
JOIN logical_requests lr ON lr.id=c.logical_request_id
WHERE c.id=?`, handle.claimID).Scan(&stateText, &requestID, &attemptSeq, &purposeText,
		&contextID, &encrypted, &connectorText, &baseURL, &loggedModel, &requestRoute, &callerID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("claim: read dispatch claim: %w", err)
	}
	if requestID != handle.requestID || attemptSeq != handle.attemptSeq || Purpose(purposeText) != handle.purpose ||
		connectorcontract.Type(connectorText) != handle.candidate.ConnectorType ||
		baseURL != handle.candidate.CanonicalBaseURL || loggedModel != handle.candidate.UpstreamModelID {
		clear(contextID)
		clear(encrypted)
		return nil, ErrConflict
	}
	switch ClaimState(stateText) {
	case StateClaimed:
	case StateDispatched:
		clear(contextID)
		clear(encrypted)
		return nil, ErrAlreadyDispatched
	case StateCommitted, StateReleased:
		clear(contextID)
		clear(encrypted)
		return nil, ErrTerminal
	default:
		clear(contextID)
		clear(encrypted)
		return nil, ErrInvariant
	}
	target, err := revalidateDispatchTargetTx(ctx, tx, handle.claimID, at)
	if err != nil {
		clear(contextID)
		clear(encrypted)
		return nil, err
	}
	if RouteKind(requestRoute).Operation() == connectorcontract.OperationChatCompletions &&
		target.forceStoreFalse != handle.candidate.Policy.ForceStoreFalse {
		clear(contextID)
		clear(encrypted)
		return nil, ErrNotFound
	}
	var managedHeaders http.Header
	backoff := smartbackoff.Dispatch{}
	if RouteKind(requestRoute).IsCharity() {
		if !callerID.Valid {
			clear(contextID)
			clear(encrypted)
			return nil, ErrNotFound
		}
		if s.charity == nil {
			clear(contextID)
			clear(encrypted)
			return nil, ErrDependencyUnavailable
		}
		if err := s.charity.PrepareDispatch(ctx, tx, CharityDispatch{
			RequestID: requestID, ClaimID: handle.claimID, ActorUserID: callerID.Int64, DispatchedAt: at,
		}); err != nil {
			clear(contextID)
			clear(encrypted)
			return nil, s.quotaCapacityFailure(ctx, tx, at, err, nil)
		}
		var backoffErr error
		backoff, backoffErr = smartbackoff.Prepare(ctx, tx, handle.donationKeyID, handle.claimID, at)
		if backoffErr != nil {
			clear(contextID)
			clear(encrypted)
			if errors.Is(backoffErr, smartbackoff.ErrUnavailable) {
				return nil, requestattempt.AdmissionCooldown.Wrap(ErrKeyRateLimited)
			}
			return nil, backoffErr
		}
		if provider, ok := s.charity.(CharitySessionHeaders); ok {
			managedHeaders, err = provider.SessionHeaders(ctx, tx, CharityDispatch{RequestID: requestID, ClaimID: handle.claimID, ActorUserID: callerID.Int64, DispatchedAt: at})
			if err != nil {
				clear(contextID)
				clear(encrypted)
				return nil, err
			}
		}
		if err := markRoutingDispatchTx(ctx, tx, handle.claimID, at); err != nil {
			clear(contextID)
			clear(encrypted)
			return nil, err
		}
	} else if handle.purpose == PurposeSelf || handle.purpose == PurposeDebugLive {
		if err := markPersonalDispatchTx(ctx, tx, handle.claimID, at); err != nil {
			clear(contextID)
			clear(encrypted)
			return nil, err
		}
		managedHeaders, err = personalSessionHeadersTx(ctx, tx, handle.claimID, requestID, callerID.Int64, at)
		if err != nil {
			clear(contextID)
			clear(encrypted)
			return nil, err
		}
	}
	result, err := tx.ExecContext(ctx, `UPDATE dispatch_claims
SET state='dispatched',dispatched_at=? WHERE id=? AND state='claimed'`, at, handle.claimID)
	if err != nil {
		clear(contextID)
		clear(encrypted)
		return nil, fmt.Errorf("claim: persist dispatch marker: %w", err)
	}
	if affected, err := result.RowsAffected(); err != nil || affected != 1 {
		clear(contextID)
		clear(encrypted)
		if err != nil {
			return nil, fmt.Errorf("claim: verify dispatch marker: %w", err)
		}
		return nil, ErrConflict
	}
	if err := tx.Commit(); err != nil {
		clear(contextID)
		clear(encrypted)
		return nil, fmt.Errorf("claim: commit dispatch marker: %w", err)
	}
	finish(nil)
	s.finishKeyHandoff(handle)
	if err := ctx.Err(); err != nil {
		clear(contextID)
		clear(encrypted)
		return nil, errors.Join(fmt.Errorf("%w: %w", ErrCredentialUnavailable, err), revokeAfterCredentialFailure(s, handle))
	}
	credentialContext, err := secret.NewGenerationTwoEndpointKeyContext(contextID)
	clear(contextID)
	if err != nil {
		clear(encrypted)
		return nil, errors.Join(ErrCredentialUnavailable, revokeAfterCredentialFailure(s, handle))
	}
	plaintext, err := s.secrets.OpenForGenerationTwoContext(string(encrypted), credentialContext)
	if err != nil {
		clear(encrypted)
		clear(plaintext)
		return nil, errors.Join(ErrCredentialUnavailable, revokeAfterCredentialFailure(s, handle))
	}
	credential := connectorcontract.NewShortLivedSecret(plaintext, encrypted)
	var sent func()
	if len(managedHeaders) > 0 {
		scope := sessionheader.Personal
		if RouteKind(requestRoute).IsCharity() {
			scope = sessionheader.Charity
		}
		var once sync.Once
		sent = func() {
			once.Do(func() {
				checkpoint, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				defer cancel()
				// A failed cache checkpoint may shorten reuse; it cannot change billing.
				_ = scope.MarkSent(checkpoint, s.db, requestID)
			})
		}
	}
	return &Dispatch{
		managedHeaders: managedHeaders, onRequestSent: sent, backoff: backoff,
		handle:       handle,
		dispatchedAt: at,
		credential:   credential,
	}, nil
}

// createRequestLogTx is used when acceptance has just created the request.
func (s *Service) createRequestLogTx(ctx context.Context, tx *sql.Tx, requestID string) error {
	result, err := tx.ExecContext(ctx, `INSERT INTO request_logs(
logical_request_id,user_id,model,route_kind,started_at,requested_streaming,automatic_actions,ignored_sampling)
SELECT r.id,r.user_id,r.model_snapshot,r.route_kind,r.created_at,?,0,?
FROM logical_requests r JOIN users u ON u.id=r.user_id WHERE r.id=?
ON CONFLICT(logical_request_id) DO NOTHING`, requestattempt.RequestedStreaming(ctx), requestattempt.InitialIgnoredSampling(ctx), requestID)
	if err != nil {
		return fmt.Errorf("claim: ensure request log: %w", err)
	}
	created, err := result.RowsAffected()
	if err != nil {
		return err
	}
	_, hasSource := observability.SourceFromContext(ctx)
	if created != 0 && (s.observations == nil || !hasSource) {
		return nil
	}
	found, err := s.completeRequestLogSourceTx(ctx, tx, requestID)
	if err != nil {
		return err
	}
	if !found {
		return ErrNotFound
	}
	return nil
}

func (s *Service) ensureRequestLogTx(ctx context.Context, tx *sql.Tx, requestID string) error {
	found, err := s.completeRequestLogSourceTx(ctx, tx, requestID)
	if err != nil || found {
		return err
	}
	return s.createRequestLogTx(ctx, tx, requestID)
}

// A retained root and its source are read in this transaction. Classified
// sources are immutable; absent sources and unclassified facts still need the
// ordinary backfill, including when the live user has already been deleted.
func (s *Service) completeRequestLogSourceTx(ctx context.Context, tx *sql.Tx, requestID string) (bool, error) {
	_, hasSource := observability.SourceFromContext(ctx)
	if s.observations == nil || !hasSource {
		var exists int
		err := tx.QueryRowContext(ctx, "SELECT 1 FROM request_logs WHERE logical_request_id=?", requestID).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return err == nil, err
	}
	var user sql.NullInt64
	var route RouteKind
	var at int64
	var sourceKind sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT l.origin_user_id,l.route_kind,l.started_at,s.kind
FROM request_logs l LEFT JOIN request_source_facts s ON s.request_log_id=l.id
WHERE l.logical_request_id=?`, requestID).Scan(&user, &route, &at, &sourceKind)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !user.Valid || sourceKind.Valid && sourceKind.String != "unclassified" {
		return true, nil
	}
	kind := "unclassified"
	if route.IsSelf() {
		kind = "self"
	} else if route.IsCharity() {
		kind = "charity"
	} else if route == RouteDiscovery {
		kind = "discovery"
	}
	return true, s.observations.RecordSourceTx(ctx, tx, requestID, user.Int64, kind, at)
}

func requireActiveUser(ctx context.Context, tx *sql.Tx, userID, at int64, charity bool) error {
	var active int
	query := `SELECT EXISTS(SELECT 1 FROM users
WHERE id=? AND NOT EXISTS(SELECT 1 FROM discord_frozen_users df WHERE df.user_id=users.id) AND (is_banned=0 OR (banned_until IS NOT NULL AND banned_until<=?)))`
	args := []any{userID, at}
	if charity {
		query = `SELECT EXISTS(SELECT 1 FROM users
WHERE id=? AND NOT EXISTS(SELECT 1 FROM discord_frozen_users df WHERE df.user_id=users.id) AND (is_banned=0 OR (banned_until IS NOT NULL AND banned_until<=?))
AND (charity_suspended_until IS NULL OR charity_suspended_until<=?))`
		args = append(args, at)
	}
	if err := tx.QueryRowContext(ctx, query, args...).Scan(&active); err != nil {
		return fmt.Errorf("claim: revalidate account: %w", err)
	}
	if active == 0 {
		return ErrNotFound
	}
	return nil
}

func validAcceptInput(input AcceptInput) bool {
	if input.UserID <= 0 || input.AttemptLimit < 1 || input.AttemptLimit > MaxAttempts ||
		input.ReservedMilli < 0 || input.ReservedMilli > MaxMoneyMilli || input.OutputTokenFloor < 0 || input.OutputTokenFloor > 2147483647 ||
		!validBoundedText(input.ModelSnapshot, MaxModelSnapshotBytes, true) {
		return false
	}
	switch {
	case input.Route.IsSelf():
		return input.CharityModelID == 0 && input.CharityDecisionNow == nil && input.OutputTokenFloor == 0
	case input.Route.IsCharity():
		return input.CharityModelID > 0 && input.CharityDecisionNow != nil &&
			*input.CharityDecisionNow >= 0 && *input.CharityDecisionNow <= maxUnixSecond
	default:
		return false
	}
}

func validClaimInput(input ClaimInput) bool {
	if !db.ValidateOpaqueID(input.RequestID, "req_") || input.ActorUserID <= 0 ||
		input.AttemptSeq < 1 || input.AttemptSeq > MaxAttempts || input.OutputTokenFloor < 0 || input.OutputTokenFloor > 2147483647 {
		return false
	}
	balanced := len(input.BalancedCandidates) > 0
	if input.PersonalModelID < 0 || (input.Purpose == PurposeCharity && input.PersonalModelID != 0) ||
		(input.Purpose != PurposeCharity && input.OutputTokenFloor != 0) {
		return false
	}
	if balanced {
		if len(input.BalancedCandidates) > MaxAttempts || input.DonationKeyID != 0 ||
			(input.Purpose != PurposeCharity && input.PersonalModelID == 0) {
			return false
		}
		for _, candidate := range input.BalancedCandidates {
			if !validCandidate(candidate.Candidate) || candidate.OutputTokenFloor < 0 || candidate.OutputTokenFloor > 2147483647 ||
				(input.Purpose == PurposeCharity && candidate.DonationKeyID <= 0) ||
				(input.Purpose != PurposeCharity && (candidate.DonationKeyID != 0 || candidate.OutputTokenFloor != 0)) {
				return false
			}
		}
	} else if !validCandidate(input.Candidate) {
		return false
	}
	switch input.Purpose {
	case PurposeSelf, PurposeDebugLive:
		return input.DonationKeyID == 0
	case PurposeCharity:
		return balanced || input.DonationKeyID > 0
	default:
		return false
	}
}

func validCandidate(candidate Candidate) bool {
	return candidate.IgnoredSampling&^connectorcontract.SamplingAll == 0 && validCandidateIdentity(candidate) && validModelID(candidate.UpstreamModelID)
}

func validDiscoveryCandidate(candidate Candidate) bool {
	return candidate.IgnoredSampling == 0 && candidate.EndpointID >= 0 && candidate.EndpointKeyID >= 0 &&
		(candidate.EndpointID == 0) == (candidate.EndpointKeyID == 0) && candidate.ConnectorType.Valid() &&
		len(candidate.CanonicalBaseURL) > 0 && len(candidate.CanonicalBaseURL) <= MaxBaseURLBytes && candidate.UpstreamModelID == ""
}

func validCandidateIdentity(candidate Candidate) bool {
	if candidate.EndpointID <= 0 || candidate.EndpointKeyID <= 0 ||
		len(candidate.CanonicalBaseURL) < 1 || len(candidate.CanonicalBaseURL) > MaxBaseURLBytes {
		return false
	}
	return candidate.ConnectorType.Valid()
}

func validHandle(handle Handle) bool {
	if !db.ValidateOpaqueID(handle.claimID, "clm_") || !db.ValidateOpaqueID(handle.requestID, "req_") ||
		handle.attemptSeq < 1 || handle.attemptSeq > MaxAttempts {
		return false
	}
	if handle.purpose == PurposeDiscovery {
		return validDiscoveryCandidate(handle.candidate)
	}
	return (handle.purpose == PurposeSelf || handle.purpose == PurposeCharity || handle.purpose == PurposeDebugLive) &&
		validCandidate(handle.candidate)
}

func purposeMatchesRoute(purpose Purpose, route RouteKind) bool {
	switch purpose {
	case PurposeSelf, PurposeDebugLive:
		return route.IsSelf()
	case PurposeCharity:
		return route.IsCharity()
	case PurposeDiscovery:
		return route == RouteDiscovery
	default:
		return false
	}
}

func validCharityReservation(value CharityReservation, expectedDonationKeyID int64) bool {
	vector := donationquota.TokenVector{Total: value.ReservedTokens, Input: value.ReservedInputTokens, Output: value.ReservedOutputTokens}
	return value.DonationKeyID == expectedDonationKeyID && value.DonationKeyID > 0 &&
		value.StreakGeneration > 0 && value.ReceiverUserID > 0 &&
		validMoney(value.FrozenPriceMilli) && validMoney(value.FrozenRewardMilli) &&
		validMoney(value.ReservedPriceMilli) && value.ReservedCalls >= 0 && value.ReservedCalls <= 1 &&
		vector.Valid()
}

func validMoney(value int64) bool { return value >= 0 && value <= MaxMoneyMilli }

func validModelID(value string) bool {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) < 1 || utf8.RuneCountInString(value) > MaxUpstreamModelRunes {
		return false
	}
	first, _ := utf8.DecodeRuneInString(value)
	last, _ := utf8.DecodeLastRuneInString(value)
	if unicode.IsSpace(first) || unicode.IsSpace(last) {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || r == 0x7f {
			return false
		}
	}
	return true
}

func validBoundedText(value string, maxBytes int, allowEmpty bool) bool {
	return utf8.ValidString(value) && len(value) <= maxBytes && (allowEmpty || value != "")
}

func u128Small(value uint64) []byte {
	out := make([]byte, 16)
	for index := len(out) - 1; index >= 0 && value != 0; index-- {
		out[index] = byte(value)
		value >>= 8
	}
	return out
}

func (s *Service) nowUnix() (int64, error) {
	if s == nil || s.now == nil {
		return 0, ErrDependencyUnavailable
	}
	at := s.now().Unix()
	if at < 0 || at > maxUnixSecond {
		return 0, ErrInvalidInput
	}
	return at, nil
}

func nilInterface(value any) bool {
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
