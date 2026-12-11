package anthropic

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/connector/continuation"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
)

var ErrInvalidResponse = errors.New("anthropic connector: invalid upstream response")

type completionEnvelope struct {
	ID      string             `json:"id"`
	Object  string             `json:"object"`
	Created int64              `json:"created"`
	Model   string             `json:"model"`
	Choices []completionChoice `json:"choices"`
	Usage   *callerUsage       `json:"usage,omitempty"`
}

type completionChoice struct {
	Index        int               `json:"index"`
	Message      completionMessage `json:"message"`
	FinishReason string            `json:"finish_reason"`
}

type completionMessage struct {
	Role         string           `json:"role"`
	Content      any              `json:"content"`
	ToolCalls    []callerToolCall `json:"tool_calls,omitempty"`
	Reasoning    string           `json:"reasoning_content,omitempty"`
	ExtraContent any              `json:"extra_content,omitempty"`
}

type callerToolCall struct {
	ID       string             `json:"id"`
	Type     string             `json:"type"`
	Function callerToolFunction `json:"function"`
}

type callerToolFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type callerUsage struct {
	PromptTokens        int64               `json:"prompt_tokens"`
	CompletionTokens    int64               `json:"completion_tokens"`
	TotalTokens         int64               `json:"total_tokens"`
	PromptTokensDetails callerPromptDetails `json:"prompt_tokens_details"`
}

type callerPromptDetails struct {
	CachedTokens     int64 `json:"cached_tokens"`
	CacheWriteTokens int64 `json:"cache_write_tokens"`
}

