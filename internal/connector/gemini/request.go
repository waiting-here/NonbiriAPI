// Package gemini adapts the GenerateContent REST protocol to Chat Completions.
package gemini

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	"github.com/waiting-here/NonbiriAPI/internal/connector/continuation"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

var modelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$`)
var functionPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$`)

func URL(base, model string, stream bool) (string, error) {
	model = strings.TrimPrefix(model, "models/")
	if !modelPattern.MatchString(model) || model == "." || model == ".." {
		return "", chatwire.Rejection("model")
	}
	suffix := ":generateContent"
	if stream {
		suffix = ":streamGenerateContent?alt=sse"
	}
	return strings.TrimSuffix(base, "/") + "/models/" + url.PathEscape(model) + suffix, nil
}

func SupportsRequest(request *openai.ChatRequest) bool {
	body, err := compile(request, "model", contract.AttemptPolicy{SafetyIdentifier: "nbu_v3_placeholder"}, true)
	clear(body)
	return err == nil
}

func Compile(request *openai.ChatRequest, model string, policy contract.AttemptPolicy) ([]byte, error) {
	return compile(request, model, policy, false)
}

func compile(request *openai.ChatRequest, model string, policy contract.AttemptPolicy, protocolOnly bool) ([]byte, error) {
	if request == nil {
		return nil, chatwire.Rejection("request")
	}
	if policy.FlattenToolCalls {
		return nil, chatwire.Rejection("flatten_tool_calls")
	}
	if policy.ForceStoreFalse {
		return nil, chatwire.Rejection("store")
	}
	if _, err := URL("https://example.invalid/v1beta", model, request.Stream); err != nil {
		return nil, err
	}
	body, err := request.LogicalBody()
	if err != nil {
		return nil, err
	}
	defer clear(body)
	root, err := chatwire.Object(body)
	if err != nil {
		return nil, chatwire.Rejection("request")
	}
	if err := request.CheckTopLevelFields("model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k", "presence_penalty", "frequency_penalty", "seed", "reasoning_effort", "stop", "n", "logit_bias", "logprobs", "tools", "tool_choice", "parallel_tool_calls", "response_format", "safety_identifier"); err != nil {
		return nil, err
	}
	if !chatwire.Null(root["n"]) {
		n, ok := chatwire.Integer(root["n"])
		if !ok || n != 1 {
			return nil, chatwire.RejectionReason("n", "expected the integer 1")
		}
	}
	if !chatwire.Null(root["logit_bias"]) {
		bias, err := chatwire.Object(root["logit_bias"])
		if err != nil || len(bias) != 0 {
			return nil, chatwire.RejectionReason("logit_bias", "field cannot be represented by this connector")
		}
	}
	if !chatwire.Null(root["logprobs"]) {
		if !bytes.Equal(bytes.TrimSpace(root["logprobs"]), []byte("false")) {
			return nil, chatwire.RejectionReason("logprobs", "expected false for this connector")
		}
	}
	if !chatwire.Null(root["stream_options"]) {
		options, err := chatwire.Object(root["stream_options"])
		if err != nil || !chatwire.Keys(options, "include_usage") {
			return nil, chatwire.RejectionReason("stream_options", "expected only include_usage with a boolean value")
		}
		if value, ok := options["include_usage"]; ok && !bytes.Equal(value, []byte("true")) && !bytes.Equal(value, []byte("false")) {
			return nil, chatwire.RejectionReason("stream_options", "expected only include_usage with a boolean value")
		}
	}
	config := map[string]any{}
	support := modelSettings(model)
	if err := addGenerationSettings(root, config, support, protocolOnly); err != nil {
		return nil, err
	}
	var maxTokens int64
	for _, key := range []string{"max_tokens", "max_completion_tokens"} {
		if !chatwire.Null(root[key]) {
			value, ok := chatwire.Integer(root[key])
			if !ok || value < 1 || value > 2147483647 {
				return nil, chatwire.RejectionReason(key, "expected an integer from 1 to 2147483647")
			}
			if maxTokens != 0 && maxTokens != value {
				return nil, chatwire.RejectionReason("max_completion_tokens/max_tokens", "conflicting output budgets")
			}
			maxTokens = value
		}
	}
	if maxTokens != 0 {
		config["maxOutputTokens"] = maxTokens
	}
	for _, pair := range [][2]string{{"temperature", "temperature"}, {"top_p", "topP"}} {
		if !chatwire.Null(root[pair[0]]) {
			value, ok := chatwire.Number(root[pair[0]])
			max := 2.0
			if pair[0] == "top_p" {
				max = 1
			}
			if !ok || value < 0 || value > max {
				return nil, chatwire.RejectionReason(pair[0], "expected a number within the supported sampling range")
			}
			config[pair[1]] = value
		}
	}
	if !chatwire.Null(root["stop"]) {
		var values []string
		if s, ok := chatwire.String(root["stop"]); ok {
			values = []string{s}
		} else if json.Unmarshal(root["stop"], &values) != nil {
			return nil, chatwire.Rejection("stop")
		}
		if len(values) > 5 {
			return nil, chatwire.Rejection("stop")
		}
		config["stopSequences"] = values
	}
	if !chatwire.Null(root["response_format"]) {
		format, err := chatwire.Object(root["response_format"])
		kind, _ := chatwire.String(format["type"])
		if err != nil || !chatwire.Keys(format, "type") || kind != "text" && kind != "json_object" {
			return nil, chatwire.Rejection("response_format")
		}
		if kind == "json_object" {
			config["responseMimeType"] = "application/json"
		}
	}
	definitions, names, err := tools(root["tools"])
	if err != nil {
		return nil, err
	}
	if !chatwire.Null(root["parallel_tool_calls"]) {
		raw := root["parallel_tool_calls"]
		if !bytes.Equal(raw, []byte("true")) && !bytes.Equal(raw, []byte("false")) || len(names) > 0 && bytes.Equal(raw, []byte("false")) {
			return nil, chatwire.Rejection("parallel_tool_calls")
		}
	}
	contents, system, err := messagesForModel(root["messages"], model)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"contents": contents, "labels": map[string]string{"safety_identifier": strings.ToLower(policy.SafetyIdentifier)}}
	if len(system) > 0 {
		out["systemInstruction"] = map[string]any{"parts": system}
	}
	if len(config) > 0 {
		out["generationConfig"] = config
	}
	if len(definitions) > 0 {
		out["tools"] = []any{map[string]any{"functionDeclarations": definitions}}
	}
	if !chatwire.Null(root["tool_choice"]) {
		mode, name := "", ""
		if choice, ok := chatwire.String(root["tool_choice"]); ok {
			switch choice {
			case "none":
				mode = "NONE"
			case "auto":
				mode = "AUTO"
			case "required":
				mode = "ANY"
			default:
				return nil, chatwire.Rejection("tool_choice")
			}
		} else {
			choice, err := chatwire.Object(root["tool_choice"])
			if err != nil || !chatwire.Keys(choice, "type", "function") || string(choice["type"]) != `"function"` {
				return nil, chatwire.Rejection("tool_choice")
			}
			function, err := chatwire.Object(choice["function"])
			if err != nil || !chatwire.Keys(function, "name") {
				return nil, chatwire.Rejection("tool_choice")
			}
			name, _ = chatwire.String(function["name"])
			if !names[name] {
				return nil, chatwire.Rejection("tool_choice")
			}
			mode = "ANY"
		}
		if len(names) == 0 && mode == "ANY" {
			return nil, chatwire.Rejection("tool_choice")
		}
		if len(names) > 0 || mode == "NONE" {
			choice := map[string]any{"mode": mode}
			if name != "" {
				choice["allowedFunctionNames"] = []string{name}
			}
			out["toolConfig"] = map[string]any{"functionCallingConfig": choice}
		}
	}
	extensions := policy.NativeExtensions
	if !chatwire.Null(root["reasoning_effort"]) {
		extensions, err = effortExtensions(extensions)
		if err != nil {
			return nil, err
		}
	}
	for path := range extensions {
		if path != "/generationConfig/thinkingConfig" && !strings.HasPrefix(path, "/generationConfig/thinkingConfig/") && path != "/safetySettings" && !strings.HasPrefix(path, "/safetySettings/") {
			return nil, chatwire.Rejection("native_extensions")
		}
	}
	compiled, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	defer clear(compiled)
	merged, err := requestadaptation.MergeNative(compiled, extensions, request.RequestBodyLimit()+(16<<10))
	if err != nil {
		return nil, err
	}
	if err := validateNative(merged, support); err != nil {
		clear(merged)
		return nil, err
	}
	return merged, nil
}

