// Package gateway implements the native AI SDK Gateway v3/v4 inference
// wire protocol. Its request compiler is also the pure routing fidelity check.
package gateway

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
)

var errRequest = errors.New("gateway: request cannot be represented faithfully")
var errResponse = errors.New("gateway: invalid upstream response")

type object = map[string]json.RawMessage

type targetVendor uint8

const (
	vendorGeneric targetVendor = iota
	vendorAnthropic
	vendorOpenAI
)

type targetProfile struct {
	vendor          targetVendor
	normalizedModel string
}

func parseTargetProfile(upstreamModel string) targetProfile {
	trimmed := strings.TrimSpace(upstreamModel)
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "anthropic/") && len(trimmed) > len("anthropic/") {
		return targetProfile{
			vendor:          vendorAnthropic,
			normalizedModel: normalizeAnthropicModel(trimmed[len("anthropic/"):]),
		}
	}
	if strings.HasPrefix(lower, "bedrock/") {
		rest := lower[len("bedrock/"):]
		for _, prefix := range []string{"anthropic.", "us.anthropic.", "eu.anthropic.", "apac.anthropic.", "global.anthropic."} {
			if strings.HasPrefix(rest, prefix) && len(rest) > len(prefix) {
				return targetProfile{
					vendor:          vendorAnthropic,
					normalizedModel: normalizeAnthropicModel(rest[len(prefix):]),
				}
			}
		}
	}
	if strings.HasPrefix(lower, "openai/") && len(trimmed) > len("openai/") {
		return targetProfile{
			vendor:          vendorOpenAI,
			normalizedModel: strings.ReplaceAll(lower[len("openai/"):], ".", "-"),
		}
	}
	return targetProfile{vendor: vendorGeneric}
}

func normalizeAnthropicModel(raw string) string {
	m := strings.ToLower(strings.TrimSpace(raw))
	if at := strings.IndexByte(m, '@'); at > 0 {
		m = m[:at]
	}
	if colon := strings.IndexByte(m, ':'); colon > 0 {
		m = m[:colon]
	}
	return strings.ReplaceAll(m, ".", "-")
}

