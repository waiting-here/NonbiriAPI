package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/aiagent"
	"github.com/waiting-here/NonbiriAPI/internal/auth"
)

func TestAgentPrivateApprovalGoesOnlyToTheRequestedHandler(t *testing.T) {
	f, replies := newAgentWireFixture(t)
	configureAgentDriver(t, f)
	configureAgentWorkflow(t, f, "off", true)
	const value = "synthetic-approval-input-never-in-chat"
	body := map[string]any{"name": "Private approval fixture", "expected_revision": "0", "settings": map[string]any{"provider": "responses", "base_url": f.upstream.URL + "/agent/v1", "model": "fixture-responses", "context_window": 32768, "output_reserve_tokens": 1024, "max_output_tokens": 0, "extra_parameters": map[string]any{}, "concurrency": 1, "timeout_seconds": 30}}
	req := map[string]any{"route": "POST /admin/api/ai/drivers", "body": body, "approval_input": "api_key"}
	replies <- map[string]any{"role": "assistant", "content": "", "tool_calls": []any{agentToolCall(t, "driver-create", "propose_management_operation", req)}}
	f.call("POST", "/admin/api/ai/chat/messages", map[string]any{"content": "Prepare a new driver", "expected_generation": "0", "request_key": "create-private-driver-123"}, f.adminCookie, true)
	chat := waitAgentChat(t, f, "waiting_confirmation")
	plan := chat["plans"].([]any)[0].(map[string]any)
	preview := plan["preview"].([]any)[0].(map[string]any)
	if preview["approval_input"] != "api_key" || preview["approval_destination"] != f.upstream.URL+"/agent/v1" {
		t.Fatal("missing key slot", preview)
	}
	path := "/admin/api/ai/chat/plans/" + plan["id"].(string) + "/decision"
	for _, bad := range []map[string]any{{"approve": true}, {"approve": false, "approval_value": value}} {
		if out := f.request("POST", path, bad, f.adminCookie, true); out.Code != 400 {
			t.Fatalf("invalid input ran or claimed plan, status %d", out.Code)
		}
	}
	decision := f.call("POST", path, map[string]any{"approve": true, "approval_value": value}, f.adminCookie, true)
	if decision["state"] != "approved" {
		t.Fatal("operation was not approved")
	}
	after := waitAgentChat(t, f, "completed")
	replay := f.call("POST", path, map[string]any{"approve": true}, f.adminCookie, true)
	config := f.call("GET", "/admin/api/ai/drivers", nil, f.adminCookie, true)
	found := 0
	for _, p := range config["profiles"].([]any) {
		profile := p.(map[string]any)
		if profile["name"] == body["name"] && profile["settings"].(map[string]any)["has_key"] == true {
			found++
		}
	}
	if found != 1 || replay["state"] != "approved" {
		t.Fatal("expected one configured driver", found)
	}
	raw, _ := json.Marshal([]any{decision, after, replay, config})
	if strings.Contains(string(raw), value) {
		t.Fatal("approval value exposed in plan, chat or configuration")
	}
	for _, q := range []string{
		"SELECT COUNT(*) FROM ai_agent_plans WHERE instr(result,?)>0",
		"SELECT COUNT(*) FROM ai_agent_messages WHERE instr(content,?)>0",
	} {
		var count int
		if err := f.store.ReadDB().QueryRow(q, value).Scan(&count); err != nil || count != 0 {
			t.Fatal("persisted private input", count, err)
		}
	}
}

