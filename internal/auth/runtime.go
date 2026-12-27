package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/elevation"
	"github.com/waiting-here/NonbiriAPI/internal/host"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/httpmw"
	"github.com/waiting-here/NonbiriAPI/internal/lifecyclegate"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

var adminCredentialPurpose = []byte("NonbiriAPI/admin-session-credential-generation/v1")

type Runtime struct {
	discordAccess                     func(context.Context, int64) string
	discordUnavailableRoles           func(string) []string
	onDiscordVerified                 DiscordVerified
	db                                *sql.DB
	managementLog                     *managementlog.Service
	readDB                            *sql.DB
	mfaCodec                          secret.AccountMFACodec
	provider                          DiscordProvider
	clientID, redirectURI, siteOrigin string
	adminUsername                     string
	adminPassword                     adminPasswordVerifier
	adminCredentialGeneration         string
	browserAuditKey                   []byte
	authorizer                        *authz.Authorizer
	maintenance                       MaintenanceGate
	states                            *StateManager
	elevation                         *elevation.Manager
	oauthThrottle                     *ratelimit.IPThrottle
	adminThrottle                     LoginThrottle
	now                               func() time.Time
	idleTTL, absoluteTTL              time.Duration

	mu                              sync.Mutex
	userMux, adminMux               *http.ServeMux
	managementRoutes                map[string]managementRoute
	routes                          map[string]struct{}
	userSessionInvalidationObserver UserSessionInvalidationObserver
	userLifecycle                   *lifecyclegate.Gate
	continuity                      *continuity.Service
	frozen, closed                  bool
	userHandler, adminHandler       http.Handler
}

var _ resources.UserRouteRegistrar = (*Runtime)(nil)
var _ resources.ContinuationUserRouteRegistrar = (*Runtime)(nil)
var _ resources.FinalTxAuthorizer = (*Runtime)(nil)

