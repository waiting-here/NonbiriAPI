package adminusers

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/blacklist"
	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
)

const routeBlacklist = "/admin/api/blacklist"
const routeBlacklistRemove = "/admin/api/blacklist/{discordID}/remove"
const routeBlacklistEvents = "/admin/api/blacklist/{discordID}/events"

func (api *httpAPI) listBlacklist(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
	if !requireNoBody(w, r) {
		return
	}
	values, ok := strictQuery(w, r, "q", "discord_id", "actor_kind", "actor_user_id", "cursor", "limit", "page", "page_size")
	if !ok {
		return
	}
	query := BlacklistQuery{Q: values.Get("q"), DiscordID: values.Get("discord_id"), ActorKind: values.Get("actor_kind")}
	if raw, set := singleQuery(values, "actor_user_id"); set {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 || strconv.FormatInt(id, 10) != raw {
			writeError(w, ErrInvalidRequest)
			return
		}
		query.ActorUserID = id
	}
	if !parsePageQuery(w, values, &query.Cursor, &query.Limit, &query.Page) {
		return
	}
	if _, set := values["q"]; set && !validFilter(query.Q) {
		writeError(w, ErrInvalidRequest)
		return
	}
	if _, set := values["discord_id"]; set && !validDiscordID(query.DiscordID) {
		writeError(w, ErrInvalidRequest)
		return
	}
	result, err := api.service.listBlacklistFiltered(r.Context(), p.UserID, api.role, query)
	if err != nil {
		writeError(w, err)
		return
	}
	httperr.WriteDisplayJSON(w, http.StatusOK, result)
}

func (api *httpAPI) listBlacklistEvents(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
	if !requireNoBody(w, r) {
		return
	}
	values, ok := strictQuery(w, r, "page", "page_size")
	if !ok {
		return
	}
	page, _, err := pagination.Parse(values)
	if err != nil {
		writeError(w, ErrInvalidRequest)
		return
	}
	result, err := api.service.listBlacklistEvents(r.Context(), p.UserID, api.role, r.PathValue("discordID"), page)
	if err != nil {
		writeError(w, err)
		return
	}
	httperr.WriteJSON(w, http.StatusOK, result)
}

func (api *httpAPI) addBlacklist(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
	object, ok := decodeStrictObject(w, r)
	if !ok {
		return
	}
	if !exactObject(object, "discord_id", "reason") {
		writeError(w, ErrInvalidRequest)
		return
	}
	id, validID := requiredString(object, "discord_id")
	reason, validReasonField := requiredString(object, "reason")
	if !validID || !validReasonField || !validDiscordID(id) {
		writeError(w, ErrInvalidRequest)
		return
	}
	reason, err := blacklist.NormalizeNote(reason)
	if err != nil {
		writeError(w, ErrInvalidRequest)
		return
	}
	control, ok := makeControl(w, r, api.role.route(routeBlacklist), 0, map[string]string{"discord_id": id, "reason": reason})
	if !ok {
		return
	}
	control.PathIDs = []string{}
	result, err := api.service.setBlacklist(r.Context(), p.UserID, api.role, control, blacklistChange{discordID: id, reason: reason, add: true})
	if err != nil {
		writeError(w, err)
		return
	}
	writeMutation(w, result.Status, result.Body)
}

// An empty body remains the legacy unconditional request. Any supplied
// body must be a complete, strictly validated removal precondition.
func blacklistRemovalBody(w http.ResponseWriter, r *http.Request) (map[string]string, error) {
	result := map[string]string{}
	if r.Body == nil {
		return result, nil
	}
	body, err := httpapi.ReadBody(w, r, httpapi.BodyOptions{MaxBytes: idempotency.MaxControlBodyBytes})
	if errors.Is(err, httpapi.ErrTooLarge) {
		return nil, ErrPayloadTooLarge
	}
	if err != nil {
		return nil, ErrInvalidRequest
	}
	if len(body) == 0 {
		return result, nil
	}
	defer clear(body)
	var object map[string]json.RawMessage
	if strictjson.ValidateObject(body) != nil || httpapi.DecodeJSON(body, &object) != nil || !exactObject(object, "expected_version") {
		return nil, ErrInvalidRequest
	}
	version, ok := requiredString(object, "expected_version")
	if !ok || len(version) != 64 || version != strings.ToLower(version) {
		return nil, ErrInvalidRequest
	}
	if _, err = hex.DecodeString(version); err != nil {
		return nil, ErrInvalidRequest
	}
	result["expected_version"] = version
	return result, nil
}

func (api *httpAPI) removeBlacklist(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
	if !requireEmptyQuery(w, r) {
		return
	}
	id := r.PathValue("discordID")
	if !validDiscordID(id) {
		writeError(w, ErrInvalidRequest)
		return
	}
	body, err := blacklistRemovalBody(w, r)
	if err != nil {
		writeError(w, err)
		return
	}
	control, ok := makeControl(w, r, routeBlacklistRemove, 0, body)
	if !ok {
		return
	}
	control.PathIDs = []string{id}
	result, err := api.service.setBlacklist(r.Context(), p.UserID, api.role, control, blacklistChange{discordID: id, expectedVersion: body["expected_version"]})
	if err != nil {
		writeError(w, err)
		return
	}
	writeMutation(w, result.Status, result.Body)
}
