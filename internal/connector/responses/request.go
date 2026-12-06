// Package responses maps stateless Responses requests to Chat Completions.
package responses

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	"github.com/waiting-here/NonbiriAPI/internal/connector/continuation"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

var namePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func URL(base, _ string, _ bool) (string, error) {
	return strings.TrimSuffix(base, "/") + "/responses", nil
}
func SupportsRequest(r *openai.ChatRequest) bool {
	body, err := Compile(r, "model", contract.AttemptPolicy{SafetyIdentifier: "consumer"})
	clear(body)
	return err == nil
}
func Compile(r *openai.ChatRequest, model string, policy contract.AttemptPolicy) ([]byte, error) {
	if r == nil {
		return nil, chatwire.Rejection("request")
	}
	body, err := r.LogicalBody()
	if err != nil {
		return nil, err
	}
	defer clear(body)
	root, err := chatwire.Object(body)
	if err != nil {
		return nil, chatwire.Rejection("request")
	}
	if err := r.CheckTopLevelFields("model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "n", "tools", "tool_choice", "parallel_tool_calls", "response_format", "reasoning_effort", "store", "safety_identifier", "prompt_cache_key", "prompt_cache_retention", "verbosity", "logit_bias", "logprobs"); err != nil {
		return nil, err
	}
	if !chatwire.Null(root["logit_bias"]) {
		bias, err := chatwire.Object(root["logit_bias"])
		if err != nil || len(bias) > 0 {
			return nil, chatwire.Rejection("logit_bias")
		}
	}
	if !chatwire.Null(root["logprobs"]) {
		if string(root["logprobs"]) != "false" {
			return nil, chatwire.Rejection("logprobs")
		}
	}
	var textConfig map[string]any
	if !chatwire.Null(root["verbosity"]) {
		v, ok := chatwire.String(root["verbosity"])
		if !ok || v != "low" && v != "medium" && v != "high" {
			return nil, chatwire.Rejection("verbosity")
		}
		if raw, exists := policy.NativeExtensions["/text/verbosity"]; exists {
			ext, ok := chatwire.String(raw)
			if !ok || ext != v {
				return nil, chatwire.RejectionReason("native_extensions", "native extension conflicts with translated input")
			}
		}
		textConfig = map[string]any{"verbosity": v}
	}
	if !chatwire.Null(root["n"]) {
		n, ok := chatwire.Integer(root["n"])
		if !ok || n != 1 {
			return nil, chatwire.RejectionReason("n", "expected the integer 1")
		}
	}
	if !chatwire.Null(root["store"]) && string(root["store"]) != "false" {
		return nil, chatwire.RejectionReason("store", "expected false for this connector")
	}
	if !chatwire.Null(root["stream_options"]) {
		options, err := chatwire.Object(root["stream_options"])
		if err != nil || !chatwire.Keys(options, "include_usage") {
			return nil, chatwire.RejectionReason("stream_options", "expected only include_usage with a boolean value")
		}
		if v, ok := options["include_usage"]; ok && string(v) != "true" && string(v) != "false" {
			return nil, chatwire.RejectionReason("stream_options", "expected only include_usage with a boolean value")
		}
	}
	input, err := messages(root["messages"])
	if err != nil {
		return nil, err
	}
	out := map[string]any{"model": model, "input": input, "stream": r.Stream, "store": false, "safety_identifier": policy.SafetyIdentifier, "include": []string{"reasoning.encrypted_content"}}
	var maximum int64
	for _, name := range []string{"max_tokens", "max_completion_tokens"} {
		if !chatwire.Null(root[name]) {
			value, ok := chatwire.Integer(root[name])
			if !ok || value < 1 || value > 2147483647 {
				return nil, chatwire.RejectionReason(name, "expected an integer from 1 to 2147483647")
			}
			if maximum != 0 && maximum != value {
				return nil, chatwire.RejectionReason("max_completion_tokens/max_tokens", "conflicting output budgets")
			}
			maximum = value
		}
	}
	if maximum > 0 {
		out["max_output_tokens"] = maximum
	}
	for _, name := range []string{"temperature", "top_p"} {
		if !chatwire.Null(root[name]) {
			value, ok := chatwire.Number(root[name])
			max := 2.0
			if name == "top_p" {
				max = 1
			}
			if !ok || value < 0 || value > max {
				return nil, chatwire.RejectionReason(name, "expected a number within the supported sampling range")
			}
			out[name] = value
		}
	}
	if !chatwire.Null(root["reasoning_effort"]) {
		value, ok := chatwire.String(root["reasoning_effort"])
		if !ok || !openai.ValidReasoningEffort(value) {
			return nil, chatwire.Rejection("reasoning_effort")
		}
		out["reasoning"] = map[string]string{"effort": value}
	}
	for _, name := range []string{"prompt_cache_key", "prompt_cache_retention"} {
		if !chatwire.Null(root[name]) {
			value, ok := chatwire.String(root[name])
			if !ok || name == "prompt_cache_key" && len(value) > 64 || name == "prompt_cache_retention" && value != "in-memory" && value != "24h" {
				return nil, chatwire.Rejection(name)
			}
			out[name] = value
		}
	}
	names := map[string]bool{}
	if !chatwire.Null(root["tools"]) {
		var definitions []json.RawMessage
		if json.Unmarshal(root["tools"], &definitions) != nil || len(definitions) > 128 {
			return nil, chatwire.Rejection("tools")
		}
		tools := []any{}
		for _, raw := range definitions {
			tool, err := chatwire.Object(raw)
			if err != nil || !chatwire.Keys(tool, "type", "function") || string(tool["type"]) != `"function"` {
				return nil, chatwire.Rejection("tools")
			}
			function, err := chatwire.Object(tool["function"])
			if err != nil || !chatwire.Keys(function, "name", "description", "parameters", "strict") {
				return nil, chatwire.Rejection("tools")
			}
			name, ok := chatwire.String(function["name"])
			if !ok || !namePattern.MatchString(name) || names[name] {
				return nil, chatwire.Rejection("tools")
			}
			names[name] = true
			value := map[string]any{"type": "function", "name": name}
			if raw, ok := function["description"]; ok {
				description, ok := chatwire.String(raw)
				if !ok {
					return nil, chatwire.Rejection("tools")
				}
				value["description"] = description
			}
			if raw, ok := function["parameters"]; !ok || chatwire.Null(raw) {
				value["parameters"] = map[string]any{"type": "object", "properties": map[string]any{}}
			} else {
				params, err := chatwire.Object(raw)
				if err != nil || string(params["type"]) != `"object"` {
					return nil, chatwire.Rejection("tools")
				}
				value["parameters"] = params
			}
			// Responses otherwise normalizes omitted strict to true; Chat omits it as false.
			strict := false
			if raw, ok := function["strict"]; ok && !chatwire.Null(raw) {
				if json.Unmarshal(raw, &strict) != nil {
					return nil, chatwire.Rejection("tools")
				}
			}
			value["strict"] = strict
			tools = append(tools, value)
		}
		out["tools"] = tools
	}
	if !chatwire.Null(root["tool_choice"]) {
		if choice, ok := chatwire.String(root["tool_choice"]); ok {
			if choice != "none" && choice != "auto" && choice != "required" || len(names) == 0 && choice == "required" {
				return nil, chatwire.Rejection("tool_choice")
			}
			if len(names) > 0 || choice == "none" {
				out["tool_choice"] = choice
			}
		} else {
			choice, err := chatwire.Object(root["tool_choice"])
			if err != nil || !chatwire.Keys(choice, "type", "function") || string(choice["type"]) != `"function"` {
				return nil, chatwire.Rejection("tool_choice")
			}
			function, err := chatwire.Object(choice["function"])
			name, _ := chatwire.String(function["name"])
			if err != nil || !chatwire.Keys(function, "name") || !names[name] {
				return nil, chatwire.Rejection("tool_choice")
			}
			out["tool_choice"] = map[string]string{"type": "function", "name": name}
		}
	}
	if value, ok := root["parallel_tool_calls"]; ok && !chatwire.Null(value) {
		if string(value) != "true" && string(value) != "false" {
			return nil, chatwire.Rejection("parallel_tool_calls")
		}
		out["parallel_tool_calls"] = json.RawMessage(value)
	}
	if !chatwire.Null(root["response_format"]) {
		format, err := chatwire.Object(root["response_format"])
		kind, _ := chatwire.String(format["type"])
		if err != nil {
			return nil, chatwire.Rejection("response_format")
		}
		value := map[string]any{"type": kind}
		switch kind {
		case "text", "json_object":
			if !chatwire.Keys(format, "type") {
				return nil, chatwire.Rejection("response_format")
			}
		case "json_schema":
			if !chatwire.Keys(format, "type", "json_schema") {
				return nil, chatwire.Rejection("response_format")
			}
			schema, err := chatwire.Object(format["json_schema"])
			if err != nil || !chatwire.Keys(schema, "name", "description", "schema", "strict") {
				return nil, chatwire.Rejection("response_format")
			}
			name, ok := chatwire.String(schema["name"])
			if !ok || !namePattern.MatchString(name) {
				return nil, chatwire.Rejection("response_format")
			}
			if _, err := chatwire.Object(schema["schema"]); err != nil {
				return nil, chatwire.Rejection("response_format")
			}
			for k, v := range schema {
				value[k] = v
			}
			if raw, ok := schema["strict"]; ok && !chatwire.Null(raw) && string(raw) != "true" && string(raw) != "false" {
				return nil, chatwire.Rejection("response_format")
			}
			if raw, ok := schema["description"]; ok {
				if _, ok := chatwire.String(raw); !ok {
					return nil, chatwire.Rejection("response_format")
				}
			}
		default:
			return nil, chatwire.Rejection("response_format")
		}
		if textConfig == nil {
			textConfig = map[string]any{}
		}
		textConfig["format"] = value
	}
	if len(textConfig) > 0 {
		out["text"] = textConfig
	}
	for path := range policy.NativeExtensions {
		if path != "/reasoning/summary" && path != "/text/verbosity" {
			return nil, chatwire.Rejection("native_extensions")
		}
	}
	compiled, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	defer clear(compiled)
	merged, err := requestadaptation.MergeNative(compiled, policy.NativeExtensions, r.RequestBodyLimit()+(16<<10))
	if err != nil {
		return nil, err
	}
	for path, raw := range policy.NativeExtensions {
		value, ok := chatwire.String(raw)
		if !ok || path == "/reasoning/summary" && value != "auto" && value != "concise" && value != "detailed" || path == "/text/verbosity" && value != "low" && value != "medium" && value != "high" {
			clear(merged)
			return nil, chatwire.Rejection("native_extensions")
		}
	}
	return merged, nil
}

