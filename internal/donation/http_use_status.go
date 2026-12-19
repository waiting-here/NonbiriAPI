package donation

import (
	"context"
	"net/http"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

// Status requests use the same strictly decoded input and request identity as
// the write. The service only receives the original method, never a status URL.
type donationCommand[T any] struct {
	donationID int64
	useID      int64
	input      T
	mutation   resources.ControlMutation
}

func readActionStatus(w http.ResponseWriter, r *http.Request, check func(context.Context) (actionStatus, error)) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	result, err := check(ctx)
	if err != nil {
		writeDonationError(w, err)
		return
	}
	writeJSON(w, result)
}

func (api *httpAPI) useStatusHandler(role reviewerRole, action string) AuthorizedUserHandler {
	return func(w http.ResponseWriter, r *http.Request, p UserPrincipal) {
		cmd := readUseCommand(w, r, role, action)
		if cmd == nil {
			return
		}
		readActionStatus(w, r, func(ctx context.Context) (actionStatus, error) {
			return api.service.useStatus(ctx, role, p.UserID, action, cmd)
		})
	}
}

func (api *httpAPI) appendUsesStatus(w http.ResponseWriter, r *http.Request, p UserPrincipal) {
	cmd := readAppendUses(w, r)
	if cmd == nil {
		return
	}
	readActionStatus(w, r, func(ctx context.Context) (actionStatus, error) {
		return api.service.appendStatus(ctx, p.UserID, cmd)
	})
}

func (api *httpAPI) pendingReviewStatusHandler(role reviewerRole) AuthorizedUserHandler {
	return func(w http.ResponseWriter, r *http.Request, p UserPrincipal) {
		cmd := readPendingReview(w, r, role)
		if cmd == nil {
			return
		}
		readActionStatus(w, r, func(ctx context.Context) (actionStatus, error) {
			return api.service.pendingReviewStatus(ctx, role, p.UserID, cmd)
		})
	}
}