func TestAgentProtectedApprovalRoundTrip(t *testing.T) {
	f, replies := newAgentWireFixture(t)
	configureAgentDriver(t, f)
	configureAgentWorkflow(t, f, "off", true)
	model := f.call("POST", "/admin/api/charity-models", map[string]any{
		"provider": "assistant", "model": "protected", "enabled": true, "is_mainstream": false, "flatten_tool_calls": false,
		"pricing":  map[string]any{"mode": "per_request", "user_price": "0", "donor_reward": "0"},
		"discount": map[string]any{"enabled": false, "percent": 100, "start_at": nil, "end_at": nil},
	}, f.adminCookie, true)
	req := map[string]any{"route": "PUT /admin/api/charity-models/{id}/request-adaptation", "path_params": map[string]any{"id": model["id"]}, "approval_input": "protected_values",
		"body": json.RawMessage(`{"expected_revision":"0","fixed_headers":{"mode":"replace","values":{"X-Token":{"action":"replace","value":"","sensitive_paths":[""]}}},"body_defaults":{"mode":"replace","values":{"/extra":{"action":"replace","value":{"key":""},"sensitive_paths":["/key"]}}}}`)}
	replies <- map[string]any{"role": "assistant", "content": "", "tool_calls": []any{agentToolCall(t, "private-settings", "propose_management_operation", req)}}
	f.call("POST", "/admin/api/ai/chat/messages", map[string]any{"content": "Prepare protected settings", "expected_generation": "0", "request_key": "protected-settings-12345"}, f.adminCookie, true)
	chat := waitAgentChat(t, f, "waiting_confirmation")
	plan := chat["plans"].([]any)[0].(map[string]any)
	preview := plan["preview"].([]any)[0].(map[string]any)
	if len(preview["approval_fields"].([]any)) != 2 {
		t.Fatal("missing private fields")
	}
	path := "/admin/api/ai/chat/plans/" + plan["id"].(string) + "/decision"
	if out := f.request("POST", path, map[string]any{"approve": true, "approval_value": `["only-one"]`}, f.adminCookie, true); out.Code != 400 {
		t.Fatalf("incomplete approval %d", out.Code)
	}
	decision := f.call("POST", path, map[string]any{"approve": true, "approval_value": `["private-header-token","private-body-token"]`}, f.adminCookie, true)
	if decision["state"] != "approved" {
		t.Fatal("private settings did not execute")
	}
	after := waitAgentChat(t, f, "completed")
	settings := f.call("GET", "/admin/api/charity-models/"+model["id"].(string)+"/request-adaptation", nil, f.adminCookie, true)
	raw, _ := json.Marshal([]any{decision, after, settings})
	if settings["revision"] != "1" || strings.Contains(string(raw), "private-header-token") || strings.Contains(string(raw), "private-body-token") {
		t.Fatal("protected values exposed or not saved")
	}
}

func TestAgentApprovalInputNeverAcceptsArbitraryFields(t *testing.T) {
	admin := aiagent.Actor{Role: "admin"}
	for _, tc := range []struct{ route, field, body, value, fragment string }{
		{"PUT /admin/api/ai/config", "search_api_key", `{"search_url":"https://search.invalid"}`, "synthetic", `"search_api_key":"synthetic"`},
		{"PUT /admin/api/charity-models/{id}/bindings/{bindingId}/request-adaptation", "protected_values", `{"expected_revision":"0","fixed_headers":{"mode":"replace","values":{"X-Auth":{"action":"replace","value":"","sensitive_paths":[""]}}}}`, `["synthetic"]`, `"value":"synthetic"`},
		{"PUT /admin/api/limited-activities/picture-book/upstream", "picture_book_secret", `{"secret":{"mode":"replace"}}`, "synthetic", `"value":"synthetic"`},
		{"POST /admin/api/ai/chatgpt/import", "connection_file", "", `{"envelope":"synthetic"}`, "synthetic"},
		{"POST /admin/api/limited-activities/fat-fish/levels/import", "level_file", "", `{"draft":"synthetic"}`, "synthetic"},
	} {
		p := managementProposal{ManagementRequest: auth.ManagementRequest{Route: tc.route, Body: json.RawMessage(tc.body)}, ApprovalInput: tc.field}
		req, err := p.request(admin, tc.value)
		if err != nil || !strings.Contains(string(req.Body), tc.fragment) || string(p.Body) != tc.body {
			t.Fatal(tc.field, "incorrect placement", err)
		}
		if _, err := p.request(aiagent.Actor{Role: "level6"}, tc.value); err == nil {
			t.Fatal("private input exposed to steward")
		}
		p.Route = "PATCH /admin/api/site-config/{key}"
		if _, err := p.request(admin, tc.value); err == nil {
			t.Fatal("redirected private input")
		}
	}
	for _, body := range []string{`{"api_key":""}`, `{"API_KEY":"wrong"}`, `null`} {
		p := managementProposal{ManagementRequest: auth.ManagementRequest{Route: "PUT /admin/api/ai/driver", Body: json.RawMessage(body)}, ApprovalInput: "api_key"}
		if _, err := p.request(admin, "synthetic"); err == nil {
			t.Fatal("overwrote existing value")
		}
	}
}

