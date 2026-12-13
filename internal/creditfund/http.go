package creditfund

import (
	"context"
	"errors"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
)

// ServeAdmin is registered only on the administrative host. Both methods
// recheck the actor's current privileges in the same transaction as the work.
func (s *Service) ServeAdmin(w http.ResponseWriter, r *http.Request, actor int64) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.RawQuery != "" {
		respond(w, nil, ErrInvalid)
		return
	}
	switch r.Method {
	case http.MethodGet:
		if !httpapi.NoBody(r) {
			respond(w, nil, ErrInvalid)
			return
		}
		out, err := s.Status(r.Context(), actor)
		respond(w, out, err)
	case http.MethodPost:
		keys := r.Header.Values("Idempotency-Key")
		if len(keys) != 1 {
			respond(w, nil, ErrInvalid)
			return
		}
		var c Change
		_, err := httpapi.ReadJSON(w, r, &c, httpapi.BodyOptions{MaxBytes: 8192, Validate: strictjson.ValidateObject})
		if err != nil {
			respond(w, nil, ErrInvalid)
			return
		}
		out, err := s.Change(r.Context(), actor, keys[0], c)
		respond(w, out, err)
	default:
		respond(w, nil, ErrInvalid)
	}
}

func respond(w http.ResponseWriter, value any, err error) {
	if err == nil {
		httperr.WriteJSON(w, http.StatusOK, value)
		return
	}
	code, message := httperr.CodeServiceUnavailable, "Platform credits are temporarily unavailable."
	switch {
	case errors.Is(err, ErrInvalid):
		code, message = httperr.CodeInvalidRequest, "Check the amount, credit type and reason."
	case errors.Is(err, ErrConflict):
		code, message = httperr.CodeRefreshRequired, "Review the latest platform settings and balances."
	case errors.Is(err, ErrInsufficient):
		code, message = httperr.CodeInsufficientCredits, "Check the available pool balance, fund limit and reserved awards."
	case errors.Is(err, authz.ErrMFARequired):
		code, message = httperr.CodeMFARequired, "MFA verification is required."
	case errors.Is(err, authz.ErrUnauthorized):
		code, message = httperr.CodeUnauthorized, "Sign in to manage platform credits."
	case errors.Is(err, authz.ErrForbidden):
		code, message = httperr.CodeForbidden, "Platform credits require administrator access."
	case errors.Is(err, context.Canceled):
		return
	}
	httperr.WriteError(w, httperr.New(code, message))
}
