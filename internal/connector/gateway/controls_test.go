package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

const controlPrompt = `{"model":"public-model","messages":[{"role":"system","content":"Keep this role"},{"role":"user","content":"Hi"}]`

func targetWithModel(kind contract.Type, model string) contract.Target {
	return contract.NewTarget(kind, "https://upstream.example/native/v3/ai", model)
}

func TestOutputBudgetAliasesPreserveValues(t *testing.T) {
	for _, tc := range []struct {
		fields   string
		want     int64
		rejected bool
	}{
		{"", 0, false},
		{`,"max_completion_tokens":128000`, 128000, false},
		{`,"max_tokens":128000`, 128000, false},
		{`,"max_tokens":128000,"max_completion_tokens":128000`, 128000, false},
		{`,"max_tokens":null,"max_completion_tokens":128000`, 128000, false},
		{`,"max_tokens":null,"max_completion_tokens":null`, 0, false},
		{`,"max_completion_tokens":2147483647`, 2147483647, false},
		{`,"max_tokens":128,"max_completion_tokens":128000`, 0, true},
		{`,"max_completion_tokens":0`, 0, true},
		{`,"max_completion_tokens":-1`, 0, true},
		{`,"max_completion_tokens":1.5`, 0, true},
		{`,"max_completion_tokens":2147483648`, 0, true},
		{`,"max_completion_tokens":"128000"`, 0, true},
		{`,"max_completion_tokens":true`, 0, true},
		{`,"max_completion_tokens":[]`, 0, true},
	} {
		t.Run(tc.fields, func(t *testing.T) {
			body, err := compileChat(chat(t, controlPrompt+tc.fields+"}"), "")
			if (err != nil) != tc.rejected {
				t.Fatalf("rejected=%v want=%v", err, tc.rejected)
			}
			if err != nil {
				return
			}
			var got struct {
				Budget int64 `json:"maxOutputTokens"`
			}
			if json.Unmarshal(body, &got) != nil || got.Budget != tc.want {
				t.Fatalf("budget=%d want=%d", got.Budget, tc.want)
			}
		})
	}
}

func TestPrefixBasedProviderControlsAndOnDemandThinking(t *testing.T) {
	for _, tc := range []struct {
		name, model, fields, namespace, effort, thinking string
		stored, forced                                   bool
	}{
		{"openai-max-store", "openai/gpt-5.4", `,"reasoning_effort":"max","store":false`, "openai", "max", "", true, true},
		{"openai-none-with-temp", "openai/gpt-5.4", `,"reasoning_effort":"none","temperature":0.4,"store":true`, "openai", "none", "", true, true},
		{"anthropic-opus-45-effort-only", "anthropic/claude-opus-4.5", `,"reasoning_effort":"high"`, "anthropic", "high", "", false, false},
		{"anthropic-opus-46-adaptive", "anthropic/claude-opus-4-6-20260201", `,"reasoning_effort":"max"`, "anthropic", "max", `{"type":"adaptive"}`, false, false},
		{"anthropic-opus-55-adaptive", "anthropic/claude-opus-5.5", `,"reasoning_effort":"xhigh"`, "anthropic", "xhigh", `{"type":"adaptive"}`, false, false},
		{"bedrock-anthropic-adaptive", "bedrock/anthropic.claude-sonnet-5-5-v1:0", `,"reasoning_effort":"medium"`, "anthropic", "medium", `{"type":"adaptive"}`, false, false},
		{"anthropic-none-disabled", "anthropic/claude-opus-5.5", `,"reasoning_effort":"none","temperature":0.7`, "anthropic", "", `{"type":"disabled"}`, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := chat(t, controlPrompt+`,"max_completion_tokens":128000`+tc.fields+"}")
			defer req.Clear()
			body, err := CompileTarget(req, "server-label", targetWithModel(contract.TypeAISDKGatewayV3, tc.model), nil)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			var got struct {
				Budget  int64                                 `json:"maxOutputTokens"`
				Options map[string]map[string]json.RawMessage `json:"providerOptions"`
			}
			if json.Unmarshal(body, &got) != nil || got.Budget != 128000 {
				t.Fatalf("budget changed: %s", body)
			}
			options := got.Options[tc.namespace]
			if tc.effort != "" {
				effort := options["effort"]
				if tc.namespace == "openai" {
					effort = options["reasoningEffort"]
				}
				if string(effort) != `"`+tc.effort+`"` {
					t.Fatalf("effort = %s, want %q", effort, tc.effort)
				}
			} else if options["effort"] != nil {
				t.Fatalf("unexpected effort: %s", body)
			}
			if tc.thinking != "" {
				if string(options["thinking"]) != tc.thinking {
					t.Fatalf("thinking = %s, want %s", options["thinking"], tc.thinking)
				}
			} else if options["thinking"] != nil {
				t.Fatalf("unexpected thinking: %s", body)
			}
			if tc.stored && (options["store"] == nil) || !tc.stored && options["store"] != nil {
				t.Fatalf("storage policy mismatch: %s", body)
			}
			if tc.forced && (string(options["forceReasoning"]) != "true" || string(options["systemMessageMode"]) != `"system"`) {
				t.Fatalf("missing OpenAI reasoning flags: %s", body)
			}
			if string(got.Options["gateway"]["user"]) != `"server-label"` {
				t.Fatalf("attribution missing: %s", body)
			}
		})
	}

	// Omitting reasoning_effort on Claude 4.6+/5.5 never injects adaptive thinking,
	// keeping temperature and forced tool_choice directly usable.
	plainOpus := chat(t, controlPrompt+`,"temperature":0.7,"tools":[{"type":"function","function":{"name":"lookup"}}],"tool_choice":"required"}`)
	defer plainOpus.Clear()
	body, err := CompileTarget(plainOpus, "", targetWithModel(contract.TypeAISDKGatewayV3, "anthropic/claude-opus-5.5"), nil)
	if err != nil || bytes.Contains(body, []byte(`"thinking"`)) || !bytes.Contains(body, []byte(`"temperature":0.7`)) || !bytes.Contains(body, []byte(`"type":"required"`)) {
		t.Fatalf("plain Opus injected thinking or lost controls: %s %v", body, err)
	}
}