func NewRuntime(c RuntimeConfig) (*Runtime, error) {
	if c.Store == nil || c.Store.DB() == nil || c.Provider == nil || c.Authorizer == nil || c.Maintenance == nil || c.CredentialKeyDeriver == nil {
		return nil, errors.New("authentication runtime configuration is incomplete")
	}
	origin, err := fixedOrigin(c.UserSiteBaseURL)
	if err != nil {
		return nil, err
	}
	redirect := c.DiscordRedirectURI
	if redirect == "" {
		redirect = origin + "/api/auth/discord/callback"
	}
	if !validRedirectURI(redirect, origin) {
		return nil, errors.New("discord redirect URI is invalid")
	}
	if !validateBoundedText(c.DiscordClientID, 512, false) || !validateBoundedText(c.AdminUsername, maxUsernameBytes, false) || !validateBoundedText(c.AdminPassword, maxPasswordBytes, false) {
		return nil, errors.New("authentication credential configuration is invalid")
	}
	idle := c.SessionIdleTTL
	if idle == 0 {
		idle = DefaultSessionIdleTTL
	}
	absolute := c.SessionAbsoluteTTL
	if absolute == 0 {
		absolute = DefaultSessionAbsoluteTTL
	}
	if idle <= 0 || absolute <= 0 || idle > absolute || absolute > 366*24*time.Hour {
		return nil, errors.New("session lifetime configuration is invalid")
	}
	states := c.OAuthStates
	createdStates := false
	if states == nil {
		states, err = NewStateManager(DefaultOAuthStateTTL)
		if err != nil {
			return nil, err
		}
		createdStates = true
	}
	elev := c.Elevation
	createdElevation := false
	if elev == nil {
		elev, err = elevation.NewManager()
		if err != nil {
			if createdStates {
				_ = states.Close()
			}
			return nil, err
		}
		createdElevation = true
	}
	throttleConfig := ratelimit.DefaultIPThrottleConfig()
	throttleConfig.MaxHitsPerKey = 1000
	oauthThrottle, err := ratelimit.NewIPThrottle(throttleConfig)
	if err != nil {
		if createdStates {
			_ = states.Close()
		}
		if createdElevation {
			_ = elev.Close()
		}
		return nil, err
	}
	adminThrottle := c.AdminLoginThrottle
	if adminThrottle == nil {
		adminThrottle, err = ratelimit.NewLoginThrottle(ratelimit.DefaultLoginThrottleConfig())
		if err != nil {
			_ = oauthThrottle.Close()
			if createdStates {
				_ = states.Close()
			}
			if createdElevation {
				_ = elev.Close()
			}
			return nil, err
		}
	}
	subkey, err := c.CredentialKeyDeriver.DeriveGenerationTwoSubkey(adminCredentialPurpose)
	if err != nil || len(subkey) < 32 {
		clear(subkey)
		_ = oauthThrottle.Close()
		if createdStates {
			_ = states.Close()
		}
		if createdElevation {
			_ = elev.Close()
		}
		return nil, errors.New("admin credential generation unavailable")
	}
	mac := hmac.New(sha256.New, subkey)
	_, _ = mac.Write([]byte(c.AdminPassword))
	generation := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	clear(subkey)
	now := c.Now
	if now == nil {
		now = time.Now
	}
	r := &Runtime{discordAccess: c.DiscordAccess, onDiscordVerified: c.OnDiscordVerified, discordUnavailableRoles: c.DiscordUnavailableRoles, db: c.Store.DB(), readDB: c.Store.ReadDB(), provider: c.Provider, clientID: c.DiscordClientID, redirectURI: redirect, siteOrigin: origin, adminUsername: c.AdminUsername, adminPassword: newAdminPasswordVerifier(c.AdminPassword), adminCredentialGeneration: generation, authorizer: c.Authorizer, maintenance: c.Maintenance, states: states, elevation: elev, oauthThrottle: oauthThrottle, adminThrottle: adminThrottle, now: now, idleTTL: idle, absoluteTTL: absolute, userMux: http.NewServeMux(), adminMux: http.NewServeMux(), routes: make(map[string]struct{})}
	var codecOK bool
	r.mfaCodec, codecOK = c.CredentialKeyDeriver.(secret.AccountMFACodec)
	if !codecOK {
		_ = r.Close()
		return nil, errors.New("account MFA encryption unavailable")
	}
	r.continuity, err = continuity.New(c.Store.DB(), c.CredentialKeyDeriver, c.Store.ReadDB())
	if err != nil {
		_ = r.Close()
		return nil, err
	}
	// Browser evidence is optional; a derivation failure must not disable login.
	r.browserAuditKey, err = c.CredentialKeyDeriver.DeriveGenerationTwoSubkey(browserAuditPurpose)
	if err != nil || len(r.browserAuditKey) < 32 {
		clear(r.browserAuditKey)
		r.browserAuditKey = nil
	}
	if err := r.registerBuiltins(); err != nil {
		_ = r.Close()
		return nil, err
	}
	if err := r.registerMFARoutes(); err != nil {
		_ = r.Close()
		return nil, err
	}
	return r, nil
}

func validRedirectURI(raw, origin string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "/api/auth/discord/callback" {
		return false
	}
	return strings.EqualFold(u.Scheme+"://"+u.Host, origin)
}

func (r *Runtime) registerBuiltins() error {
	for _, route := range []struct {
		method, path string
		handler      http.HandlerFunc
	}{
		{http.MethodGet, "/api/auth/discord/start", r.oauthStart}, {http.MethodGet, "/api/auth/discord/callback", r.oauthCallback},
		{http.MethodGet, "/api/auth/access-denied-reasons", r.accessDeniedReasons},
		{http.MethodGet, "/api/session", r.userSession}, {http.MethodPost, "/api/auth/elevate", r.userElevate}, {http.MethodPost, "/api/auth/logout", r.userLogout},
		{http.MethodHead, "/api/me/foreground-language", r.foregroundLanguageClock}, {http.MethodPut, "/api/me/foreground-language", r.observeForegroundLanguage},
		{http.MethodGet, "/api/me", r.userMe}, {http.MethodPatch, "/api/me", r.patchMe}, {http.MethodGet, "/api/me/usage", r.userUsage},
		{http.MethodPost, "/admin/api/login", r.adminLogin}, {http.MethodPost, "/admin/api/logout", r.adminLogout}, {http.MethodGet, "/admin/api/session", r.adminSession}, {http.MethodPost, "/admin/api/auth/elevate", r.adminElevate},
	} {
		if strings.HasPrefix(route.path, "/admin/") {
			anonymous := route.path == "/admin/api/login"
			if err := r.registerAdminInternal(route.method, route.path, route.handler, anonymous); err != nil {
				return err
			}
		} else {
			anonymous := route.path == "/api/auth/discord/start" || route.path == "/api/auth/discord/callback" || route.path == "/api/auth/access-denied-reasons"
			maintenanceExempt := route.method == http.MethodPost && route.path == "/api/auth/logout"
			if err := r.registerUserInternal(route.method, route.path, route.handler, anonymous, maintenanceExempt); err != nil {
				return err
			}
		}
	}
	return nil
}