func tools(raw []byte) ([]any, map[string]bool, error) {
	names := map[string]bool{}
	if chatwire.Null(raw) {
		return nil, names, nil
	}
	var values []json.RawMessage
	if json.Unmarshal(raw, &values) != nil || len(values) > 128 {
		return nil, nil, chatwire.Rejection("tools")
	}
	out := make([]any, 0, len(values))
	for _, raw := range values {
		tool, err := chatwire.Object(raw)
		if err != nil || !chatwire.Keys(tool, "type", "function") || string(tool["type"]) != `"function"` {
			return nil, nil, chatwire.Rejection("tools")
		}
		function, err := chatwire.Object(tool["function"])
		if err != nil || !chatwire.Keys(function, "name", "description", "parameters", "strict") {
			return nil, nil, chatwire.Rejection("tools")
		}
		name, ok := chatwire.String(function["name"])
		if !ok || !functionPattern.MatchString(name) || names[name] {
			return nil, nil, chatwire.Rejection("tools")
		}
		names[name] = true
		if !chatwire.Null(function["strict"]) && !bytes.Equal(function["strict"], []byte("false")) {
			return nil, nil, chatwire.Rejection("tools")
		}
		value := map[string]any{"name": name}
		if raw, ok := function["description"]; ok {
			description, ok := chatwire.String(raw)
			if !ok {
				return nil, nil, chatwire.Rejection("tools")
			}
			value["description"] = description
		}
		if raw, ok := function["parameters"]; ok {
			schema, err := chatwire.Object(raw)
			if err != nil || string(schema["type"]) != `"object"` {
				return nil, nil, chatwire.Rejection("tools")
			}
			value["parametersJsonSchema"] = schema
		}
		out = append(out, value)
	}
	return out, names, nil
}

