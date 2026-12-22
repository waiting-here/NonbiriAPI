package openai

import (
	"bytes"
	"encoding/json"
	"math"
	neturl "net/url"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/connector/continuation"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

var responseFunctionName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func hasJSONValue(raw json.RawMessage) bool { return len(raw) > 0 && !isJSONNull(raw) }

// DirectResponseCall reports whether Chat can preserve a Responses tool's
// execution context. Chat calls have no namespace or parent program and are
// answered by the client before the next turn.
func DirectResponseCall(item map[string]json.RawMessage) bool {
	if hasJSONValue(item["namespace"]) || hasJSONValue(item["async"]) && string(item["async"]) != "false" {
		return false
	}
	if !hasJSONValue(item["caller"]) {
		return true
	}
	caller, ok := decisionObject(item["caller"], "type")
	return ok && exactString(caller, "type", "direct")
}

// compileChatResponse maps only fields with an equivalent Chat representation.
// Protocol selection is explicit and never depends on an upstream error.
func (r *InferenceRequest) compileChatResponse(model string, policy contract.AttemptPolicy) ([]byte, error) {
	return r.compileChatResponseMode(model, policy, false)
}

func (r *InferenceRequest) compileChatResponseMode(model string, policy contract.AttemptPolicy, gateway bool) ([]byte, error) {
	object := fieldsByName(r.fields)
	bad := func(field string) ([]byte, error) {
		return nil, invalidField(field, "Responses fields cannot be represented by the selected Chat protocol")
	}
	for key, value := range object {
		switch key {
		case "model", "input", "instructions", "stream", "store", "background", "tools", "tool_choice", "parallel_tool_calls", "max_output_tokens", "temperature", "top_p", "text", "reasoning", "prompt_cache_key":
		case "include":
			if !isJSONNull(value) && !emptyJSONContainer(value, '[', ']') {
				return bad(key)
			}
		case "metadata":
			if !isJSONNull(value) && !emptyJSONContainer(value, '{', '}') {
				return bad(key)
			}
		case "presence_penalty", "frequency_penalty", "top_k", "seed":
			return nil, &contract.RequestRejection{Stage: "protocol preflight", Field: key, Reason: "Responses fields cannot be represented by the selected Chat protocol", UnsupportedSampling: contract.SamplingPenalties | contract.SamplingTopK | contract.SamplingSeed}
		case "previous_response_id", "conversation", "prompt", "truncation":
			if !isJSONNull(value) {
				return bad(key)
			}
		default:
			return bad("request")
		}
	}
	messages, err := responseChatMessagesMode(object["input"], object["instructions"], gateway)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"model": model, "messages": messages, "stream": r.Stream, "store": false}
	if raw := object["prompt_cache_key"]; hasJSONValue(raw) {
		if gateway {
			return bad("prompt_cache_key")
		}
		key, ok := decisionString(raw, 0, 64)
		if !ok || len(key) > 64 {
			return bad("prompt_cache_key")
		}
		out["prompt_cache_key"] = key
	}
	if raw := object["reasoning"]; hasJSONValue(raw) {
		reasoning, ok := decisionObject(raw, "effort", "summary", "generate_summary")
		if !ok || hasJSONValue(reasoning["summary"]) || hasJSONValue(reasoning["generate_summary"]) {
			return bad("reasoning")
		}
		if effortRaw := reasoning["effort"]; hasJSONValue(effortRaw) {
			effort, ok := decisionString(effortRaw, 1, 7)
			if !ok || !ValidReasoningEffort(effort) {
				return nil, invalidField("reasoning.effort", "unsupported effort value")
			}
			out["reasoning_effort"] = effort
		}
	}
	if policy.SafetyIdentifier != "" {
		out["safety_identifier"] = policy.SafetyIdentifier
	}
	if r.Stream {
		out["stream_options"] = map[string]bool{"include_usage": true}
	}
	if raw := object["max_output_tokens"]; hasJSONValue(raw) {
		var n int64
		if !decodeNonNegativeInt(raw, &n) || n < 1 || n > math.MaxInt32 {
			return bad("max_output_tokens")
		}
		out["max_completion_tokens"] = n
	}
	for _, key := range []string{"temperature", "top_p"} {
		if raw := object[key]; hasJSONValue(raw) {
			if !contract.SamplingField(key).ValidValue(raw) {
				return bad(key)
			}
			out[key] = raw
		}
	}
	if raw := object["parallel_tool_calls"]; hasJSONValue(raw) {
		if !bytes.Equal(raw, []byte("true")) && !bytes.Equal(raw, []byte("false")) {
			return bad("parallel_tool_calls")
		}
		out["parallel_tool_calls"] = raw
	}
	names := map[string]bool{}
	if raw := object["tools"]; hasJSONValue(raw) {
		var tools []json.RawMessage
		if json.Unmarshal(raw, &tools) != nil || tools == nil || len(tools) > 128 {
			return bad("tools")
		}
		mapped := []any{}
		for _, raw := range tools {
			tool, ok := decisionObject(raw, "type", "name", "description", "parameters", "strict")
			name, valid := decisionString(tool["name"], 1, 64)
			if !ok || !valid || !responseFunctionName.MatchString(name) || names[name] || !bytes.Equal(tool["type"], []byte(`"function"`)) || !optionalDecisionString(tool["description"], 0, int(r.RequestBodyLimit()), true) {
				return bad("tools")
			}
			names[name] = true
			function := map[string]any{"name": name}
			if raw := tool["description"]; raw != nil {
				function["description"] = raw
			}
			strict := true
			if raw := tool["strict"]; hasJSONValue(raw) {
				if json.Unmarshal(raw, &strict) != nil {
					return bad("tools")
				}
			}
			params := tool["parameters"]
			if params == nil || isJSONNull(params) {
				params = json.RawMessage(`{"type":"object","properties":{}}`)
			}
			schema, ok := systemOneMap(params)
			if !ok {
				return bad("tools")
			}
			if tool["strict"] == nil || isJSONNull(tool["strict"]) {
				schema, ok = strictResponseSchema(schema, 0)
				if !ok {
					return bad("tools")
				}
			}
			function["parameters"] = schema
			function["strict"] = strict
			mapped = append(mapped, map[string]any{"type": "function", "function": function})
		}
		out["tools"] = mapped
	}
	if raw := object["tool_choice"]; hasJSONValue(raw) {
		if choice, ok := decisionString(raw, 0, 32); ok {
			if choice != "auto" && choice != "none" && choice != "required" || choice == "required" && len(names) == 0 {
				return bad("tool_choice")
			}
			out["tool_choice"] = choice
		} else {
			choice, ok := decisionObject(raw, "type", "name")
			name, _ := decisionString(choice["name"], 1, 64)
			if !ok || !bytes.Equal(choice["type"], []byte(`"function"`)) || !names[name] {
				return bad("tool_choice")
			}
			out["tool_choice"] = map[string]any{"type": "function", "function": map[string]string{"name": name}}
		}
	}
	if raw := object["text"]; hasJSONValue(raw) {
		text, ok := decisionObject(raw, "format", "verbosity")
		if !ok {
			return bad("text")
		}
		if verbosity := text["verbosity"]; hasJSONValue(verbosity) {
			v, ok := decisionString(verbosity, 1, 16)
			if gateway || !ok || v != "low" && v != "medium" && v != "high" {
				return bad("text")
			}
			out["verbosity"] = v
		}
		if format := text["format"]; format != nil && !isJSONNull(format) {
			value, ok := decisionObject(format, "type", "name", "description", "schema", "strict")
			if !ok {
				return bad("text.format")
			}
			kind, _ := decisionString(value["type"], 1, 32)
			switch kind {
			case "text", "json_object":
				if len(value) != 1 {
					return bad("text.format")
				}
				out["response_format"] = map[string]string{"type": kind}
			case "json_schema":
				name, ok := decisionString(value["name"], 1, 64)
				if !ok || !responseFunctionName.MatchString(name) {
					return bad("text.format")
				}
				schema, ok := systemOneMap(value["schema"])
				if !ok {
					return bad("text.format")
				}
				wrapped := map[string]any{"name": name, "schema": schema}
				if raw := value["strict"]; raw != nil {
					if !isJSONNull(raw) && !bytes.Equal(raw, []byte("true")) && !bytes.Equal(raw, []byte("false")) {
						return bad("text.format")
					}
					wrapped["strict"] = raw
				}
				if raw := value["description"]; raw != nil {
					if !optionalDecisionString(raw, 0, int(r.RequestBodyLimit()), true) {
						return bad("text.format")
					}
					wrapped["description"] = raw
				}
				out["response_format"] = map[string]any{"type": "json_schema", "json_schema": wrapped}
			default:
				return bad("text.format")
			}
		}
	}
	encoded, err := json.Marshal(out)
	if int64(len(encoded)) > r.RequestBodyLimit()+(16<<10) {
		clear(encoded)
		return nil, ErrPayloadTooLarge
	}
	return encoded, err
}