func TestStructuredOutputsAndStrictSemantics(t *testing.T) {
	for _, kind := range []contract.Type{contract.TypeAISDKGatewayV3, contract.TypeAISDKGatewayV4} {
		for _, tc := range []struct {
			name, model, format, wantFormat, wantStrict string
			ok                                          bool
		}{
			{"text", "custom-model", `{"type":"text"}`, "", "", true},
			{"json-object", "custom-model", `{"type":"json_object"}`, `{"type":"json"}`, "", true},
			{"schema-default", "custom-model", `{"type":"json_schema","json_schema":{"name":"answer_1","description":"Result","schema":{"type":"object","properties":{}}}}`, `{"description":"Result","name":"answer_1","schema":{"type":"object","properties":{}},"type":"json"}`, "", true},
			{"schema-strict-false-generic", "anthropic/claude-opus-5.5", `{"type":"json_schema","json_schema":{"name":"answer","strict":false,"schema":{"type":"object"}}}`, `{"name":"answer","schema":{"type":"object"},"type":"json"}`, "", true},
			{"schema-strict-false-openai", "openai/gpt-5.4", `{"type":"json_schema","json_schema":{"name":"answer","strict":false,"schema":{"type":"object"}}}`, `{"name":"answer","schema":{"type":"object"},"type":"json"}`, "false", true},
			{"schema-strict-true-openai", "openai/gpt-5.4", `{"type":"json_schema","json_schema":{"name":"answer","strict":true,"schema":{"type":"object"}}}`, `{"name":"answer","schema":{"type":"object"},"type":"json"}`, "true", true},
			{"schema-strict-true-generic-rejected", "anthropic/claude-opus-5.5", `{"type":"json_schema","json_schema":{"name":"answer","strict":true,"schema":{"type":"object"}}}`, "", "", false},
			{"schema-bad-name", "openai/gpt-5.4", `{"type":"json_schema","json_schema":{"name":"bad name","schema":{"type":"object"}}}`, "", "", false},
			{"schema-bad-type", "openai/gpt-5.4", `{"type":"json_schema","json_schema":{"name":"answer","schema":{"type":"invalid"}}}`, "", "", false},
		} {
			t.Run(string(kind)+"/"+tc.name, func(t *testing.T) {
				req := chat(t, controlPrompt+`,"response_format":`+tc.format+"}")
				defer req.Clear()
				out, err := CompileTarget(req, "", targetWithModel(kind, tc.model), nil)
				if (err == nil) != tc.ok {
					t.Fatalf("err=%v want ok=%v", err, tc.ok)
				}
				if !tc.ok {
					return
				}
				var got struct {
					Format  json.RawMessage                       `json:"responseFormat"`
					Options map[string]map[string]json.RawMessage `json:"providerOptions"`
				}
				if json.Unmarshal(out, &got) != nil {
					t.Fatal(string(out))
				}
				if tc.wantFormat == "" && len(got.Format) != 0 || tc.wantFormat != "" && !sameJSON(got.Format, []byte(tc.wantFormat)) {
					t.Fatalf("responseFormat = %s, want %s", got.Format, tc.wantFormat)
				}
				if string(got.Options["openai"]["strictJsonSchema"]) != tc.wantStrict {
					t.Fatalf("strictJsonSchema = %s, want %s", got.Options["openai"]["strictJsonSchema"], tc.wantStrict)
				}
			})
		}
	}
}

