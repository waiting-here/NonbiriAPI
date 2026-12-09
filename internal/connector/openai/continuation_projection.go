package openai

import (
	"encoding/base64"
	"encoding/json"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

// The four translated namespaces are recorded once in first-rejection order.
type messageContinuation struct {
	present, invalid, hasMessageExtra bool
	namespaces                        [4]string
	count                             int
}

func (p *messageContinuation) observe(message map[string]json.RawMessage) {
	// encoding/json also matches case-insensitive struct tags when reading a binding.
	if !p.hasMessageExtra {
		for name := range message {
			if strings.EqualFold(name, "extra_content") {
				p.hasMessageExtra = true
				break
			}
		}
	}
	p.observeExtra(message["extra_content"])
	if raw := message["tool_calls"]; raw != nil {
		var rows []map[string]json.RawMessage
		if json.Unmarshal(raw, &rows) == nil {
			for _, row := range rows {
				p.observeExtra(row["extra_content"])
			}
		}
	}
}

func (p *messageContinuation) observeExtra(raw json.RawMessage) {
	if len(raw) == 0 || p.count == len(p.namespaces) {
		return
	}
	var extra map[string]json.RawMessage
	if json.Unmarshal(raw, &extra) != nil {
		return
	}
	for _, key := range [...]string{"google", "anthropic", "gateway", "openai"} {
		value, ok := extra[key]
		if !ok {
			continue
		}
		if key == "openai" {
			var object map[string]json.RawMessage
			if json.Unmarshal(value, &object) != nil || object["reasoning"] == nil {
				continue
			}
		}
		found := false
		for _, prior := range p.namespaces[:p.count] {
			if prior == key {
				found = true
				break
			}
		}
		if !found {
			p.namespaces[p.count] = key
			p.count++
		}
	}
}

func (r *ChatRequest) CheckContinuation(kind contract.Type) error {
	reject := func(field, reason string) error {
		return &contract.RequestRejection{Stage: "protocol preflight", Field: field, Reason: reason}
	}
	if r == nil || !r.requirements.continuation.present {
		return reject("messages", "required field is missing")
	}
	p := r.requirements.continuation
	if p.invalid {
		return reject("messages", "expected an array of message objects")
	}
	if kind == contract.TypeOpenAICompatible || kind == contract.TypeOpenAIChatCompletions {
		return nil
	}
	for _, key := range p.namespaces[:p.count] {
		var supported bool
		switch key {
		case "google":
			supported = kind == contract.TypeGoogleGemini || kind.AISDKGateway()
		case "anthropic":
			supported = kind == contract.TypeAnthropicCompatible
		case "gateway":
			supported = kind.AISDKGateway()
		case "openai":
			supported = kind == contract.TypeOpenAIResponses
		}
		if !supported {
			return reject("extra_content."+key, "field cannot be represented by this connector")
		}
	}
	return nil
}

func (r *ChatRequest) ContinuationID() (string, bool) {
	if !r.requirements.continuation.hasMessageExtra {
		return "", true
	}
	return continuationIDFromFields(r.fields, "messages")
}

func (r *InferenceRequest) ContinuationID() (string, bool) {
	return continuationIDFromFields(r.fields, "input")
}

func continuationIDFromFields(fields []jsonField, name string) (string, bool) {
	var raw []byte
	for _, field := range fields {
		if field.name == name {
			raw = field.value
			break
		}
	}
	var items []struct {
		Extra json.RawMessage `json:"extra_content"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &items) != nil {
		return "", true
	}
	var found string
	for _, item := range items {
		var extra map[string]json.RawMessage
		if json.Unmarshal(item.Extra, &extra) != nil || extra["nonbiri"] == nil {
			continue
		}
		var ns struct {
			ID string `json:"continuation_id"`
		}
		if json.Unmarshal(extra["nonbiri"], &ns) != nil {
			return "", false
		}
		decoded, err := base64.RawURLEncoding.DecodeString(ns.ID)
		if err != nil || len(decoded) != 32 || base64.RawURLEncoding.EncodeToString(decoded) != ns.ID || found != "" && found != ns.ID {
			return "", false
		}
		found = ns.ID
	}
	return found, true
}