func routeKey(method, pattern string) (string, error) {
	if method == "" || method != strings.ToUpper(method) || strings.ContainsAny(method, " \t\r\n") || !strings.HasPrefix(pattern, "/") || strings.ContainsAny(pattern, "?#") {
		return "", ErrInvalidRoute
	}
	key := method + " " + pattern
	if !validServeMuxPattern(key) {
		return "", ErrInvalidRoute
	}
	return key, nil
}

func validServeMuxPattern(pattern string) (valid bool) {
	defer func() {
		if recover() != nil {
			valid = false
		}
	}()
	http.NewServeMux().Handle(pattern, http.NotFoundHandler())
	return true
}

func (r *Runtime) registerUserInternal(method, pattern string, handler http.Handler, anonymous, maintenanceExempt bool) error {
	wrapped := r.wrapUser(handler, anonymous, maintenanceExempt)
	return r.mountRoute(r.userMux, method, pattern, r.managementBoundary(method, pattern, wrapped))
}
func (r *Runtime) registerAdminInternal(method, pattern string, handler http.Handler, anonymous bool) error {
	return r.mountRoute(r.adminMux, method, pattern, r.managementBoundary(method, pattern, r.wrapAdmin(handler, anonymous)))
}

func (r *Runtime) mountRoute(mux *http.ServeMux, method, pattern string, handler http.Handler) (err error) {
	key, err := routeKey(method, pattern)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return ErrClosed
	}
	if r.frozen {
		return ErrFrozen
	}
	if _, ok := r.routes[key]; ok {
		return ErrDuplicateRoute
	}
	defer func() {
		if recover() != nil {
			err = ErrInvalidRoute
		}
	}()
	mux.Handle(key, handler)
	r.routes[key] = struct{}{}
	return nil
}

func (r *Runtime) RegisterAnonymousUserRoute(method, pattern string, handler AnonymousUserHandler) error {
	if handler == nil {
		return ErrInvalidRoute
	}
	return r.registerUserInternal(method, pattern, http.HandlerFunc(handler), true, false)
}

func (r *Runtime) RegisterOptionalUserRoute(method, pattern string, handler OptionalUserHandler) error {
	if handler == nil {
		return ErrInvalidRoute
	}
	return r.mountRoute(r.userMux, method, pattern, r.wrapOptionalUser(handler))
}

func (r *Runtime) RegisterUserRoute(method, pattern string, handler resources.AuthorizedUserHandler) error {
	if handler == nil {
		return ErrInvalidRoute
	}
	adapter := http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		actor, ok := ActorFromContext(req.Context())
		if !ok || actor.Kind != authz.ActorUserSession {
			writeStableError(w, httperr.CodeUnauthorized, "authentication required")
			return
		}
		if permission := authz.StewardRoutePermission(method, pattern); permission != "" {
			req = req.WithContext(authz.WithStewardPermission(req.Context(), permission))
		}
		handler(w, req, resources.UserPrincipal{UserID: actor.UserID})
	})
	if err := r.registerUserInternal(method, pattern, adapter, false, false); err != nil {
		return err
	}
	r.captureManagementRoute(method, pattern, adapter)
	return nil
}

func (r *Runtime) RegisterContinuationUserRoute(method, pattern string, handler resources.AuthenticatedContinuationHandler) error {
	if handler == nil {
		return ErrInvalidRoute
	}
	adapter := http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		actor, ok := ActorFromContext(req.Context())
		if !ok || actor.Kind != authz.ActorUserSession || actor.UserID <= 0 || actor.SessionTokenHash == "" {
			writeStableError(w, httperr.CodeUnauthorized, "authentication required")
			return
		}
		handler(w, req, resources.ContinuationUserPrincipal{
			UserID:         actor.UserID,
			SessionBinding: actor.SessionTokenHash,
		})
	})
	return r.mountRoute(r.userMux, method, pattern, r.wrapUser(adapter, false, true))
}