// Responses tries strict normalization when strict is omitted. Limit automatic
// conversion to this common schema subset; callers can select strict explicitly
// for other schemas instead of guessing whether Responses would fall back.
func strictResponseSchema(schema map[string]json.RawMessage, depth int) (map[string]json.RawMessage, bool) {
	if depth > 32 {
		return nil, false
	}
	for key := range schema {
		switch key {
		case "type", "properties", "required", "additionalProperties", "items", "anyOf", "$defs", "$ref", "description", "title", "enum":
		default:
			return nil, false
		}
	}
	if raw := schema["additionalProperties"]; raw != nil && !bytes.Equal(raw, []byte("false")) {
		return nil, false
	}
	if schema["type"] == nil && schema["$ref"] == nil && schema["anyOf"] == nil {
		return nil, false
	}
	if raw := schema["$ref"]; raw != nil {
		ref, ok := decisionString(raw, 1, 512)
		if !ok || ref != "#" && !strings.HasPrefix(ref, "#/") {
			return nil, false
		}
	}
	objectType, arrayType := false, false
	if raw := schema["type"]; raw != nil {
		var types []string
		if value, ok := decisionString(raw, 1, 16); ok {
			types = []string{value}
		} else if json.Unmarshal(raw, &types) != nil || len(types) == 0 {
			return nil, false
		}
		for _, kind := range types {
			switch kind {
			case "object":
				objectType = true
			case "array":
				arrayType = true
			case "string", "number", "integer", "boolean", "null":
			default:
				return nil, false
			}
		}
	}
	if arrayType && schema["items"] == nil {
		return nil, false
	}
	if schema["properties"] != nil && !objectType {
		return nil, false
	}
	if properties, ok := schema["properties"]; ok {
		children, ok := systemOneMap(properties)
		if !ok {
			return nil, false
		}
		keys := []string{}
		for key, raw := range children {
			child, ok := systemOneMap(raw)
			if !ok {
				return nil, false
			}
			child, ok = strictResponseSchema(child, depth+1)
			if !ok {
				return nil, false
			}
			children[key], _ = json.Marshal(child)
			keys = append(keys, key)
		}
		sort.Strings(keys)
		schema["required"], _ = json.Marshal(keys)
		schema["properties"], _ = json.Marshal(children)
		schema["additionalProperties"] = json.RawMessage("false")
	} else if objectType {
		schema["additionalProperties"] = json.RawMessage("false")
		schema["required"] = json.RawMessage("[]")
	}
	for _, key := range []string{"items"} {
		raw := schema[key]
		if raw != nil && (len(raw) == 0 || raw[0] != '{') {
			return nil, false
		}
		if len(raw) > 0 && raw[0] == '{' {
			child, ok := systemOneMap(raw)
			if !ok {
				return nil, false
			}
			child, ok = strictResponseSchema(child, depth+1)
			if !ok {
				return nil, false
			}
			schema[key], _ = json.Marshal(child)
		}
	}
	for _, key := range []string{"$defs"} {
		if raw := schema[key]; raw != nil {
			children, ok := systemOneMap(raw)
			if !ok {
				return nil, false
			}
			for name, raw := range children {
				child, ok := systemOneMap(raw)
				if !ok {
					return nil, false
				}
				child, ok = strictResponseSchema(child, depth+1)
				if !ok {
					return nil, false
				}
				children[name], _ = json.Marshal(child)
			}
			schema[key], _ = json.Marshal(children)
		}
	}
	for _, key := range []string{"anyOf"} {
		if raw := schema[key]; raw != nil {
			var children []map[string]json.RawMessage
			if json.Unmarshal(raw, &children) != nil || children == nil {
				return nil, false
			}
			for i, child := range children {
				normalized, ok := strictResponseSchema(child, depth+1)
				if !ok {
					return nil, false
				}
				children[i] = normalized
			}
			schema[key], _ = json.Marshal(children)
		}
	}
	return schema, true
}