func isFunctionCallPlaceholder(value string) bool {
	return value == "skip_thought_signature_validator" || value == "context_engineering_is_the_way_to_go"
}

func validClientSignature(value string, allowPlaceholder bool) bool {
	if len(value) == 0 || len(value) > 64<<10 {
		return false
	}
	if allowPlaceholder && isFunctionCallPlaceholder(value) {
		return true
	}
	decoded, err := base64.StdEncoding.Strict().DecodeString(value)
	clear(decoded)
	return err == nil
}

func signature(raw []byte, allowParts, allowPlaceholder bool) (string, error) {
	if openai.EmptyMessageOption("extra_content", raw) {
		return "", nil
	}
	outer, err := chatwire.Object(raw)
	if err != nil || !continuation.ValidExtra(outer, "google") {
		return "", chatwire.Rejection("extra_content")
	}
	google, err := chatwire.Object(outer["google"])
	if err != nil || len(google) == 0 {
		return "", chatwire.Rejection("extra_content")
	}
	allowed := []string{"thought_signature", "thoughtSignature"}
	if allowParts {
		allowed = append(allowed, "parts")
	}
	if !chatwire.Keys(google, allowed...) {
		return "", chatwire.Rejection("extra_content")
	}
	hasParts := false
	if allowParts {
		if partsRaw, present := google["parts"]; present {
			if chatwire.Null(partsRaw) || len(partsRaw) == 0 {
				return "", chatwire.Rejection("extra_content")
			}
			hasParts = true
		}
	}
	resolved := ""
	for _, key := range []string{"thought_signature", "thoughtSignature"} {
		rawValue, present := google[key]
		if !present {
			continue
		}
		value, ok := chatwire.String(rawValue)
		if !ok || !validClientSignature(value, allowPlaceholder) {
			return "", chatwire.Rejection("extra_content")
		}
		if resolved != "" && resolved != value {
			return "", chatwire.Rejection("extra_content")
		}
		resolved = value
	}
	if resolved == "" && !hasParts {
		return "", chatwire.Rejection("extra_content")
	}
	return resolved, nil
}