func (r *Runtime) RegisterAdminRoute(method, pattern string, handler http.Handler) error {
	if handler == nil {
		return ErrInvalidRoute
	}
	if err := r.registerAdminInternal(method, pattern, handler, false); err != nil {
		return err
	}
	r.captureManagementRoute(method, pattern, handler)
	return nil
}

func (r *Runtime) UserRouteRegistrar() resources.UserRouteRegistrar { return r }
func (r *Runtime) FinalTxAuthorizer() resources.FinalTxAuthorizer   { return r }
func (r *Runtime) ElevationManager() *elevation.Manager             { return r.elevation }

// ClearUserElevationCookie removes the browser handoff after a user
// capability consume attempt. It deliberately does not affect admin
// elevation, whose wire remains a JSON token response.
func (r *Runtime) ClearUserElevationCookie(w http.ResponseWriter, req *http.Request) {
	if r == nil || w == nil {
		return
	}
	clearElevatedCookie(w, secureCookieForRequest(req, r.siteOrigin))
}

func (r *Runtime) freeze() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return ErrClosed
	}
	r.frozen = true
	return nil
}

func (r *Runtime) UserHandler() http.Handler {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.userHandler == nil {
		r.frozen = true
		r.userHandler = httpmw.API(r.userMux)
	}
	return r.userHandler
}
func (r *Runtime) AdminHandler() http.Handler {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.adminHandler == nil {
		r.frozen = true
		r.adminHandler = httpmw.API(r.adminMux)
	}
	return r.adminHandler
}

func (r *Runtime) maintenanceAllowed(w http.ResponseWriter, exempt bool) bool {
	state, ready := r.maintenance.State()
	if !ready {
		writeStableError(w, httperr.CodeServiceUnavailable, "service unavailable")
		return false
	}
	if state.Enabled && !exempt {
		writeStableError(w, httperr.CodeMaintenance, "maintenance in progress")
		return false
	}
	return true
}

func (r *Runtime) isClosed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

// These routes use the same account precondition for reads, actions and
// receipts. Gacha and appearance keep their existing conflict responses.
func reportsAccountChange(path string) bool {
	switch path {
	case "/api/checkin", "/api/checkin/game", "/api/events", "/api/caller-key", "/api/caller-key/regenerate",
		"/api/endpoint-create-options", "/api/resource-operation-status", "/api/model-preflight",
		"/api/credits/history", "/api/issues", "/api/home/game-summary", "/api/inactivity-policy/status",
		"/api/charity/models", "/api/charity/leaderboard", "/api/me/usage":
		return true
	}
	for _, root := range [...]string{
		"/api/games", "/api/attendance", "/api/rewards", "/api/activities", "/api/debug",
		"/api/logs", "/api/log-searches", "/api/steward", "/api/limited-activities",
		"/api/endpoints", "/api/models", "/api/connections", "/api/credentials", "/api/discovery-sources", "/api/donations",
	} {
		if path == root || strings.HasPrefix(path, root+"/") {
			return true
		}
	}
	return false
}

const mfaSessionHeader = "X-MFA-Session"

