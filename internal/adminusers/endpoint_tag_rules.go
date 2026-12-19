package adminusers

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/endpointtags"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

const routeEndpointTagRules = routeEndpointOverview + "/tag-rules"

type EndpointTagRule struct {
	Pattern string   `json:"pattern"`
	Action  string   `json:"action"`
	Tags    []string `json:"tags"`
}

func readEndpointTagRules(ctx context.Context, tx *sql.Tx, selection string, args ...any) ([]EndpointTagRule, error) {
	rows, err := tx.QueryContext(ctx, `SELECT r.domain,r.action,(SELECT COALESCE(group_concat(tag,','),'') FROM
 (SELECT tag FROM endpoint_tag_rule_tags WHERE domain=r.domain ORDER BY tag)) FROM (`+selection+`) r`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []EndpointTagRule{}
	for rows.Next() {
		item := EndpointTagRule{Tags: []string{}}
		var domain, tags string
		if err := rows.Scan(&domain, &item.Action, &tags); err != nil {
			return nil, err
		}
		item.Pattern = "*." + domain
		if tags != "" {
			item.Tags = strings.Split(tags, ",")
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (s *Service) endpointTagRules(ctx context.Context, actorID int64, role managementRole, q, pattern string, requested pagination.Request) (Page[EndpointTagRule], error) {
	if !requested.Valid() || (q != "" && !validFilter(q)) {
		return Page[EndpointTagRule]{}, ErrInvalidRequest
	}
	clause, term := "instr(domain,?)>0", strings.TrimPrefix(strings.ToLower(q), "*.")
	if pattern != "" {
		pattern = endpointtags.Pattern(pattern)
		if pattern == "" || q != "" {
			return Page[EndpointTagRule]{}, ErrInvalidRequest
		}
		clause, term = "domain=?", pattern[2:]
	}
	ctx, cancel := context.WithTimeout(ctx, pageReadTimeout)
	defer cancel()
	tx, err := s.beginEndpointManagement(ctx, actorID, role, true, "endpoints.read")
	if err != nil {
		return Page[EndpointTagRule]{}, err
	}
	defer tx.Rollback()
	var total int64
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM endpoint_tag_rules WHERE `+clause, term).Scan(&total); err != nil {
		return Page[EndpointTagRule]{}, err
	}
	metadata, offset, err := requested.Window(total)
	if err != nil {
		return Page[EndpointTagRule]{}, err
	}
	data, err := readEndpointTagRules(ctx, tx, `SELECT domain,action FROM endpoint_tag_rules WHERE `+clause+` ORDER BY domain LIMIT ? OFFSET ?`, term, requested.Size, offset)
	if err != nil {
		return Page[EndpointTagRule]{}, err
	}
	if err := tx.Commit(); err != nil {
		return Page[EndpointTagRule]{}, err
	}
	return Page[EndpointTagRule]{Data: data, Pagination: &metadata}, nil
}

type endpointRuleChange struct {
	EndpointTagRule
	Expected *EndpointTagRule `json:"expected_rule"`
	checked  bool
}

// Omission keeps the original upsert/delete contract and receipt identity.
// An explicit null for PUT means the editor is creating a new pattern.
func (c endpointRuleChange) canonical() any {
	if c.checked {
		return c
	}
	return c.EndpointTagRule
}

func (r *EndpointTagRule) normalize() bool {
	r.Pattern = endpointtags.Pattern(r.Pattern)
	if r.Pattern == "" || r.Tags == nil {
		return false
	}
	switch r.Action {
	case "add":
		if len(r.Tags) == 0 {
			return false
		}
	case "remove":
		return len(r.Tags) == 0
	default:
		return false
	}
	for _, tag := range r.Tags {
		if !endpointtags.Valid(tag) {
			return false
		}
	}
	slices.Sort(r.Tags)
	r.Tags = slices.Compact(r.Tags)
	return true
}

func decodeEndpointTagRule(object map[string]json.RawMessage, remove bool) (endpointRuleChange, bool) {
	fields := []string{"pattern", "action", "tags"}
	if remove {
		fields = []string{"pattern"}
	}
	var change endpointRuleChange
	if !allowedObject(object, fields, []string{"expected_rule"}) || json.Unmarshal(object["pattern"], &change.Pattern) != nil {
		return change, false
	}
	if remove {
		change.Pattern = endpointtags.Pattern(change.Pattern)
		if change.Pattern == "" {
			return change, false
		}
	} else if json.Unmarshal(object["action"], &change.Action) != nil || json.Unmarshal(object["tags"], &change.Tags) != nil || !change.normalize() {
		return change, false
	}
	raw, ok := object["expected_rule"]
	if !ok {
		return change, true
	}
	change.checked = true
	if string(raw) == "null" {
		return change, !remove
	}
	var previous map[string]json.RawMessage
	if json.Unmarshal(raw, &previous) != nil || !exactObject(previous, "pattern", "action", "tags") {
		return change, false
	}
	var expected EndpointTagRule
	if json.Unmarshal(raw, &expected) != nil || !expected.normalize() || expected.Pattern != change.Pattern {
		return change, false
	}
	change.Expected = &expected
	return change, true
}

// Compare only the selected pattern. Neighbouring rules may change while a
// draft is open. Successful retries have already returned their receipt.
func (c endpointRuleChange) check(ctx context.Context, tx *sql.Tx, domain string) error {
	if !c.checked {
		return nil
	}
	current, err := readEndpointTagRules(ctx, tx, `SELECT domain,action FROM endpoint_tag_rules WHERE domain=?`, domain)
	if err != nil {
		return err
	}
	if c.Expected == nil && len(current) == 0 {
		return nil
	}
	if c.Expected != nil && len(current) == 1 && c.Expected.Action == current[0].Action && slices.Equal(c.Expected.Tags, current[0].Tags) {
		return nil
	}
	return ErrConflict
}

func (s *Service) mutateEndpointTagRule(ctx context.Context, actorID int64, role managementRole, control ControlMutation, input endpointRuleChange, remove bool) (MutationResult[struct{}], error) {
	empty := MutationResult[struct{}]{}
	pattern := input.Pattern
	tx, err := s.beginEndpointManagement(ctx, actorID, role, false, "endpoints.tags")
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	decision, err := beginControlMutation(ctx, tx, actorID, role, control, s.now().Unix())
	if err != nil {
		return empty, err
	}
	if decision.Kind == idempotency.Replay {
		if err := tx.Commit(); err != nil {
			return empty, err
		}
		return replayJSON[struct{}](decision)
	}
	domain := pattern[2:]
	managementlog.SetTarget(ctx, "endpoint_tag_rule", domain, pattern)
	if err := input.check(ctx, tx, domain); err != nil {
		return empty, err
	}
	if remove {
		result, err := tx.ExecContext(ctx, `DELETE FROM endpoint_tag_rules WHERE domain=?`, domain)
		if err != nil {
			return empty, err
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return empty, err
		}
		if affected == 0 {
			managementlog.SetResult(ctx, managementlog.Result{Outcome: managementlog.NoChange})
		}
	} else {
		if _, err := tx.ExecContext(ctx, `DELETE FROM endpoint_tag_rule_tags WHERE domain=?`, domain); err != nil {
			return empty, err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO endpoint_tag_rules(domain,action) VALUES(?,?) ON CONFLICT(domain) DO UPDATE SET action=excluded.action`, domain, input.Action); err != nil {
			return empty, err
		}
		for _, tag := range input.Tags {
			if _, err := tx.ExecContext(ctx, `INSERT INTO endpoint_tag_rule_tags(domain,tag) VALUES(?,?) ON CONFLICT DO NOTHING`, domain, tag); err != nil {
				return empty, err
			}
		}
	}
	if err := idempotency.Complete(ctx, tx, decision, http.StatusNoContent, []byte{}); err != nil {
		return empty, err
	}
	if err := tx.Commit(); err != nil {
		return empty, err
	}
	return MutationResult[struct{}]{Status: http.StatusNoContent, Body: []byte{}}, nil
}

func (api *httpAPI) getEndpointTagRules(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
	if !requireNoBody(w, r) {
		return
	}
	values, ok := strictQuery(w, r, "q", "pattern", "page", "page_size")
	if !ok {
		return
	}
	pattern := values.Get("pattern")
	if values.Has("pattern") && (pattern == "" || values.Has("q")) {
		writeError(w, ErrInvalidRequest)
		return
	}
	page, _, err := pagination.Parse(values)
	if err != nil {
		writeError(w, ErrInvalidRequest)
		return
	}
	result, err := api.service.endpointTagRules(r.Context(), p.UserID, api.role, values.Get("q"), pattern, page)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (api *httpAPI) writeEndpointTagRule(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
	object, ok := decodeStrictObject(w, r)
	if !ok {
		return
	}
	remove := r.Method == http.MethodDelete
	input, ok := decodeEndpointTagRule(object, remove)
	if !ok {
		writeError(w, ErrInvalidRequest)
		return
	}
	control, ok := makeControl(w, r, api.role.route(routeEndpointTagRules), 0, input.canonical())
	if !ok {
		return
	}
	control.PathIDs = []string{}
	result, err := api.service.mutateEndpointTagRule(r.Context(), p.UserID, api.role, control, input, remove)
	if err != nil {
		writeError(w, err)
		return
	}
	writeMutation(w, result.Status, result.Body)
}
