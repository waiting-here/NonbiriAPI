package responses

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
)

func request(t *testing.T, body string) *openai.ChatRequest {
	t.Helper()
	r, err := openai.DecodeChatRequest(strings.NewReader(body), 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(r.Clear)
	return r
}
func equalJSON(t *testing.T, got []byte, want string) {
	t.Helper()
	var a, b any
	if json.Unmarshal(got, &a) != nil || json.Unmarshal([]byte(want), &b) != nil || !reflect.DeepEqual(a, b) {
		t.Fatalf("got %s\nwant %s", got, want)
	}
}
func TestResponsesRequestStatelessToolLoop(t *testing.T) {
	r := request(t, `{"model":"public","messages":[{"role":"developer","content":"rules"},{"role":"user","content":"lookup"},{"role":"assistant","content":null,"reasoning_content":"checking","extra_content":{"openai":{"reasoning":[{"type":"reasoning","id":"rs_1","summary":[{"type":"summary_text","text":"checking"}],"encrypted_content":"opaque"}]}},"tool_calls":[{"id":"a","type":"function","function":{"name":"lookup","arguments":"{\"key\":1}"}},{"id":"b","type":"function","function":{"name":"lookup","arguments":"{\"key\":2}"}}]},{"role":"tool","tool_call_id":"b","content":"two"},{"role":"tool","tool_call_id":"a","content":"one"}],"tools":[{"type":"function","function":{"name":"lookup","parameters":{"type":"object"}}}],"max_completion_tokens":48,"reasoning_effort":"high","parallel_tool_calls":false}`)
	body, err := Compile(r, "private", contract.AttemptPolicy{SafetyIdentifier: "consumer"})
	if err != nil {
		t.Fatal(err)
	}
	equalJSON(t, body, `{"model":"private","input":[{"type":"message","role":"developer","content":[{"type":"input_text","text":"rules"}]},{"type":"message","role":"user","content":[{"type":"input_text","text":"lookup"}]},{"type":"reasoning","id":"rs_1","summary":[{"type":"summary_text","text":"checking"}],"encrypted_content":"opaque"},{"type":"function_call","call_id":"a","name":"lookup","arguments":"{\"key\":1}"},{"type":"function_call","call_id":"b","name":"lookup","arguments":"{\"key\":2}"},{"type":"function_call_output","call_id":"b","output":"two"},{"type":"function_call_output","call_id":"a","output":"one"}],"store":false,"stream":false,"include":["reasoning.encrypted_content"],"safety_identifier":"consumer","max_output_tokens":48,"reasoning":{"effort":"high"},"tools":[{"type":"function","name":"lookup","parameters":{"type":"object"},"strict":false}],"parallel_tool_calls":false}`)
}
func TestResponsesRejectPersistentOrLossyRequests(t *testing.T) {
	base := `{"model":"m","messages":[{"role":"user","content":"x"}]`
	for _, field := range []string{`,"store":true`, `,"previous_response_id":"x"`, `,"conversation":"x"`, `,"background":true`, `,"stop":"stop"`, `,"n":2`, `,"frequency_penalty":0`, `,"tools":[{"type":"web_search"}]`} {
		if _, err := Compile(request(t, base+field+"}"), "m", contract.AttemptPolicy{}); err == nil {
			t.Fatal(field)
		}
	}
	for _, extension := range []map[string]json.RawMessage{{"/store": json.RawMessage(`true`)}, {"/input": json.RawMessage(`[]`)}, {"/max_output_tokens": json.RawMessage(`1000`)}, {"/reasoning/summary": json.RawMessage(`"unknown"`)}} {
		if _, err := Compile(request(t, base+"}"), "m", contract.AttemptPolicy{NativeExtensions: extension}); err == nil {
			t.Fatal(extension)
		}
	}
	for _, message := range []string{`{"role":"tool","tool_call_id":"orphan","content":"x"}`, `{"role":"assistant","content":"x","reasoning_content":"lost"}`, `{"role":"assistant","content":"x","extra_content":{"google":{"thought_signature":"YWJj"}}}`} {
		if _, err := Compile(request(t, `{"model":"m","messages":[`+message+`]}`), "m", contract.AttemptPolicy{}); err == nil {
			t.Fatal(message)
		}
	}
}

const usageJSON = `{"input_tokens":30,"input_tokens_details":{"cached_tokens":7,"cache_write_tokens":2},"output_tokens":9,"output_tokens_details":{"reasoning_tokens":6},"total_tokens":39}`
const reasoningJSON = `{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"opaque","status":"completed"}`
const callAJSON = `{"type":"function_call","id":"fc_1","call_id":"a","name":"lookup","arguments":"{\"key\":1}","status":"completed"}`
const callBJSON = `{"type":"function_call","id":"fc_2","call_id":"b","name":"lookup","arguments":"{\"key\":2}","status":"completed"}`

func toolEvents() []map[string]any {
	decode := func(s string) any { var value any; _ = json.Unmarshal([]byte(s), &value); return value }
	events := []map[string]any{{"type": "response.created", "response": map[string]any{"id": "resp_private", "status": "in_progress"}}, {"type": "response.output_item.added", "output_index": 0, "item": map[string]any{"id": "rs_1", "type": "reasoning", "summary": []any{}}}, {"type": "response.output_item.done", "output_index": 0, "item": decode(reasoningJSON)}}
	for index, item := range []struct{ id, call, args, final string }{{"fc_1", "a", `{"key":1}`, callAJSON}, {"fc_2", "b", `{"key":2}`, callBJSON}} {
		events = append(events, map[string]any{"type": "response.output_item.added", "output_index": index + 1, "item": map[string]any{"id": item.id, "type": "function_call", "call_id": item.call, "name": "lookup", "arguments": ""}}, map[string]any{"type": "response.function_call_arguments.delta", "output_index": index + 1, "item_id": item.id, "delta": item.args[:4]}, map[string]any{"type": "response.function_call_arguments.delta", "output_index": index + 1, "item_id": item.id, "delta": item.args[4:]}, map[string]any{"type": "response.function_call_arguments.done", "output_index": index + 1, "item_id": item.id, "arguments": item.args}, map[string]any{"type": "response.output_item.done", "output_index": index + 1, "item": decode(item.final)})
	}
	events = append(events, map[string]any{"type": "response.completed", "response": map[string]any{"id": "resp_private", "status": "completed", "output": []any{decode(reasoningJSON), decode(callAJSON), decode(callBJSON)}, "usage": decode(usageJSON)}})
	for i, event := range events {
		event["sequence_number"] = i
	}
	return events
}
func feed(t *testing.T, events []map[string]any) (string, contract.Usage, error) {
	t.Helper()
	d := NewDecoder("public", time.Unix(123, 0), true)
	defer d.Clear()
	var output string
	for _, event := range events {
		raw, _ := json.Marshal(event)
		frames, err := d.Event(event["type"].(string), raw)
		if err != nil {
			return output, d.Usage(), err
		}
		for _, frame := range frames {
			output += string(frame)
		}
	}
	frames, err := d.Finish()
	for _, frame := range frames {
		output += string(frame)
	}
	return output, d.Usage(), err
}
func TestResponsesStreamTwoToolsAndEncryptedReasoning(t *testing.T) {
	out, usage, err := feed(t, toolEvents())
	if err != nil {
		t.Fatal(err)
	}
	if usage != (contract.Usage{Present: true, UncachedInputTokens: 21, CacheReadInputTokens: 7, CacheWriteInputTokens: 2, OutputTokens: 9}) {
		t.Fatal(usage)
	}
	for _, want := range []string{`"reasoning":[{"encrypted_content":"opaque"`, `"index":0`, `"id":"a"`, `"index":1`, `"id":"b"`, `"finish_reason":"tool_calls"`, `"completion_tokens":9`} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %s in %s", want, out)
		}
	}
	d := NewDecoder("public", time.Unix(123, 0), true)
	body, _, err := d.JSON([]byte(`{"id":"resp_private","model":"private","status":"completed","output":[` + reasoningJSON + `,` + callAJSON + `,` + callBJSON + `],"usage":` + usageJSON + `}`))
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]json.RawMessage
	_ = json.Unmarshal(body, &root)
	var choices []map[string]json.RawMessage
	_ = json.Unmarshal(root["choices"], &choices)
	equalJSON(t, choices[0]["message"], `{"role":"assistant","content":null,"extra_content":{"openai":{"reasoning":[{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"opaque","status":"completed"}]}},"tool_calls":[{"id":"a","type":"function","function":{"name":"lookup","arguments":"{\"key\":1}"}},{"id":"b","type":"function","function":{"name":"lookup","arguments":"{\"key\":2}"}}]}`)
}
func TestResponsesRejectBrokenStreamingLifecycles(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate func([]map[string]any) []map[string]any
	}{
		{"missing terminal", func(e []map[string]any) []map[string]any { return e[:len(e)-1] }},
		{"duplicate sequence", func(e []map[string]any) []map[string]any { e[3]["sequence_number"] = 2; return e }},
		{"wrong item id", func(e []map[string]any) []map[string]any { e[4]["item_id"] = "other"; return e }},
		{"wrong output index", func(e []map[string]any) []map[string]any { e[4]["output_index"] = 2; return e }},
		{"arguments done mismatch", func(e []map[string]any) []map[string]any { e[6]["arguments"] = `{"key":99}`; return e }},
		{"missing arguments done", func(e []map[string]any) []map[string]any { return append(e[:6], e[7:]...) }},
		{"missing item done", func(e []map[string]any) []map[string]any { return append(e[:7], e[8:]...) }},
		{"failed terminal", func(e []map[string]any) []map[string]any { e[len(e)-1]["type"] = "response.failed"; return e }},
		{"response identity changed", func(e []map[string]any) []map[string]any {
			e[len(e)-1]["response"].(map[string]any)["id"] = "other"
			return e
		}},
		{"terminal snapshot changed", func(e []map[string]any) []map[string]any {
			e[len(e)-1]["response"].(map[string]any)["output"].([]any)[1].(map[string]any)["arguments"] = "{}"
			return e
		}},
		{"data after terminal", func(e []map[string]any) []map[string]any {
			return append(e, map[string]any{"type": "response.in_progress", "sequence_number": 100, "response": map[string]string{"id": "resp_private", "status": "in_progress"}})
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := feed(t, tc.mutate(toolEvents())); err == nil {
				t.Fatal("broken lifecycle accepted")
			}
		})
	}
}
func TestResponsesTextRefusalSummaryAndIncomplete(t *testing.T) {
	for _, tc := range []struct{ status, details, finish string }{{"completed", "null", "stop"}, {"incomplete", `{"reason":"max_output_tokens"}`, "length"}, {"incomplete", `{"reason":"content_filter"}`, "content_filter"}} {
		d := NewDecoder("public", time.Unix(1, 0), false)
		out, usage, err := d.JSON([]byte(`{"status":"` + tc.status + `","incomplete_details":` + tc.details + `,"output":[{"type":"reasoning","id":"r","summary":[{"type":"summary_text","text":"plan"}]},{"type":"message","id":"m","role":"assistant","status":"completed","content":[{"type":"output_text","text":"answer","annotations":[]},{"type":"refusal","refusal":"no"}]}],"usage":{"input_tokens":1,"output_tokens":2,"total_tokens":99}}`))
		if err != nil || !usage.TotalMismatch || !strings.Contains(string(out), `"finish_reason":"`+tc.finish+`"`) || !strings.Contains(string(out), `"reasoning_content":"plan"`) || !strings.Contains(string(out), `"refusal":"no"`) {
			t.Fatal(string(out), usage, err)
		}
	}
	for _, output := range []string{`[{"type":"web_search_call","id":"x"}]`, `[{"type":"message","id":"x","role":"assistant","content":[]},{"type":"reasoning","id":"r","summary":[]}]`, `[{"type":"message","id":"x","role":"assistant","content":[{"type":"output_text","text":"x","annotations":[{"type":"file_citation"}]}]}]`} {
		if _, _, err := NewDecoder("m", time.Unix(1, 0), false).JSON([]byte(`{"status":"completed","output":` + output + `}`)); err == nil {
			t.Fatal(output)
		}
	}
}

