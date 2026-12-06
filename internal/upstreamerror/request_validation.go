package upstreamerror

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
)

const messageIndex = `(?:\[[0-9]+\]|\.[0-9]+)`

var chatRejectedField = regexp.MustCompile(`^messages` + messageIndex + `\.(?:role|name|tool_calls` + messageIndex + `\.extra_content)$`)
var anthropicMidSystemField = regexp.MustCompile(`^messages(?:` + messageIndex + `(?:\.role)?)?:\s*(?:Unexpected role "system"|Input should be 'user' or 'assistant'|"system" is not a valid role|role "system" is not supported|"system" role is not supported|system role is not supported|Mid-conversation system messages are not supported)`)

func anthropicValidation(message string) bool {
	// The first sentence names the specific validation failure. Providers can
	// append guidance about the supported thinking configuration.
	first, _, _ := strings.Cut(message, ". ")
	trimmed := strings.TrimSuffix(first, ".")
	if anthropicMidSystemField.MatchString(trimmed) {
		return true
	}
	switch trimmed {
	case "This model does not support assistant message prefill",
		`tool_choice: type "tool" and "any" are not supported for this model`,
		`"thinking.type.enabled" is not supported for this model`,
		`"thinking.type.disabled" is not supported for this model`,
		`"thinking.type.between_tools" is not supported for this model`,
		"adaptive thinking is not supported on this model",
		"Mid-conversation system messages are not supported on this model",
		"Mid-conversation system messages are not supported for this model",
		`"system" role in messages is not supported on this model`,
		`"system" role in messages is not supported for this model`,
		"system role in messages is not supported on this model",
		"system role in messages is not supported for this model":
		return true
	}
	return false
}

func pydanticBodyFault(root map[string]json.RawMessage) bool {
	// Ambiguous envelopes might carry a separate machine error or diagnosis.
	if root["error"] != nil || root["code"] != nil || root["type"] != nil {
		return false
	}
	var issues []map[string]json.RawMessage
	if json.Unmarshal(root["detail"], &issues) != nil || len(issues) == 0 {
		return false
	}
	for _, issue := range issues {
		var kind string
		if json.Unmarshal(issue["type"], &kind) != nil || !pydanticBodyField(issue["loc"]) {
			return false
		}
		switch kind {
		case "extra_forbidden", "missing", "literal_error", "string_type", "int_type",
			"float_type", "bool_type", "list_type", "dict_type", "int_parsing", "float_parsing",
			"greater_than", "greater_than_equal", "less_than", "less_than_equal",
			"string_too_long", "string_too_short", "too_long", "too_short":
		default:
			return false
		}
	}
	return true
}

func pydanticBodyField(raw json.RawMessage) bool {
	var loc []any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(&loc) != nil || len(loc) < 2 || loc[0] != "body" {
		return false
	}
	field, ok := loc[1].(string)
	if !ok {
		return false
	}
	if len(loc) == 2 {
		return field == "messages" || (!strings.Contains(field, ".") && generationParameter(field))
	}
	if field == "thinking" || field == "reasoning" {
		part, ok := loc[2].(string)
		return len(loc) == 3 && ok && generationParameter(field+"."+part)
	}
	if field != "messages" || !validationIndex(loc[2]) {
		return false
	}
	switch len(loc) {
	case 3:
		return true
	case 4:
		return loc[3] == "name" || loc[3] == "role" || loc[3] == "content" || loc[3] == "tool_calls"
	case 6:
		return loc[3] == "tool_calls" && validationIndex(loc[4]) && loc[5] == "extra_content"
	}
	return false
}

func validationIndex(part any) bool {
	index, ok := part.(json.Number)
	if !ok {
		return false
	}
	value, err := index.Int64()
	return err == nil && value >= 0
}