func TestUnverifiedControlsAndNativeOverridesRejectBeforeHTTP(t *testing.T) {
	for _, tc := range []struct {
		model  string
		fields string
		native map[string]json.RawMessage
	}{
		{model: "provider/private-model", fields: `,"reasoning_effort":"high"`},
		{model: "google/gemini-3.8-pro", fields: `,"reasoning_effort":"high"`},
		{model: "provider/private-model", fields: `,"store":false`},
		{model: "anthropic/claude-opus-5.5", fields: `,"store":false`},
		{model: "anthropic/claude-opus-5.5", fields: `,"reasoning_effort":"minimal"`},
		{model: "anthropic/claude-3-5-sonnet", fields: `,"reasoning_effort":"high"`},
		{model: "anthropic/claude-sonnet-4-5-20250929", fields: `,"reasoning_effort":"high"`},
		{model: "anthropic/claude-haiku-4-5", fields: `,"reasoning_effort":"low"`},
		{model: "anthropic/claude-opus-4-1", fields: `,"reasoning_effort":"low"`},
		{model: "anthropic/claude-opus-4-5", fields: `,"reasoning_effort":"max"`},
		{model: "anthropic/claude-opus-4-6", fields: `,"reasoning_effort":"xhigh"`},
		{model: "anthropic/claude-opus-5.5", fields: `,"reasoning_effort":42`},
		{model: "openai/gpt-5.4", fields: `,"store":"false"`},
		{model: "anthropic/claude-opus-5.5", fields: `,"reasoning_effort":"high","temperature":0`},
		{model: "openai/gpt-5.4", fields: `,"reasoning_effort":"max","top_p":1`},
		{model: "openai/gpt-5.4", fields: `,"top_k":5`},
		{model: "anthropic/claude-opus-5.5", fields: `,"presence_penalty":0`},
		{model: "anthropic/claude-opus-4-5", fields: `,"seed":7`},
		{model: "anthropic/claude-opus-4-5", fields: `,"temperature":1.1`},
		{model: "anthropic/claude-opus-4-5", fields: `,"temperature":0.5,"top_p":1`},
		{model: "openai/gpt-5.4", fields: `,"max_completion_tokens":128000`, native: map[string]json.RawMessage{"/maxOutputTokens": json.RawMessage("64")}},
		{model: "anthropic/claude-opus-5.5", fields: `,"reasoning_effort":"high"`, native: map[string]json.RawMessage{"/providerOptions/anthropic/thinking": json.RawMessage(`{"type":"enabled","budgetTokens":1024}`)}},
		{model: "openai/gpt-5.4", fields: `,"store":false`, native: map[string]json.RawMessage{"/providerOptions/openai/store": json.RawMessage("true")}},
		{model: "openai/gpt-5.4", fields: `,"private_unknown_field":"PRIVATE_PAYLOAD"`},
	} {
		t.Run(tc.model+tc.fields, func(t *testing.T) {
			b := &fakeBackend{do: func(*http.Request) (*http.Response, error) {
				t.Fatal("unsupported request dispatched")
				return nil, nil
			}}
			adapter, _ := NewAdapter(b)
			result := adapter.AttemptWithPolicy(context.Background(), httptest.NewRecorder(), targetWithModel(contract.TypeAISDKGatewayV3, tc.model), secret(), chat(t, controlPrompt+tc.fields+"}"), nil, "", contract.AttemptPolicy{NativeExtensions: tc.native})
			if result.Success || b.calls != 0 {
				t.Fatal("unsupported request succeeded")
			}
			if strings.Contains(result.Diagnostic, "PRIVATE_PAYLOAD") || strings.Contains(result.Diagnostic, "private_unknown_field") || strings.Contains(result.Diagnostic, tc.model) {
				t.Fatal("diagnostic leaked request data")
			}
			if result.Diagnostic == "gateway attempt unavailable" {
				t.Fatal("missing field/stage diagnostic")
			}
		})
	}
}

