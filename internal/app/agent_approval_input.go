package app

import (
	"encoding/json"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/aiagent"
	"github.com/waiting-here/NonbiriAPI/internal/auth"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

// Only route-specific fields can receive operator-supplied values.
type managementProposal struct {
	auth.ManagementRequest
	ApprovalInput  string `json:"approval_input,omitempty"`
	approvalFields []string
}

func managementApprovalField(route string) string {
	switch route {
	case "PUT /admin/api/ai/driver", "POST /admin/api/ai/drivers", "PUT /admin/api/ai/drivers/{id}":
		return "api_key"
	case "PUT /admin/api/ai/config":
		return "search_api_key"
	case "PUT /admin/api/limited-activities/picture-book/upstream":
		return "picture_book_secret"
	case "PUT /admin/api/charity-models/{id}/request-adaptation", "PUT /admin/api/charity-models/{id}/bindings/{bindingId}/request-adaptation":
		return "protected_values"
	case "POST /admin/api/ai/chatgpt/import":
		return "connection_file"
	case "POST /admin/api/limited-activities/fat-fish/levels/import":
		return "level_file"
	}
	return ""
}

// Display the destination from the same request that will receive the key.
// The original handler still owns validation and egress policy.
func (p managementProposal) destination() string {
	var fields struct {
		BaseURL   string `json:"base_url"`
		SearchURL string `json:"search_url"`
		Settings  struct {
			BaseURL string `json:"base_url"`
		} `json:"settings"`
	}
	if p.ApprovalInput == "" || json.Unmarshal(p.Body, &fields) != nil {
		return ""
	}
	switch p.Route {
	case "PUT /admin/api/ai/config":
		return fields.SearchURL
	case "POST /admin/api/ai/drivers", "PUT /admin/api/ai/drivers/{id}":
		return fields.Settings.BaseURL
	default:
		return fields.BaseURL
	}
}

// Build a fresh, dispatch-only body. Never attach the supplied value to a
// plan, preview, request key, model message or replay record.
func (p *managementProposal) request(actor aiagent.Actor, value string) (auth.ManagementRequest, error) {
	req := p.ManagementRequest
	if p.ApprovalInput == "" {
		if value != "" {
			return auth.ManagementRequest{}, aiagent.ErrInvalid
		}
		return req, nil
	}
	if actor.Role != "admin" || actor.Automatic || p.ApprovalInput != managementApprovalField(req.Route) ||
		req.BodyBase64 != "" || req.ContentType != "" {
		return auth.ManagementRequest{}, aiagent.ErrInvalid
	}
	if p.ApprovalInput == "protected_values" {
		var values []string
		if value != "" && (json.Unmarshal([]byte(value), &values) != nil || values == nil) {
			return auth.ManagementRequest{}, aiagent.ErrInvalid
		}
		var err error
		req.Body, p.approvalFields, err = requestadaptation.FillProtectedInputs(req.Body, values)
		if err != nil {
			return auth.ManagementRequest{}, aiagent.ErrInvalid
		}
		return req, nil
	}
	if p.ApprovalInput == "connection_file" || p.ApprovalInput == "level_file" {
		if len(req.Body) != 0 {
			return auth.ManagementRequest{}, aiagent.ErrInvalid
		}
		if value != "" {
			req.Body = json.RawMessage(value)
		}
		return req, nil
	}
	var body map[string]json.RawMessage
	if json.Unmarshal(req.Body, &body) != nil || body == nil {
		return auth.ManagementRequest{}, aiagent.ErrInvalid
	}
	field := p.ApprovalInput
	if field == "picture_book_secret" {
		var secret struct {
			Mode string `json:"mode"`
		}
		for k := range body {
			if k != "secret" && strings.EqualFold(k, "secret") {
				return auth.ManagementRequest{}, aiagent.ErrInvalid
			}
		}
		if decodeManagement(body["secret"], &secret) != nil || secret.Mode != "replace" {
			return auth.ManagementRequest{}, aiagent.ErrInvalid
		}
		if value != "" {
			body["secret"], _ = json.Marshal(map[string]string{"mode": "replace", "value": value})
		}
	} else {
		for k := range body {
			if strings.EqualFold(k, field) {
				return auth.ManagementRequest{}, aiagent.ErrInvalid
			}
		}
		if value != "" {
			body[field], _ = json.Marshal(value)
		}
	}
	// Use the same field ordering for both preview and dispatch. In particular,
	// case-insensitive JSON struct matches must resolve to the same destination.
	req.Body, _ = json.Marshal(body)
	return req, nil
}
