package riskaudit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/auth"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

type AdminRouteRegistrar interface {
	RegisterAdminRoute(string, string, http.Handler) error
}
type route struct{ method, path, action string }

var routes = []route{
	{http.MethodGet, "/shared-browsers", "browsers"},
	{http.MethodGet, "/shared-browsers/{id}", "browser"},
	{http.MethodPost, "/scans", "scan_create_v2"}, {http.MethodGet, "/scans", "scan_recent_v2"},
	{http.MethodGet, "/scans/{id}", "scan_get_v2"},
	{http.MethodGet, "/scans/{id}/results", "scan_results_v2"},
	{http.MethodPost, "/scans/{id}/cancel", "scan_cancel_v2"},
	{http.MethodPost, "/client-scans", "scan_create"}, {http.MethodGet, "/client-scans", "scan_recent"},
	{http.MethodGet, "/client-scans/{id}", "scan_get"},
	{http.MethodGet, "/client-scans/{id}/results", "scan_results"},
	{http.MethodPost, "/client-scans/{id}/cancel", "scan_cancel"},
	{http.MethodGet, "/users", "users"}, {http.MethodGet, "/users/{id}", "user"},
	{http.MethodGet, "/shared-ips", "ips"}, {http.MethodGet, "/client-rules", "rules"},
	{http.MethodPost, "/client-rules", "create_rule"}, {http.MethodPatch, "/client-rules/{id}", "update_rule"},
	{http.MethodDelete, "/client-rules/{id}", "delete_rule"},
	{http.MethodGet, "/client-rule-ban-receipts/{id}", "rule_ban_receipt"},
	{http.MethodGet, "/config", "config"}, {http.MethodPut, "/config", "update_config"},
}

func RegisterAdminRoutes(registrar AdminRouteRegistrar, repository *Repository) error {
	if registrar == nil || repository == nil {
		return ErrInvalid
	}
	for _, route := range routes {
		action := route.action
		if err := registrar.RegisterAdminRoute(route.method, "/admin/api/abuse-audit"+route.path, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			actor, ok := auth.ActorFromContext(r.Context())
			if !ok || actor.Kind != authz.ActorAdminSession {
				auditError(w, ErrForbidden)
				return
			}
			serve(repository, action, Actor{Admin: true, UserID: actor.UserID}, w, r)
		})); err != nil {
			return err
		}
	}
	return nil
}

func RegisterStewardRoutes(registrar resources.UserRouteRegistrar, repository *Repository) error {
	if registrar == nil || repository == nil {
		return ErrInvalid
	}
	for _, route := range routes {
		if route.action == "rule_ban_receipt" {
			continue
		}
		action := route.action
		if err := registrar.RegisterUserRoute(route.method, "/api/steward/abuse-audit"+route.path, func(w http.ResponseWriter, r *http.Request, p resources.UserPrincipal) {
			actor, ok := auth.ActorFromContext(r.Context())
			if !ok || actor.Kind != authz.ActorUserSession || actor.UserID != p.UserID {
				auditError(w, ErrForbidden)
				return
			}
			serve(repository, action, Actor{UserID: p.UserID}, w, r)
		}); err != nil {
			return err
		}
	}
	return nil
}

func auditError(w http.ResponseWriter, err error) {
	if authz.WritePermissionDenied(w, err) {
		return
	}
	if errors.Is(err, authz.ErrMFARequired) {
		httperr.WriteError(w, httperr.New(httperr.CodeMFARequired, "MFA verification is required."))
		return
	}
	code, message := httperr.CodeServiceUnavailable, "audit unavailable"
	switch {
	case errors.Is(err, ErrInvalid):
		code = httperr.CodeInvalidRequest
		message = "invalid audit request"
	case errors.Is(err, ErrForbidden):
		code = httperr.CodeForbidden
		message = "audit access forbidden"
	case errors.Is(err, ErrNotFound):
		code = httperr.CodeNotFound
		message = "audit record not found"
	case errors.Is(err, ErrConflict):
		code = httperr.CodeConflict
		message = "audit record changed; refresh and retry"
	}
	httperr.WriteError(w, httperr.New(code, message))
}