func parseMinorSegment(rest string) (int, bool) {
	seg, _, _ := strings.Cut(rest, "-")
	if len(seg) < 1 || len(seg) > 2 {
		return 0, false
	}
	for i := 0; i < len(seg); i++ {
		if seg[i] < '0' || seg[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(seg)
	return n, err == nil
}

type anthropicEffortKind uint8

const (
	anthropicEffortUnsupported anthropicEffortKind = iota
	anthropicEffortOnly
	anthropicEffortAdaptive
)

func classifyAnthropicV3Effort(normalizedModel, effort string) anthropicEffortKind {
	switch effort {
	case "low", "medium", "high", "xhigh", "max":
	default:
		return anthropicEffortUnsupported
	}
	if normalizedModel == "claude-opus-4-5" || strings.HasPrefix(normalizedModel, "claude-opus-4-5-") {
		if effort == "xhigh" || effort == "max" {
			return anthropicEffortUnsupported
		}
		return anthropicEffortOnly
	}
	switch {
	case normalizedModel == "claude-2" || strings.HasPrefix(normalizedModel, "claude-2-"),
		normalizedModel == "claude-instant" || strings.HasPrefix(normalizedModel, "claude-instant-"),
		normalizedModel == "claude-3" || strings.HasPrefix(normalizedModel, "claude-3-"):
		return anthropicEffortUnsupported
	case normalizedModel == "claude-opus-4":
		return anthropicEffortUnsupported
	case strings.HasPrefix(normalizedModel, "claude-opus-4-"):
		minor, ok := parseMinorSegment(strings.TrimPrefix(normalizedModel, "claude-opus-4-"))
		if !ok || minor <= 4 {
			return anthropicEffortUnsupported
		}
		if minor == 6 && effort == "xhigh" {
			return anthropicEffortUnsupported
		}
	case normalizedModel == "claude-sonnet-4":
		return anthropicEffortUnsupported
	case strings.HasPrefix(normalizedModel, "claude-sonnet-4-"):
		minor, ok := parseMinorSegment(strings.TrimPrefix(normalizedModel, "claude-sonnet-4-"))
		if !ok || minor <= 5 {
			return anthropicEffortUnsupported
		}
		if minor == 6 && effort == "xhigh" {
			return anthropicEffortUnsupported
		}
	case normalizedModel == "claude-haiku-4":
		return anthropicEffortUnsupported
	case strings.HasPrefix(normalizedModel, "claude-haiku-4-"):
		minor, ok := parseMinorSegment(strings.TrimPrefix(normalizedModel, "claude-haiku-4-"))
		if !ok || minor <= 5 {
			return anthropicEffortUnsupported
		}
		if minor == 6 && effort == "xhigh" {
			return anthropicEffortUnsupported
		}
	}
	return anthropicEffortAdaptive
}

func anthropicRejectsForcedToolsWithAdaptive(normalizedModel string) bool {
	for _, prefix := range []string{"claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-mythos-5-1"} {
		if normalizedModel == prefix || strings.HasPrefix(normalizedModel, prefix+"-") {
			return true
		}
	}
	return false
}

func parseObject(raw []byte) (object, error) {
	if strictjson.ValidateObjectWithFieldLimit(raw, 16384) != nil {
		return nil, errRequest
	}
	var value object
	if json.Unmarshal(raw, &value) != nil {
		return nil, errRequest
	}
	return value, nil
}
func only(value object, keys ...string) bool {
	for key := range value {
		found := false
		for _, allowed := range keys {
			if key == allowed {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}
func text(raw []byte) (string, bool) {
	var out string
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, &out) != nil {
		return "", false
	}
	return out, utf8.ValidString(out)
}
func opaque(value string, maximum int) bool {
	if value == "" || strings.TrimSpace(value) != value || !utf8.ValidString(value) || utf8.RuneCountInString(value) > maximum {
		return false
	}
	for _, ch := range value {
		if unicode.IsControl(ch) {
			return false
		}
	}
	return true
}
func validJSONSchemaName(value string) bool {
	if len(value) == 0 || len(value) > 64 {
		return false
	}
	for i := 0; i < len(value); i++ {
		ch := value[i]
		if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '_' || ch == '-') {
			return false
		}
	}
	return true
}
func validJSONSchemaRoot(schema object) bool {
	rawType, present := schema["type"]
	if !present {
		return true
	}
	if s, ok := text(rawType); ok {
		switch s {
		case "object", "array", "string", "number", "integer", "boolean", "null":
			return true
		}
		return false
	}
	var list []string
	if json.Unmarshal(rawType, &list) != nil || len(list) == 0 {
		return false
	}
	for _, s := range list {
		switch s {
		case "object", "array", "string", "number", "integer", "boolean", "null":
		default:
			return false
		}
	}
	return true
}
func number(raw []byte, minimum, maximum float64, integer bool) bool {
	var value float64
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, &value) != nil || math.IsNaN(value) || math.IsInf(value, 0) {
		return false
	}
	return value >= minimum && value <= maximum && (!integer || value == math.Trunc(value))
}
func isNull(raw []byte) bool { return bytes.Equal(bytes.TrimSpace(raw), []byte("null")) }

func SupportsRequest(request *openai.ChatRequest) bool {
	return SupportsRequestForType(contract.TypeAISDKGatewayV3, request)
}

func SupportsRequestForType(kind contract.Type, request *openai.ChatRequest) bool {
	body, err := compileChatForType(kind, request, "", nil)
	clear(body)
	return err == nil
}

func compileChat(request *openai.ChatRequest, attribution string) ([]byte, error) {
	profile := parseTargetProfile("")
	return compileChatForType(contract.TypeAISDKGatewayV3, request, attribution, &profile)
}

func compileChatForType(kind contract.Type, request *openai.ChatRequest, attribution string, profile *targetProfile) ([]byte, error) {
	if request == nil || !kind.AISDKGateway() {
		return nil, errRequest
	}
	output := map[string]any{}
	fields := object{}
	fieldNames := request.Requirements().TopLevelFields()
	for _, name := range fieldNames {
		fields[name], _ = request.RawField(name)
	}
	defer func() {
		for _, raw := range fields {
			clear(raw)
		}
	}()
	budget, err := outputBudget(fields)
	if err != nil {
		return nil, err
	}
	if budget > 0 {
		output["maxOutputTokens"] = budget
	}
	providerOptions := map[string]any{}
	anthropicAdaptive := false
	openaiForcedReasoning := false
	for _, name := range fieldNames {
		raw := fields[name]
		switch name {
		case "model", "messages", "tools", "tool_choice", "safety_identifier":
		case "stream":
			if isNull(raw) {
				continue
			}
			if !bytes.Equal(bytes.TrimSpace(raw), []byte("true")) && !bytes.Equal(bytes.TrimSpace(raw), []byte("false")) {
				return nil, reject("native compile", "stream", "expected a boolean")
			}
		case "stream_options":
			if isNull(raw) {
				continue
			}
			options, err := parseObject(raw)
			if err != nil || !only(options, "include_usage") {
				return nil, reject("native compile", "stream_options", "expected only include_usage with a boolean value")
			}
			if value, ok := options["include_usage"]; ok && !bytes.Equal(bytes.TrimSpace(value), []byte("true")) && !bytes.Equal(bytes.TrimSpace(value), []byte("false")) {
				return nil, reject("native compile", "stream_options", "expected only include_usage with a boolean value")
			}
		case "max_tokens", "max_completion_tokens":
		case "cache_control":
			cache, err := cacheControl(raw, profile, "cache_control")
			if err != nil {
				return nil, err
			}
			option(providerOptions, "anthropic")["cacheControl"] = cache
		case "reasoning_effort":
			if isNull(raw) {
				continue
			}
			effort, ok := text(raw)
			if !ok || !openai.ValidReasoningEffort(effort) {
				return nil, reject("native compile", "reasoning_effort", "unsupported effort value")
			}
			if kind == contract.TypeAISDKGatewayV4 {
				output["reasoning"] = effort
				continue
			}
			if profile == nil {
				continue
			}
			switch profile.vendor {
			case vendorOpenAI:
				option(providerOptions, "openai")["reasoningEffort"] = effort
				option(providerOptions, "openai")["forceReasoning"] = true
				option(providerOptions, "openai")["systemMessageMode"] = "system"
				openaiForcedReasoning = effort != "none"
			case vendorAnthropic:
				if effort == "none" {
					option(providerOptions, "anthropic")["thinking"] = map[string]string{"type": "disabled"}
					continue
				}
				mode := classifyAnthropicV3Effort(profile.normalizedModel, effort)
				if mode == anthropicEffortUnsupported {
					return nil, reject("model preflight", "reasoning_effort", "effort is not enabled for this model")
				}
				option(providerOptions, "anthropic")["effort"] = effort
				if mode == anthropicEffortAdaptive {
					option(providerOptions, "anthropic")["thinking"] = map[string]string{"type": "adaptive"}
					anthropicAdaptive = true
				}
			default:
				return nil, reject("model preflight", "reasoning_effort", "effort is not enabled for this model")
			}
		case "store":
			if isNull(raw) {
				continue
			}
			trimmed := bytes.TrimSpace(raw)
			if !bytes.Equal(trimmed, []byte("true")) && !bytes.Equal(trimmed, []byte("false")) {
				return nil, reject("native compile", "store", "expected a boolean")
			}
			if profile == nil {
				continue
			}
			if profile.vendor != vendorOpenAI {
				return nil, reject("model preflight", "store", "storage control is not verified for this model")
			}
			option(providerOptions, "openai")["store"] = json.RawMessage(trimmed)
		case "temperature", "top_p", "top_k", "presence_penalty", "frequency_penalty", "seed":
			if isNull(raw) {
				continue
			}
			wire := map[string]string{"temperature": "temperature", "top_p": "topP", "top_k": "topK", "presence_penalty": "presencePenalty", "frequency_penalty": "frequencyPenalty", "seed": "seed"}[name]
			min, max, integer := 0.0, 2.0, false
			switch name {
			case "top_k":
				max, integer = 2147483647, true
			case "top_p":
				max = 1
			case "presence_penalty", "frequency_penalty":
				min = -2
			case "seed":
				min, max, integer = -9007199254740991, 9007199254740991, true
			}
			if !number(raw, min, max, integer) {
				return nil, reject("native compile", name, "expected a number within the supported sampling range")
			}
			output[wire] = json.RawMessage(raw)
		case "stop":
			if isNull(raw) {
				continue
			}
			var stops []string
			if value, ok := text(raw); ok {
				stops = []string{value}
			} else {
				var entries []json.RawMessage
				if json.Unmarshal(raw, &entries) != nil || entries == nil {
					return nil, reject("native compile", "stop", "expected supported stop sequences")
				}
				stops = make([]string, len(entries))
				for i, entry := range entries {
					value, ok := text(entry)
					if !ok {
						return nil, reject("native compile", "stop", "expected supported stop sequences")
					}
					stops[i] = value
				}
			}
			if len(stops) > 64 {
				return nil, reject("native compile", "stop", "expected supported stop sequences")
			}
			for _, value := range stops {
				if value == "" || !utf8.ValidString(value) {
					return nil, reject("native compile", "stop", "expected supported stop sequences")
				}
			}
			output["stopSequences"] = stops
		case "n":
			if isNull(raw) {
				continue
			}
			if !number(raw, 1, 1, true) {
				return nil, reject("native compile", "n", "expected the integer 1")
			}
		case "logit_bias":
			if isNull(raw) {
				continue
			}
			value, err := parseObject(raw)
			if err != nil || len(value) != 0 {
				return nil, reject("native compile", "logit_bias", "field cannot be represented by this connector")
			}
		case "logprobs":
			if isNull(raw) {
				continue
			}
			if !bytes.Equal(bytes.TrimSpace(raw), []byte("false")) {
				return nil, reject("native compile", "logprobs", "expected false for this connector")
			}
		case "response_format":
			if isNull(raw) {
				continue
			}
			value, err := parseObject(raw)
			formatType, ok := text(value["type"])
			if err != nil || !ok {
				return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
			}
			switch formatType {
			case "text":
				if !only(value, "type") {
					return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
				}
			case "json_object":
				if !only(value, "type") {
					return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
				}
				output["responseFormat"] = map[string]any{"type": "json"}
			case "json_schema":
				if !only(value, "type", "json_schema") {
					return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
				}
				js, err := parseObject(value["json_schema"])
				schemaName, nameOK := text(js["name"])
				if err != nil || !only(js, "name", "description", "schema", "strict") || !nameOK || !validJSONSchemaName(schemaName) {
					return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
				}
				schemaObj, err := parseObject(js["schema"])
				if err != nil || !validJSONSchemaRoot(schemaObj) {
					return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
				}
				rf := map[string]any{"type": "json", "name": schemaName, "schema": js["schema"]}
				if rawDesc, present := js["description"]; present && !isNull(rawDesc) {
					desc, valid := text(rawDesc)
					if !valid {
						return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
					}
					rf["description"] = desc
				}
				if rawStrict, present := js["strict"]; present && !isNull(rawStrict) {
					trimmed := bytes.TrimSpace(rawStrict)
					if !bytes.Equal(trimmed, []byte("true")) && !bytes.Equal(trimmed, []byte("false")) {
						return nil, reject("native compile", "response_format", "expected a boolean strict setting")
					}
					strictEnabled := bytes.Equal(trimmed, []byte("true"))
					if profile != nil {
						if profile.vendor == vendorOpenAI {
							option(providerOptions, "openai")["strictJsonSchema"] = strictEnabled
						} else if strictEnabled {
							return nil, reject("model preflight", "response_format", "strict schema enforcement is not verified for this model")
						}
					}
				}
				output["responseFormat"] = rf
			default:
				return nil, reject("native compile", "response_format", "field cannot be represented by this connector")
			}
		default:
			return nil, reject("native compile", request.DiagnosticField(name), "unsupported top-level field")
		}
	}
	if profile != nil && kind == contract.TypeAISDKGatewayV3 {
		if err := validateProviderControls(fields, *profile, anthropicAdaptive, openaiForcedReasoning); err != nil {
			return nil, err
		}
	} else if profile != nil && profile.vendor == vendorAnthropic {
		// Standard Anthropic sampling constraints apply even on v4 when adaptive thinking is not forced.
		if err := validateAnthropicSampling(fields, false, ""); err != nil {
			return nil, err
		}
	}
	prompt, err := compilePrompt(fields["messages"], profile)
	if err != nil {
		return nil, err
	}
	output["prompt"] = prompt
	if kind == contract.TypeAISDKGatewayV4 {
		encodeV4PromptFiles(prompt)
	}
	names := map[string]bool{}
	if raw, ok := fields["tools"]; ok && !isNull(raw) {
		var tools []json.RawMessage
		if json.Unmarshal(raw, &tools) != nil || tools == nil || len(tools) > 128 {
			return nil, errRequest
		}
		translated := make([]any, 0, len(tools))
		for _, rawTool := range tools {
			tool, err := parseObject(rawTool)
			toolKind, ok := text(tool["type"])
			if err != nil || !only(tool, "type", "function", "cache_control") || !ok || toolKind != "function" {
				return nil, errRequest
			}
			fn, err := parseObject(tool["function"])
			name, ok := text(fn["name"])
			if err != nil || !only(fn, "name", "description", "parameters", "strict") || !ok || !opaque(name, 64) || names[name] {
				return nil, errRequest
			}
			names[name] = true
			inputSchema := json.RawMessage(`{"type":"object","properties":{}}`)
			if rawParams, hasParams := fn["parameters"]; hasParams && !isNull(rawParams) {
				schemaObj, err := parseObject(rawParams)
				if err != nil {
					return nil, errRequest
				}
				if rawType, hasType := schemaObj["type"]; hasType {
					schemaType, validType := text(rawType)
					if !validType || schemaType != "object" {
						return nil, errRequest
					}
				}
				inputSchema = rawParams
			}
			entry := map[string]any{"type": "function", "name": name, "inputSchema": inputSchema}
			if err := applyCache(entry, tool["cache_control"], profile, "tools[].cache_control"); err != nil {
				return nil, err
			}
			if rawDesc, ok := fn["description"]; ok && !isNull(rawDesc) {
				value, valid := text(rawDesc)
				if !valid {
					return nil, errRequest
				}
				entry["description"] = value
			}
			if rawStrict, ok := fn["strict"]; ok && !isNull(rawStrict) {
				trimmed := bytes.TrimSpace(rawStrict)
				if !bytes.Equal(trimmed, []byte("true")) && !bytes.Equal(trimmed, []byte("false")) {
					return nil, errRequest
				}
				entry["strict"] = json.RawMessage(trimmed)
			}
			translated = append(translated, entry)
		}
		if len(translated) > 0 {
			output["tools"] = translated
		}
	}
	if raw, ok := fields["tool_choice"]; ok && !isNull(raw) {
		if choice, valid := text(raw); valid {
			if choice != "auto" && choice != "none" && choice != "required" {
				return nil, errRequest
			}
			if choice == "required" && len(names) == 0 {
				return nil, errRequest
			}
			if len(names) > 0 || choice == "none" {
				output["toolChoice"] = map[string]string{"type": choice}
			}
		} else {
			choice, err := parseObject(raw)
			choiceKind, valid := text(choice["type"])
			fn, fnErr := parseObject(choice["function"])
			name, nameOK := text(fn["name"])
			if err != nil || fnErr != nil || !only(choice, "type", "function") || !only(fn, "name") || !valid || choiceKind != "function" || !nameOK || !names[name] {
				return nil, errRequest
			}
			output["toolChoice"] = map[string]string{"type": "tool", "toolName": name}
		}
	}
	if attribution != "" {
		option(providerOptions, "gateway")["user"] = attribution
	}
	if len(providerOptions) != 0 {
		output["providerOptions"] = providerOptions
	}
	if err := finalizeCache(output, profile); err != nil {
		return nil, err
	}
	return json.Marshal(output)
}

func cleanEmptyAssistantFields(message object) {
	for _, key := range []string{"audio", "function_call"} {
		if raw, exists := message[key]; exists && isNull(raw) {
			delete(message, key)
		}
	}
	if raw, exists := message["annotations"]; exists {
		if isNull(raw) {
			delete(message, "annotations")
		} else {
			var arr []json.RawMessage
			if json.Unmarshal(raw, &arr) == nil && arr != nil && len(arr) == 0 {
				delete(message, "annotations")
			}
		}
	}
	if raw, exists := message["tool_calls"]; exists {
		if isNull(raw) {
			delete(message, "tool_calls")
		} else {
			var arr []json.RawMessage
			if json.Unmarshal(raw, &arr) == nil && arr != nil && len(arr) == 0 {
				delete(message, "tool_calls")
			}
		}
	}
}

func compilePrompt(raw []byte, profile *targetProfile) ([]any, error) {
	var messages []json.RawMessage
	if json.Unmarshal(raw, &messages) != nil || len(messages) == 0 || len(messages) > 4096 {
		return nil, errRequest
	}
	result := make([]any, 0, len(messages))
	calls := map[string]string{}
	finished := map[string]bool{}
	for i, rawMessage := range messages {
		message, err := parseObject(rawMessage)
		role, ok := text(message["role"])
		if err != nil || !ok {
			return nil, errRequest
		}
		if role == "developer" {
			return nil, reject("native compile", "messages[].role", "developer role requires role_policy conversion for this connector")
		}
		if rawName, present := message["name"]; present && (role == "system" || role == "user" || role == "assistant") {
			name, valid := text(rawName)
			if !isNull(rawName) && (!valid || name != "") {
				return nil, reject("protocol preflight", "messages["+strconv.Itoa(i)+"].name", "the native message cannot represent a participant name")
			}
			delete(message, "name")
		}
		if role == "system" {
			if !only(message, "role", "content") {
				return nil, errRequest
			}
			parts, err := compileContent(message["content"], role, profile)
			if err != nil {
				return nil, err
			}
			if len(parts) == 0 {
				return nil, errRequest
			}
			for _, value := range parts {
				part := value.(map[string]any)
				entry := map[string]any{"role": role, "content": part["text"]}
				if options, ok := part["providerOptions"]; ok {
					entry["providerOptions"] = options
				}
				result = append(result, entry)
			}
			continue
		}
		if role == "tool" {
			id, ok := text(message["tool_call_id"])
			if !only(message, "role", "content", "tool_call_id", "name") || !ok || calls[id] == "" || finished[id] {
				return nil, errRequest
			}
			if rawName, hasName := message["name"]; hasName && !isNull(rawName) {
				toolName, valid := text(rawName)
				if !valid {
					return nil, reject("protocol preflight", "messages[role=tool].name", "expected a string tool name")
				}
				if toolName != "" && toolName != calls[id] {
					return nil, reject("protocol preflight", "messages[role=tool].name", "tool result name does not match paired tool call")
				}
			}
			entry, err := compileToolResult(message["content"], id, calls[id], profile)
			if err != nil {
				return nil, err
			}
			finished[id] = true
			result = append(result, map[string]any{"role": "tool", "content": []any{entry}})
			continue
		}
		if role == "assistant" {
			cleanEmptyAssistantFields(message)
		}
		var refusalText string
		if role == "assistant" {
			if rawRefusal, hasRefusal := message["refusal"]; hasRefusal {
				if !isNull(rawRefusal) {
					s, valid := text(rawRefusal)
					if !valid {
						return nil, errRequest
					}
					refusalText = s
				}
				delete(message, "refusal")
			}
		}
		if role != "user" && role != "assistant" || !only(message, "role", "content", "tool_calls", "reasoning_content", "extra_content", "thoughtSignature") || role == "user" && (message["reasoning_content"] != nil || message["extra_content"] != nil || message["thoughtSignature"] != nil) {
			return nil, errRequest
		}
		var outerSig string
		if rawOuterSig, hasOuter := message["thoughtSignature"]; hasOuter && !isNull(rawOuterSig) {
			outerSig, err = googleThoughtSignature(rawOuterSig)
			if err != nil {
				return nil, reject("protocol preflight", "messages[].thoughtSignature", "expected a nonempty opaque thought signature")
			}
		}
		parts, err := compileContent(message["content"], role, profile)
		if err != nil {
			return nil, err
		}
		if refusalText != "" {
			parts = append(parts, map[string]any{"type": "text", "text": refusalText})
		}
		if raw := message["reasoning_content"]; len(raw) > 0 && !isNull(raw) {
			value, ok := text(raw)
			if !ok {
				return nil, errRequest
			}
			parts = append([]any{map[string]any{"type": "reasoning", "text": value}}, parts...)
		}
		hasToolCalls := false
		if rawCalls, present := message["tool_calls"]; present {
			var toolCalls []json.RawMessage
			if role != "assistant" || json.Unmarshal(rawCalls, &toolCalls) != nil || len(toolCalls) == 0 || len(toolCalls) > 128 {
				return nil, errRequest
			}
			hasToolCalls = true
			for _, rawCall := range toolCalls {
				call, err := parseObject(rawCall)
				id, idOK := text(call["id"])
				kind, kindOK := text(call["type"])
				fn, fnErr := parseObject(call["function"])
				name, nameOK := text(fn["name"])
				args, argsOK := text(fn["arguments"])
				if err != nil || fnErr != nil || !only(call, "id", "type", "function", "extra_content", "signature") || !only(fn, "name", "arguments") || !idOK || !opaque(id, 512) || !kindOK || kind != "function" || !nameOK || !opaque(name, 64) || !argsOK || calls[id] != "" {
					return nil, errRequest
				}
				if _, err := parseObject([]byte(args)); err != nil {
					return nil, errRequest
				}
				part := map[string]any{"type": "tool-call", "toolCallId": id, "toolName": name, "input": json.RawMessage(args)}
				if err := applyToolCallSignatures(call, part); err != nil {
					return nil, err
				}
				calls[id] = name
				parts = append(parts, part)
			}
		}
		parts, err = replayContinuationWithOuterSignature(message["extra_content"], parts, outerSig, hasToolCalls)
		if err != nil {
			return nil, err
		}
		if len(parts) == 0 {
			return nil, errRequest
		}
		result = append(result, map[string]any{"role": role, "content": parts})
	}
	return result, nil
}

func compileContent(raw []byte, role string, profile *targetProfile) ([]any, error) {
	if role == "assistant" && (len(raw) == 0 || isNull(raw)) {
		return []any{}, nil
	}
	if value, ok := text(raw); ok {
		return []any{map[string]any{"type": "text", "text": value}}, nil
	}
	var parts []json.RawMessage
	if json.Unmarshal(raw, &parts) != nil || parts == nil || len(parts) > 4096 {
		return nil, errRequest
	}
	out := make([]any, 0, len(parts))
	for _, rawPart := range parts {
		part, err := parseObject(rawPart)
		kind, ok := text(part["type"])
		if err != nil || !ok {
			return nil, errRequest
		}
		switch kind {
		case "refusal":
			value, ok := text(part["refusal"])
			if !ok || role != "assistant" || !only(part, "type", "refusal") {
				return nil, errRequest
			}
			out = append(out, map[string]any{"type": "text", "text": value})
		case "text":
			value, ok := text(part["text"])
			if !ok || !only(part, "type", "text", "cache_control") {
				return nil, errRequest
			}
			entry := map[string]any{"type": "text", "text": value}
			if err := applyCache(entry, part["cache_control"], profile, "messages[].content[].cache_control"); err != nil {
				return nil, err
			}
			out = append(out, entry)
		case "image_url":
			image, err := parseObject(part["image_url"])
			value, ok := text(image["url"])
			if role != "user" || err != nil || !ok || !only(part, "type", "image_url") || !only(image, "url", "detail") {
				return nil, errRequest
			}
			if detail, present := image["detail"]; present && !isNull(detail) {
				value, ok := text(detail)
				if !ok || value != "auto" {
					return nil, errRequest
				}
			}
			media, err := imageMediaType(value)
			if err != nil {
				return nil, err
			}
			out = append(out, map[string]any{"type": "file", "data": value, "mediaType": media})
		default:
			return nil, errRequest
		}
	}
	return out, nil
}

func imageMediaType(value string) (string, error) {
	if strings.HasPrefix(value, "data:") {
		metadata, data, ok := strings.Cut(strings.TrimPrefix(value, "data:"), ",")
		if !ok || !strings.HasSuffix(metadata, ";base64") {
			return "", errRequest
		}
		media := strings.TrimSuffix(metadata, ";base64")
		if media != "image/png" && media != "image/jpeg" && media != "image/webp" && media != "image/gif" {
			return "", errRequest
		}
		decoded, err := base64.StdEncoding.Strict().DecodeString(data)
		empty := len(decoded) == 0
		clear(decoded)
		if err != nil || empty {
			return "", errRequest
		}
		return media, nil
	}
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.Fragment != "" {
		return "", errRequest
	}
	return "image/*", nil
}

func SupportsEmbedding(request *openai.EmbeddingRequest) bool {
	body, err := compileEmbedding(request, "")
	clear(body)
	return err == nil
}
func compileEmbedding(request *openai.EmbeddingRequest, attribution string) ([]byte, error) {
	if request == nil || request.EncodingFormat != "float" || request.Dimensions != 0 {
		return nil, errRequest
	}
	return compileEmbeddingForType(contract.TypeAISDKGatewayV3, request, attribution)
}

func compileEmbeddingForType(kind contract.Type, request *openai.EmbeddingRequest, attribution string) ([]byte, error) {
	if !kind.AISDKGateway() || request == nil {
		return nil, reject("native compile", "request", "expected a Gateway embedding request")
	}
	if request.EncodingFormat != "float" && request.EncodingFormat != "base64" {
		return nil, reject("native compile", "encoding_format", "expected float or base64")
	}
	if request.Dimensions != 0 && kind != contract.TypeAISDKGatewayV4 {
		return nil, reject("native compile", "dimensions", "dimensions require Gateway v4")
	}
	for _, field := range request.TopLevelFields() {
		switch field {
		case "model", "input", "encoding_format", "stream":
		case "dimensions":
			if kind != contract.TypeAISDKGatewayV4 {
				return nil, reject("native compile", field, "dimensions require Gateway v4")
			}
		default:
			return nil, reject("native compile", field, "unsupported embedding field")
		}
	}
	raw, _ := request.RawField("input")
	defer clear(raw)
	var values []string
	if value, ok := text(raw); ok {
		values = []string{value}
	} else if json.Unmarshal(raw, &values) != nil || len(values) == 0 {
		return nil, reject("native compile", "input", "only text embedding inputs are supported")
	}
	if len(values) != request.InputCount {
		return nil, errRequest
	}
	out := map[string]any{"values": values}
	if request.Dimensions > 0 {
		out["dimensions"] = request.Dimensions
	}
	if attribution != "" {
		out["providerOptions"] = map[string]any{"gateway": map[string]string{"user": attribution}}
	}
	return json.Marshal(out)
}

func reject(stage, field, reason string) error {
	return &contract.RequestRejection{Stage: stage, Field: field, Reason: reason}
}

func option(options map[string]any, provider string) map[string]any {
	if value, ok := options[provider].(map[string]any); ok {
		return value
	}
	value := map[string]any{}
	options[provider] = value
	return value
}

func outputBudget(fields object) (int64, error) {
	var result int64
	for _, name := range []string{"max_tokens", "max_completion_tokens"} {
		raw, present := fields[name]
		if !present || isNull(raw) {
			continue
		}
		var value int64
		if json.Unmarshal(raw, &value) != nil || value < 1 || value > 2147483647 {
			return 0, reject("native compile", name, "expected an integer from 1 to 2147483647")
		}
		if result != 0 && result != value {
			return 0, reject("native compile", "max_completion_tokens/max_tokens", "conflicting output budgets")
		}
		result = value
	}
	return result, nil
}

// CompileTarget validates the effective request and declared native extensions
// against the physical target's standard prefix rules before request acceptance.
func CompileTarget(request *openai.ChatRequest, attribution string, target contract.Target, native map[string]json.RawMessage) ([]byte, error) {
	return CompileForTarget(target.Type(), request, attribution, target.UpstreamModel(), native)
}

func CompileForTarget(kind contract.Type, request *openai.ChatRequest, attribution, upstreamModel string, native map[string]json.RawMessage) ([]byte, error) {
	profile := parseTargetProfile(upstreamModel)
	body, err := compileChatForType(kind, request, attribution, &profile)
	if err != nil {
		return nil, err
	}
	if len(native) == 0 {
		return body, nil
	}
	if err := validateControlExtensions(request, native); err != nil {
		clear(body)
		return nil, err
	}
	merged, err := requestadaptation.MergeNative(body, native, maxJSONBytes)
	clear(body)
	if err != nil {
		return nil, err
	}
	var output map[string]any
	decoder := json.NewDecoder(bytes.NewReader(merged))
	decoder.UseNumber()
	if decoder.Decode(&output) != nil {
		clear(merged)
		return nil, errRequest
	}
	if err := finalizeCache(output, &profile); err != nil {
		clear(merged)
		return nil, err
	}
	clear(merged)
	return json.Marshal(output)
}

func validateControlExtensions(request *openai.ChatRequest, native map[string]json.RawMessage) error {
	protected := []string{"/prompt", "/tools"}
	for _, name := range []string{"max_tokens", "max_completion_tokens", "reasoning_effort", "store", "cache_control", "response_format"} {
		raw, present := request.RawField(name)
		active := present && !isNull(raw)
		clear(raw)
		if !active {
			continue
		}
		switch name {
		case "max_tokens", "max_completion_tokens":
			protected = append(protected, "/maxOutputTokens", "/providerOptions/openai/maxCompletionTokens", "/providerOptions/openai/forceReasoning", "/providerOptions/openai/systemMessageMode", "/providerOptions/anthropic/thinking", "/providerOptions/bedrock/thinking")
		case "reasoning_effort":
			protected = append(protected, "/reasoning", "/providerOptions/openai/reasoningEffort", "/providerOptions/openai/forceReasoning", "/providerOptions/openai/systemMessageMode", "/providerOptions/anthropic/effort", "/providerOptions/anthropic/thinking", "/providerOptions/bedrock/thinking", "/providerOptions/bedrock/effort")
		case "store":
			protected = append(protected, "/providerOptions/openai/store")
		case "cache_control":
			protected = append(protected, "/providerOptions/anthropic/cacheControl", "/providerOptions/anthropic/cache_control")
		case "response_format":
			protected = append(protected, "/responseFormat", "/providerOptions/openai/strictJsonSchema")
		}
	}
	for path := range native {
		for _, control := range protected {
			if path == control || strings.HasPrefix(path, control+"/") || strings.HasPrefix(control, path+"/") {
				return reject("native adaptation", "request controls", "native extension conflicts with translated controls")
			}
		}
	}
	return nil
}

func validateAnthropicSampling(fields object, adaptive bool, normalizedModel string) error {
	omitted := []string{"presence_penalty", "frequency_penalty", "seed"}
	if adaptive {
		if anthropicRejectsForcedToolsWithAdaptive(normalizedModel) {
			if raw, present := fields["tool_choice"]; present && !isNull(raw) {
				choice, _ := text(raw)
				if choice == "required" || bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) {
					return reject("model preflight", "tool_choice", "configured provider cannot require a tool call")
				}
			}
		}
		omitted = append(omitted, "temperature", "top_k", "top_p")
	} else {
		if raw, present := fields["temperature"]; present && !isNull(raw) {
			if !number(raw, 0, 1, false) {
				return reject("model preflight", "temperature", "configured provider requires a value from 0 to 1")
			}
			if rawTopP, hasTopP := fields["top_p"]; hasTopP && !isNull(rawTopP) {
				return reject("model preflight", "top_p", "configured provider omits top_p when temperature is present")
			}
		}
	}
	for _, name := range omitted {
		if raw, present := fields[name]; present && !isNull(raw) {
			return reject("model preflight", name, "configured provider would omit this field")
		}
	}
	return nil
}

func validateProviderControls(fields object, profile targetProfile, anthropicAdaptive, openaiForcedReasoning bool) error {
	switch profile.vendor {
	case vendorOpenAI:
		omitted := []string{"top_k"}
		if openaiForcedReasoning {
			omitted = append(omitted, "temperature", "top_p", "presence_penalty", "frequency_penalty")
		}
		for _, name := range omitted {
			if raw, present := fields[name]; present && !isNull(raw) {
				return reject("model preflight", name, "configured provider would omit this field")
			}
		}
	case vendorAnthropic:
		return validateAnthropicSampling(fields, anthropicAdaptive, profile.normalizedModel)
	}
	return nil
}

func compileToolResult(raw []byte, id, name string, profile *targetProfile) (map[string]any, error) {
	entry := map[string]any{"type": "tool-result", "toolCallId": id, "toolName": name}
	if value, ok := text(raw); ok {
		entry["output"] = map[string]string{"type": "text", "value": value}
		return entry, nil
	}
	var parts []json.RawMessage
	if json.Unmarshal(raw, &parts) != nil || len(parts) == 0 || len(parts) > 4096 {
		return nil, reject("native compile", "messages[role=tool].content", "expected text or text blocks")
	}
	blocks := make([]any, 0, len(parts))
	for i, rawPart := range parts {
		part, err := parseObject(rawPart)
		kind, kindOK := text(part["type"])
		value, textOK := text(part["text"])
		if err != nil || !kindOK || kind != "text" || !textOK || !only(part, "type", "text", "cache_control") {
			return nil, reject("native compile", "messages[role=tool].content", "only text blocks are supported")
		}
		blocks = append(blocks, map[string]string{"type": "text", "text": value})
		if cache, present := part["cache_control"]; present {
			if i != len(parts)-1 {
				return nil, reject("native compile", "messages[role=tool].content[].cache_control", "an intermediate tool-result cache position cannot be represented")
			}
			if err := applyCache(entry, cache, profile, "messages[role=tool].content[].cache_control"); err != nil {
				return nil, err
			}
		}
	}
	if len(parts) == 1 {
		entry["output"] = map[string]string{"type": "text", "value": blocks[0].(map[string]string)["text"]}
	} else {
		entry["output"] = map[string]any{"type": "content", "value": blocks}
	}
	return entry, nil
}
