package auth

import (
	"net/http"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

// Slow bootstrap responses leave the time of display uncertain across devices.
// A foreground client can take a shorter sample without renewing its cookie.
func (r *Runtime) foregroundLanguageClock(w http.ResponseWriter, req *http.Request) {
	if !requireEmptyQuery(w, req) || !requireEmptyBody(w, req) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Server-Time-Ms", strconv.FormatInt(r.now().UnixMilli(), 10))
	w.WriteHeader(http.StatusNoContent)
}

// The station sends the time of display, anchored to its session response.
// Keeping it across retries prevents an older observation from winning later.
func (r *Runtime) observeForegroundLanguage(w http.ResponseWriter, req *http.Request) {
	if !requireEmptyQuery(w, req) {
		return
	}
	var observation struct {
		UserID   string `json:"user_id"`
		Language string `json:"lang"`
		AtMS     int64  `json:"observed_at_ms"`
	}
	if !decodeJSONBody(w, req, &observation, true) {
		return
	}
	if observation.AtMS <= 0 || (observation.Language != "zh" && observation.Language != "en") || observation.UserID == "" {
		writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
		return
	}
	actor, ok := ActorFromContext(req.Context())
	if !ok || observation.UserID != strconv.FormatInt(actor.UserID, 10) {
		writeStableError(w, httperr.CodeConflict, "profile changed")
		return
	}
	ctx := req.Context()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		writeStableError(w, httperr.CodeInternal, "profile update failed")
		return
	}
	defer tx.Rollback()
	if _, err := r.authorizer.Authorize(ctx, tx, actor, authz.Requirement{Role: authz.RoleUser}); err != nil {
		writeAuthorizationFailure(w, err)
		return
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO user_foreground_languages(user_id,lang,observed_at_ms) VALUES(?,?,?)
ON CONFLICT(user_id) DO UPDATE SET lang=excluded.lang, observed_at_ms=excluded.observed_at_ms
WHERE excluded.observed_at_ms>user_foreground_languages.observed_at_ms`, actor.UserID, observation.Language, min(observation.AtMS, r.now().UnixMilli()))
	if err != nil || tx.Commit() != nil {
		writeStableError(w, httperr.CodeInternal, "profile update failed")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}