func TestResponsesBridgeOptionsCitationsAndTruncatedToolCalls(t *testing.T) {
	// Cross-segment non-ASCII url_citation coalesces adjacent output_text blocks;
	// zero-arg tool omits parameters; role=tool carries matching name and text blocks;
	// image_url detail="original", verbosity="medium", logit_bias={}, logprobs=false, reasoning_effort="max".
	r := request(t, `{"model":"public","verbosity":"medium","logit_bias":{},"logprobs":false,"reasoning_effort":"max",`+
		`"tools":[{"type":"function","function":{"name":"ping"}}],`+
		`"messages":[`+
		`{"role":"user","content":[{"type":"text","text":"看图"},{"type":"image_url","image_url":{"url":"https://example.com/a.png","detail":"original"}}]},`+
		`{"role":"assistant","content":[{"type":"text","text":"你好，"},{"type":"text","text":"世界和平"},{"type":"refusal","refusal":"部分受限"}],"annotations":[{"type":"url_citation","url_citation":{"url":"https://example.com/w","title":"世界","start_index":1,"end_index":5}}],"tool_calls":[{"id":"c1","type":"function","function":{"name":"ping","arguments":"{}"}}]},`+
		`{"role":"tool","tool_call_id":"c1","name":"ping","content":[{"type":"text","text":"段A"},{"type":"text","text":"段B"}]}`+
		`]}`)
	compiled, err := Compile(r, "private", contract.AttemptPolicy{SafetyIdentifier: "consumer"})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"verbosity":"medium"`,
		`"effort":"max"`,
		`"parameters":{"properties":{},"type":"object"}`,
		`"detail":"original"`,
		`"text":"你好，世界和平"`,
		`"start_index":1`,
		`"end_index":5`,
		`"refusal":"部分受限"`,
		`"output":[{"text":"段A","type":"input_text"},{"text":"段B","type":"input_text"}]`,
	} {
		if !strings.Contains(string(compiled), want) {
			t.Fatalf("missing %s in %s", want, compiled)
		}
	}
	// tool_choice:"auto" without tools is accepted and omitted.
	autoNoTools, err := Compile(request(t, `{"model":"m","tool_choice":"auto","messages":[{"role":"user","content":"hi"}]}`), "m", contract.AttemptPolicy{SafetyIdentifier: "c"})
	if err != nil || strings.Contains(string(autoNoTools), `"tool_choice"`) {
		t.Fatalf("auto without tools: %s %v", autoNoTools, err)
	}
	// Rejections: mismatched tool name, user name, non-empty logit_bias, logprobs:true, out-of-bounds citation.
	for _, badBody := range []string{
		`{"model":"m","logit_bias":{"1":2},"messages":[{"role":"user","content":"x"}]}`,
		`{"model":"m","logprobs":true,"messages":[{"role":"user","content":"x"}]}`,
		`{"model":"m","messages":[{"role":"user","name":"alice","content":"x"}]}`,
		`{"model":"m","messages":[{"role":"assistant","content":null,"tool_calls":[{"id":"c1","type":"function","function":{"name":"ping","arguments":"{}"}}]},{"role":"tool","tool_call_id":"c1","name":"wrong","content":"ok"}]}`,
		`{"model":"m","messages":[{"role":"assistant","content":"短","annotations":[{"type":"url_citation","url_citation":{"url":"https://example.com","start_index":0,"end_index":5}}]}]}`,
	} {
		if _, err := Compile(request(t, badBody), "m", contract.AttemptPolicy{}); err == nil {
			t.Fatalf("accepted invalid %s", badBody)
		}
	}

	// Responses -> Chat JSON & SSE url_citation shift + incomplete truncated function_call without fabricating "{}"!
	truncJSON := `{"id":"resp_1","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","id":"m_1","role":"assistant","status":"completed","content":[{"type":"output_text","text":"前缀，","annotations":[]},{"type":"output_text","text":"引用处","annotations":[{"type":"url_citation","url":"https://example.com/c","title":"引","start_index":0,"end_index":3}]}]},{"type":"function_call","id":"fc_1","call_id":"call_trunc","name":"lookup","arguments":"{\"q\":\"半截","status":"incomplete"}],"usage":{"input_tokens":10,"output_tokens":20,"total_tokens":30}}`
	outJSON, usage, err := NewDecoder("public", time.Unix(1, 0), true).JSON([]byte(truncJSON))
	if err != nil || !usage.Present || usage.OutputTokens != 20 {
		t.Fatalf("truncated JSON failed: %v %+v", err, usage)
	}
	for _, want := range []string{`"finish_reason":"length"`, `"arguments":"{\"q\":\"半截"`, `"start_index":3`, `"end_index":6`} {
		if !strings.Contains(string(outJSON), want) {
			t.Fatalf("missing %s in %s", want, outJSON)
		}
	}
	if strings.Contains(string(outJSON), `"arguments":"{}"`) {
		t.Fatalf("fabricated empty JSON object for truncated tool call: %s", outJSON)
	}

	malformed := strings.Replace(truncJSON, `"arguments":"{\"q\":\"半截"`, `"arguments":"{bad"`, 1)
	if _, usage, err := NewDecoder("public", time.Unix(1, 0), true).JSON([]byte(malformed)); err == nil || !usage.Present {
		t.Fatalf("corrupt arguments accepted or usage lost: err=%v usage=%+v", err, usage)
	}

	truncEvents := []map[string]any{
		{"type": "response.created", "sequence_number": 0, "response": map[string]any{"id": "resp_t", "status": "in_progress"}},
		{"type": "response.output_item.added", "sequence_number": 1, "output_index": 0, "item": map[string]any{"id": "m_1", "type": "message", "role": "assistant", "content": []any{}}},
		{"type": "response.content_part.added", "sequence_number": 2, "output_index": 0, "item_id": "m_1", "content_index": 0, "part": map[string]any{"type": "output_text", "text": "", "annotations": []any{}}},
		{"type": "response.output_text.delta", "sequence_number": 3, "output_index": 0, "item_id": "m_1", "content_index": 0, "delta": "你好世界"},
		{"type": "response.output_text.done", "sequence_number": 4, "output_index": 0, "item_id": "m_1", "content_index": 0, "text": "你好世界"},
		{"type": "response.output_text.annotation.added", "sequence_number": 5, "output_index": 0, "item_id": "m_1", "content_index": 0, "annotation_index": 0, "annotation": map[string]any{"type": "url_citation", "url": "https://example.com/s", "start_index": 2, "end_index": 4}},
		{"type": "response.content_part.done", "sequence_number": 6, "output_index": 0, "item_id": "m_1", "content_index": 0, "part": map[string]any{"type": "output_text", "text": "你好世界", "annotations": []any{map[string]any{"type": "url_citation", "url": "https://example.com/s", "start_index": 2, "end_index": 4}}}},
		{"type": "response.output_item.done", "sequence_number": 7, "output_index": 0, "item": map[string]any{"id": "m_1", "type": "message", "role": "assistant", "status": "completed", "content": []any{map[string]any{"type": "output_text", "text": "你好世界", "annotations": []any{map[string]any{"type": "url_citation", "url": "https://example.com/s", "start_index": 2, "end_index": 4}}}}}},
		{"type": "response.output_item.added", "sequence_number": 8, "output_index": 1, "item": map[string]any{"id": "fc_t", "type": "function_call", "call_id": "call_empty", "name": "lookup", "arguments": ""}},
		{"type": "response.output_item.done", "sequence_number": 9, "output_index": 1, "item": map[string]any{"id": "fc_t", "type": "function_call", "call_id": "call_empty", "name": "lookup", "arguments": "", "status": "incomplete"}},
		{"type": "response.incomplete", "sequence_number": 10, "response": map[string]any{"id": "resp_t", "status": "incomplete", "incomplete_details": map[string]any{"reason": "max_output_tokens"}, "usage": map[string]any{"input_tokens": 5, "output_tokens": 8, "total_tokens": 13}}},
	}
	sseOut, sseUsage, err := feed(t, truncEvents)
	if err != nil || !sseUsage.Present || sseUsage.OutputTokens != 8 {
		t.Fatalf("truncated SSE failed: %v %+v", err, sseUsage)
	}
	if !strings.Contains(sseOut, `"finish_reason":"length"`) || !strings.Contains(sseOut, `"url":"https://example.com/s"`) || strings.Contains(sseOut, `"arguments":"{}"`) {
		t.Fatalf("unexpected truncated SSE output: %s", sseOut)
	}
}

func TestResponsesDirectFunctionContext(t *testing.T) {
	for _, tc := range []struct {
		extra  string
		direct bool
	}{
		{`"caller":null,"async":null,"namespace":null`, true},
		{`"caller":{"type":"direct"},"async":false`, true},
		{`"caller":{"type":"program","caller_id":"p"}`, false},
		{`"async":true`, false},
		{`"namespace":"calendar"`, false},
	} {
		call := strings.Replace(callAJSON, `"type":"function_call"`, `"type":"function_call",`+tc.extra, 1)
		d := NewDecoder("public", time.Unix(1, 0), false)
		out, _, err := d.JSON([]byte(`{"status":"completed","output":[` + call + `]}`))
		d.Clear()
		if (err == nil) != tc.direct || tc.direct && !strings.Contains(string(out), `"id":"a"`) {
			t.Errorf("json %s: %v %s", tc.extra, err, out)
		}
		events := toolEvents()
		added := events[3]["item"].(map[string]any)
		if err := json.Unmarshal([]byte("{"+tc.extra+"}"), &added); err != nil {
			t.Fatal(err)
		}
		stream, _, err := feed(t, events)
		if (err == nil) != tc.direct || !tc.direct && strings.Contains(stream, `"id":"a"`) {
			t.Errorf("stream %s: %v emitted tool=%t", tc.extra, err, strings.Contains(stream, `"id":"a"`))
		}
	}
}

func TestResponsesTerminalAcceptsEquivalentOptionalFields(t *testing.T) {
	events := toolEvents()
	call := events[len(events)-1]["response"].(map[string]any)["output"].([]any)[1].(map[string]any)
	call["namespace"] = nil
	call["caller"] = nil
	call["async"] = nil
	out, _, err := feed(t, events)
	if err != nil || strings.Count(out, `"id":"a"`) != 1 {
		t.Fatal(err, out)
	}
}
