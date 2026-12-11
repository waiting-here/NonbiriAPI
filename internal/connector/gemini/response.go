package gemini

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	"github.com/waiting-here/NonbiriAPI/internal/connector/continuation"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

type decoder struct {
	includeUsage                                          bool
	id, model                                             string
	created                                               int64
	terminal, finished, roleSent, usageSeen, usageInvalid bool
	finish                                                string
	needsContinuation                                     bool
	hasSignature                                          bool
	replayingHistory                                      bool
	text, thought                                         strings.Builder
	calls                                                 []any
	parts                                                 []json.RawMessage
	continuationID                                        string
	callIDs                                               map[string]bool
	usage                                                 contract.Usage
}

func NewDecoder(model string, now time.Time, includeUsage bool) chatwire.Decoder {
	var identity [16]byte
	_, _ = rand.Read(identity[:])
	return &decoder{id: fmt.Sprintf("chatcmpl-%x", identity), model: model, created: now.Unix(), callIDs: map[string]bool{}, includeUsage: includeUsage}
}
func (d *decoder) Clear() {
	for _, part := range d.parts {
		clear(part)
	}
	*d = decoder{}
}
func (d *decoder) Usage() contract.Usage       { return d.usage }
func (d *decoder) SetContinuationID(id string) { d.continuationID = id }
func (d *decoder) JSON(raw []byte) ([]byte, contract.Usage, error) {
	if _, err := d.consume(raw); err != nil {
		return nil, d.usage, err
	}
	if !d.terminal {
		return nil, d.usage, chatwire.ErrProtocol
	}
	message := map[string]any{"role": "assistant", "content": d.text.String()}
	if d.thought.Len() != 0 {
		message["reasoning_content"] = d.thought.String()
	}
	if len(d.calls) > 0 {
		message["tool_calls"] = d.calls
		if d.text.Len() == 0 {
			message["content"] = nil
		}
	}
	if d.needsContinuation {
		message["extra_content"] = d.continuationExtra()
	}
	out, err := chatwire.Completion(d.id, d.model, d.created, message, d.finish, d.usage)
	return out, d.usage, err
}
func (d *decoder) Event(name string, raw []byte) ([][]byte, error) {
	if name != "" && name != "message" || d.finished {
		return nil, chatwire.ErrProtocol
	}
	deltas, err := d.consume(raw)
	if err != nil {
		return nil, err
	}
	var frames [][]byte
	for _, delta := range deltas {
		if !d.roleSent {
			delta["role"] = "assistant"
			d.roleSent = true
		}
		frame, err := chatwire.Chunk(d.id, d.model, d.created, delta, "", contract.Usage{})
		if err != nil {
			return nil, err
		}
		frames = append(frames, frame)
	}
	return frames, nil
}
func (d *decoder) Finish() ([][]byte, error) {
	if !d.terminal || d.finished {
		return nil, chatwire.ErrProtocol
	}
	d.finished = true
	delta := map[string]any{}
	if d.needsContinuation {
		delta["extra_content"] = d.continuationExtra()
	}
	if !d.roleSent {
		delta["role"] = "assistant"
	}
	frame, err := chatwire.Chunk(d.id, d.model, d.created, delta, d.finish, contract.Usage{})
	if err != nil {
		return nil, err
	}
	frames := [][]byte{frame}
	if d.usage.Present && d.includeUsage {
		frame, err = chatwire.Chunk(d.id, d.model, d.created, nil, "", d.usage)
		if err != nil {
			return nil, err
		}
		frames = append(frames, frame)
	}
	return frames, nil
}
func signatureExtra(value string) any {
	return map[string]any{"google": map[string]string{"thought_signature": value}}
}
func partsExtra(parts []json.RawMessage) map[string]any {
	return map[string]any{"google": map[string]any{"parts": parts}}
}
func (d *decoder) continuationExtra() map[string]any {
	id := ""
	if d.hasSignature {
		id = d.continuationID
	}
	return continuation.Bind(partsExtra(d.parts), id)
}
func nativeSignature(raw []byte, allowPlaceholder bool) (string, error) {
	if len(raw) == 0 {
		return "", nil
	}
	value, ok := chatwire.String(raw)
	if !ok || !validSignature(value, allowPlaceholder) {
		return "", chatwire.ErrProtocol
	}
	return value, nil
}
func (d *decoder) consume(raw []byte) ([]map[string]any, error) {
	root, err := chatwire.Object(raw)
	if err != nil {
		return nil, err
	}
	if !chatwire.Null(root["error"]) {
		return nil, chatwire.ErrProtocol
	}
	if !protoField(root, "usageMetadata", "usage_metadata") || !protoField(root, "continuationToken", "continuation_token") || !protoField(root, "promptFeedback", "prompt_feedback") {
		return nil, chatwire.ErrProtocol
	}
	if usage, ok := root["usageMetadata"]; ok {
		if err := d.observeUsage(usage); err != nil {
			return nil, err
		}
	}
	if value, ok := root["continuationToken"]; ok && !chatwire.Null(value) {
		return nil, chatwire.ErrContinuationUnsupported
	}
	var candidates []json.RawMessage
	if value, ok := root["candidates"]; ok && json.Unmarshal(value, &candidates) != nil {
		return nil, chatwire.ErrProtocol
	}
	if len(candidates) > 1 {
		return nil, chatwire.ErrProtocol
	}
	if len(candidates) == 0 {
		if feedback, ok := root["promptFeedback"]; ok {
			p, err := chatwire.Object(feedback)
			if err != nil || !protoField(p, "blockReason", "block_reason") {
				return nil, chatwire.ErrProtocol
			}
			if reason, ok := chatwire.String(p["blockReason"]); ok && reason != "" && reason != "BLOCK_REASON_UNSPECIFIED" {
				if d.terminal || d.text.Len() != 0 || len(d.calls) > 0 {
					return nil, chatwire.ErrProtocol
				}
				switch reason {
				case "SAFETY", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY", "ESCALATION":
				default:
					return nil, chatwire.ErrProtocol
				}
				d.terminal = true
				d.finish = "content_filter"
				return nil, nil
			}
		}
		if _, ok := root["usageMetadata"]; !ok {
			return nil, chatwire.ErrProtocol
		}
		return nil, nil
	}
	if d.terminal {
		return nil, chatwire.ErrProtocol
	}
	candidate, err := chatwire.Object(candidates[0])
	if err != nil || !protoField(candidate, "continuationToken", "continuation_token") || !protoField(candidate, "finishReason", "finish_reason") {
		return nil, chatwire.ErrProtocol
	}
	if value, ok := candidate["continuationToken"]; ok && !chatwire.Null(value) || string(candidate["finishReason"]) == `"CONTINUATION"` {
		return nil, chatwire.ErrContinuationUnsupported
	}
	if index, ok := candidate["index"]; ok {
		value, ok := chatwire.Integer(index)
		if !ok || value != 0 {
			return nil, chatwire.ErrProtocol
		}
	}
	var parts []json.RawMessage
	if !chatwire.Null(candidate["content"]) {
		content, err := chatwire.Object(candidate["content"])
		if err != nil || !chatwire.Keys(content, "role", "parts") {
			return nil, chatwire.ErrProtocol
		}
		if role, ok := content["role"]; ok && string(role) != `"model"` {
			return nil, chatwire.ErrProtocol
		}
		if rawParts, present := content["parts"]; present {
			if chatwire.Null(rawParts) || json.Unmarshal(rawParts, &parts) != nil {
				return nil, chatwire.ErrProtocol
			}
		}
	}
	deltas := make([]map[string]any, 0, len(parts))
	for _, raw := range parts {
		if len(d.parts) >= 4096 {
			return nil, chatwire.ErrProtocol
		}
		part, err := chatwire.Object(raw)
		if err != nil || !protoField(part, "functionCall", "function_call") || !protoField(part, "thoughtSignature", "thought_signature") || !chatwire.Keys(part, "text", "thought", "thoughtSignature", "functionCall") {
			return nil, chatwire.ErrProtocol
		}
		textRaw, hasText := part["text"]
		callRaw, hasCall := part["functionCall"]
		sig, err := nativeSignature(part["thoughtSignature"], d.replayingHistory && hasCall)
		if err != nil {
			return nil, err
		}
		thought := false
		if value, ok := part["thought"]; ok && json.Unmarshal(value, &thought) != nil {
			return nil, chatwire.ErrProtocol
		}
		d.needsContinuation = d.needsContinuation || sig != "" || thought || (hasText && !thought && len(d.calls) > 0)
		d.hasSignature = d.hasSignature || sig != ""
		if hasText && hasCall || !hasText && !hasCall && sig == "" {
			return nil, chatwire.ErrProtocol
		}
		if hasCall {
			if thought || len(d.calls) >= 128 {
				return nil, chatwire.ErrProtocol
			}
			call, err := chatwire.Object(callRaw)
			if err != nil || !chatwire.Keys(call, "id", "name", "args") {
				return nil, chatwire.ErrProtocol
			}
			name, ok := chatwire.String(call["name"])
			if !ok || !functionPattern.MatchString(name) {
				return nil, chatwire.ErrProtocol
			}
			argsRaw := call["args"]
			if len(argsRaw) == 0 {
				argsRaw = json.RawMessage(`{}`)
			}
			args, err := chatwire.Object(argsRaw)
			if err != nil {
				return nil, err
			}
			arguments, err := json.Marshal(args)
			if err != nil {
				return nil, err
			}
			id := fmt.Sprintf("call_%s_%d", strings.TrimPrefix(d.id, "chatcmpl-"), len(d.calls))
			if raw, ok := call["id"]; ok {
				id, ok = chatwire.String(raw)
				if !ok || id == "" || len(id) > 128 || strings.ContainsAny(id, "\r\n\x00") {
					return nil, chatwire.ErrProtocol
				}
			}
			if d.callIDs[id] {
				return nil, chatwire.ErrProtocol
			}
			d.callIDs[id] = true
			call["id"], _ = json.Marshal(id)
			call["args"] = argsRaw
			part["functionCall"], _ = json.Marshal(call)
			saved, _ := json.Marshal(part)
			d.parts = append(d.parts, saved)
			value := map[string]any{"id": id, "type": "function", "function": map[string]string{"name": name, "arguments": string(arguments)}}
			clear(arguments)
			if sig != "" {
				if d.replayingHistory {
					// Internal projections compare decoded signatures on replay.
					sig = signatureKey(sig)
				}
				value["extra_content"] = signatureExtra(sig)
			}
			streamValue := map[string]any{}
			for key, v := range value {
				streamValue[key] = v
			}
			streamValue["index"] = len(d.calls)
			d.calls = append(d.calls, value)
			deltas = append(deltas, map[string]any{"tool_calls": []any{streamValue}})
			continue
		}
		delta := map[string]any{}
		if hasText {
			text, ok := chatwire.String(textRaw)
			if !ok {
				return nil, chatwire.ErrProtocol
			}
			if thought {
				d.thought.WriteString(text)
				delta["reasoning_content"] = text
			} else {
				d.text.WriteString(text)
				delta["content"] = text
			}
		}
		if sig != "" {
			raw, _ = json.Marshal(part)
		}
		d.parts = append(d.parts, raw)
		deltas = append(deltas, delta)
	}
	if raw, ok := candidate["finishReason"]; ok {
		reason, ok := chatwire.String(raw)
		if !ok {
			return nil, chatwire.ErrProtocol
		}
		switch reason {
		case "STOP":
			d.finish = "stop"
			if len(d.calls) > 0 {
				d.finish = "tool_calls"
			}
		case "MAX_TOKENS":
			d.finish = "length"
		case "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "ESCALATION":
			d.finish = "content_filter"
		default:
			return nil, chatwire.ErrProtocol
		}
		d.terminal = true
	}
	return deltas, nil
}
func (d *decoder) observeUsage(raw []byte) error {
	value, err := parseUsage(raw)
	if err != nil {
		d.usage = contract.Usage{}
		return err
	}
	valid := value.Present
	if d.usageSeen && value.Present && d.usage.Present && (value.UncachedInputTokens+value.CacheReadInputTokens < d.usage.UncachedInputTokens+d.usage.CacheReadInputTokens || value.OutputTokens < d.usage.OutputTokens || value.CacheReadInputTokens < d.usage.CacheReadInputTokens) {
		valid = false
	}
	d.usageSeen = true
	d.usageInvalid = d.usageInvalid || !valid
	value.TotalMismatch = value.TotalMismatch || d.usage.TotalMismatch
	if d.usageInvalid {
		value = contract.Usage{TotalMismatch: value.TotalMismatch}
	}
	d.usage = value
	return nil
}

