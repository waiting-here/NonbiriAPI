package gemini

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"reflect"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
)

// ProtoJSON accepts both the proto name and its JSON spelling. Resolve only
// fields declared at this level. Function arguments are application data.
func protoField(object map[string]json.RawMessage, name, alias string) bool {
	value, present := object[alias]
	if !present {
		return true
	}
	if current, exists := object[name]; exists {
		if !sameProtoValue(name, current, value) {
			return false
		}
	} else {
		object[name] = value
	}
	delete(object, alias)
	return true
}

func sameProtoValue(name string, a, b json.RawMessage) bool {
	if bytes.Equal(a, b) {
		return true
	}
	switch name {
	case "usageMetadata":
		left, err := chatwire.Object(a)
		right, otherErr := chatwire.Object(b)
		if err != nil || otherErr != nil {
			return false
		}
		for key, alias := range usageNames {
			if !protoField(left, key, alias) || !protoField(right, key, alias) || !sameProtoValue(key, left[key], right[key]) {
				return false
			}
		}
		return true
	case "promptTokensDetails", "cacheTokensDetails", "candidatesTokensDetails":
		left, reason, err := modalityCounts(a)
		right, otherReason, otherErr := modalityCounts(b)
		return err == nil && otherErr == nil && reason == "" && otherReason == "" && left == right
	case "promptFeedback":
		left, err := chatwire.Object(a)
		right, otherErr := chatwire.Object(b)
		if err != nil || otherErr != nil || !protoField(left, "blockReason", "block_reason") || !protoField(right, "blockReason", "block_reason") {
			return false
		}
		return sameProtoValue("blockReason", left["blockReason"], right["blockReason"])
	case "thoughtSignature":
		x, okX := chatwire.String(a)
		y, okY := chatwire.String(b)
		return okX && okY && sameSignature(x, y)
	case "nextPageToken":
		if chatwire.Null(a) || chatwire.Null(b) {
			var x, y string
			return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && x == "" && y == ""
		}
	}
	// Compare decoded strings, arrays and objects without rounding tool
	// arguments to float64 or depending on JSON whitespace or map order.
	var x, y any
	left, right := json.NewDecoder(bytes.NewReader(a)), json.NewDecoder(bytes.NewReader(b))
	left.UseNumber()
	right.UseNumber()
	if left.Decode(&x) != nil || right.Decode(&y) != nil {
		return false
	}
	if name == "functionCall" {
		// The decoder defaults omitted arguments to an empty object.
		for _, value := range []any{x, y} {
			if call, ok := value.(map[string]any); ok {
				if _, present := call["args"]; !present {
					call["args"] = map[string]any{}
				}
			}
		}
	}
	return reflect.DeepEqual(x, y)
}

// Proto bytes can use either alphabet, with or without padding. Preserve
// the original string on the wire. Placeholders are client-only tool hints.
func validSignature(value string, allowPlaceholder bool) bool {
	if isFunctionCallPlaceholder(value) {
		return allowPlaceholder
	}
	if len(value) == 0 || len(value) > 64<<10 || strings.ContainsAny(value, "\r\n") {
		return false
	}
	encoding := base64.StdEncoding
	if strings.ContainsAny(value, "-_") {
		encoding = base64.URLEncoding
	}
	if !strings.HasSuffix(value, "=") {
		encoding = encoding.WithPadding(base64.NoPadding)
	}
	decoded, err := encoding.Strict().DecodeString(value)
	clear(decoded)
	return err == nil && len(decoded) > 0
}

func sameSignature(a, b string) bool {
	if a == b {
		return true
	}
	if !validSignature(a, false) || !validSignature(b, false) {
		return false
	}
	return signatureKey(a) == signatureKey(b)
}

func signatureKey(s string) string {
	if isFunctionCallPlaceholder(s) {
		return s
	}
	return strings.ReplaceAll(strings.ReplaceAll(strings.TrimRight(s, "="), "-", "+"), "_", "/")
}
