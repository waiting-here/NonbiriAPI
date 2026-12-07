package app

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func TestGeminiHTTPToolHistoryAndUsageTail(t *testing.T) {
	const example = `{"role":"user","content":"Example?"},{"role":"assistant","content":"Demo","thoughtSignature":"skip_thought_signature_validator"},{"role":"assistant","tool_calls":[{"id":"demo","type":"function","signature":"skip_thought_signature_validator","extra_content":{"google":{"thoughtSignature":"skip_thought_signature_validator"}},"function":{"name":"lookup","arguments":"{}"}}]},{"role":"tool","tool_call_id":"demo","name":"lookup","content":"example result"},{"role":"user","content":"Now?"}`
	const turns = `{"role":"user","parts":[{"text":"Example?"}]},{"role":"model","parts":[{"text":"Demo"},{"functionCall":{"id":"demo","name":"lookup","args":{}},"thoughtSignature":"skip_thought_signature_validator"}]},{"role":"user","parts":[{"functionResponse":{"id":"demo","name":"lookup","response":{"result":"example result"}}},{"text":"Now?"}]}`
	const signed = `{"role":"model","parts":[{"text":"A"},{"functionCall":{"name":"lookup","id":"live","args":{"x":2}},"thoughtSignature":"YWJj"},{"text":"B"}]}`
	const result = `{"role":"user","parts":[{"functionResponse":{"id":"live","name":"lookup","response":{"result":"done"}}}]}`
	const usage = `"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2,"totalTokenCount":12}`
	for _, tc := range []struct{ public, upstream string }{
		{"provider/self", "gemini-3.8-flash"},
		{"[公益]provider/per_request", "gemini-4-hydrogen"},
	} {
		t.Run(tc.upstream, func(t *testing.T) {
			var calls atomic.Int32
			f := newModelHTTPFixture(t, nil, "google-gemini", func(w http.ResponseWriter, r *http.Request) {
				n := calls.Add(1)
				path, want := "/v1/models/"+tc.upstream+":generateContent", "["+turns+"]"
				mode := "ANY"
				var names []string
				if n >= 2 {
					want = "[" + turns + "," + signed + "," + result + "]"
					if n == 2 {
						path, mode = "/v1/models/"+tc.upstream+":streamGenerateContent", "AUTO"
					} else {
						names = []string{"lookup"}
					}
				}
				var body struct {
					Contents   any
					ToolConfig struct {
						FunctionCallingConfig struct {
							Mode                 string
							AllowedFunctionNames []string
						}
					}
				}
				var expected any
				if json.NewDecoder(r.Body).Decode(&body) != nil || json.Unmarshal([]byte(want), &expected) != nil || !reflect.DeepEqual(body.Contents, expected) ||
					body.ToolConfig.FunctionCallingConfig.Mode != mode || !reflect.DeepEqual(body.ToolConfig.FunctionCallingConfig.AllowedFunctionNames, names) ||
					r.URL.Path != path || r.Header.Get("X-Goog-Api-Key") != "embedding-fixture-secret" || r.Header.Get("Authorization") != "" {
					t.Errorf("unexpected turn %d: %s %+v", n, r.URL.Path, body)
					w.WriteHeader(400)
					return
				}
				if n != 2 {
					w.Header().Set("Content-Type", "application/json")
					reply := signed
					if n == 3 {
						reply = strings.Replace(signed, "live", "next", 1)
					}
					io.WriteString(w, `{"candidates":[{"content":`+reply+`,"finishReason":"STOP"}],`+usage+"}")
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprintln(w, `data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}`)
				fmt.Fprintln(w)
				fmt.Fprintln(w, "data: {"+usage+"}")
				fmt.Fprintln(w)
			})
			setGatewayFixtureUpstreamModel(t, f, tc.upstream)
			f.exec(t, "UPDATE endpoint_keys SET force_store_false=0")
			f.exec(t, "UPDATE models SET flatten_tool_calls=0")
			f.exec(t, "UPDATE charity_models SET flatten_tool_calls=0")
			f.exec(t, "UPDATE site_config SET value='1' WHERE key='charity_min_chars'")
			const path = "/v1/chat/completions"
			start := `{"model":"` + tc.public + `","tools":[{"type":"function","function":{"name":"lookup"}}],"messages":[` + example
			status, out := f.post(t, path, start+`],"tool_choice":"required"}`)
			var completion struct {
				Choices []struct {
					Message json.RawMessage
					Finish  string `json:"finish_reason"`
				}
			}
			if status != 200 || json.Unmarshal(out, &completion) != nil || len(completion.Choices) != 1 || completion.Choices[0].Finish != "tool_calls" || !strings.Contains(string(out), "continuation_id") {
				t.Fatalf("first response %d: %s", status, out)
			}
			history := start + "," + string(completion.Choices[0].Message) + `,{"role":"tool","tool_call_id":"live","name":"lookup","content":[{"type":"text","text":"done"}]}]`
			next := history + `,"tool_choice":"auto","stream":true,"stream_options":{"include_usage":true}}`
			status, out, id := f.postWithID(t, path, next)
			if status != 200 || calls.Load() != 2 || !strings.Contains(string(out), `"finish_reason":"stop"`) || !strings.Contains(string(out), `"total_tokens":12`) || !strings.HasSuffix(strings.TrimSpace(string(out)), "data: [DONE]") {
				t.Fatalf("stream %d after %d attempts: %s", status, calls.Load(), out)
			}
			var attempts, input, output int
			if err := f.store.DB().QueryRow("SELECT attempt_count,uncached_input_tokens,output_tokens FROM request_logs WHERE logical_request_id=?", id).Scan(&attempts, &input, &output); err != nil || attempts != 1 || input != 10 || output != 2 {
				t.Fatalf("recorded attempts=%d usage=%d/%d err=%v", attempts, input, output, err)
			}
			named := history + `,"tool_choice":{"type":"function","function":{"name":"lookup"}}}`
			status, out = f.post(t, path, named)
			if status != 200 || calls.Load() != 3 || !strings.Contains(string(out), `"id":"next"`) || !strings.Contains(string(out), `"finish_reason":"tool_calls"`) {
				t.Fatalf("named JSON continuation %d: %s", status, out)
			}
		})
	}
}