func TestControlsReachNativeHTTPInBothResponseModes(t *testing.T) {
	for _, stream := range []bool{false, true} {
		t.Run(map[bool]string{false: "json", true: "sse"}[stream], func(t *testing.T) {
			b := &fakeBackend{do: func(r *http.Request) (*http.Response, error) {
				raw, _ := io.ReadAll(r.Body)
				var got map[string]json.RawMessage
				if json.Unmarshal(raw, &got) != nil || string(got["maxOutputTokens"]) != "128000" {
					t.Fatal("native budget changed")
				}
				if !bytes.Contains(got["providerOptions"], []byte(`"reasoningEffort":"max"`)) || !bytes.Contains(got["providerOptions"], []byte(`"store":false`)) {
					t.Fatal("native controls missing")
				}
				if r.Header.Get("ai-language-model-specification-version") != "3" {
					t.Fatal("wrong native protocol")
				}
				if stream {
					return response("data: "+`{"type":"text-start","id":"t"}`+"\n\ndata: "+`{"type":"text-delta","id":"t","delta":"Hello"}`+"\n\ndata: "+`{"type":"text-end","id":"t"}`+"\n\ndata: "+`{"type":"finish","finishReason":{"unified":"stop","raw":"stop"},"usage":`+knownUsage+"}\n\n", "text/event-stream"), nil
				}
				return response(chatOK, "application/json"), nil
			}}
			adapter, _ := NewAdapter(b)
			streamField := ""
			if stream {
				streamField = `,"stream":true,"stream_options":{"include_usage":true}`
			}
			w := httptest.NewRecorder()
			result := adapter.Attempt(context.Background(), w, targetWithModel(contract.TypeAISDKGatewayV3, "openai/gpt-5.4"), secret(), chat(t, controlPrompt+`,"max_completion_tokens":128000,"reasoning_effort":"max","store":false`+streamField+"}"), nil, "")
			if !result.Success || b.calls != 1 || !result.Usage.Present {
				t.Fatalf("result=%+v calls=%d", result, b.calls)
			}
			if stream && (!strings.Contains(w.Body.String(), "[DONE]") || !strings.Contains(w.Body.String(), `"usage":`)) {
				t.Fatal("stream usage or terminal marker lost")
			}
		})
	}
}

func TestControlRejectionIdentifiesKnownFieldAndStage(t *testing.T) {
	_, err := CompileTarget(chat(t, controlPrompt+`,"reasoning_effort":"PRIVATE_VALUE"}`), "", target(), nil)
	var rejection *contract.RequestRejection
	if !errors.As(err, &rejection) || rejection.Field != "reasoning_effort" || rejection.Stage != "native compile" || strings.Contains(err.Error(), "PRIVATE_VALUE") {
		t.Fatal("unsafe or unlocatable rejection")
	}
}

func TestAdaptiveOpus55RejectsSamplingAndForcedToolsWhenReasoningRequested(t *testing.T) {
	opus := targetWithModel(contract.TypeAISDKGatewayV3, "anthropic/claude-opus-5.5")
	for _, effort := range []string{"low", "medium", "high", "xhigh", "max"} {
		body, err := CompileTarget(chat(t, controlPrompt+`,"max_completion_tokens":128000,"reasoning_effort":"`+effort+`"}`), "", opus, nil)
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Budget  int64                                 `json:"maxOutputTokens"`
			Options map[string]map[string]json.RawMessage `json:"providerOptions"`
		}
		if json.Unmarshal(body, &got) != nil || got.Budget != 128000 || string(got.Options["anthropic"]["effort"]) != `"`+effort+`"` || string(got.Options["anthropic"]["thinking"]) != `{"type":"adaptive"}` {
			t.Fatal("adaptive controls changed")
		}
	}
	for _, fields := range []string{`,"temperature":1`, `,"top_p":1`, `,"top_k":0`, `,"tool_choice":"required"`, `,"tool_choice":"re\u0071uired"`, `,"tool_choice":{"type":"function","function":{"name":"test"}}`} {
		_, err := CompileTarget(chat(t, controlPrompt+`,"reasoning_effort":"high","tools":[{"type":"function","function":{"name":"test","parameters":{"type":"object"}}}]`+fields+`}`), "", opus, nil)
		if err == nil {
			t.Fatal("provider would discard a control")
		}
	}
	for _, path := range []string{"/providerOptions/bedrock/effort", "/providerOptions/bedrock/thinking"} {
		_, err := CompileTarget(chat(t, controlPrompt+`,"max_tokens":128000,"reasoning_effort":"high"}`), "", opus, map[string]json.RawMessage{path: json.RawMessage(`"low"`)})
		if err == nil {
			t.Fatal("custom provider namespace overrides canonical control")
		}
	}
}
