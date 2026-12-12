package auth

import (
	"context"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

type discordAccessKey struct{}

// applyDiscordAccess runs after browser authentication, before any business
// handler or lifecycle transaction. Recovery endpoints keep their own MFA,
// elevation, CSRF and ownership checks even when a Discord check fails.
func (r *Runtime) applyDiscordAccess(w http.ResponseWriter, req *http.Request, userID int64) *http.Request {
	if r.discordAccess == nil {
		return req
	}
	route := req.Method + " " + req.URL.Path
	switch route {
	case "POST /api/auth/logout", "POST /api/auth/elevate",
		"GET /api/auth/mfa", "POST /api/auth/mfa/setup", "POST /api/auth/mfa/confirm", "POST /api/auth/mfa/verify",
		"POST /api/account/export", "POST /api/account/delete":
		return req
	}
	status := r.discordAccess(req.Context(), userID)
	if status == "" {
		return req.WithContext(authz.WithBusinessAccess(req.Context()))
	}
	if status != "frozen" {
		status = "unavailable"
	}
	if route == "GET /api/session" || route == "GET /api/me" {
		return req.WithContext(context.WithValue(req.Context(), discordAccessKey{}, status))
	}
	if status == "frozen" {
		writeStableError(w, httperr.CodeDiscordAccessFrozen, "Discord membership requirements are not met.")
	} else {
		writeStableError(w, httperr.CodeDiscordAccessUnavailable, "Discord membership verification is temporarily unavailable.")
	}
	return nil
}
