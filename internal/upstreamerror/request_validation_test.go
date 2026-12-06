package upstreamerror

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestReportedRequestValidationEvidence(t *testing.T) {
	const chat = `{"error":{"type":"invalid_request_error","code":"invalid_request","param":"messages.4.tool_calls.2.extra_content","message":"The request contains an unsupported or invalid field"}}`
	const anthropic = `{"type":"error","error":{"type":"invalid_request_error","message":"This model does not support assistant message prefill. The conversation must end with a user message."}}`
	const issue = `{"loc":["body","messages",1,"name"],"type":"extra_forbidden","input":"PRIVATE_INPUT","msg":"PRIVATE_INPUT"}`
	const validation = `{"detail":[` + issue + `]}`
	for _, tc := range []struct {
		name, media, body string
		status            int
		want              bool
	}{
		{"indexed JSON", "application/json", chat, 400, true},
		{"malformed JSON parameters", "application/json; charset", chat, 400, false},
		{"malformed SSE parameters", "text/event-stream; charset", chat, 400, false},
		{"mislabeled JSON", "text/event-stream; charset=utf-8", chat, 400, true},
		{"bracket indices", "text/event-stream", strings.ReplaceAll(chat, "messages.4.tool_calls.2", "messages[4].tool_calls[2]"), 400, true},
		{"indexed name", "application/json", strings.ReplaceAll(chat, "messages.4.tool_calls.2.extra_content", "messages[0].name"), 400, true},
		{"unknown nested path", "application/json", strings.ReplaceAll(chat, "extra_content", "extra_content.google"), 400, false},
		{"missing index", "application/json", strings.ReplaceAll(chat, "messages.4", "messages"), 400, false},
		{"unrelated message", "application/json", strings.ReplaceAll(chat, "The request contains an unsupported or invalid field", "Invalid API key"), 400, false},
		{"actual frames", "text/event-stream", "event: error\ndata: " + chat + "\n\n", 400, false},
		{"accepted stream", "text/event-stream", chat, 200, false},
		{"SSE fallback excludes older classifiers", "text/event-stream", strings.ReplaceAll(strings.ReplaceAll(chat, `"invalid_request"`, `"invalid_value"`), "messages.4.tool_calls.2.extra_content", "temperature"), 400, false},
		{"duplicate key", "text/event-stream", strings.Replace(chat, `"param":`, `"param":"model","param":`, 1), 400, false},
		{"extra envelope", "text/event-stream", chat + chat, 400, false},
		{"oversized", "text/event-stream", chat + strings.Repeat(" ", MaxBodyBytes), 400, false},
		{"truncated", "application/json", chat[:len(chat)-1], 400, false},
		{"prefill", "application/json", anthropic, 400, true},
		{"mid-conversation system role", "application/json", `{"type":"error","error":{"type":"invalid_request_error","message":"messages.1.role: Unexpected role \"system\". Allowed roles are \"user\" or \"assistant\"."}}`, 400, true},
		{"mid-conversation system model unsupported", "application/json", `{"type":"error","error":{"type":"invalid_request_error","message":"Mid-conversation system messages are not supported for this model."}}`, 400, true},
		{"mid-conversation system with param", "application/json", `{"type":"error","error":{"type":"invalid_request_error","param":"messages.2.role","message":"messages[2].role: \"system\" role is not supported for this model"}}`, 400, true},
		{"indexed role chat", "application/json", strings.ReplaceAll(chat, "messages.4.tool_calls.2.extra_content", "messages.1.role"), 400, true},
		{"forced tool", "application/json", strings.ReplaceAll(anthropic, "This model does not support assistant message prefill. The conversation must end with a user message.", `tool_choice: type \"tool\" and \"any\" are not supported for this model.`), 400, true},
		{"thinking mode", "application/json", strings.ReplaceAll(anthropic, "This model does not support assistant message prefill. The conversation must end with a user message.", `\"thinking.type.disabled\" is not supported for this model. Use adaptive thinking.`), 400, true},
		{"anthropic wrong envelope", "application/json", strings.Replace(anthropic, `"type":"error"`, `"type":"message"`, 1), 400, false},
		{"conflicting code", "application/json", strings.Replace(anthropic, `"message":`, `"code":"invalid_api_key","message":`, 1), 400, false},
		{"anthropic mislabeled", "text/event-stream", anthropic, 400, false},
		{"pydantic field", "application/json", validation, 422, true},
		{"ignored echoed message", "application/json", strings.Replace(validation, `"detail"`, `"message":"PRIVATE_INPUT","detail"`, 1), 422, true},
		{"multiple body fields", "application/json", strings.Replace(validation, issue, issue+`,{"loc":["body","temperature"],"type":"float_type"}`, 1), 422, true},
		{"unsupported generation field", "application/json", strings.ReplaceAll(validation, `"messages",1,"name"`, `"model"`), 422, false},
		{"string index", "application/json", strings.ReplaceAll(validation, `,1,`, `,"1",`), 422, false},
		{"unknown validation", "application/json", strings.ReplaceAll(validation, "extra_forbidden", "permission_denied"), 422, false},
		{"unknown location", "application/json", strings.ReplaceAll(validation, `"name"`, `"api_key"`), 422, false},
		{"mixed source", "application/json", strings.Replace(validation, issue, issue+","+strings.Replace(issue, "body", "header", 1), 1), 422, false},
		{"dotted root", "application/json", strings.ReplaceAll(validation, `"messages",1,"name"`, `"thinking.type"`), 422, false},
		{"conflicting machine error", "application/json", strings.Replace(validation, `"detail"`, `"code":"insufficient_quota","detail"`, 1), 422, false},
		{"empty", "application/json", `{"detail":[]}`, 422, false},
		{"wrong status", "application/json", validation, 400, false},
		{"service failure", "application/json", chat, 503, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := Context{CharityCall: true, ContainsSecret: func([]byte) bool { return false }}
			d := ctx.ReadResponse(t.Context(), &http.Response{StatusCode: tc.status, Header: http.Header{"Content-Type": {tc.media}}, Body: io.NopCloser(strings.NewReader(tc.body))})
			if d.CallerFault().Matches(tc.status, d.Code()) != tc.want || strings.Contains(d.Message(), "PRIVATE_INPUT") {
				t.Fatalf("caller fault=%v code=%q message=%q", d.CallerFault(), d.Code(), d.Message())
			}
		})
	}
}