// The MFA page may precede the user profile. Give it a login-specific
// precondition without exposing the account, cookie or session lookup key.
// This value cannot authenticate a request and is never stored separately.
func mfaSessionCheck(sessionHash string) string {
	mac := hmac.New(sha256.New, []byte(sessionHash))
	mac.Write([]byte("NonbiriAPI/MFA/page/v1"))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (r *Runtime) wrapUser(next http.Handler, anonymous, maintenanceExempt bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !requireStation(w, req, host.StationUser) {
			return
		}
		if r.isClosed() {
			writeStableError(w, httperr.CodeServiceUnavailable, "service unavailable")
			return
		}
		if !r.maintenanceAllowed(w, maintenanceExempt) {
			return
		}
		if anonymous {
			next.ServeHTTP(w, req)
			return
		}
		raw, ok := cookieValue(req, UserSessionCookieName)
		if !ok {
			writeStableError(w, httperr.CodeUnauthorized, "authentication required")
			return
		}
		elevated, ok := singleHeader(req, "X-Elevated-Token", false)
		if !ok {
			writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
			return
		}
		p, err := r.authenticate(req.Context(), raw, authz.ActorUserSession, elevated)
		if err != nil {
			r.writeSessionFailure(w, err)
			return
		}
		w = httperr.WithAccountLanguage(w, p.language, strings.Join(req.Header.Values("Accept-Language"), ","), p.foregroundLanguage)
		req = r.applyDiscordAccess(w, req, p.actor.UserID)
		if req == nil {
			return
		}
		if err := managementlog.SetIdentity(req.Context(), r.readDatabase(), p.actor.UserID, managementlog.SourceWeb); err != nil {
			writeStableError(w, httperr.CodeInternal, "authentication failed")
			return
		}
		requestContext, release, err := r.admitUserLifecycle(req.Context(), p.actor, mfaBootstrapRequest(req))
		if req.Method == http.MethodGet && req.URL.Path == "/api/session" && (err == nil || errors.Is(err, authz.ErrMFARequired)) {
			w.Header().Set(mfaSessionHeader, mfaSessionCheck(p.actor.SessionTokenHash))
		}
		if err != nil {
			r.writeUserLifecycleFailure(w, err)
			return
		}
		defer release()
		// Bind reads and actions to the account on the page when the client
		// supplies a precondition. The session still determines authorization.
		path := req.URL.Path
		if path == "/api/auth/mfa" || strings.HasPrefix(path, "/api/auth/mfa/") {
			expected, valid := singleHeader(req, mfaSessionHeader, false)
			if !valid {
				writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
				return
			}
			if expected != "" && !hmacStringEqual(expected, mfaSessionCheck(p.actor.SessionTokenHash)) {
				writeStableError(w, httperr.CodeAccountChanged, "The login has changed. Reload the page before continuing.")
				return
			}
		}
		checkAccount := reportsAccountChange(path)
		if checkAccount || path == "/api/appearance" || path == "/api/gacha/entry" || path == "/api/gacha/state" ||
			path == "/api/gacha/history" || path == "/api/gacha/actions" {
			expected, valid := singleHeader(req, "X-Expected-User-ID", false)
			if !valid {
				writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
				return
			}
			if expected != "" && expected != strconv.FormatInt(p.actor.UserID, 10) {
				switch {
				case checkAccount:
					// Keep account changes distinct from rule changes and duplicate claims.
					// Only record the reason. The client cannot supply a history actor.
					managementlog.SetResult(req.Context(), managementlog.Result{Outcome: managementlog.Rejected, Code: httperr.CodeAccountChanged})
					writeStableError(w, httperr.CodeAccountChanged, "The account has changed. Reload the page and check the current account.")
				case path == "/api/appearance":
					writeStableError(w, httperr.CodeConflict, "profile changed")
				default:
					// Keep this distinct from activity and idempotency conflicts.
					writeStableError(w, httperr.CodeRefreshRequired, "Refresh the page to check the current account.")
				}
				return
			}
		}
		next.ServeHTTP(w, req.WithContext(requestContext))
	})
}

// A page may remain open while another tab signs in or out. Its
// expectation can refuse a change of identity, never establish one.
func matchesExpectedUser(w http.ResponseWriter, req *http.Request, current string) bool {
	expected, valid := singleHeader(req, "X-Expected-User-ID", false)
	if !valid {
		writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
		return false
	}
	if expected != "" && expected != current {
		writeStableError(w, httperr.CodeAccountChanged, "The account has changed. Reload the page and check the current account.")
		return false
	}
	return true
}