func responseChatMessages(input, instructions []byte) ([]any, error) {
	return responseChatMessagesMode(input, instructions, false)
}

func responseChatMessagesMode(input, instructions []byte, gateway bool) ([]any, error) {
	bad := func() ([]any, error) {
		return nil, invalidField("input", "Responses input cannot be represented as complete Chat messages")
	}
	messages := []any{}
	if hasJSONValue(instructions) {
		text, ok := decisionString(instructions, 0, int(DefaultMaxJSONResponseBytes))
		if !ok {
			return nil, invalidField("instructions", "Responses fields cannot be represented by the selected Chat protocol")
		}
		messages = append(messages, map[string]any{"role": "system", "content": text})
	}
	if text, ok := decisionString(input, 0, int(DefaultMaxJSONResponseBytes)); ok {
		return append(messages, map[string]any{"role": "user", "content": text}), nil
	}
	var items []json.RawMessage
	if json.Unmarshal(input, &items) != nil || items == nil {
		return bad()
	}
	pending := map[string]bool{}
	seen := map[string]bool{}
	var itemID string
	for _, raw := range items {
		item, ok := systemOneMap(raw)
		if !ok {
			return bad()
		}
		kind, _ := decisionString(item["type"], 0, 64)
		previousID := itemID
		itemID, _ = decisionString(item["id"], 1, 1024)
		var extra json.RawMessage
		if value, present := item["extra_content"]; present && !EmptyMessageOption("extra_content", value) {
			outer, ok := systemOneMap(value)
			if !gateway || !ok || !continuation.ValidExtra(outer, "gateway") || outer["gateway"] == nil {
				return bad()
			}
			extra = value
		}
		switch kind {
		case "reasoning":
			if len(pending) > 0 || !gateway && item["id"] != nil && !validOpaqueText(itemID, 1024, true) {
				return bad()
			}
			for name := range item {
				if name == "encrypted_content" && isJSONNull(item[name]) {
					continue
				}
				if name != "type" && name != "id" && name != "status" && name != "summary" && name != "content" && name != "extra_content" {
					return bad()
				}
			}
			if !replayableChatTextStatus(item["status"], !gateway) {
				return bad()
			}
			if raw := item["summary"]; raw != nil && !visitJSONArray(raw, func([]byte) bool { return false }) {
				return bad()
			}
			var parts []map[string]json.RawMessage
			if json.Unmarshal(item["content"], &parts) != nil || parts == nil {
				return bad()
			}
			var reasoning strings.Builder
			for _, part := range parts {
				if len(part) != 2 || string(part["type"]) != `"reasoning_text"` {
					return bad()
				}
				value, ok := decisionString(part["text"], 0, int(DefaultMaxJSONResponseBytes))
				if !ok {
					return bad()
				}
				reasoning.WriteString(value)
			}
			field := "reasoning_content"
			turnID, generated := strings.CutPrefix(itemID, "rs_")
			if !gateway && strings.HasPrefix(itemID, chatReasoningAliasIDPrefix) {
				turnID = strings.TrimPrefix(itemID, chatReasoningAliasIDPrefix)
				if !validOpaqueText(turnID, 512, true) {
					return bad()
				}
				field, generated = "reasoning", true
			}
			message := map[string]any{"role": "assistant", "content": nil, field: reasoning.String()}
			if extra != nil {
				message["extra_content"] = extra
			}
			if len(messages) > 0 {
				last := messages[len(messages)-1].(map[string]any)
				// An SSE answer can be published before its reasoning. Match the
				// IDs generated for that turn to avoid changing an earlier reply.
				sameTurn := generated && previousID == "msg_"+turnID
				joinGateway := gateway && followsChatTurn(previousID, itemID, "rs_")
				if last["role"] == "assistant" && (joinGateway || sameTurn && !hasChatReasoning(last)) && (extra == nil || last["extra_content"] == nil) {
					previous, _ := last[field].(string)
					last[field] = previous + reasoning.String()
					if !gateway {
						restoreChatAnswer(last)
					}
					if extra != nil {
						last["extra_content"] = extra
					}
					continue
				}
			}
			messages = append(messages, message)
		case "", "message":
			if len(pending) > 0 {
				return bad()
			}
			for key := range item {
				if key == "phase" && isJSONNull(item[key]) {
					continue
				}
				if key != "type" && key != "role" && key != "content" && key != "status" && key != "id" && key != "extra_content" {
					return bad()
				}
			}
			role, _ := decisionString(item["role"], 1, 32)
			if role != "user" && role != "assistant" && role != "system" && role != "developer" {
				return bad()
			}
			if !replayableChatTextStatus(item["status"], !gateway && role == "assistant") {
				return bad()
			}
			content, annotations, err := responseChatContentWithAnnotations(item["content"], role, gateway)
			if err != nil {
				return bad()
			}
			message := map[string]any{"role": role, "content": content}
			if len(annotations) > 0 {
				message["annotations"] = annotations
			}
			if extra != nil {
				if role != "assistant" {
					return bad()
				}
				message["extra_content"] = extra
			}
			if role == "assistant" && len(messages) > 0 {
				last := messages[len(messages)-1].(map[string]any)
				reasoningOnly := hasChatReasoning(last) && last["content"] == nil && last["refusal"] == nil
				sameTurn := followsChatTurn(previousID, itemID, "msg_")
				if last["role"] == "assistant" && reasoningOnly && sameTurn && (extra == nil || last["extra_content"] == nil) {
					last["content"] = content
					if len(annotations) > 0 {
						last["annotations"] = annotations
					}
					if !gateway {
						restoreChatAnswer(last)
					}
					if extra != nil {
						last["extra_content"] = extra
					}
					continue
				}
			}
			messages = append(messages, message)
		case "function_call":
			if len(pending) > 0 && len(messages) > 0 {
				last, _ := messages[len(messages)-1].(map[string]any)
				if last["role"] == "tool" {
					return bad()
				}
			}
			object, ok := decisionObject(raw, "type", "id", "call_id", "name", "arguments", "status", "extra_content", "caller", "async", "namespace")
			if !ok || !DirectResponseCall(object) {
				return bad()
			}
			if status := object["status"]; status != nil && !bytes.Equal(status, []byte(`"completed"`)) {
				return bad()
			}
			id, ok := decisionString(object["call_id"], 1, 512)
			name, valid := decisionString(object["name"], 1, 64)
			arguments, argsOK := decisionString(object["arguments"], 0, int(DefaultMaxJSONResponseBytes))
			if !ok || !valid || !responseFunctionName.MatchString(name) || !argsOK || seen[id] {
				return bad()
			}
			seen[id] = true
			pending[id] = true
			tool := map[string]any{"id": id, "type": "function", "function": map[string]string{"name": name, "arguments": arguments}}
			if len(messages) > 0 {
				last, _ := messages[len(messages)-1].(map[string]any)
				// Only the matching IDs produced by this bridge associate an
				// ordinary text answer with the first function of that same turn.
				turnID, isMessage := strings.CutPrefix(previousID, "msg_")
				sameAnswer := isMessage && turnID != "" && itemID == "fc_"+turnID+"_0"
				joinTurn := last["tool_calls"] != nil || sameAnswer || (gateway || hasChatReasoning(last)) && followsChatTurn(previousID, itemID, "fc_")
				if last["role"] == "assistant" && joinTurn && (extra == nil || last["extra_content"] == nil) {
					if sameAnswer && !gateway {
						restoreChatAnswer(last)
					}
					calls, _ := last["tool_calls"].([]any)
					last["tool_calls"] = append(calls, tool)
					if extra != nil {
						last["extra_content"] = extra
					}
					continue
				}
			}
			message := map[string]any{"role": "assistant", "content": nil, "tool_calls": []any{tool}}
			if extra != nil {
				message["extra_content"] = extra
			}
			messages = append(messages, message)
		case "function_call_output":
			object, ok := decisionObject(raw, "type", "id", "call_id", "output", "status")
			if !ok {
				return bad()
			}
			if status := object["status"]; status != nil && !bytes.Equal(status, []byte(`"completed"`)) {
				return bad()
			}
			id, ok := decisionString(object["call_id"], 1, 512)
			output, valid := responseChatToolOutput(object["output"])
			if !ok || !valid || !pending[id] {
				return bad()
			}
			delete(pending, id)
			messages = append(messages, map[string]any{"role": "tool", "tool_call_id": id, "content": output})
		default:
			return bad()
		}
	}
	if len(pending) > 0 {
		return bad()
	}
	return messages, nil
}

