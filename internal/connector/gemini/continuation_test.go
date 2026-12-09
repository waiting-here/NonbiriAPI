package gemini

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func completionMessageForReplay(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var result struct {
		Choices []struct {
			Message map[string]any `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(body, &result) != nil || len(result.Choices) != 1 {
		t.Fatal(string(body))
	}
	return result.Choices[0].Message
}

func TestGeneratedGeminiToolIDsAndMissingArgumentsReplayAcrossRounds(t *testing.T) {
	messages := []any{map[string]any{"role": "user", "content": "run tools"}}
	seen := map[string]bool{}
	for range 3 {
		d := NewDecoder("public", time.Unix(123, 0), false)
		out, _, err := d.JSON([]byte(`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"clock"}},{"functionCall":{"name":"clock","args":{}}}]},"finishReason":"STOP"}]}`))
		if err != nil {
			t.Fatal(err)
		}
		message := completionMessageForReplay(t, out)
		messages = append(messages, message)
		for _, raw := range message["tool_calls"].([]any) {
			call := raw.(map[string]any)
			id := call["id"].(string)
			if seen[id] || call["function"].(map[string]any)["arguments"] != "{}" {
				t.Fatal(call)
			}
			seen[id] = true
			messages = append(messages, map[string]any{"role": "tool", "tool_call_id": id, "content": "done"})
		}
	}
	body, _ := json.Marshal(map[string]any{"model": "public", "messages": messages})
	if _, err := Compile(request(t, string(body)), "gemini", contract.AttemptPolicy{}); err != nil {
		t.Fatal(err)
	}
	for _, args := range []string{"null", "[]", `"invalid"`} {
		d := NewDecoder("public", time.Unix(0, 0), false)
		if _, _, err := d.JSON([]byte(`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"clock","args":` + args + `}}]},"finishReason":"STOP"}]}`)); err == nil {
			t.Fatal("invalid args accepted", args)
		}
	}
}

func TestGeminiSignedPartsRemainInOriginalOrderOnJSONAndStreamReplay(t *testing.T) {
	raw := `{"candidates":[{"content":{"parts":[{"text":"A"},{"text":"B","thoughtSignature":"c2ln"},{"functionCall":{"id":"call","name":"clock"},"thoughtSignature":"dG9vbA=="},{"text":"C","thoughtSignature":"ZGVm"}]},"finishReason":"STOP"}]}`
	for _, stream := range []bool{false, true} {
		d := NewDecoder("public", time.Unix(1, 0), false).(*decoder)
		d.SetContinuationID(strings.Repeat("A", 43))
		var message map[string]any
		if !stream {
			body, _, err := d.JSON([]byte(raw))
			if err != nil {
				t.Fatal(err)
			}
			message = completionMessageForReplay(t, body)
		} else {
			frames, err := d.Event("", []byte(raw))
			if err != nil {
				t.Fatal(err)
			}
			last, err := d.Finish()
			if err != nil {
				t.Fatal(err)
			}
			frames = append(frames, last...)
			message = map[string]any{"role": "assistant", "content": ""}
			var calls []any
			for _, frame := range frames {
				var chunk struct {
					Choices []struct {
						Delta map[string]any `json:"delta"`
					} `json:"choices"`
				}
				_ = json.Unmarshal(frame, &chunk)
				for _, choice := range chunk.Choices {
					if text, ok := choice.Delta["content"].(string); ok {
						message["content"] = message["content"].(string) + text
					}
					if extra, ok := choice.Delta["extra_content"]; ok {
						message["extra_content"] = extra
					}
					if toolCalls, ok := choice.Delta["tool_calls"].([]any); ok {
						for _, raw := range toolCalls {
							call := raw.(map[string]any)
							delete(call, "index")
							calls = append(calls, call)
						}
					}
				}
			}
			message["tool_calls"] = calls
		}
		messages := []any{message, map[string]any{"role": "tool", "tool_call_id": "call", "content": "done"}}
		body, _ := json.Marshal(map[string]any{"model": "public", "messages": messages})
		compiled, err := Compile(request(t, string(body)), "gemini", contract.AttemptPolicy{})
		if err != nil {
			t.Fatal(err, string(body))
		}
		var result struct {
			Contents []struct {
				Parts []map[string]json.RawMessage `json:"parts"`
			} `json:"contents"`
		}
		_ = json.Unmarshal(compiled, &result)
		parts := result.Contents[0].Parts
		if len(parts) != 4 || string(parts[0]["text"]) != `"A"` || parts[0]["thoughtSignature"] != nil || string(parts[1]["text"]) != `"B"` || string(parts[1]["thoughtSignature"]) != `"c2ln"` || string(parts[3]["text"]) != `"C"` || string(parts[3]["thoughtSignature"]) != `"ZGVm"` {
			t.Fatal(string(compiled))
		}
		call := message["tool_calls"].([]any)[0].(map[string]any)
		originalSignature := call["extra_content"]
		call["extra_content"] = map[string]any{"google": map[string]string{"thought_signature": "YQ=="}}
		body, _ = json.Marshal(map[string]any{"model": "public", "messages": messages})
		if _, err := Compile(request(t, string(body)), "gemini", contract.AttemptPolicy{}); err == nil {
			t.Fatal("contradictory call signature accepted")
		}
		delete(call, "extra_content")
		body, _ = json.Marshal(map[string]any{"model": "public", "messages": messages})
		if _, err := Compile(request(t, string(body)), "gemini", contract.AttemptPolicy{}); err != nil {
			t.Fatal("native-only signature lost", err)
		}
		call["extra_content"] = originalSignature
		message["content"] = "tampered"
		body, _ = json.Marshal(map[string]any{"model": "public", "messages": messages})
		if _, err := Compile(request(t, string(body)), "gemini", contract.AttemptPolicy{}); err == nil {
			t.Fatal("mismatched signed content accepted")
		}
	}
}

func TestGeminiContinuationRequiresExplicitUnsupportedFailureWithUsage(t *testing.T) {
	for _, signal := range []string{`"finishReason":"CONTINUATION"`, `"continuationToken":"opaque-checkpoint"`} {
		raw := `{"candidates":[{"content":{"parts":[{"text":"partial"}]},` + signal + `}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2,"totalTokenCount":12}}`
		for _, stream := range []bool{false, true} {
			d := NewDecoder("public", time.Unix(1, 0), false)
			var err error
			if stream {
				_, err = d.Event("", []byte(raw))
			} else {
				_, _, err = d.JSON([]byte(raw))
			}
			if !errors.Is(err, chatwire.ErrContinuationUnsupported) || !d.Usage().Present || d.Usage().OutputTokens != 2 {
				t.Fatalf("stream=%v err=%v usage=%+v", stream, err, d.Usage())
			}
			if _, err := d.Finish(); err == nil {
				t.Fatal("continuation became successful completion")
			}
		}
	}
}

func TestGeminiUnsignedInterleavedTextAndToolCallsPreserveOrderWithoutContinuationID(t *testing.T) {
	raw := `{"candidates":[{"content":{"parts":[{"text":"Text A"},{"functionCall":{"id":"call_1","name":"lookup","args":{"q":"one"}}},{"text":"Text B"}]},"finishReason":"STOP"}]}`
	for _, stream := range []bool{false, true} {
		d := NewDecoder("public", time.Unix(1, 0), false).(*decoder)
		d.SetContinuationID(strings.Repeat("B", 43))
		var message map[string]any
		if !stream {
			body, _, err := d.JSON([]byte(raw))
			if err != nil {
				t.Fatal(err)
			}
			message = completionMessageForReplay(t, body)
		} else {
			frames, err := d.Event("", []byte(raw))
			if err != nil {
				t.Fatal(err)
			}
			last, err := d.Finish()
			if err != nil {
				t.Fatal(err)
			}
			frames = append(frames, last...)
			message = map[string]any{"role": "assistant", "content": ""}
			var calls []any
			for _, frame := range frames {
				var chunk struct {
					Choices []struct {
						Delta map[string]any `json:"delta"`
					} `json:"choices"`
				}
				_ = json.Unmarshal(frame, &chunk)
				for _, choice := range chunk.Choices {
					if text, ok := choice.Delta["content"].(string); ok {
						message["content"] = message["content"].(string) + text
					}
					if extra, ok := choice.Delta["extra_content"]; ok {
						message["extra_content"] = extra
					}
					if toolCalls, ok := choice.Delta["tool_calls"].([]any); ok {
						for _, rawCall := range toolCalls {
							call := rawCall.(map[string]any)
							delete(call, "index")
							calls = append(calls, call)
						}
					}
				}
			}
			message["tool_calls"] = calls
		}
		extraRaw, _ := json.Marshal(message["extra_content"])
		if !strings.Contains(string(extraRaw), `"parts"`) || strings.Contains(string(extraRaw), "continuation_id") {
			t.Fatalf("stream=%v unexpected extra_content=%s", stream, extraRaw)
		}
		messages := []any{message, map[string]any{"role": "tool", "tool_call_id": "call_1", "name": "lookup", "content": "done"}}
		body, _ := json.Marshal(map[string]any{"model": "public", "messages": messages})
		compiled, err := Compile(request(t, string(body)), "gemini-3.8-flash", contract.AttemptPolicy{})
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			Contents []struct {
				Parts []map[string]json.RawMessage `json:"parts"`
			} `json:"contents"`
		}
		_ = json.Unmarshal(compiled, &result)
		parts := result.Contents[0].Parts
		if len(parts) != 3 || string(parts[0]["text"]) != `"Text A"` || parts[1]["functionCall"] == nil || string(parts[2]["text"]) != `"Text B"` {
			t.Fatalf("stream=%v reordered parts=%s", stream, compiled)
		}
	}
}

func TestSillyTavernSPresetPlaceholdersAliasesAndHydrogenParallelCalls(t *testing.T) {
	for _, placeholder := range []string{"skip_thought_signature_validator", "context_engineering_is_the_way_to_go"} {
		// Upstream responses must still reject non-API placeholders.
		d := NewDecoder("public", time.Unix(1, 0), false)
		if _, _, err := d.JSON([]byte(`{"candidates":[{"content":{"parts":[{"functionCall":{"id":"c","name":"lookup"},"thoughtSignature":"` + placeholder + `"}]},"finishReason":"STOP"}]}`)); err == nil {
			t.Fatalf("upstream response accepted placeholder %s", placeholder)
		}

		// Split SPreset history (assistant example text + assistant tool_calls + named tool result).
		split := map[string]any{
			"model": "public",
			"messages": []any{
				map[string]any{"role": "system", "content": "Instructions"},
				map[string]any{"role": "user", "content": "Question 0"},
				map[string]any{"role": "assistant", "content": "Example 0", "thoughtSignature": placeholder},
				map[string]any{"role": "assistant", "thoughtSignature": placeholder, "tool_calls": []any{
					map[string]any{
						"id": "local_0", "type": "function",
						"function":      map[string]string{"name": "soliumbra_reply", "arguments": `{"turn":0}`},
						"signature":     placeholder,
						"extra_content": map[string]any{"google": map[string]string{"thoughtSignature": placeholder}},
					},
				}},
				map[string]any{"role": "tool", "tool_call_id": "local_0", "name": "soliumbra_reply", "content": "Result 0"},
			},
		}
		splitRaw, _ := json.Marshal(split)
		compiledSplit, err := Compile(request(t, string(splitRaw)), "gemini-4-hydrogen", contract.AttemptPolicy{SafetyIdentifier: "consumer"})
		if err != nil {
			t.Fatalf("split SPreset failed for %s: %v", placeholder, err)
		}
		equalJSON(t, compiledSplit, `{"systemInstruction":{"parts":[{"text":"Instructions"}]},"labels":{"safety_identifier":"consumer"},"contents":[{"role":"user","parts":[{"text":"Question 0"}]},{"role":"model","parts":[{"text":"Example 0"},{"functionCall":{"id":"local_0","name":"soliumbra_reply","args":{"turn":0}},"thoughtSignature":"`+placeholder+`"}]},{"role":"user","parts":[{"functionResponse":{"id":"local_0","name":"soliumbra_reply","response":{"result":"Result 0"}}}]}]}`)

		// Combined single assistant message with ordinary text, outer placeholder, and parallel Hydrogen calls.
		combined := map[string]any{
			"model": "public",
			"messages": []any{
				map[string]any{"role": "user", "content": "Check both"},
				map[string]any{
					"role": "assistant", "content": "Example text", "thoughtSignature": placeholder,
					"tool_calls": []any{
						map[string]any{"id": "p1", "type": "function", "signature": placeholder, "function": map[string]string{"name": "lookup", "arguments": `{"k":1}`}},
						map[string]any{"id": "p2", "type": "function", "signature": placeholder, "function": map[string]string{"name": "lookup", "arguments": `{"k":2}`}},
					},
				},
				map[string]any{"role": "tool", "tool_call_id": "p1", "name": "", "content": []any{map[string]string{"type": "text", "text": "one"}}},
				map[string]any{"role": "tool", "tool_call_id": "p2", "name": "lookup", "content": []any{map[string]string{"type": "text", "text": "two"}, map[string]string{"type": "text", "text": "three"}}},
			},
		}
		combinedRaw, _ := json.Marshal(combined)
		compiledCombined, err := Compile(request(t, string(combinedRaw)), "gemini-4-hydrogen", contract.AttemptPolicy{SafetyIdentifier: "consumer"})
		if err != nil {
			t.Fatalf("combined SPreset failed for %s: %v", placeholder, err)
		}
		equalJSON(t, compiledCombined, `{"labels":{"safety_identifier":"consumer"},"contents":[{"role":"user","parts":[{"text":"Check both"}]},{"role":"model","parts":[{"text":"Example text"},{"functionCall":{"id":"p1","name":"lookup","args":{"k":1}},"thoughtSignature":"`+placeholder+`"},{"functionCall":{"id":"p2","name":"lookup","args":{"k":2}}}]},{"role":"user","parts":[{"functionResponse":{"id":"p1","name":"lookup","response":{"result":"one"}}},{"functionResponse":{"id":"p2","name":"lookup","response":{"result":["two","three"]}}}]}]}`)
	}
}

func TestHydrogenParallelNativePartsRespectSignaturePosition(t *testing.T) {
	const placeholder = "skip_thought_signature_validator"
	const body = `{"model":"public","messages":[{"role":"assistant","tool_calls":[{"id":"a","type":"function","function":{"name":"lookup","arguments":"{}"}},{"id":"b","type":"function","function":{"name":"lookup","arguments":"{}"}}],"extra_content":{"google":{"parts":[{"functionCall":{"id":"a","name":"lookup","args":{}},"thoughtSignature":"skip_thought_signature_validator"},{"functionCall":{"id":"b","name":"lookup","args":{}},"thoughtSignature":"skip_thought_signature_validator"}]}}},{"role":"tool","tool_call_id":"b","content":"B"},{"role":"tool","tool_call_id":"a","content":"A"}]}`
	for _, tc := range []struct {
		model string
		count int
	}{{"models/gemini-4-hydrogen", 1}, {"gemini-3.8-flash", 2}} {
		wire, err := Compile(request(t, body), tc.model, contract.AttemptPolicy{})
		if err != nil || strings.Count(string(wire), placeholder) != tc.count {
			t.Fatalf("model=%s wire=%s err=%v", tc.model, wire, err)
		}
	}
	conflicting := strings.Replace(body, placeholder, "YWJj", 1)
	if _, err := Compile(request(t, conflicting), "gemini-4-hydrogen", contract.AttemptPolicy{}); err == nil {
		t.Fatal("conflicting native signature was silently moved or dropped")
	}
}