// A bad cookie must still fail authentication even for a guest form.
func (r *Runtime) wrapOptionalUser(next OptionalUserHandler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !requireStation(w, req, host.StationUser) {
			return
		}
		if r.isClosed() {
			writeStableError(w, httperr.CodeServiceUnavailable, "service unavailable")
			return
		}
		if !r.maintenanceAllowed(w, false) {
			return
		}
		raw, present, valid := uniqueCookieValue(req, UserSessionCookieName)
		if !present {
			if !matchesExpectedUser(w, req, "anonymous") {
				return
			}
			next(w, req, nil)
			return
		}
		if !valid {
			writeStableError(w, httperr.CodeUnauthorized, "authentication required")
			return
		}
		elevated, ok := singleHeader(req, "X-Elevated-Token", false)
		if !ok {
			writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
			return
		}
		p, err := r.authenticate(req.Context(), raw, authz.ActorUserSession, elevated)
		if err != nil {
			r.writeSessionFailure(w, err)
			return
		}
		w = httperr.WithAccountLanguage(w, p.language, strings.Join(req.Header.Values("Accept-Language"), ","), p.foregroundLanguage)
		req = r.applyDiscordAccess(w, req, p.actor.UserID)
		if req == nil {
			return
		}
		requestContext, release, err := r.admitUserLifecycle(req.Context(), p.actor, false)
		if err != nil {
			r.writeUserLifecycleFailure(w, err)
			return
		}
		defer release()
		if !matchesExpectedUser(w, req, strconv.FormatInt(p.actor.UserID, 10)) {
			return
		}
		principal := &OptionalUserPrincipal{UserID: p.actor.UserID}
		next(w, req.WithContext(requestContext), principal)
	})
}

// Pure identity checks keep live authority in one reader snapshot. Session
// renewal and account projection may write and continue using db.
func (r *Runtime) readDatabase() *sql.DB {
	if r.readDB != nil {
		return r.readDB
	}
	return r.db
}

func (r *Runtime) admitUserLifecycle(ctx context.Context, actor authz.Actor, identityOnly bool) (context.Context, func(), error) {
	actorContext := withActor(ctx, actor)
	validate := func(validateContext context.Context, userID int64, binding string) (bool, error) {
		if identityOnly {
			state, err := r.VerifyUserSessionBinding(validateContext, userID, binding)
			return state == UserSessionBindingActive, err
		}
		// Check the session, live level policy, and proof together after acquiring
		// the lifecycle lease; final business transactions still authorize again.
		tx, err := r.readDatabase().BeginTx(validateContext, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			return false, err
		}
		defer tx.Rollback()
		_, err = r.authorizer.Authorize(validateContext, tx, actor, authz.Requirement{Role: authz.RoleUser})
		return err == nil, err
	}
	r.mu.Lock()
	gate := r.userLifecycle
	r.mu.Unlock()
	if gate == nil {
		valid, err := validate(actorContext, actor.UserID, actor.SessionTokenHash)
		if err == nil && !valid {
			err = lifecyclegate.ErrInvalid
		}
		return actorContext, func() {}, err
	}
	return gate.Admit(actorContext, actor.UserID, actor.SessionTokenHash, validate)
}

func (r *Runtime) writeUserLifecycleFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, authz.ErrMFARequired):
		writeStableError(w, httperr.CodeMFARequired, "MFA verification is required.")
	case errors.Is(err, lifecyclegate.ErrInvalid), errors.Is(err, lifecyclegate.ErrRetiring), errors.Is(err, authz.ErrUnauthorized):
		writeStableError(w, httperr.CodeUnauthorized, "authentication required")
	case errors.Is(err, authz.ErrForbidden):
		writeStableError(w, httperr.CodeForbidden, "forbidden")
	default:
		writeStableError(w, httperr.CodeServiceUnavailable, "service unavailable")
	}
}

func (r *Runtime) wrapAdmin(next http.Handler, anonymous bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !requireStation(w, req, host.StationAdmin) {
			return
		}
		if r.isClosed() {
			writeStableError(w, httperr.CodeServiceUnavailable, "service unavailable")
			return
		}
		if anonymous {
			next.ServeHTTP(w, req)
			return
		}
		raw, ok := cookieValue(req, AdminSessionCookieName)
		if !ok {
			writeStableError(w, httperr.CodeUnauthorized, "authentication required")
			return
		}
		elevated, ok := singleHeader(req, "X-Elevated-Token", false)
		if !ok {
			writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
			return
		}
		p, err := r.authenticate(req.Context(), raw, authz.ActorAdminSession, elevated)
		if err != nil {
			r.writeSessionFailure(w, err)
			return
		}
		if err := managementlog.SetIdentity(req.Context(), r.readDatabase(), p.actor.UserID, managementlog.SourceWeb); err != nil {
			writeStableError(w, httperr.CodeInternal, "authentication failed")
			return
		}
		next.ServeHTTP(w, req.WithContext(withActor(req.Context(), p.actor)))
	})
}