func hasChatReasoning(message map[string]any) bool {
	return message["reasoning_content"] != nil || message["reasoning"] != nil
}

// A terminal length or content filter stop still supplies usable assistant
// text for the next Chat turn. Tool history requires completed calls and results.
func replayableChatTextStatus(status json.RawMessage, allowIncomplete bool) bool {
	return status == nil || bytes.Equal(status, []byte(`"completed"`)) || allowIncomplete && bytes.Equal(status, []byte(`"incomplete"`))
}

// When adjacent items have the IDs produced by the bridge, use the shared
// completion ID to keep separate assistant turns from being joined on replay.
func followsChatTurn(previousID, currentID, prefix string) bool {
	if !strings.HasPrefix(currentID, prefix) {
		return true
	}
	for _, previousPrefix := range []string{"rs_", chatReasoningAliasIDPrefix, "msg_"} {
		if turn, ok := strings.CutPrefix(previousID, previousPrefix); ok {
			if prefix == "fc_" {
				return currentID == prefix+turn+"_0"
			}
			return currentID == prefix+turn
		}
	}
	return true
}

// A projected turn carries scalar Chat channels. Restore them when
// its answer contains at most one output text and one refusal.
func restoreChatAnswer(message map[string]any) {
	parts, ok := message["content"].([]any)
	if !ok || len(parts) == 0 || len(parts) > 2 {
		return
	}
	var answer, refusal any
	for _, raw := range parts {
		part := raw.(map[string]any)
		switch {
		case part["type"] == "text" && answer == nil:
			answer = part["text"]
		case part["type"] == "refusal" && refusal == nil:
			refusal = part["refusal"]
		default:
			return
		}
	}
	message["content"] = answer
	if refusal != nil {
		message["refusal"] = refusal
	}
}