func translateNonStream(body []byte, publicModel string, started time.Time, continuationIDs ...string) ([]byte, connectorcontract.Usage, []string, error) {
	root, err := strictObject(body)
	if err != nil || hasValue(root["error"]) {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	var id, kind, role, upstreamModel string
	if json.Unmarshal(root["id"], &id) != nil || !validOpaqueRunes(id, 512, true) ||
		json.Unmarshal(root["type"], &kind) != nil || kind != "message" ||
		json.Unmarshal(root["role"], &role) != nil || role != "assistant" ||
		json.Unmarshal(root["model"], &upstreamModel) != nil || !validOpaqueRunes(upstreamModel, openai.MaxUpstreamModelRunes, true) {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	finish, upstreamStopReason, err := parseStopReasonKind(root["stop_reason"])
	if err != nil {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	// A non-null container refers to hosted state that Chat cannot replay.
	if hasValue(root["container"]) {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	if err := validateStopDetails(root["stop_details"], finish); err != nil {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	if validateStopSequence(root["stop_sequence"], upstreamStopReason) != nil {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	var blocks []json.RawMessage
	if json.Unmarshal(root["content"], &blocks) != nil || blocks == nil || len(blocks) > maxMessages {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	var content strings.Builder
	var reasoning strings.Builder
	hasThinking := false
	hasTextAfterTool := false
	textSeen := false
	tools := make([]callerToolCall, 0)
	toolIDs := make(map[string]struct{})
	semantic := make([]string, 0, 1+len(blocks)*3)
	semantic = append(semantic, id)
	for blockIndex, rawBlock := range blocks {
		block, err := strictObject(rawBlock)
		if err != nil {
			return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
		}
		var blockType string
		if json.Unmarshal(block["type"], &blockType) != nil {
			return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
		}
		switch blockType {
		case "text":
			if !onlyKeys(block, "type", "text", "citations") || !emptyCitations(block["citations"]) {
				return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
			}
			var text string
			if isNull(block["text"]) || json.Unmarshal(block["text"], &text) != nil {
				return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
			}
			content.WriteString(text)
			textSeen = true
			if len(tools) > 0 {
				hasTextAfterTool = true
			}
			semantic = append(semantic, text)
		case "thinking", "redacted_thinking":
			text, err := thinkingBlock(block, true)
			if err != nil {
				return nil, connectorcontract.Usage{}, nil, err
			}
			hasThinking = true
			reasoning.WriteString(text)
			semantic = append(semantic, text)
		case "tool_use":
			if len(tools) == maxTools {
				return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
			}
			if !onlyKeys(block, "type", "id", "name", "input", "caller") || !validToolUseCaller(block["caller"]) {
				return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
			}
			var callID, name string
			if json.Unmarshal(block["id"], &callID) != nil || !validToolID(callID) ||
				json.Unmarshal(block["name"], &name) != nil || !functionNameRegexp.MatchString(name) {
				return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
			}
			if _, duplicate := toolIDs[callID]; duplicate {
				return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
			}
			toolIDs[callID] = struct{}{}
			var arguments string
			trailingTruncated := finish == "length" && blockIndex == len(blocks)-1
			if trailingTruncated && (len(block["input"]) == 0 || isNull(block["input"])) {
				arguments = ""
			} else {
				parsedInput, err := strictObject(block["input"])
				if err != nil {
					return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
				}
				// Anthropic represents a max_tokens-truncated tool_use in JSON as
				// an empty input object {}. Emit "" instead of "{}" so callers that
				// ignore finish_reason="length" cannot parse a valid empty call.
				if trailingTruncated && len(parsedInput) == 0 {
					arguments = ""
				} else {
					var compact bytes.Buffer
					if json.Compact(&compact, block["input"]) != nil {
						return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
					}
					arguments = compact.String()
				}
			}
			semantic = append(semantic, callID, name, arguments)
			tools = append(tools, callerToolCall{ID: callID, Type: "function", Function: callerToolFunction{Name: name, Arguments: arguments}})
		default:
			return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
		}
	}
	if finish == "tool_calls" && len(tools) == 0 || len(tools) > 0 && finish != "tool_calls" && finish != "length" {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	usage, err := parseAnthropicUsage(root["usage"])
	if err != nil {
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	var contentValue any
	if textSeen || len(tools) == 0 {
		contentValue = content.String()
	}
	message := completionMessage{Role: "assistant", Content: contentValue, ToolCalls: tools}
	if hasThinking {
		message.Reasoning = reasoning.String()
	}
	if hasThinking || hasTextAfterTool && finish == "tool_calls" {
		extra := thinkingExtra(blocks)
		if hasThinking && len(continuationIDs) > 0 {
			extra = continuation.Bind(extra, continuationIDs[0])
		}
		message.ExtraContent = extra
	}
	envelope := completionEnvelope{
		ID: id, Object: "chat.completion", Created: started.Unix(), Model: publicModel,
		Choices: []completionChoice{{Index: 0, Message: message, FinishReason: finish}},
	}
	if usage.Present {
		visible, ok := visibleUsage(usage)
		if ok {
			envelope.Usage = &visible
		} else {
			usage = connectorcontract.Usage{}
		}
	}
	out, err := marshalJSONNoEscapeLimited(envelope, MaxCallerJSONResponseBytes)
	if err != nil {
		clear(out)
		return nil, connectorcontract.Usage{}, nil, ErrInvalidResponse
	}
	return out, usage, semantic, nil
}

func validToolUseCaller(raw []byte) bool {
	if len(raw) == 0 || isNull(raw) {
		return true
	}
	caller, err := strictObject(raw)
	if err != nil || !onlyKeys(caller, "type") {
		return false
	}
	var callerType string
	return json.Unmarshal(caller["type"], &callerType) == nil && callerType == "direct"
}

func parseStopReason(raw []byte) (string, error) {
	mapped, _, err := parseStopReasonKind(raw)
	return mapped, err
}

func parseStopReasonKind(raw []byte) (string, string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", "", ErrInvalidResponse
	}
	var reason string
	if json.Unmarshal(trimmed, &reason) != nil {
		return "", "", ErrInvalidResponse
	}
	switch reason {
	case "end_turn", "stop_sequence":
		return "stop", reason, nil
	case "max_tokens", "model_context_window_exceeded":
		return "length", reason, nil
	case "tool_use":
		return "tool_calls", reason, nil
	case "refusal":
		return "content_filter", reason, nil
	default:
		return "", "", ErrInvalidResponse
	}
}

func validateStopSequence(raw []byte, upstreamReason string) error {
	trimmed := bytes.TrimSpace(raw)
	present := len(trimmed) != 0 && !bytes.Equal(trimmed, []byte("null"))
	if upstreamReason != "stop_sequence" {
		if present {
			return ErrInvalidResponse
		}
		return nil
	}
	if !present {
		return ErrInvalidResponse
	}
	var sequence string
	if json.Unmarshal(trimmed, &sequence) != nil || !validStop(sequence) {
		return ErrInvalidResponse
	}
	return nil
}

// JSON and streaming replies use the same four billing counters. Provider
// diagnostics and optional breakdowns do not change their authoritative totals.
func parseAnthropicUsage(raw []byte) (connectorcontract.Usage, error) {
	if len(raw) == 0 || isNull(raw) {
		return connectorcontract.Usage{}, nil
	}
	var state cumulativeUsage
	if err := state.merge(raw, true); err != nil {
		return connectorcontract.Usage{}, err
	}
	return state.snapshot(), nil
}

func validateStopDetails(raw []byte, finishReason string) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if finishReason != "content_filter" {
		return ErrInvalidResponse
	}
	object, err := strictObject(trimmed)
	if err != nil {
		return ErrInvalidResponse
	}
	var kind string
	if json.Unmarshal(object["type"], &kind) != nil || kind != "refusal" {
		return ErrInvalidResponse
	}
	return nil
}

func hasValue(raw []byte) bool { return len(raw) > 0 && !isNull(raw) }

func oneOf(value string, allowed ...string) bool {
	for _, candidate := range allowed {
		if value == candidate {
			return true
		}
	}
	return false
}

func visibleUsage(usage connectorcontract.Usage) (callerUsage, bool) {
	if !usage.Present || usage.UncachedInputTokens < 0 || usage.CacheWriteInputTokens < 0 || usage.CacheReadInputTokens < 0 || usage.OutputTokens < 0 {
		return callerUsage{}, false
	}
	prompt, ok := checkedAdd(usage.UncachedInputTokens, usage.CacheWriteInputTokens)
	if !ok {
		return callerUsage{}, false
	}
	prompt, ok = checkedAdd(prompt, usage.CacheReadInputTokens)
	if !ok {
		return callerUsage{}, false
	}
	total, ok := checkedAdd(prompt, usage.OutputTokens)
	if !ok {
		return callerUsage{}, false
	}
	return callerUsage{
		PromptTokens: prompt, CompletionTokens: usage.OutputTokens, TotalTokens: total,
		PromptTokensDetails: callerPromptDetails{CachedTokens: usage.CacheReadInputTokens, CacheWriteTokens: usage.CacheWriteInputTokens},
	}, true
}

func checkedAdd(first, second int64) (int64, bool) {
	if second > 0 && first > math.MaxInt64-second {
		return 0, false
	}
	return first + second, true
}

func validOpaqueRunes(value string, maxRunes int, rejectEdgeSpace bool) bool {
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes || (rejectEdgeSpace && strings.TrimSpace(value) != value) {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f || r == utf8.RuneError {
			return false
		}
	}
	return true
}