func toolResultResponse(raw []byte, path string) (any, error) {
	if text, ok := chatwire.String(raw); ok {
		if response, err := chatwire.Object([]byte(text)); err == nil {
			return response, nil
		}
		return map[string]string{"result": text}, nil
	}
	var input []json.RawMessage
	if chatwire.Null(raw) || json.Unmarshal(raw, &input) != nil || len(input) == 0 || len(input) > 4096 {
		return nil, chatwire.RejectionReason(path, "expected text or text blocks")
	}
	texts := make([]string, 0, len(input))
	for index, item := range input {
		block := fmt.Sprintf("%s[%d]", path, index)
		part, err := chatwire.Object(item)
		if err != nil {
			return nil, chatwire.RejectionReason(block, "expected a content block object")
		}
		kind, _ := chatwire.String(part["type"])
		if kind != "text" {
			return nil, chatwire.RejectionReason(block+".type", "unsupported Gemini content block type")
		}
		if !chatwire.Keys(part, "type", "text") {
			return nil, chatwire.RejectionReason(block, "content block contains an unsupported attribute")
		}
		value, ok := chatwire.String(part["text"])
		if !ok {
			return nil, chatwire.RejectionReason(block+".text", "text block must contain a string")
		}
		texts = append(texts, value)
	}
	if len(texts) == 1 {
		if response, err := chatwire.Object([]byte(texts[0])); err == nil {
			return response, nil
		}
		return map[string]string{"result": texts[0]}, nil
	}
	return map[string]any{"result": texts}, nil
}