func messages(raw []byte) ([]any, error) {
	var values []json.RawMessage
	if json.Unmarshal(raw, &values) != nil || len(values) == 0 || len(values) > 4096 {
		return nil, chatwire.Rejection("messages")
	}
	out := []any{}
	pending := map[string]string{}
	seen := map[string]bool{}
	for index, raw := range values {
		message, err := chatwire.Object(raw)
		if err != nil || !chatwire.Keys(message, "role", "content", "name", "refusal", "audio", "annotations", "function_call", "tool_calls", "tool_call_id", "extra_content", "reasoning_content") {
			return nil, chatwire.Rejection("messages")
		}
		for _, emptyOnly := range []string{"audio", "function_call"} {
			if v, exists := message[emptyOnly]; exists {
				if !openai.EmptyMessageOption(emptyOnly, v) {
					return nil, chatwire.Rejection(fmt.Sprintf("messages[%d].%s", index, emptyOnly))
				}
				delete(message, emptyOnly)
			}
		}
		for _, opt := range []string{"refusal", "annotations", "tool_calls", "tool_call_id", "extra_content", "reasoning_content"} {
			if v, exists := message[opt]; exists && openai.EmptyMessageOption(opt, v) {
				delete(message, opt)
			}
		}
		role, _ := chatwire.String(message["role"])
		if role != "tool" && len(pending) > 0 {
			return nil, chatwire.Rejection("tool_call_id")
		}
		if role == "tool" {
			if len(message["tool_calls"])+len(message["refusal"])+len(message["annotations"])+len(message["extra_content"])+len(message["reasoning_content"]) > 0 {
				return nil, chatwire.Rejection("messages")
			}
			id, _ := chatwire.String(message["tool_call_id"])
			expectedName, isPending := pending[id]
			if !isPending {
				return nil, chatwire.Rejection("tool_call_id")
			}
			if rawName, hasName := message["name"]; hasName && !openai.EmptyMessageOption("name", rawName) {
				toolName, ok := chatwire.String(rawName)
				if !ok || !namePattern.MatchString(toolName) || toolName != expectedName {
					return nil, chatwire.Rejection(fmt.Sprintf("messages[%d].name", index))
				}
			}
			toolOut, ok := toolResultContent(message["content"])
			if !ok {
				return nil, chatwire.Rejection(fmt.Sprintf("messages[%d].content", index))
			}
			delete(pending, id)
			out = append(out, map[string]any{"type": "function_call_output", "call_id": id, "output": toolOut})
			continue
		}
		if rawName, hasName := message["name"]; hasName && !openai.EmptyMessageOption("name", rawName) {
			return nil, chatwire.Rejection(fmt.Sprintf("messages[%d].name", index))
		}
		if role != "system" && role != "developer" && role != "user" && role != "assistant" || len(message["tool_call_id"]) > 0 {
			return nil, chatwire.Rejection("messages")
		}
		if role != "assistant" && len(message["tool_calls"])+len(message["refusal"])+len(message["annotations"])+len(message["extra_content"])+len(message["reasoning_content"]) > 0 {
			return nil, chatwire.Rejection("messages")
		}
		if !chatwire.Null(message["extra_content"]) {
			reasoning, summary, err := reasoningExtension(message["extra_content"])
			if err != nil {
				return nil, chatwire.Rejection("extra_content")
			}
			if value, ok := message["reasoning_content"]; ok && !chatwire.Null(value) {
				text, ok := chatwire.String(value)
				if !ok || text != summary {
					return nil, chatwire.Rejection("reasoning_content")
				}
			}
			out = append(out, reasoning...)
		} else if !chatwire.Null(message["reasoning_content"]) {
			return nil, chatwire.Rejection("reasoning_content")
		}
		parts, err := content(message["content"], role)
		if err != nil {
			return nil, err
		}
		if !chatwire.Null(message["annotations"]) {
			parts, err = attachChatAnnotations(parts, message["annotations"], index)
			if err != nil {
				return nil, err
			}
		}
		if !chatwire.Null(message["refusal"]) {
			text, ok := chatwire.String(message["refusal"])
			if !ok {
				return nil, chatwire.Rejection("refusal")
			}
			parts = append(parts, map[string]string{"type": "refusal", "refusal": text})
		}
		if len(parts) > 0 {
			out = append(out, map[string]any{"type": "message", "role": role, "content": parts})
		}
		if !chatwire.Null(message["tool_calls"]) {
			var calls []json.RawMessage
			if json.Unmarshal(message["tool_calls"], &calls) != nil || len(calls) > 128 {
				return nil, chatwire.Rejection("tool_calls")
			}
			for _, raw := range calls {
				call, err := chatwire.Object(raw)
				if err != nil || !chatwire.Keys(call, "id", "type", "function") || string(call["type"]) != `"function"` {
					return nil, chatwire.Rejection("tool_calls")
				}
				id, ok := chatwire.String(call["id"])
				if !ok || id == "" || len(id) > 128 || seen[id] {
					return nil, chatwire.Rejection("tool_calls")
				}
				seen[id] = true
				function, err := chatwire.Object(call["function"])
				name, _ := chatwire.String(function["name"])
				args, ok := chatwire.String(function["arguments"])
				if err != nil || !chatwire.Keys(function, "name", "arguments") || !namePattern.MatchString(name) || !ok {
					return nil, chatwire.Rejection("tool_calls")
				}
				if _, err := chatwire.Object([]byte(args)); err != nil {
					return nil, chatwire.Rejection("tool_calls")
				}
				pending[id] = name
				out = append(out, map[string]string{"type": "function_call", "call_id": id, "name": name, "arguments": args})
			}
		}
		if len(parts) == 0 && len(pending) == 0 {
			return nil, chatwire.Rejection("content")
		}
	}
	if len(pending) > 0 {
		return nil, chatwire.Rejection("tool_call_id")
	}
	return out, nil
}

