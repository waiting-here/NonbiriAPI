package lakenotes

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
)

const baseRoute = "/api/games/lake-notes"
const adminBaseRoute = "/admin/api/games/lake-notes"

func decode(r *http.Request, out any, required ...string) error {
	if r.URL.RawQuery != "" || r.Body == nil {
		return ErrInvalid
	}
	raw, e := io.ReadAll(io.LimitReader(r.Body, 16385))
	if e != nil || len(raw) > 16384 {
		return ErrInvalid
	}
	if e = strictjson.ValidateObject(raw); e != nil {
		return ErrInvalid
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if e = decoder.Decode(out); e != nil {
		return ErrInvalid
	}
	var fields map[string]json.RawMessage
	if e = json.Unmarshal(raw, &fields); e != nil {
		return ErrInvalid
	}
	for _, key := range required {
		if v, ok := fields[key]; !ok || string(v) == "null" {
			return ErrInvalid
		}
	}
	for key, value := range fields {
		if string(value) == "null" && key != "id" {
			return ErrInvalid
		}
	}
	if edges, ok := fields["edges"]; ok {
		var values []map[string]json.RawMessage
		if json.Unmarshal(edges, &values) != nil {
			return ErrInvalid
		}
		for _, v := range values {
			if v["tick"] == nil || v["held"] == nil || string(v["held"]) == "null" {
				return ErrInvalid
			}
		}
	}
	if actionRaw, ok := fields["action"]; ok {
		var name string
		if json.Unmarshal(actionRaw, &name) != nil {
			return ErrInvalid
		}
		allowed := map[string][]string{"buy_gear": {"id"}, "equip_gear": {"id", "slot"}, "save_gear_loadout": {"index"}, "load_gear_loadout": {"index"}, "buy_bait": {"id"}, "select_bait": {"id"}, "sell_fish": {"fish_ids"}, "sell_all_fish": {}, "set_fish_lock": {"fish_ids", "locked"}, "sell_debris": {"id"}, "sell_all_debris": {}, "switch_location": {"id"}, "rest": {}, "choose_skill": {"id"}, "respec": {}, "accept_contract": {"id"}, "cancel_contract": {"id"}, "claim_contract": {"id"}}
		keys, ok := allowed[name]
		if !ok {
			return ErrInvalid
		}
		set := map[string]bool{"action": true, "expected_profile_revision": true}
		if name == "buy_bait" {
			set["quantity"] = true
		}
		for _, key := range keys {
			set[key] = true
			if _, ok := fields[key]; !ok {
				return ErrInvalid
			}
		}
		for key := range fields {
			if !set[key] {
				return ErrInvalid
			}
		}
	}
	return nil
}
func empty(r *http.Request) bool {
	if r.URL.RawQuery != "" {
		return false
	}
	if r.Body == nil {
		return true
	}
	raw, e := io.ReadAll(io.LimitReader(r.Body, 1))
	return e == nil && len(raw) == 0
}
func key(r *http.Request) (string, error) {
	v := r.Header.Values("Idempotency-Key")
	if len(v) != 1 {
		return "", ErrInvalid
	}
	return v[0], nil
}

// Send the complete fresh response, even when the stored replay identity is
// smaller. Replays may have a newer controller projection after authorization.
type encodedReceipt struct {
	json, deflate []byte
}

func (out MutationResult[T]) httpValue() any {
	if out.freshJSON != nil {
		body := out.freshJSON
		if !bytes.HasSuffix(body, []byte{'\n'}) {
			body = append(body, '\n')
		}
		return encodedReceipt{json: body, deflate: out.freshDeflate}
	}
	return out.Value
}

// Only opt in on an explicit offer. Preserve plain JSON for legacy clients
// and for clients that prefer identity or rule out deflate.
func acceptsCheckpointDeflate(header http.Header) bool {
	var deflate, identity float64
	for _, line := range header.Values("Accept-Encoding") {
		for item := range strings.SplitSeq(line, ",") {
			name, param, weighted := strings.Cut(item, ";")
			name = strings.TrimSpace(name)
			isDeflate := strings.EqualFold(name, "deflate")
			if !isDeflate && !strings.EqualFold(name, "identity") {
				continue
			}
			quality := 1.0
			if weighted {
				key, value, _ := strings.Cut(strings.TrimSpace(param), "=")
				q, err := strconv.ParseFloat(value, 64)
				if !strings.EqualFold(key, "q") || err != nil || !(q >= 0 && q <= 1) {
					return false
				}
				quality = q
			}
			if isDeflate {
				if quality == 0 {
					return false
				}
				deflate = max(deflate, quality)
			} else {
				identity = max(identity, quality)
			}
		}
	}
	return deflate > 0 && deflate >= identity
}

func respond(w http.ResponseWriter, r *http.Request, v any, e error) {
	if httperr.IsClientCancellation(r.Context(), e) {
		return
	}
	if errors.Is(e, authz.ErrMFARequired) {
		httperr.WriteError(w, httperr.New(httperr.CodeMFARequired, "MFA verification is required."))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if e == nil {
		if body, ok := v.(encodedReceipt); ok {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			payload := body.json
			if body.deflate != nil {
				w.Header().Add("Vary", "Accept-Encoding")
				if acceptsCheckpointDeflate(r.Header) {
					w.Header().Set("Content-Encoding", "deflate")
					payload = body.deflate
				}
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(payload)
			return
		}
		httperr.WriteJSON(w, http.StatusOK, v)
		return
	}
	code, message := httperr.CodeServiceUnavailable, "The saved game could not be loaded. Please try again."
	switch {
	case errors.Is(e, ErrInvalid), errors.Is(e, rules.ErrInvalid), errors.Is(e, rules.ErrOverflow):
		code, message = httperr.CodeInvalidRequest, "Check the selected action or amount."
	case errors.Is(e, authz.ErrUnauthorized), errors.Is(e, resources.ErrUnauthorized):
		code, message = httperr.CodeUnauthorized, "Sign in to continue."
	case errors.Is(e, authz.ErrForbidden), errors.Is(e, resources.ErrForbidden):
		code, message = httperr.CodeForbidden, "This account cannot play this game."
	case errors.Is(e, ErrConflict), errors.Is(e, rules.ErrBusy):
		code, message = httperr.CodeConflict, "The saved state changed. Reload it to continue."
	case errors.Is(e, ErrNotFound):
		code, message = httperr.CodeNotFound, "The saved game or period was not found."
	case errors.Is(e, ErrClosed):
		code, message = httperr.CodeFeatureDisabled, "This game is closed. Your progress is saved."
	case errors.Is(e, ErrDailyLimit):
		code, message = httperr.CodeResourceLimitExceeded, "The daily exchange allowance is too low. Choose a smaller amount or try again tomorrow."
	case errors.Is(e, ErrCapacity):
		code, message = httperr.CodeResourceLimitExceeded, "Please wait briefly and try again."
	case errors.Is(e, ledger.ErrInsufficientBalance), errors.Is(e, rules.ErrFunds):
		code, message = httperr.CodeInsufficientCredits, "There is not enough available balance."
	case errors.Is(e, maintenance.ErrMaintenanceOn), errors.Is(e, resources.ErrMaintenance):
		code, message = httperr.CodeMaintenance, "The site is under maintenance."
	}
	if code == httperr.CodeServiceUnavailable {
		category := "internal"
		attrs := []any{"operation", safeOperation(r)}
		var sqliteCode interface{ Code() int }
		switch {
		case errors.Is(e, ErrInvariant):
			category = "stored_state"
		case errors.Is(e, context.Canceled):
			category = "cancelled"
		case errors.Is(e, context.DeadlineExceeded):
			category = "deadline"
		case errors.As(e, &sqliteCode):
			category = "sqlite"
			attrs = append(attrs, "sqlite_base_code", sqliteCode.Code()&255, "sqlite_extended_code", sqliteCode.Code())
		}
		attrs = append(attrs, "category", category)
		slog.Error("saved fishing request failed", attrs...)
	}
	httperr.WriteError(w, httperr.New(code, message))
}

func safeOperation(r *http.Request) string {
	switch r.URL.Path {
	case baseRoute + "/profile":
		return "read_profile"
	case baseRoute + "/rules":
		return "read_rules"
	case baseRoute + "/casts":
		return "start_cast"
	case baseRoute + "/actions":
		return "profile_action"
	case baseRoute + "/collection-claims":
		return "collection_claim"
	case baseRoute + "/exchange":
		return "exchange"
	case baseRoute + "/exchange/quote":
		return "exchange_quote"
	case adminBaseRoute + "/periods":
		return "read_periods"
	}
	if strings.HasPrefix(r.URL.Path, baseRoute+"/casts/") {
		switch {
		case strings.HasSuffix(r.URL.Path, "/checkpoint"):
			return "checkpoint"
		case strings.HasSuffix(r.URL.Path, "/pause"):
			return "pause_cast"
		case strings.HasSuffix(r.URL.Path, "/resume"):
			return "resume_cast"
		default:
			return "read_cast"
		}
	}
	return "other"
}

// RegisterRoutes uses the existing session, CSRF and account-lifecycle bridges.
func RegisterRoutes(users resources.UserRouteRegistrar, continuation resources.ContinuationUserRouteRegistrar, admins host.AdminRegistrar, s *Service) error {
	if users == nil || admins == nil || s == nil {
		return ErrInvalid
	}
	get := func(fn func(*http.Request, int64) (any, error)) resources.AuthorizedUserHandler {
		return func(w http.ResponseWriter, r *http.Request, p resources.UserPrincipal) {
			if !empty(r) {
				respond(w, r, nil, ErrInvalid)
				return
			}
			v, e := fn(r, p.UserID)
			respond(w, r, v, e)
		}
	}
	for _, route := range []struct {
		path string
		fn   func(*http.Request, int64) (any, error)
	}{
		{baseRoute + "/profile", func(r *http.Request, id int64) (any, error) { return s.Profile(r.Context(), id) }},
		{baseRoute + "/casts/{id}", func(r *http.Request, id int64) (any, error) { return s.Cast(r.Context(), id, r.PathValue("id")) }},
		{baseRoute + "/rules", func(r *http.Request, id int64) (any, error) {
			tx, e := s.readDatabase.BeginTx(r.Context(), &sql.TxOptions{ReadOnly: true})
			if e != nil {
				return nil, e
			}
			defer tx.Rollback()
			if e = s.authorize(r.Context(), tx, id, false); e != nil {
				return nil, e
			}
			if e = tx.Commit(); e != nil {
				return nil, e
			}
			return struct {
				RulesID string          `json:"rules_id"`
				Catalog json.RawMessage `json:"catalog"`
			}{rules.RulesID, rules.CatalogJSON()}, nil
		}},
	} {
		if e := continuation.RegisterContinuationUserRoute("GET", route.path, func(w http.ResponseWriter, r *http.Request, p resources.ContinuationUserPrincipal) {
			get(route.fn)(w, r, resources.UserPrincipal{UserID: p.UserID})
		}); e != nil {
			return e
		}
	}
	type postFn func(*http.Request, int64, string) (any, error)
	posts := []struct {
		path string
		fn   postFn
	}{
		{"/collection-claims", func(r *http.Request, user int64, k string) (any, error) {
			var in CollectionInput
			if e := decode(r, &in, "location"); e != nil {
				return nil, e
			}
			out, e := s.ClaimCollection(r.Context(), user, k, in)
			return out.httpValue(), e
		}},
		{"/exchange", func(r *http.Request, user int64, k string) (any, error) {
			var in ExchangeInput
			if e := decode(r, &in, "direction", "quantity", "expected_settings_revision", "expected_profile_revision"); e != nil {
				return nil, e
			}
			out, e := s.Exchange(r.Context(), user, k, in)
			return out.httpValue(), e
		}},
		{"/actions", func(r *http.Request, user int64, k string) (any, error) {
			var in ActionInput
			if e := decode(r, &in, "action", "expected_profile_revision"); e != nil {
				return nil, e
			}
			out, e := s.Action(r.Context(), user, k, in)
			return out.httpValue(), e
		}},
		{"/casts", func(r *http.Request, user int64, k string) (any, error) {
			var in StartInput
			if e := decode(r, &in, "expected_profile_revision"); e != nil {
				return nil, e
			}
			out, e := s.Start(r.Context(), user, k, in)
			return out.httpValue(), e
		}},
		{"/casts/{id}/checkpoint", func(r *http.Request, user int64, k string) (any, error) {
			var in CheckpointInput
			if e := decode(r, &in, "generation", "expected_revision", "from_tick", "to_tick", "initial_held", "edges"); e != nil {
				return nil, e
			}
			out, e := s.Checkpoint(r.Context(), user, r.PathValue("id"), k, in)
			return out.httpValue(), e
		}},
		{"/casts/{id}/pause", func(r *http.Request, user int64, k string) (any, error) {
			var in ControlInput
			if e := decode(r, &in, "generation", "expected_revision"); e != nil {
				return nil, e
			}
			out, e := s.Pause(r.Context(), user, r.PathValue("id"), k, in)
			return out.httpValue(), e
		}},
		{"/casts/{id}/resume", func(r *http.Request, user int64, k string) (any, error) {
			var in ControlInput
			if e := decode(r, &in, "generation", "expected_revision"); e != nil {
				return nil, e
			}
			out, e := s.Resume(r.Context(), user, r.PathValue("id"), k, in)
			return out.httpValue(), e
		}},
	}
	for _, route := range posts {
		handler := func(w http.ResponseWriter, r *http.Request, p resources.UserPrincipal) {
			k, err := key(r)
			if err != nil {
				respond(w, r, nil, err)
				return
			}
			out, err := route.fn(r, p.UserID, k)
			respond(w, r, out, err)
		}
		var err error
		if route.path == "/casts/{id}/pause" {
			err = continuation.RegisterContinuationUserRoute("POST", baseRoute+route.path, func(w http.ResponseWriter, r *http.Request, p resources.ContinuationUserPrincipal) {
				handler(w, r, resources.UserPrincipal{UserID: p.UserID})
			})
		} else {
			err = users.RegisterUserRoute("POST", baseRoute+route.path, handler)
		}
		if err != nil {
			return err
		}
	}
	if e := users.RegisterUserRoute("POST", baseRoute+"/exchange/quote", func(w http.ResponseWriter, r *http.Request, p resources.UserPrincipal) {
		var in QuoteInput
		if e := decode(r, &in, "direction", "quantity"); e != nil {
			respond(w, r, nil, e)
			return
		}
		out, e := s.Quote(r.Context(), p.UserID, in)
		respond(w, r, out, e)
	}); e != nil {
		return e
	}
	if e := admins.RegisterAdminRoute("GET", adminBaseRoute+"/periods", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		page, size := 1, 20
		for name, values := range q {
			if (name != "page" && name != "page_size") || len(values) != 1 {
				respond(w, r, nil, ErrInvalid)
				return
			}
		}
		var e error
		if v := q.Get("page"); v != "" {
			page, e = strconv.Atoi(v)
			if e != nil {
				respond(w, r, nil, ErrInvalid)
				return
			}
		}
		if v := q.Get("page_size"); v != "" {
			size, e = strconv.Atoi(v)
			if e != nil {
				respond(w, r, nil, ErrInvalid)
				return
			}
		}
		if r.Body != nil {
			raw, e := io.ReadAll(io.LimitReader(r.Body, 1))
			if e != nil || len(raw) > 0 {
				respond(w, r, nil, ErrInvalid)
				return
			}
		}
		out, e := s.Periods(r.Context(), page, size)
		respond(w, r, out, e)
	})); e != nil {
		return e
	}
	return nil
}