func auditJSON(w http.ResponseWriter, status int, value any) {
	body, err := json.Marshal(value)
	if err != nil || len(body) > 8<<20 {
		auditError(w, ErrUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(append(body, '\n'))
}

func intQuery(q url.Values, key string, fallback int64) (int64, error) {
	values, ok := q[key]
	if !ok {
		return fallback, nil
	}
	if len(values) != 1 || values[0] == "" {
		return 0, ErrInvalid
	}
	n, err := strconv.ParseInt(values[0], 10, 64)
	if err != nil || n < 0 || strconv.FormatInt(n, 10) != values[0] {
		return 0, ErrInvalid
	}
	return n, nil
}

func parseWindow(q url.Values, now int64, parseAfter bool) (Window, error) {
	var w Window
	var err error
	w.From, err = intQuery(q, "from", 0)
	if err != nil {
		return w, err
	}
	w.To, err = intQuery(q, "to", 0)
	if err != nil {
		return w, err
	}
	if q.Has("lookback_hours") {
		hours, e := intQuery(q, "lookback_hours", 0)
		if e != nil || hours < 1 || hours > 720 || q.Has("from") || q.Has("to") {
			return w, ErrInvalid
		}
		w.From, w.To = max(0, now-hours*3600), now
	}
	limit, err := intQuery(q, "limit", 50)
	if err != nil || limit > MaxPage {
		return w, ErrInvalid
	}
	w.Limit = int(limit)
	if parseAfter {
		w.After, err = intQuery(q, "after", 0)
		if err != nil {
			return w, err
		}
	}
	w.Kind = q.Get("kind")
	w.Model = q.Get("model")
	return w.validate(now)
}

func decodeBody(w http.ResponseWriter, r *http.Request, value any) error {
	body, err := httpapi.ReadBody(w, r, httpapi.BodyOptions{MaxBytes: 32768})
	defer clear(body)
	if err != nil || httpapi.DecodeJSON(body, value) != nil {
		return ErrInvalid
	}
	return nil
}

type ruleInput struct {
	Name         string          `json:"name"`
	Status       string          `json:"status"`
	Enabled      bool            `json:"enabled"`
	Revision     int64           `json:"revision"`
	Conditions   []Condition     `json:"conditions"`
	EvidenceNote string          `json:"evidence_note"`
	EvidenceURL  string          `json:"evidence_url"`
	AutoBan      json.RawMessage `json:"auto_ban"`
}

func parseAction(raw json.RawMessage) (ActionMutation, error) {
	if raw == nil {
		return ActionMutation{}, nil
	}
	mutation := ActionMutation{Present: true}
	if string(raw) == "null" {
		return mutation, nil
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || len(fields) != 2 || fields["enabled"] == nil || fields["duration_seconds"] == nil {
		return ActionMutation{}, ErrInvalid
	}
	var enabled bool
	if value := strings.TrimSpace(string(fields["enabled"])); value != "true" && value != "false" {
		return ActionMutation{}, ErrInvalid
	}
	if json.Unmarshal(fields["enabled"], &enabled) != nil {
		return ActionMutation{}, ErrInvalid
	}
	action := &AutoBan{Enabled: enabled}
	if string(fields["duration_seconds"]) != "null" {
		var duration int64
		if json.Unmarshal(fields["duration_seconds"], &duration) != nil {
			return ActionMutation{}, ErrInvalid
		}
		action.DurationSeconds = &duration
	}
	if !action.valid() {
		return ActionMutation{}, ErrInvalid
	}
	mutation.AutoBan = action
	return mutation, nil
}

func serve(repository *Repository, action string, actor Actor, w http.ResponseWriter, r *http.Request) {
	if action == "browser" {
		serveSharedBrowser(repository, actor, w, r)
		return
	}
	if action == "browsers" {
		serveSharedBrowsers(repository, actor, w, r)
		return
	}
	if strings.HasPrefix(action, "scan_") {
		serveScans(repository, action, actor, w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if len(r.URL.RawQuery) > 4096 || (r.Method == http.MethodGet && r.ContentLength != 0) {
		auditError(w, ErrInvalid)
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		auditError(w, ErrInvalid)
		return
	}
	allowed := map[string]bool{"from": true, "to": true, "lookback_hours": true, "limit": true, "after": true, "kind": true, "signal": true, "revision": true, "model": true, "page": true, "page_size": true, "watermark": true, "expected_total": true}
	if action == "users" && q.Get("view") == "matches" {
		allowed["view"] = true
		allowed["after_at"] = q.Get("signal") == "client"
	}
	if action == "rules" {
		allowed["q"] = true
		allowed["state"] = true
	}
	for key, values := range q {
		if !allowed[key] || len(values) != 1 {
			auditError(w, ErrInvalid)
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var output any
	status := http.StatusOK
	switch action {
	case "config":
		output, err = repository.GetConfig(ctx, actor)
	case "update_config":
		var value Config
		err = decodeBody(w, r, &value)
		if err == nil {
			output, err = repository.UpdateConfig(ctx, actor, value)
		}
	case "rules":
		mode := q.Get("state")
		if mode != "" && mode != "enabled" && mode != "disabled" && mode != "auto_ban" {
			err = ErrInvalid
			break
		}
		var rules []Rule
		rules, err = repository.Rules(ctx, actor)
		if err != nil {
			break
		}
		rules = filterRules(rules, q.Get("q"), mode)
		if q.Has("page") {
			page, e := intQuery(q, "page", 1)
			if e != nil || page < 1 || page > 2147483647 || q.Has("after") {
				err = ErrInvalid
				break
			}
			size, e := intQuery(q, "page_size", 20)
			if e != nil || size != 20 && size != 50 && size != 100 {
				err = ErrInvalid
				break
			}
			raw, e := json.Marshal(rules)
			if e != nil {
				err = ErrUnavailable
				break
			}
			hash := sha256.Sum256(raw)
			revision := hex.EncodeToString(hash[:])
			changed := q.Has("revision") && q.Get("revision") != revision
			if changed {
				page = 1
			}
			pages := max(int64(1), (int64(len(rules))+size-1)/size)
			page = min(page, pages)
			start := (page - 1) * size
			end := min(int64(len(rules)), start+size)
			output = struct {
				Items      []Rule `json:"items"`
				Page       string `json:"page"`
				PageSize   int64  `json:"page_size"`
				TotalItems string `json:"total_items"`
				TotalPages string `json:"total_pages"`
				Revision   string `json:"revision"`
				Changed    bool   `json:"changed"`
			}{rules[start:end], strconv.FormatInt(page, 10), size, strconv.Itoa(len(rules)), strconv.FormatInt(pages, 10), revision, changed}
			break
		}
		limit, e := intQuery(q, "limit", 100)
		if e != nil || limit < 1 || limit > 100 {
			err = ErrInvalid
			break
		}
		after := q.Get("after")
		if len(after) > 64 {
			err = ErrInvalid
			break
		}
		items := make([]Rule, 0)
		for _, rule := range rules {
			if rule.ID > after {
				items = append(items, rule)
			}
		}
		more := len(items) > int(limit)
		if more {
			items = items[:limit]
		}
		next := ""
		if len(items) > 0 {
			next = items[len(items)-1].ID
		}
		output = struct {
			Items   []Rule `json:"items"`
			HasMore bool   `json:"has_more"`
			Next    string `json:"next,omitempty"`
			Total   int    `json:"total"`
		}{items, more, next, len(rules)}
	case "create_rule", "update_rule":
		var value ruleInput
		err = decodeBody(w, r, &value)
		if err != nil {
			break
		}
		rule := Rule{ID: r.PathValue("id"), Name: value.Name, Status: value.Status, Enabled: value.Enabled, Revision: value.Revision, Conditions: value.Conditions, EvidenceNote: value.EvidenceNote, EvidenceURL: value.EvidenceURL}
		var binding ActionMutation
		binding, err = parseAction(value.AutoBan)
		if err != nil {
			break
		}
		output, err = repository.PutRuleWithAction(ctx, actor, rule, action == "create_rule", binding)
		if action == "create_rule" {
			status = http.StatusCreated
		}
	case "delete_rule":
		revision, e := intQuery(q, "revision", 0)
		if e != nil {
			err = e
			break
		}
		err = repository.DeleteRule(ctx, actor, r.PathValue("id"), revision)
		output = struct {
			Deleted bool `json:"deleted"`
		}{true}
	case "rule_ban_receipt":
		if !actor.Admin {
			err = ErrForbidden
			break
		}
		output, err = repository.RuleBanReceipt(ctx, actor, r.PathValue("id"))
	case "users":
		var window Window
		window, err = parseWindow(q, repository.now().Unix(), true)
		if err != nil {
			break
		}
		signal := q.Get("signal")
		if q.Get("view") == "matches" {
			var at int64
			if q.Has("watermark") {
				if !q.Has("from") || !q.Has("to") {
					err = ErrInvalid
					break
				}
				window.Watermark, err = intQuery(q, "watermark", 0)
				if err != nil {
					break
				}
				window.WatermarkSet = true
			}
			if signal == "client" {
				if (window.After > 0) != q.Has("after_at") {
					err = ErrInvalid
					break
				}
				at, err = intQuery(q, "after_at", 0)
				if err != nil {
					break
				}
			}
			output, err = repository.liveMatches(ctx, actor, window, signal, at)
		} else if signal == "client" {
			output, err = repository.ClientMatches(ctx, actor, window)
		} else if validUserSignal(signal) {
			var page Page[UserSummary]
			page, err = repository.Users(ctx, actor, window)
			if err == nil && signal != "" {
				filtered := page.Items[:0]
				for _, item := range page.Items {
					if item.matchesSignal(signal) {
						filtered = append(filtered, item)
					}
				}
				page.Items = filtered
				if page.Coverage != "bounded_scan" {
					page.Coverage = "candidate_page"
				}
			}
			output = page
		} else {
			err = ErrInvalid
		}
	case "user":
		user, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || user <= 0 || strconv.FormatInt(user, 10) != r.PathValue("id") {
			err = ErrInvalid
			break
		}
		if q.Has("watermark") && (!q.Has("page") || !q.Has("from") || !q.Has("to")) ||
			q.Has("expected_total") && !q.Has("watermark") {
			err = ErrInvalid
			break
		}
		var window Window
		window, err = parseWindow(q, repository.now().Unix(), true)
		if err == nil {
			if q.Has("page") {
				window.Page, err = intQuery(q, "page", 1)
				if err == nil && window.Page < 1 {
					err = ErrInvalid
				}
				var size int64
				if err == nil {
					size, err = intQuery(q, "page_size", 20)
					if err == nil {
						if size < 1 || size > MaxPage {
							err = ErrInvalid
						} else {
							window.Limit = int(size)
						}
					}
				}
				if err == nil && q.Has("watermark") {
					window.Watermark, err = intQuery(q, "watermark", 0)
					window.WatermarkSet = true
				}
				if err == nil && q.Has("expected_total") {
					window.ExpectedTotal, err = intQuery(q, "expected_total", 0)
					window.ExpectedSet = true
				}
			}
		}
		if err == nil {
			output, err = repository.User(ctx, actor, user, window)
		}
	case "ips":
		var window Window
		window, err = parseWindow(q, repository.now().Unix(), false)
		if err == nil {
			// Leave the omitted lower bound to the configured shared-IP window.
			if !q.Has("from") && !q.Has("lookback_hours") {
				window.From = 0
			}
			output, err = repository.SharedIPs(ctx, actor, window, q.Get("after"))
		}
	default:
		err = ErrInvalid
	}
	if err != nil {
		auditError(w, err)
		return
	}
	auditJSON(w, status, output)
}

// Match the displayed name or an exact rule ID, before calculating the
// revision, total and page. Historical matches can refer to a deleted rule.
func filterRules(rules []Rule, search, mode string) []Rule {
	search = strings.TrimSpace(search)
	if search == "" && mode == "" {
		return rules
	}
	name := strings.ToLower(search)
	matchID := len(search) == 26 && strings.HasPrefix(search, "rsk_")
	selected := rules[:0]
	for _, rule := range rules {
		if matchID && search != rule.ID || !matchID && !strings.Contains(strings.ToLower(rule.Name), name) {
			continue
		}
		switch mode {
		case "disabled":
			if rule.Enabled {
				continue
			}
		case "enabled":
			if !rule.Enabled {
				continue
			}
		case "auto_ban":
			if !rule.Enabled || rule.AutoBan == nil || !rule.AutoBan.Enabled {
				continue
			}
		}
		selected = append(selected, rule)
	}
	return selected
}