func toolResultContent(raw []byte) (any, bool) {
	if text, ok := chatwire.String(raw); ok {
		return text, true
	}
	var values []json.RawMessage
	if chatwire.Null(raw) || json.Unmarshal(raw, &values) != nil || len(values) == 0 {
		return nil, false
	}
	blocks := make([]any, 0, len(values))
	for _, item := range values {
		part, err := chatwire.Object(item)
		if err != nil || !chatwire.Keys(part, "type", "text") || string(part["type"]) != `"text"` {
			return nil, false
		}
		text, ok := chatwire.String(part["text"])
		if !ok {
			return nil, false
		}
		blocks = append(blocks, map[string]string{"type": "input_text", "text": text})
	}
	return blocks, true
}

type chatAnnotation struct {
	url        string
	title      *string
	start, end int64
}

func validCitationURL(raw []byte) (string, bool) {
	u, ok := chatwire.String(raw)
	if !ok || u == "" || len(u) > 8192 || !utf8.ValidString(u) {
		return "", false
	}
	for _, r := range u {
		if r < 0x20 || r == 0x7f {
			return "", false
		}
	}
	first, _ := utf8.DecodeRuneInString(u)
	last, _ := utf8.DecodeLastRuneInString(u)
	if unicode.IsSpace(first) || unicode.IsSpace(last) {
		return "", false
	}
	parsed, err := url.Parse(u)
	if err != nil || parsed.User != nil || parsed.Scheme != "http" && parsed.Scheme != "https" || parsed.Hostname() == "" {
		return "", false
	}
	return u, true
}