var usageNames = map[string]string{
	"promptTokenCount":        "prompt_token_count",
	"cachedContentTokenCount": "cached_content_token_count",
	"candidatesTokenCount":    "candidates_token_count",
	"thoughtsTokenCount":      "thoughts_token_count",
	"toolUsePromptTokenCount": "tool_use_prompt_token_count",
	"totalTokenCount":         "total_token_count",
	"promptTokensDetails":     "prompt_tokens_details",
	"cacheTokensDetails":      "cache_tokens_details",
	"candidatesTokensDetails": "candidates_tokens_details",
}

func parseUsage(raw []byte) (contract.Usage, error) {
	root, err := chatwire.Object(raw)
	if err != nil {
		return contract.Usage{}, nil
	}
	for name, alias := range usageNames {
		if !protoField(root, name, alias) {
			return contract.Usage{}, chatwire.ErrProtocol
		}
	}
	counts := map[string]int64{}
	for _, key := range []string{"promptTokenCount", "candidatesTokenCount", "totalTokenCount", "cachedContentTokenCount", "thoughtsTokenCount", "toolUsePromptTokenCount"} {
		value, exists := root[key]
		if !exists {
			if key == "promptTokenCount" || key == "totalTokenCount" {
				return contract.Usage{}, nil
			}
			continue
		}
		n, ok := chatwire.Integer(value)
		if !ok {
			return contract.Usage{}, nil
		}
		counts[key] = n
	}
	prompt, read, output, thought := counts["promptTokenCount"], counts["cachedContentTokenCount"], counts["candidatesTokenCount"], counts["thoughtsTokenCount"]
	if thought > math.MaxInt64-output || prompt > math.MaxInt64-output-thought {
		return contract.Usage{TotalMismatch: true}, nil
	}
	output += thought
	mismatch := prompt+output != counts["totalTokenCount"]
	if read > prompt || counts["toolUsePromptTokenCount"] != 0 {
		return contract.Usage{TotalMismatch: mismatch}, nil
	}
	usage := contract.Usage{Present: true, UncachedInputTokens: prompt - read, CacheReadInputTokens: read, OutputTokens: output, TotalMismatch: mismatch}
	if err := normalizeModalities(&usage, root, prompt, counts["candidatesTokenCount"], thought); err != nil {
		return contract.Usage{}, err
	}
	return usage, nil
}