func responseChatToolOutput(raw json.RawMessage) (any, bool) {
	if text, ok := decisionString(raw, 0, int(DefaultMaxJSONResponseBytes)); ok {
		return text, true
	}
	var parts []json.RawMessage
	if json.Unmarshal(raw, &parts) != nil || len(parts) == 0 {
		return nil, false
	}
	output := make([]any, 0, len(parts))
	total := 0
	for _, partRaw := range parts {
		part, ok := decisionObject(partRaw, "type", "text")
		if !ok || !bytes.Equal(part["type"], []byte(`"input_text"`)) {
			return nil, false
		}
		text, ok := decisionString(part["text"], 0, int(DefaultMaxJSONResponseBytes))
		if !ok || total+len(text) > int(DefaultMaxJSONResponseBytes) {
			return nil, false
		}
		total += len(text)
		output = append(output, map[string]any{"type": "text", "text": text})
	}
	return output, true
}

func validCitationURL(raw json.RawMessage) (string, bool) {
	u, ok := decisionString(raw, 1, 8192)
	if !ok || !validOpaqueText(u, 8192, true) {
		return "", false
	}
	parsed, err := neturl.Parse(u)
	if err != nil || parsed.User != nil || parsed.Scheme != "http" && parsed.Scheme != "https" || parsed.Hostname() == "" {
		return "", false
	}
	return u, true
}

