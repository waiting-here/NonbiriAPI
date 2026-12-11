package gemini

import (
	"encoding/json"
	"reflect"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	"github.com/waiting-here/NonbiriAPI/internal/connector/continuation"
)

func replayParts(extra []byte, expected []any, messageSignature string, hydrogen bool) ([]any, error) {
	if chatwire.Null(extra) {
		return expected, nil
	}
	outer, err := chatwire.Object(extra)
	if err != nil || !continuation.ValidExtra(outer, "google") {
		return nil, chatwire.Rejection("extra_content")
	}
	google, err := chatwire.Object(outer["google"])
	if err != nil {
		return nil, chatwire.Rejection("extra_content")
	}
	if _, present := google["parts"]; !present {
		return expected, nil
	}
	var parts []json.RawMessage
	if !chatwire.Keys(google, "parts", "thought_signature", "thoughtSignature") || json.Unmarshal(google["parts"], &parts) != nil || len(parts) == 0 || len(parts) > 4096 {
		return nil, chatwire.Rejection("extra_content")
	}
	type projection struct {
		text, reasoning string
		calls           []any
	}
	project := func(parts any) (projection, []json.RawMessage, error) {
		raw, err := json.Marshal(map[string]any{"candidates": []any{map[string]any{"content": map[string]any{"role": "model", "parts": parts}, "finishReason": "STOP"}}})
		if err != nil {
			return projection{}, nil, err
		}
		defer clear(raw)
		d := NewDecoder("continuation", time.Unix(0, 0), false).(*decoder)
		d.replayingHistory = true
		defer d.Clear()
		if _, err := d.consume(raw); err != nil {
			return projection{}, nil, err
		}
		normalized := d.parts
		d.parts = nil
		return projection{text: d.text.String(), reasoning: d.thought.String(), calls: d.calls}, normalized, nil
	}
	actual, parts, err := project(parts)
	wanted, _, expectedErr := project(expected)
	if err != nil || expectedErr != nil {
		return nil, chatwire.Rejection("extra_content")
	}
	// A client may preserve signatures solely in the native parts. Any
	// signature it also supplies on a projected call must agree with them.
	for i, call := range actual.calls {
		if i < len(wanted.calls) && wanted.calls[i].(map[string]any)["extra_content"] == nil {
			delete(call.(map[string]any), "extra_content")
		}
	}
	if !reflect.DeepEqual(actual, wanted) {
		return nil, chatwire.Rejection("extra_content")
	}
	if messageSignature != "" && !isFunctionCallPlaceholder(messageSignature) {
		wantThought := true
		for i := len(expected) - 1; i >= 0; i-- {
			part := expected[i].(map[string]any)
			if _, hasText := part["text"]; hasText {
				wantThought, _ = part["thought"].(bool)
				break
			}
		}
		matched := false
		for i := len(parts) - 1; i >= 0; i-- {
			part, err := chatwire.Object(parts[i])
			if err != nil {
				return nil, chatwire.Rejection("extra_content")
			}
			if _, hasText := part["text"]; !hasText {
				continue
			}
			thought := false
			if raw, ok := part["thought"]; ok {
				_ = json.Unmarshal(raw, &thought)
			}
			if thought != wantThought {
				continue
			}
			if existing, ok := part["thoughtSignature"]; ok && !chatwire.Null(existing) {
				value, valid := chatwire.String(existing)
				if !valid || !sameSignature(value, messageSignature) {
					return nil, chatwire.Rejection("extra_content")
				}
			} else {
				part["thoughtSignature"], _ = json.Marshal(messageSignature)
				parts[i], _ = json.Marshal(part)
			}
			matched = true
			break
		}
		if !matched {
			return nil, chatwire.Rejection("extra_content")
		}
	}
	out := make([]any, len(parts))
	firstCall := true
	var firstSignature string
	for i, part := range parts {
		out[i] = part
		if !hydrogen || len(actual.calls) < 2 {
			continue
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(part, &fields) != nil || fields["functionCall"] == nil {
			continue
		}
		sig, _ := chatwire.String(fields["thoughtSignature"])
		if firstCall {
			firstCall, firstSignature = false, sig
		} else if sig != "" {
			if !isFunctionCallPlaceholder(sig) || sig != firstSignature {
				return nil, chatwire.Rejection("extra_content")
			}
			delete(fields, "thoughtSignature")
			out[i] = fields
		}
	}
	return out, nil
}