func attachChatAnnotations(parts []any, raw []byte, msgIndex int) ([]any, error) {
	field := fmt.Sprintf("messages[%d].annotations", msgIndex)
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil || items == nil || len(items) > 256 {
		return nil, chatwire.Rejection(field)
	}
	parsed := make([]chatAnnotation, 0, len(items))
	for _, itemRaw := range items {
		outer, err := chatwire.Object(itemRaw)
		if err != nil || !chatwire.Keys(outer, "type", "url_citation") || string(outer["type"]) != `"url_citation"` {
			return nil, chatwire.Rejection(field)
		}
		inner, err := chatwire.Object(outer["url_citation"])
		if err != nil || !chatwire.Keys(inner, "url", "title", "start_index", "end_index") {
			return nil, chatwire.Rejection(field)
		}
		u, ok := validCitationURL(inner["url"])
		start, startOK := chatwire.Integer(inner["start_index"])
		end, endOK := chatwire.Integer(inner["end_index"])
		if !ok || !startOK || !endOK || start > end {
			return nil, chatwire.Rejection(field)
		}
		var title *string
		if titleRaw, hasTitle := inner["title"]; hasTitle && !chatwire.Null(titleRaw) {
			t, ok := chatwire.String(titleRaw)
			if !ok || len(t) > 8192 {
				return nil, chatwire.Rejection(field)
			}
			title = &t
		}
		parsed = append(parsed, chatAnnotation{url: u, title: title, start: start, end: end})
	}
	if len(parsed) == 0 {
		return parts, nil
	}
	type textSeg struct {
		partIndex  int
		text       string
		start, end int64
	}
	rebuildSegments := func(current []any) ([]textSeg, int64) {
		segs := []textSeg{}
		var offset int64
		for idx, p := range current {
			m, ok := p.(map[string]any)
			if !ok {
				if ms, okS := p.(map[string]string); okS && ms["type"] == "output_text" {
					txt := ms["text"]
					runes := int64(utf8.RuneCountInString(txt))
					segs = append(segs, textSeg{partIndex: idx, text: txt, start: offset, end: offset + runes})
					offset += runes
				}
				continue
			}
			if m["type"] == "output_text" {
				txt, _ := m["text"].(string)
				runes := int64(utf8.RuneCountInString(txt))
				segs = append(segs, textSeg{partIndex: idx, text: txt, start: offset, end: offset + runes})
				offset += runes
			}
		}
		return segs, offset
	}
	// Coalesce adjacent output_text parts whenever a citation spans across their boundary.
	for {
		segs, total := rebuildSegments(parts)
		if len(segs) == 0 {
			return nil, chatwire.Rejection(field)
		}
		merged := false
		for _, ann := range parsed {
			if ann.end > total {
				return nil, chatwire.Rejection(field)
			}
			for s := 0; s+1 < len(segs); s++ {
				if segs[s+1].partIndex == segs[s].partIndex+1 && ann.start < segs[s].end && ann.end > segs[s].end {
					combined := map[string]any{"type": "output_text", "text": segs[s].text + segs[s+1].text}
					next := make([]any, 0, len(parts)-1)
					next = append(next, parts[:segs[s].partIndex]...)
					next = append(next, combined)
					next = append(next, parts[segs[s+1].partIndex+1:]...)
					parts = next
					merged = true
					break
				}
			}
			if merged {
				break
			}
		}
		if !merged {
			break
		}
	}
	segs, total := rebuildSegments(parts)
	if len(segs) == 0 {
		return nil, chatwire.Rejection(field)
	}
	byPart := map[int][]any{}
	for _, ann := range parsed {
		if ann.end > total {
			return nil, chatwire.Rejection(field)
		}
		placed := false
		for _, seg := range segs {
			if ann.start >= seg.start && ann.end <= seg.end {
				entry := map[string]any{
					"type":        "url_citation",
					"url":         ann.url,
					"start_index": ann.start - seg.start,
					"end_index":   ann.end - seg.start,
				}
				if ann.title != nil {
					entry["title"] = *ann.title
				}
				byPart[seg.partIndex] = append(byPart[seg.partIndex], entry)
				placed = true
				break
			}
		}
		if !placed {
			return nil, chatwire.Rejection(field)
		}
	}
	for partIdx, anns := range byPart {
		var txt string
		switch cur := parts[partIdx].(type) {
		case map[string]string:
			txt = cur["text"]
		case map[string]any:
			txt, _ = cur["text"].(string)
		}
		parts[partIdx] = map[string]any{"type": "output_text", "text": txt, "annotations": anns}
	}
	return parts, nil
}
func content(raw []byte, role string) ([]any, error) {
	if chatwire.Null(raw) {
		if role == "assistant" {
			return nil, nil
		}
		return nil, chatwire.Rejection("content")
	}
	kind := "input_text"
	if role == "assistant" {
		kind = "output_text"
	}
	if text, ok := chatwire.String(raw); ok {
		return []any{map[string]string{"type": kind, "text": text}}, nil
	}
	var values []json.RawMessage
	if json.Unmarshal(raw, &values) != nil {
		return nil, chatwire.Rejection("content")
	}
	out := []any{}
	for _, raw := range values {
		part, err := chatwire.Object(raw)
		if err != nil {
			return nil, chatwire.Rejection("content")
		}
		switch string(part["type"]) {
		case `"text"`:
			text, ok := chatwire.String(part["text"])
			if !ok || !chatwire.Keys(part, "type", "text") {
				return nil, chatwire.Rejection("content")
			}
			out = append(out, map[string]string{"type": kind, "text": text})
		case `"refusal"`:
			refusal, ok := chatwire.String(part["refusal"])
			if role != "assistant" || !ok || !chatwire.Keys(part, "type", "refusal") {
				return nil, chatwire.Rejection("refusal")
			}
			out = append(out, map[string]string{"type": "refusal", "refusal": refusal})
		case `"image_url"`:
			image, err := chatwire.Object(part["image_url"])
			if role != "user" || !chatwire.Keys(part, "type", "image_url") || err != nil || !chatwire.Keys(image, "url", "detail") {
				return nil, chatwire.Rejection("image_url")
			}
			value, ok := chatwire.String(image["url"])
			parsed, parseErr := url.Parse(value)
			if !ok || parseErr != nil || parsed.User != nil || parsed.Scheme != "https" && parsed.Scheme != "data" || parsed.Scheme == "https" && parsed.Hostname() == "" {
				return nil, chatwire.Rejection("image_url")
			}
			detail := "auto"
			if !chatwire.Null(image["detail"]) {
				detail, ok = chatwire.String(image["detail"])
				if !ok || detail != "auto" && detail != "low" && detail != "high" && detail != "original" {
					return nil, chatwire.Rejection("image_url")
				}
			}
			out = append(out, map[string]string{"type": "input_image", "image_url": value, "detail": detail})
		default:
			return nil, chatwire.Rejection("content")
		}
	}
	return out, nil
}