func responseChatContent(raw []byte, role string) (any, error) {
	content, _, err := responseChatContentWithAnnotations(raw, role, false)
	return content, err
}

func responseChatContentWithAnnotations(raw []byte, role string, gateway bool) (any, []any, error) {
	if text, ok := decisionString(raw, 0, int(DefaultMaxJSONResponseBytes)); ok {
		return text, nil, nil
	}
	var parts []json.RawMessage
	if json.Unmarshal(raw, &parts) != nil || parts == nil {
		return nil, nil, ErrInvalidRequest
	}
	output := []any{}
	var annotations []any
	var textRunes int64
	for _, raw := range parts {
		part, ok := systemOneMap(raw)
		if !ok {
			return nil, nil, ErrInvalidRequest
		}
		kind, _ := decisionString(part["type"], 1, 32)
		switch kind {
		case "input_text", "output_text":
			for key := range part {
				if key == "type" || key == "text" {
					continue
				}
				if kind == "output_text" && key == "logprobs" && (isJSONNull(part[key]) || emptyJSONContainer(part[key], '[', ']')) {
					continue
				}
				if kind == "output_text" && key == "annotations" {
					continue
				}
				return nil, nil, ErrInvalidRequest
			}
			text, ok := decisionString(part["text"], 0, int(DefaultMaxJSONResponseBytes))
			if !ok || kind == "output_text" && role != "assistant" {
				return nil, nil, ErrInvalidRequest
			}
			partRunes := int64(utf8.RuneCountInString(text))
			if annRaw, hasAnn := part["annotations"]; hasAnn {
				var items []json.RawMessage
				if isJSONNull(annRaw) || json.Unmarshal(annRaw, &items) != nil || items == nil || len(annotations)+len(items) > 256 || gateway && len(items) > 0 {
					return nil, nil, ErrInvalidRequest
				}
				for _, itemRaw := range items {
					annObj, ok := decisionObject(itemRaw, "type", "url", "title", "start_index", "end_index")
					if !ok || !bytes.Equal(annObj["type"], []byte(`"url_citation"`)) || annObj["start_index"] == nil || isJSONNull(annObj["start_index"]) || annObj["end_index"] == nil || isJSONNull(annObj["end_index"]) {
						return nil, nil, ErrInvalidRequest
					}
					u, ok := validCitationURL(annObj["url"])
					var start, end int64
					if !ok || !decodeNonNegativeInt(annObj["start_index"], &start) || !decodeNonNegativeInt(annObj["end_index"], &end) || start > end || end > partRunes {
						return nil, nil, ErrInvalidRequest
					}
					inner := map[string]any{
						"url":         u,
						"start_index": textRunes + start,
						"end_index":   textRunes + end,
					}
					if titleRaw := annObj["title"]; titleRaw != nil && !isJSONNull(titleRaw) {
						title, ok := decisionString(titleRaw, 0, 8192)
						if !ok {
							return nil, nil, ErrInvalidRequest
						}
						inner["title"] = title
					}
					annotations = append(annotations, map[string]any{
						"type":         "url_citation",
						"url_citation": inner,
					})
				}
			}
			textRunes += partRunes
			output = append(output, map[string]any{"type": "text", "text": text})
		case "refusal":
			value, ok := decisionObject(raw, "type", "refusal")
			refusal, valid := decisionString(value["refusal"], 0, int(DefaultMaxJSONResponseBytes))
			if !ok || !valid || role != "assistant" {
				return nil, nil, ErrInvalidRequest
			}
			output = append(output, map[string]any{"type": "refusal", "refusal": refusal})
		case "input_image":
			value, ok := decisionObject(raw, "type", "image_url", "detail")
			url, valid := decisionString(value["image_url"], 1, int(DefaultMaxJSONResponseBytes))
			if !ok || !valid || role != "user" || !(strings.HasPrefix(url, "https://") || strings.HasPrefix(url, "http://") || strings.HasPrefix(url, "data:image/")) {
				return nil, nil, ErrInvalidRequest
			}
			image := map[string]any{"url": url}
			if detail := value["detail"]; detail != nil {
				if !optionalDecisionEnum(detail, false, "auto", "low", "high", "original") {
					return nil, nil, ErrInvalidRequest
				}
				image["detail"] = detail
			}
			output = append(output, map[string]any{"type": "image_url", "image_url": image})
		default:
			return nil, nil, ErrInvalidRequest
		}
	}
	return output, annotations, nil
}