func messagesForModel(raw []byte, model string) ([]any, []any, error) {
	hydrogen := strings.TrimPrefix(model, "models/") == "gemini-4-hydrogen"
	var input []json.RawMessage
	if json.Unmarshal(raw, &input) != nil || len(input) == 0 || len(input) > 4096 {
		return nil, nil, chatwire.RejectionReason("messages", "expected 1 to 4096 messages")
	}
	var contents, system []any
	pending := map[string]string{}
	seen := map[string]bool{}
	pendingMessage := 0
	pendingPlaceholderSig := ""
	pendingPlaceholderField := ""
	for index, raw := range input {
		path := fmt.Sprintf("messages[%d]", index)
		message, err := chatwire.Object(raw)
		if err != nil {
			return nil, nil, chatwire.RejectionReason(path, "expected a message object")
		}
		// Empty optional SDK fields carry neither content nor a tool association.
		for field, value := range message {
			if openai.EmptyMessageOption(field, value) {
				delete(message, field)
			}
		}
		for _, field := range []string{"refusal", "audio", "annotations", "function_call"} {
			if message[field] != nil {
				return nil, nil, chatwire.RejectionReason(path+"."+field, "message attribute cannot be preserved by Gemini")
			}
		}
		if !chatwire.Keys(message, "role", "content", "name", "tool_calls", "tool_call_id", "extra_content", "reasoning_content", "thoughtSignature") {
			return nil, nil, chatwire.RejectionReason(path, "message contains an unsupported attribute")
		}
		role, _ := chatwire.String(message["role"])
		switch role {
		case "system", "developer", "user", "assistant", "tool":
		default:
			return nil, nil, chatwire.RejectionReason(path+".role", "expected a supported message role")
		}
		if role != "tool" && message["name"] != nil {
			return nil, nil, chatwire.RejectionReason(path+".name", "message attribute cannot be preserved by Gemini")
		}
		if role != "assistant" && message["thoughtSignature"] != nil {
			return nil, nil, chatwire.RejectionReason(path, "message attribute is not valid for this role")
		}
		if role != "assistant" && pendingPlaceholderSig != "" {
			return nil, nil, chatwire.RejectionReason(pendingPlaceholderField, "invalid Google continuation metadata")
		}
		if role != "tool" && len(pending) > 0 {
			return nil, nil, chatwire.RejectionReason(path+".role", "tool results must follow their assistant call before the next turn")
		}
		if (role == "system" || role == "developer") && len(contents) > 0 {
			return nil, nil, chatwire.RejectionReason(path+".role", "Gemini accepts system and developer instructions only before conversation turns")
		}
		for _, field := range []string{"tool_calls", "tool_call_id", "extra_content", "reasoning_content"} {
			allowed := role == "assistant" && field != "tool_call_id" || role == "tool" && field == "tool_call_id"
			if !allowed && message[field] != nil {
				return nil, nil, chatwire.RejectionReason(path+"."+field, "message attribute is not valid for this role")
			}
		}
		parts, err := content(message["content"], role, path+".content")
		if err != nil {
			return nil, nil, err
		}
		if role == "system" || role == "developer" {
			system = append(system, parts...)
			continue
		}
		if role == "tool" {
			id, ok := chatwire.String(message["tool_call_id"])
			name := pending[id]
			if !ok || name == "" {
				return nil, nil, chatwire.RejectionReason(path+".tool_call_id", "tool result must match an unanswered tool call")
			}
			if rawName, present := message["name"]; present {
				provided, ok := chatwire.String(rawName)
				if !ok || !functionPattern.MatchString(provided) {
					return nil, nil, chatwire.RejectionReason(path+".name", "expected a supported function name")
				}
				if provided != name {
					return nil, nil, chatwire.RejectionReason(path+".name", "tool result must match an unanswered tool call")
				}
			}
			delete(pending, id)
			result, err := toolResultResponse(message["content"], path+".content")
			if err != nil {
				return nil, nil, err
			}
			parts = []any{map[string]any{"functionResponse": map[string]any{"id": id, "name": name, "response": result}}}
			role = "user"
		} else if role == "assistant" {
			if !chatwire.Null(message["reasoning_content"]) {
				text, ok := chatwire.String(message["reasoning_content"])
				if !ok {
					return nil, nil, chatwire.RejectionReason(path+".reasoning_content", "assistant reasoning content must be a string")
				}
				parts = append([]any{map[string]any{"text": text, "thought": true}}, parts...)
			}
			sig, err := signature(message["extra_content"], true, true)
			if err != nil {
				return nil, nil, chatwire.RejectionReason(path+".extra_content", "invalid Google continuation metadata")
			}
			sigField := path + ".extra_content"
			outerOnly := false
			if rawOuter, present := message["thoughtSignature"]; present && !chatwire.Null(rawOuter) {
				outerSig, ok := chatwire.String(rawOuter)
				field := path + ".thoughtSignature"
				if !ok || !validClientSignature(outerSig, true) {
					return nil, nil, chatwire.RejectionReason(field, "invalid Google continuation metadata")
				}
				if sig != "" && sig != outerSig {
					return nil, nil, chatwire.RejectionReason(path+".extra_content", "invalid Google continuation metadata")
				}
				if sig == "" {
					sig = outerSig
					sigField = field
					outerOnly = true
				}
			}
			var callParts []map[string]any
			if !chatwire.Null(message["tool_calls"]) {
				var calls []json.RawMessage
				if json.Unmarshal(message["tool_calls"], &calls) != nil || len(calls) > 128 {
					return nil, nil, chatwire.RejectionReason(path+".tool_calls", "expected an array of up to 128 function calls")
				}
				pendingMessage = index
				callParts = make([]map[string]any, 0, len(calls))
				for callIndex, raw := range calls {
					callPath := fmt.Sprintf("%s.tool_calls[%d]", path, callIndex)
					call, err := chatwire.Object(raw)
					if err != nil || !chatwire.Keys(call, "id", "type", "function", "extra_content", "signature") {
						return nil, nil, chatwire.RejectionReason(callPath, "expected a function call with supported attributes")
					}
					if string(call["type"]) != `"function"` {
						return nil, nil, chatwire.RejectionReason(callPath+".type", "expected a function call with supported attributes")
					}
					id, ok := chatwire.String(call["id"])
					if !ok || id == "" || len(id) > 128 || seen[id] {
						return nil, nil, chatwire.RejectionReason(callPath+".id", "expected a unique nonempty tool call ID of at most 128 bytes")
					}
					seen[id] = true
					function, err := chatwire.Object(call["function"])
					if err != nil || !chatwire.Keys(function, "name", "arguments") {
						return nil, nil, chatwire.RejectionReason(callPath+".function", "expected a function object containing name and arguments")
					}
					name, ok := chatwire.String(function["name"])
					if !ok || !functionPattern.MatchString(name) {
						return nil, nil, chatwire.RejectionReason(callPath+".function.name", "expected a supported function name")
					}
					args, ok := chatwire.String(function["arguments"])
					if !ok {
						return nil, nil, chatwire.RejectionReason(callPath+".function.arguments", "function arguments must be a JSON object encoded as a string")
					}
					arguments, err := chatwire.Object([]byte(args))
					if err != nil {
						return nil, nil, chatwire.RejectionReason(callPath+".function.arguments", "function arguments must be a JSON object encoded as a string")
					}
					pending[id] = name
					part := map[string]any{"functionCall": map[string]any{"id": id, "name": name, "args": arguments}}
					callSig, err := signature(call["extra_content"], false, true)
					if err != nil {
						return nil, nil, chatwire.RejectionReason(callPath+".extra_content", "invalid Google continuation metadata")
					}
					if rawDirectSig, present := call["signature"]; present && !chatwire.Null(rawDirectSig) {
						directSig, ok := chatwire.String(rawDirectSig)
						field := callPath + ".signature"
						if !ok || !validClientSignature(directSig, true) {
							return nil, nil, chatwire.RejectionReason(field, "invalid Google continuation metadata")
						}
						if callSig != "" && callSig != directSig {
							return nil, nil, chatwire.RejectionReason(callPath+".extra_content", "invalid Google continuation metadata")
						}
						callSig = directSig
					}
					if callSig != "" {
						part["thoughtSignature"] = callSig
					}
					callParts = append(callParts, part)
				}
			}
			if isFunctionCallPlaceholder(sig) {
				if pendingPlaceholderSig != "" && pendingPlaceholderSig != sig {
					return nil, nil, chatwire.RejectionReason(sigField, "invalid Google continuation metadata")
				}
				pendingPlaceholderSig = sig
				pendingPlaceholderField = sigField
			} else if sig != "" {
				if len(parts) > 0 {
					parts[len(parts)-1].(map[string]any)["thoughtSignature"] = sig
				} else if outerOnly && len(callParts) > 0 && callParts[0]["thoughtSignature"] == sig {
					// Deduplicate outer thoughtSignature matching the first tool call on a tool-only turn.
				} else {
					return nil, nil, chatwire.RejectionReason(sigField, "thought signature has no matching message part")
				}
			}
			if pendingPlaceholderSig != "" && len(callParts) > 0 {
				anySigned := false
				for callIndex, part := range callParts {
					if existing, ok := part["thoughtSignature"].(string); ok && existing != "" {
						anySigned = true
						if existing != pendingPlaceholderSig {
							return nil, nil, chatwire.RejectionReason(fmt.Sprintf("%s.tool_calls[%d].extra_content", path, callIndex), "invalid Google continuation metadata")
						}
					}
				}
				if !anySigned {
					callParts[0]["thoughtSignature"] = pendingPlaceholderSig
				}
				pendingPlaceholderSig = ""
				pendingPlaceholderField = ""
			}
			if hydrogen && len(callParts) > 1 {
				// Imported parallel examples may repeat a placeholder on every
				// call. Hydrogen accepts it only on the first parallel call.
				first, _ := callParts[0]["thoughtSignature"].(string)
				for i, part := range callParts[1:] {
					value, _ := part["thoughtSignature"].(string)
					if value == "" {
						continue
					}
					if !isFunctionCallPlaceholder(value) || value != first {
						return nil, nil, chatwire.RejectionReason(fmt.Sprintf("%s.tool_calls[%d].extra_content", path, i+1), "invalid Google continuation metadata")
					}
					delete(part, "thoughtSignature")
				}
			}
			for _, part := range callParts {
				parts = append(parts, part)
			}
			parts, err = replayParts(message["extra_content"], parts, sig, hydrogen)
			if err != nil {
				return nil, nil, chatwire.RejectionReason(path+".extra_content", "Google continuation parts do not match the assistant history")
			}
			role = "model"
		}
		if len(parts) == 0 {
			return nil, nil, chatwire.RejectionReason(path+".content", "a conversation turn needs content or an assistant tool call")
		}
		// Parallel function responses belong to the same user turn.
		if len(contents) > 0 {
			last := contents[len(contents)-1].(map[string]any)
			if last["role"] == role {
				last["parts"] = append(last["parts"].([]any), parts...)
				continue
			}
		}
		contents = append(contents, map[string]any{"role": role, "parts": parts})
	}
	if pendingPlaceholderSig != "" {
		return nil, nil, chatwire.RejectionReason(pendingPlaceholderField, "invalid Google continuation metadata")
	}
	if len(pending) > 0 {
		return nil, nil, chatwire.RejectionReason(fmt.Sprintf("messages[%d].tool_calls", pendingMessage), "assistant tool calls are missing one or more results")
	}
	if len(contents) == 0 {
		return nil, nil, chatwire.RejectionReason("messages", "at least one conversation turn must follow the instructions")
	}
	return contents, system, nil
}