func TestAgentApprovalDestinationMatchesDispatchedKey(t *testing.T) {
	p := managementProposal{ManagementRequest: auth.ManagementRequest{Route: "PUT /admin/api/ai/driver", Body: json.RawMessage(`{"base_url":"https://first.invalid","BASE_URL":"https://second.invalid"}`)}, ApprovalInput: "api_key"}
	admin := aiagent.Actor{Role: "admin"}
	preview, err := p.request(admin, "")
	if err != nil {
		t.Fatal(err)
	}
	req, err := p.request(admin, "synthetic")
	if err != nil {
		t.Fatal(err)
	}
	var sent struct {
		BaseURL string `json:"base_url"`
	}
	p.ManagementRequest = preview
	if json.Unmarshal(req.Body, &sent) != nil || sent.BaseURL == "" || p.destination() != sent.BaseURL {
		t.Fatal("preview disclosed the wrong destination")
	}
	p = managementProposal{ManagementRequest: auth.ManagementRequest{Route: "PUT /admin/api/limited-activities/picture-book/upstream", Body: json.RawMessage(`{"secret":{"mode":"replace"},"SECRET":{"mode":"keep"}}`)}, ApprovalInput: "picture_book_secret"}
	if _, err = p.request(admin, "synthetic"); err == nil {
		t.Fatal("ambiguous secret placement")
	}
}

func TestAgentCatalogFindsAuthorizedExportsAndPrivateInputs(t *testing.T) {
	f, _ := newAgentWireFixture(t)
	configureAgentDriver(t, f)
	configureAgentWorkflow(t, f, "preview", true)
	o := &agentOperations{runtime: f.app.Load().authRuntime}
	admin := managementTestActor(t, f, "")
	steward := managementTestActor(t, f, f.users[2].ID)
	for _, tc := range []struct{ args, want string }{
		{`{"search":"请求日志 导出 export.csv","limit":1}`, `"download":true`},
		{`{"search":"助手","route":"POST /admin/api/ai/drivers"}`, `"approval_input":"api_key"`},
		{`{"document":"api-contract.md","limit":1}`, `"next_offset":1`},
	} {
		raw, err := o.managementCatalog(t.Context(), admin, json.RawMessage(tc.args))
		if err != nil || !strings.Contains(string(raw), tc.want) {
			t.Fatal(tc.args, err, string(raw))
		}
	}
	raw, err := o.managementCatalog(t.Context(), steward, json.RawMessage(`{"search":"助手"}`))
	if err != nil || strings.Contains(string(raw), "/admin/api/") || strings.Contains(string(raw), "approval_input") {
		t.Fatal("steward catalog leaked an admin route", err)
	}
	export := json.RawMessage(`{"route":"GET /admin/api/logs/export.csv","download":true,"query":{"user_id":"51","model":"a&b"}}`)
	raw, err = o.readManagement(t.Context(), admin, "management_read", export)
	var link struct {
		Path string `json:"download_path"`
	}
	if err != nil || json.Unmarshal(raw, &link) != nil || link.Path != "/admin/api/logs/export.csv?model=a%26b&user_id=51" {
		t.Fatal("unsafe download path", string(raw), err)
	}
	automatic := admin
	automatic.Automatic = true
	for _, actor := range []aiagent.Actor{steward, automatic} {
		if _, err = o.readManagement(t.Context(), actor, "management_read", export); err == nil {
			t.Fatal("download escaped permission check")
		}
	}
	for _, bad := range []string{`{"route":"GET /admin/api/site-config","download":true}`, `{"route":"POST /admin/api/ai/chat/messages","download":true}`, `{"route":"GET /admin/api/logs/export.csv","download":true,"body":{}}`} {
		if _, err = o.readManagement(t.Context(), admin, "management_read", json.RawMessage(bad)); err == nil {
			t.Fatal("invalid download", bad)
		}
	}
}