func (r *Runtime) writeSessionFailure(w http.ResponseWriter, err error) {
	if errors.Is(err, errSessionForbidden) {
		writeStableError(w, httperr.CodeForbidden, "access forbidden")
		return
	}
	if errors.Is(err, errSessionUnauthorized) {
		writeStableError(w, httperr.CodeUnauthorized, "authentication required")
		return
	}
	writeStableError(w, httperr.CodeInternal, "authentication failed")
}

func (r *Runtime) AuthorizeUserMutation(ctx context.Context, tx *sql.Tx, userID int64) error {
	if _, ok := authz.PersonalCallerFromContext(ctx); ok {
		_, err := r.authorizer.AuthorizePersonalCaller(ctx, tx, userID)
		return err
	}
	if _, ok := authz.StewardCallerFromContext(ctx); ok {
		_, err := r.authorizer.AuthorizeStewardCaller(ctx, tx, userID)
		return err
	}
	actor, ok := ActorFromContext(ctx)
	if !ok || actor.Kind != authz.ActorUserSession || actor.UserID != userID {
		return resources.ErrUnauthorized
	}
	_, err := r.authorizer.Authorize(ctx, tx, actor, authz.Requirement{Role: authz.RoleUser})
	switch {
	case err == nil:
		return nil
	case errors.Is(err, authz.ErrMFARequired):
		return err
	case errors.Is(err, authz.ErrUnauthorized):
		return resources.ErrUnauthorized
	case errors.Is(err, authz.ErrForbidden):
		return resources.ErrForbidden
	case errors.Is(err, authz.ErrNotFound):
		return resources.ErrNotFound
	default:
		return fmt.Errorf("authorize user mutation: %w", err)
	}
}

func (r *Runtime) allowOAuthStart(w http.ResponseWriter, req *http.Request) bool {
	var rateLimit, rateWindow, ratePenalty string
	err := r.readDatabase().QueryRowContext(req.Context(), `SELECT
 (SELECT value FROM site_config WHERE key='oauth_start_rate_limit'),
 (SELECT value FROM site_config WHERE key='oauth_start_rate_window_seconds'),
 (SELECT value FROM site_config WHERE key='oauth_start_rate_penalty_seconds')`).Scan(&rateLimit, &rateWindow, &ratePenalty)
	if err != nil {
		writeStableError(w, httperr.CodeServiceUnavailable, "authentication service unavailable")
		return false
	}
	limit, err1 := strconv.Atoi(rateLimit)
	window, err2 := strconv.Atoi(rateWindow)
	penalty, err3 := strconv.Atoi(ratePenalty)
	if err1 != nil || err2 != nil || err3 != nil || limit < 0 || limit > 1000 || window < 1 || window > 3600 || penalty < 0 || penalty > 3600 {
		writeStableError(w, httperr.CodeServiceUnavailable, "authentication service unavailable")
		return false
	}
	if err := r.oauthThrottle.Reconfigure(ratelimit.IPThrottleConfig{Limit: limit, Window: time.Duration(window) * time.Second, Penalty: time.Duration(penalty) * time.Second}); err != nil {
		writeStableError(w, httperr.CodeServiceUnavailable, "authentication service unavailable")
		return false
	}
	decision, err := r.oauthThrottle.Allow(httpmw.ClientIP(req))
	if err != nil || !decision.Allowed {
		if decision.Reason == ratelimit.IPPenalty {
			setRetryAfter(w, decision.RetryAfterSeconds)
			writeStableError(w, httperr.CodeRateLimited, "too many requests")
		} else {
			writeStableError(w, httperr.CodeServiceUnavailable, "authentication service unavailable")
		}
		return false
	}
	return true
}

func (r *Runtime) passwordMatches(value string) bool {
	return r.adminPassword.matches(value)
}

func (r *Runtime) Close() error {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	clear(r.browserAuditKey)
	r.browserAuditKey = nil
	r.mu.Unlock()
	var first error
	for _, closeFn := range []func() error{r.states.Close, r.elevation.Close, r.oauthThrottle.Close, r.continuity.Close} {
		if err := closeFn(); err != nil && first == nil {
			first = err
		}
	}
	if closer, ok := r.adminThrottle.(interface{ Close() error }); ok {
		if err := closer.Close(); err != nil && first == nil {
			first = err
		}
	}
	return first
}