func validateNative(raw []byte, support generationSupport) error {
	root, err := chatwire.Object(raw)
	if err != nil {
		return chatwire.Rejection("native_extensions")
	}
	if value, ok := root["generationConfig"]; ok {
		config, err := chatwire.Object(value)
		if err != nil {
			return chatwire.Rejection("native_extensions")
		}
		if value, ok := config["thinkingConfig"]; ok {
			thinking, err := chatwire.Object(value)
			if err != nil || !chatwire.Keys(thinking, "includeThoughts", "thinkingBudget", "thinkingLevel") {
				return chatwire.Rejection("native_extensions")
			}
			if value, ok := thinking["includeThoughts"]; ok && string(value) != "true" && string(value) != "false" {
				return chatwire.Rejection("native_extensions")
			}
			if value, ok := thinking["thinkingBudget"]; ok {
				var n int64
				if json.Unmarshal(value, &n) != nil || chatwire.Null(value) || n < -1 || n > 2147483647 {
					return chatwire.Rejection("native_extensions")
				}
				if !support.acceptsBudget(n) {
					return chatwire.RejectionReason("native_extensions", "native thinking setting is not supported by this model")
				}
			}
			if value, ok := thinking["thinkingLevel"]; ok {
				s, ok := chatwire.String(value)
				if !ok || s != "MINIMAL" && s != "LOW" && s != "MEDIUM" && s != "HIGH" && s != "XHIGH" {
					return chatwire.Rejection("native_extensions")
				}
				if !support.acceptsLevel(s) {
					return chatwire.RejectionReason("native_extensions", "native thinking setting is not supported by this model")
				}
			}
			if _, a := thinking["thinkingLevel"]; a {
				if _, b := thinking["thinkingBudget"]; b {
					return chatwire.Rejection("native_extensions")
				}
			}
		}
	}
	if value, ok := root["safetySettings"]; ok {
		var settings []json.RawMessage
		if json.Unmarshal(value, &settings) != nil || chatwire.Null(value) || len(settings) > 5 {
			return chatwire.Rejection("native_extensions")
		}
		seen := map[string]bool{}
		for _, raw := range settings {
			setting, err := chatwire.Object(raw)
			if err != nil || !chatwire.Keys(setting, "category", "threshold") {
				return chatwire.Rejection("native_extensions")
			}
			category, _ := chatwire.String(setting["category"])
			threshold, _ := chatwire.String(setting["threshold"])
			switch category {
			case "HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT", "HARM_CATEGORY_DANGEROUS_CONTENT", "HARM_CATEGORY_CIVIC_INTEGRITY":
			default:
				return chatwire.Rejection("native_extensions")
			}
			switch threshold {
			case "BLOCK_LOW_AND_ABOVE", "BLOCK_MEDIUM_AND_ABOVE", "BLOCK_ONLY_HIGH", "BLOCK_NONE", "OFF":
			default:
				return chatwire.Rejection("native_extensions")
			}
			if seen[category] {
				return chatwire.Rejection("native_extensions")
			}
			seen[category] = true
		}
	}
	return nil
}

