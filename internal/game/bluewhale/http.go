package bluewhale

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/game/ranking"
	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func (s *Service) registerRoutes(r host.Registrars) error {
	if err := r.User.RegisterUserRoute("POST", "/api/games/bluewhale/sessions", func(w http.ResponseWriter, request *http.Request, p resources.UserPrincipal) {
		var body struct {
			Mode      string                    `json:"mode"`
			Challenge httpapi.RequestField[int] `json:"challenge"`
		}
		if !decode(w, request, &body) {
			return
		}
		keys := request.Header.Values("Idempotency-Key")
		if len(keys) != 1 {
			respond(w, nil, ErrInvalid)
			return
		}
		v, err := s.StartChallenge(request.Context(), p.UserID, body.Mode, body.Challenge.Value, keys[0])
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.Continuation.RegisterContinuationUserRoute("GET", "/api/games/bluewhale/state", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		v, err := s.stateWithPending(request.Context(), Identity{UserID: p.UserID, SessionBinding: p.SessionBinding}, request.URL.Query().Get("pending_id"))
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.User.RegisterUserRoute("GET", "/api/games/bluewhale/rule-closures", func(w http.ResponseWriter, request *http.Request, p resources.UserPrincipal) {
		q := request.URL.Query()
		if len(q["cursor"]) > 1 {
			respond(w, nil, ErrInvalid)
			return
		}
		v, err := s.RuleClosures(request.Context(), p.UserID, q.Get("cursor"))
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.User.RegisterUserRoute("GET", "/api/games/bluewhale/leaderboard", func(w http.ResponseWriter, request *http.Request, p resources.UserPrincipal) {
		q := request.URL.Query()
		if len(q["mode"]) > 1 || len(q["challenge"]) > 1 || len(q["window"]) > 1 {
			respond(w, nil, ErrInvalid)
			return
		}
		v, err := s.Leaderboard(request.Context(), p.UserID, q.Get("mode"), q.Get("challenge"), q.Get("window"))
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.Continuation.RegisterContinuationUserRoute("GET", "/api/games/bluewhale/session", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		v, err := s.Read(request.Context(), Identity{UserID: p.UserID, SessionBinding: p.SessionBinding})
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.Continuation.RegisterContinuationUserRoute("POST", "/api/games/bluewhale/sessions/{id}/abandon", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		var body struct{}
		if !decode(w, request, &body) {
			return
		}
		identity, ok := segmentIdentity(w, request, p)
		if !ok {
			return
		}
		v, err := s.Abandon(request.Context(), identity, request.PathValue("id"))
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.Continuation.RegisterContinuationUserRoute("POST", "/api/games/bluewhale/sessions/{id}/checkpoint", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		body, err := httpapi.ReadBody(w, request, httpapi.BodyOptions{MaxBytes: replay.MaxBodyBytes})
		if err != nil {
			respond(w, nil, err)
			return
		}
		identity, ok := segmentIdentity(w, request, p)
		if !ok {
			return
		}
		v, err := s.Checkpoint(request.Context(), identity, request.PathValue("id"), body)
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.Continuation.RegisterContinuationUserRoute("POST", "/api/games/bluewhale/sessions/{id}/seal", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		body, err := httpapi.ReadBody(w, request, httpapi.BodyOptions{MaxBytes: replay.MaxBodyBytes})
		if err != nil {
			respond(w, nil, err)
			return
		}
		identity, ok := segmentIdentity(w, request, p)
		if !ok {
			return
		}
		v, err := s.Seal(request.Context(), identity, request.PathValue("id"), body)
		respond(w, v, err)
	}); err != nil {
		return err
	}
	if err := r.Continuation.RegisterContinuationUserRoute("POST", "/api/games/bluewhale/sessions/{id}/resume", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		raw, err := httpapi.ReadBody(w, request, httpapi.BodyOptions{MaxBytes: 65536})
		if err == nil && len(bytes.TrimSpace(raw)) > 0 {
			var body struct{}
			err = httpapi.DecodeJSON(raw, &body)
		}
		if err != nil {
			if errors.Is(err, httpapi.ErrTooLarge) {
				httperr.WriteError(w, httperr.New(httperr.CodePayloadTooLarge, "request body is too large"))
			} else {
				respond(w, nil, ErrInvalid)
			}
			return
		}
		keys := request.Header.Values("Idempotency-Key")
		if len(keys) != 1 {
			respond(w, nil, ErrInvalid)
			return
		}
		identity, ok := segmentIdentity(w, request, p)
		if !ok {
			return
		}
		v, err := s.Resume(request.Context(), identity, request.PathValue("id"), keys[0])
		respond(w, v, err)
	}); err != nil {
		return err
	}
	return r.Continuation.RegisterContinuationUserRoute("POST", "/api/games/bluewhale/sessions/{id}/finish", func(w http.ResponseWriter, request *http.Request, p resources.ContinuationUserPrincipal) {
		body, err := httpapi.ReadBody(w, request, httpapi.BodyOptions{MaxBytes: replay.MaxBodyBytes})
		if err != nil {
			respond(w, nil, err)
			return
		}
		identity, ok := segmentIdentity(w, request, p)
		if !ok {
			return
		}
		v, err := s.Finish(request.Context(), identity, request.PathValue("id"), body)
		respond(w, v, err)
	})
}

// Missing segment denotes the original recording, including pre-upgrade games.
func segmentIdentity(w http.ResponseWriter, r *http.Request, p resources.ContinuationUserPrincipal) (Identity, bool) {
	n := 0
	if raw, ok := r.URL.Query()["segment"]; ok {
		var err error
		n, err = strconv.Atoi(raw[0])
		if len(raw) != 1 || err != nil || n < 0 {
			respond(w, nil, ErrInvalid)
			return Identity{}, false
		}
	}
	return Identity{UserID: p.UserID, SessionBinding: p.SessionBinding, Segment: &n}, true
}
func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	body, err := httpapi.ReadBody(w, r, httpapi.BodyOptions{MaxBytes: 65536})
	if err == nil {
		err = httpapi.DecodeJSON(body, dst)
	}
	if err != nil {
		if errors.Is(err, httpapi.ErrTooLarge) {
			httperr.WriteError(w, httperr.New(httperr.CodePayloadTooLarge, "request body is too large"))
		} else {
			respond(w, nil, ErrInvalid)
		}
		return false
	}
	return true
}
func respond(w http.ResponseWriter, value any, err error) {
	if err != nil {
		code, message := httperr.CodeInternal, "request failed"
		switch {
		case errors.Is(err, httpapi.ErrTooLarge):
			code, message = httperr.CodePayloadTooLarge, "request body is too large"
		case errors.Is(err, replay.ErrBusy):
			code, message = httperr.CodeRateLimited, "game verification is busy"
		case errors.Is(err, authz.ErrMFARequired):
			code, message = httperr.CodeMFARequired, "MFA verification is required"
		case errors.Is(err, ErrInvalid), errors.Is(err, httpapi.ErrInvalid), errors.Is(err, replay.ErrInvalid):
			code, message = httperr.CodeInvalidRequest, "invalid request"
		case errors.Is(err, ErrConflict), errors.Is(err, idempotency.ErrConflict), errors.Is(err, idempotency.ErrInProgress):
			code, message = httperr.CodeConflict, "refresh the current game"
		case errors.Is(err, ErrNotFound):
			code, message = httperr.CodeNotFound, "game not found"
		case errors.Is(err, ErrDisabled):
			code, message = httperr.CodeFeatureDisabled, "game is disabled"
		case errors.Is(err, resources.ErrUnauthorized):
			code, message = httperr.CodeUnauthorized, "authentication required"
		case errors.Is(err, resources.ErrForbidden), errors.Is(err, game.ErrUserDeleting):
			code, message = httperr.CodeForbidden, "forbidden"
		case errors.Is(err, resources.ErrMaintenance), errors.Is(err, maintenance.ErrContinuationDenied):
			code, message = httperr.CodeMaintenance, "maintenance mode"
		case errors.Is(err, ledger.ErrInsufficientBalance):
			code, message = httperr.CodeInsufficientCredits, "insufficient credits"
		case errors.Is(err, game.ErrStartRateLimited):
			code, message = httperr.CodeRateLimited, "game start rate limit exceeded"
		case errors.Is(err, context.DeadlineExceeded), errors.Is(err, ErrUnavailable), errors.Is(err, ranking.ErrCatchingUp), errors.Is(err, ledger.ErrCapacityExhausted), errors.Is(err, ledger.ErrRetryable):
			code, message = httperr.CodeServiceUnavailable, "temporarily unavailable"
		}
		httperr.WriteError(w, httperr.New(code, message))
		return
	}
	body, err := json.Marshal(value)
	if err != nil {
		httperr.WriteError(w, httperr.New(httperr.CodeInternal, "request failed"))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}