const maxReasoningBytes = 1 << 20

func reasoningExtension(raw []byte) ([]any, string, error) {
	if len(raw) > maxReasoningBytes {
		return nil, "", chatwire.ErrProtocol
	}
	outer, err := chatwire.Object(raw)
	if err != nil || !continuation.ValidExtra(outer, "openai") {
		return nil, "", chatwire.ErrProtocol
	}
	inner, err := chatwire.Object(outer["openai"])
	if err != nil || !chatwire.Keys(inner, "reasoning") {
		return nil, "", chatwire.ErrProtocol
	}
	var items []json.RawMessage
	if json.Unmarshal(inner["reasoning"], &items) != nil || len(items) == 0 || len(items) > 128 {
		return nil, "", chatwire.ErrProtocol
	}
	out := []any{}
	var summary strings.Builder
	seen := map[string]bool{}
	for _, raw := range items {
		item, text, err := reasoningItem(raw)
		if err != nil {
			return nil, "", err
		}
		id, _ := chatwire.String(item["id"])
		if seen[id] {
			return nil, "", chatwire.ErrProtocol
		}
		seen[id] = true
		out = append(out, item)
		summary.WriteString(text)
	}
	return out, summary.String(), nil
}
func reasoningItem(raw []byte) (map[string]json.RawMessage, string, error) {
	item, err := chatwire.Object(raw)
	if err != nil || !chatwire.Keys(item, "type", "id", "summary", "content", "encrypted_content", "signature", "status") || string(item["type"]) != `"reasoning"` {
		return nil, "", chatwire.ErrProtocol
	}
	id, ok := chatwire.String(item["id"])
	if !ok || id == "" || len(id) > 512 {
		return nil, "", chatwire.ErrProtocol
	}
	if !chatwire.Null(item["status"]) && !validItemStatus(item) {
		return nil, "", chatwire.ErrProtocol
	}
	for _, field := range []string{"encrypted_content", "signature"} {
		if raw := item[field]; !chatwire.Null(raw) {
			if text, ok := chatwire.String(raw); !ok || len(text) > 64<<10 {
				return nil, "", chatwire.ErrProtocol
			}
		}
	}
	summary, err := reasoningText(item["summary"], "summary_text")
	if err != nil {
		return nil, "", err
	}
	if !chatwire.Null(item["content"]) {
		content, err := reasoningText(item["content"], "reasoning_text")
		if err != nil {
			return nil, "", chatwire.ErrProtocol
		}
		if summary == "" {
			summary = content
		}
	}
	return item, summary, nil
}

func reasoningText(raw json.RawMessage, kind string) (string, error) {
	var parts []json.RawMessage
	if json.Unmarshal(raw, &parts) != nil || parts == nil {
		return "", chatwire.ErrProtocol
	}
	var text strings.Builder
	for _, part := range parts {
		_, value, err := parsePart(part, kind)
		if err != nil {
			return "", err
		}
		text.WriteString(value)
	}
	return text.String(), nil
}