func content(raw []byte, role, path string) ([]any, error) {
	if role == "tool" {
		// The tool branch consumes the original string as a function response.
		return nil, nil
	}
	if chatwire.Null(raw) {
		if role == "assistant" {
			return nil, nil
		}
		return nil, chatwire.RejectionReason(path, "expected text or an array of supported content blocks")
	}
	if text, ok := chatwire.String(raw); ok {
		return []any{map[string]any{"text": text}}, nil
	}
	var input []json.RawMessage
	if json.Unmarshal(raw, &input) != nil {
		return nil, chatwire.RejectionReason(path, "expected text or an array of supported content blocks")
	}
	out := make([]any, 0, len(input))
	for index, raw := range input {
		block := fmt.Sprintf("%s[%d]", path, index)
		part, err := chatwire.Object(raw)
		if err != nil {
			return nil, chatwire.RejectionReason(block, "expected a content block object")
		}
		kind, _ := chatwire.String(part["type"])
		switch kind {
		case "text":
			if !chatwire.Keys(part, "type", "text") {
				return nil, chatwire.RejectionReason(block, "content block contains an unsupported attribute")
			}
			text, ok := chatwire.String(part["text"])
			if !ok {
				return nil, chatwire.RejectionReason(block+".text", "text block must contain a string")
			}
			out = append(out, map[string]any{"text": text})
		case "image_url":
			if role != "user" {
				return nil, chatwire.RejectionReason(block+".type", "image content requires a user message")
			}
			if !chatwire.Keys(part, "type", "image_url") {
				return nil, chatwire.RejectionReason(block, "content block contains an unsupported attribute")
			}
			image, err := chatwire.Object(part["image_url"])
			if err != nil || !chatwire.Keys(image, "url", "detail") {
				return nil, chatwire.RejectionReason(block+".image_url", "expected an image URL object containing url and optional detail")
			}
			if !chatwire.Null(image["detail"]) && string(image["detail"]) != `"auto"` {
				return nil, chatwire.RejectionReason(block+".image_url.detail", "Gemini image detail must be auto or omitted")
			}
			value, ok := chatwire.String(image["url"])
			if !ok {
				return nil, chatwire.RejectionReason(block+".image_url.url", "Gemini requires an inline base64 PNG, JPEG, GIF or WebP image")
			}
			comma := strings.IndexByte(value, ',')
			if comma < 0 {
				return nil, chatwire.RejectionReason(block+".image_url.url", "Gemini requires an inline base64 PNG, JPEG, GIF or WebP image")
			}
			media := strings.TrimSuffix(strings.TrimPrefix(value[:comma], "data:"), ";base64")
			if value[:comma] != "data:"+media+";base64" || media != "image/png" && media != "image/jpeg" && media != "image/gif" && media != "image/webp" {
				return nil, chatwire.RejectionReason(block+".image_url.url", "Gemini requires an inline base64 PNG, JPEG, GIF or WebP image")
			}
			encoded := value[comma+1:]
			data, err := base64.StdEncoding.Strict().DecodeString(encoded)
			if err != nil || len(data) == 0 {
				clear(data)
				return nil, chatwire.RejectionReason(block+".image_url.url", "Gemini requires an inline base64 PNG, JPEG, GIF or WebP image")
			}
			clear(data)
			out = append(out, map[string]any{"inlineData": map[string]string{"mimeType": media, "data": encoded}})
		default:
			return nil, chatwire.RejectionReason(block+".type", "unsupported Gemini content block type")
		}
	}
	return out, nil
}
