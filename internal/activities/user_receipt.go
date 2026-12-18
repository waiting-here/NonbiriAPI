package activities

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
)

func validClaimDay(day string) bool {
	_, err := time.Parse(time.DateOnly, day)
	return err == nil
}

// The original empty POST and its digest are still supported. A nonempty
// request must name the site day the user saw before choosing to claim.
func readWelfareClaim(w http.ResponseWriter, r *http.Request) *controlAction[string] {
	if !requireEmptyQuery(w, r) {
		return nil
	}
	key, ok := requireIdempotencyKey(w, r)
	if !ok {
		return nil
	}
	action := &controlAction[string]{mutation: ControlMutation{IdempotencyKey: key, Method: http.MethodPost, Route: routeWelfareClaims}}
	if r.Body == nil || r.Body == http.NoBody {
		return action
	}
	raw, err := httpapi.ReadBody(w, r, httpapi.BodyOptions{MaxBytes: idempotency.MaxControlBodyBytes})
	if err != nil {
		if errors.Is(err, httpapi.ErrTooLarge) {
			httperr.WriteError(w, httperr.New(httperr.CodePayloadTooLarge, "request body is too large"))
		} else {
			writeActivitiesError(w, ErrInvalidRequest)
		}
		return nil
	}
	if len(raw) == 0 {
		return action
	}
	defer clear(raw)
	var body struct {
		ExpectedSiteDay string `json:"expected_site_day"`
	}
	if strictjson.ValidateObject(raw) != nil || httpapi.DecodeJSON(raw, &body) != nil || !validClaimDay(body.ExpectedSiteDay) {
		writeActivitiesError(w, ErrInvalidRequest)
		return nil
	}
	action.input = body.ExpectedSiteDay
	action.mutation.CanonicalBody, err = idempotency.CanonicalJSON(body)
	if err != nil {
		writeActivitiesError(w, ErrInvalidRequest)
		return nil
	}
	return action
}

func userReceiptHandler[T any](service *Service, read func(http.ResponseWriter, *http.Request) *controlAction[T]) AuthorizedUserHandler {
	return func(w http.ResponseWriter, r *http.Request, principal UserPrincipal) {
		action := read(w, r)
		if action == nil {
			return
		}
		result, err := service.repository.userActivityReceipt(r.Context(), principal.UserID, action.mutation)
		if err != nil {
			writeActivitiesError(w, err)
			return
		}
		writeActivitiesJSON(w, http.StatusOK, result)
	}
}

func (r *Repository) userActivityReceipt(ctx context.Context, userID int64, mutation ControlMutation) (map[string]string, error) {
	tx, err := r.beginUserRead(ctx, userID)
	if err != nil {
		return nil, err
	}
	committed := false
	defer finishTx(tx, &committed)
	now, err := r.decisionNow()
	if err != nil {
		return nil, err
	}
	input, err := controlReceiptInput("user", userID, mutation, now)
	if err != nil {
		return nil, err
	}
	body, applied, err := idempotency.ControlResponse(ctx, tx, input)
	if errors.Is(err, idempotency.ErrConflict) || errors.Is(err, idempotency.ErrInProgress) {
		return nil, ErrConflict
	}
	if err != nil {
		return nil, classifyDatabaseError("read participant receipt", err)
	}
	if err := commitTx(tx, &committed); err != nil {
		return nil, err
	}
	if !applied {
		return map[string]string{"status": "not_recorded"}, nil
	}
	// Never substitute the live balance or a subsequent entry for this result.
	switch mutation.Route {
	case routeWelfareClaims:
		var value WelfareClaimResult
		if json.Unmarshal(body, &value) != nil || !validClaimDay(value.SiteDay) {
			return nil, ErrInvariant
		}
		if _, ok := parsePointsMilli(value.Awarded); !ok {
			return nil, ErrInvariant
		}
		return map[string]string{"status": "applied", "site_day": value.SiteDay, "awarded": value.Awarded}, nil
	case routeThursdayContributions:
		var value ThursdayContributionResult
		if json.Unmarshal(body, &value) != nil {
			return nil, ErrInvariant
		}
		if count, ok := parseRevision(value.Count); !ok || count > 1000 {
			return nil, ErrInvariant
		}
		return map[string]string{"status": "applied", "count": value.Count}, nil
	default:
		return nil, ErrInvalidRequest
	}
}
