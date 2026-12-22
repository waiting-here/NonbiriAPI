// Package openai implements the OpenAI-compatible upstream connector. It owns
// protocol parsing and framing only; every network call is made through the
// shared egress Stack supplied to Adapter.
package openai

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strconv"
	"unicode"
	"unicode/utf8"

	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/requestbody"
)

const (
	// MaxRequestBodyBytes is the default caller limit; each request may carry an administrator override.
	MaxRequestBodyBytes int64 = requestbody.DefaultBytes
	// MaxPlatformModelRunes covers personal names (64 provider runes + "/" +
	// 64 model runes = 129) and charity names ("[公益]" + personal = 133).
	// The value remains opaque here.
	MaxPlatformModelRunes = 133
	maxTopLevelFields     = 1024
	maxFieldNameRunes     = 256
)

var (
	// ErrInvalidRequest deliberately carries no request-derived detail.
	ErrInvalidRequest = errors.New("openai connector: invalid request")
	// ErrPayloadTooLarge identifies the finite caller-body boundary.
	ErrPayloadTooLarge = errors.New("openai connector: request body too large")
)

type jsonField struct {
	name  string
	value json.RawMessage
}

// ChatRequest is a validated caller request. Unknown top-level fields are
// retained as raw JSON and passed through semantically unchanged. The model
// and safety_identifier values are replaced at dispatch time. Values are
// private so they cannot accidentally enter a metadata hook or formatter.
type ChatRequest struct {
	borrowed              bool
	extraRolesPassthrough bool
	bodyLimit             int64
	fields                []jsonField
	excluded              []string
	requirements          CapabilityRequirements
	Model                 string
	Stream                bool
}

// CapabilityRequirements is the immutable, read-only projection used before
// physical candidate selection. It records every top-level field in caller
// order and the protocol features observable in messages/content. The raw
// request remains private and is never rewritten by this projection.
type CapabilityRequirements struct {
	messageCapabilities connectorcontract.CapabilitySet
	continuation        messageContinuation
	capabilities        connectorcontract.CapabilitySet
	topLevel            []string
}

// Capabilities returns the connector-neutral fidelity requirements.
func (r CapabilityRequirements) Capabilities() connectorcontract.CapabilitySet {
	return r.capabilities
}

// TopLevelFields returns a defensive copy in the caller's original order.
func (r CapabilityRequirements) TopLevelFields() []string {
	return append([]string(nil), r.topLevel...)
}

// Requirements returns an immutable capability snapshot. The returned value
// owns its top-level field slice and can safely outlive a candidate filter.
func (r *ChatRequest) Requirements() CapabilityRequirements {
	if r == nil {
		return CapabilityRequirements{}
	}
	return CapabilityRequirements{
		capabilities: r.requirements.capabilities,
		continuation: r.requirements.continuation,
		topLevel:     append([]string(nil), r.requirements.topLevel...),
	}
}

// HasTopLevelField checks provenance without copying the field's value.
func (r *ChatRequest) HasTopLevelField(name string) bool { return r != nil && hasField(r.fields, name) }

// RawField returns a defensive copy of one validated top-level JSON value.
// Protocol adapters use it for explicit translation; callers cannot mutate
// the ingress snapshot or affect a later silent-retry attempt.
func (r *ChatRequest) RawField(name string) ([]byte, bool) {
	if r == nil {
		return nil, false
	}
	for _, field := range r.fields {
		if field.name == name {
			return append([]byte(nil), field.value...), true
		}
	}
	return nil, false
}

// LogicalBody returns a fresh, bounded copy before target model, identity,
// stream usage, and store policy are rewritten for a physical attempt.
func (r *ChatRequest) LogicalBody() ([]byte, error) {
	if r == nil {
		return nil, ErrInvalidRequest
	}
	fields := make(map[string]json.RawMessage, len(r.fields))
	for _, field := range r.fields {
		fields[field.name] = field.value
	}
	body, err := json.Marshal(fields)
	if err != nil || int64(len(body)) > r.bodyLimit {
		clear(body)
		return nil, ErrPayloadTooLarge
	}
	return body, nil
}

// SupportsOpenAICompatible validates that stream uses a boolean or null value
// defined by the OpenAI Chat Completions schema.
func SupportsOpenAICompatible(r *ChatRequest) bool {
	if r == nil {
		return false
	}
	stream, present := r.RawField("stream")
	if !present {
		return true
	}
	defer clear(stream)
	trimmed := bytes.TrimSpace(stream)
	return bytes.Equal(trimmed, []byte("true")) || bytes.Equal(trimmed, []byte("false")) || bytes.Equal(trimmed, []byte("null"))
}

func (*ChatRequest) String() string   { return "[redacted chat request]" }
func (*ChatRequest) GoString() string { return "[redacted chat request]" }
func (*ChatRequest) LogValue() slog.Value {
	return slog.StringValue("[redacted chat request]")
}

// DecodeChatRequest reads and validates one bounded JSON object. Unknown
// fields are accepted, duplicate fields and trailing JSON values are rejected,
// model is a bounded opaque string, and stream accepts bool or null. The
// OpenAI-candidate compatibility predicate above retains the legacy bool-only
// boundary while mixed routing may select a connector that represents null.
func DecodeChatRequest(body io.Reader, limit int64) (*ChatRequest, error) {
	if body == nil {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	limit = requestbody.DecoderLimit(limit)
	data, err := readBounded(body, limit)
	if err != nil {
		if errors.Is(err, ErrPayloadTooLarge) {
			return nil, err
		}
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	defer clear(data)

	fields, err := decodeJSONObject(data, maxTopLevelFields)
	if err != nil {
		clearFields(fields)
		return nil, err
	}
	request := &ChatRequest{fields: fields, bodyLimit: limit}
	modelSeen := false
	streamSeen := false
	for _, field := range fields {
		switch field.name {
		case "model":
			modelSeen = true
			if err := json.Unmarshal(field.value, &request.Model); err != nil || !validOpaqueText(request.Model, MaxPlatformModelRunes, true) {
				request.Clear()
				return nil, invalidField("model", "expected a nonempty model name of at most 133 characters without control characters")
			}
		case "stream":
			streamSeen = true
			trimmed := bytes.TrimSpace(field.value)
			if bytes.Equal(trimmed, []byte("null")) {
				request.Stream = false
				continue
			}
			if !bytes.Equal(trimmed, []byte("true")) && !bytes.Equal(trimmed, []byte("false")) {
				request.Clear()
				return nil, invalidField("stream", "expected a boolean or null")
			}
			if err := json.Unmarshal(trimmed, &request.Stream); err != nil {
				request.Clear()
				return nil, invalidField("stream", "expected a boolean or null")
			}
		}
	}
	if !modelSeen {
		request.Clear()
		return nil, invalidField("model", "required field is missing")
	}
	if !streamSeen {
		request.Stream = false
	}
	return finishChatRequest(request)
}

func finishChatRequest(request *ChatRequest) (*ChatRequest, error) {
	if request.Stream {
		for _, field := range request.fields {
			if field.name == "stream_options" {
				merged, ok := withUsageEnabled(field.value)
				clear(merged)
				if !ok {
					request.Clear()
					return nil, invalidField("stream_options", "expected an object or null")
				}
				break
			}
		}
	}
	request.requirements = projectCapabilities(request.fields, request.Stream, nil)
	return request, nil
}

// Clear releases and overwrites the retained request JSON on a best-effort
// basis. The handler calls it after the single-attempt service returns; future
// retry orchestration may retain it only for the duration of those attempts.
func (r *ChatRequest) Clear() {
	if r == nil {
		return
	}
	if r.borrowed {
		*r = ChatRequest{}
		return
	}
	clearFields(r.fields)
	r.fields = nil
	clear(r.excluded)
	r.excluded = nil
	clear(r.requirements.topLevel)
	r.requirements = CapabilityRequirements{}
}

// BorrowForAttempt creates a physical view valid until its prepared source is
// changed or cleared. Field selection and scalar settings are local to the view.
func (r *ChatRequest) BorrowForAttempt() *ChatRequest {
	if r == nil {
		return nil
	}
	view := *r
	view.borrowed = true
	return &view
}

// CloneForAttempt returns an independent protocol snapshot for one physical
// attempt. Silent retry and charity key rotation must never share mutable raw
// field storage: an adapter may clear its clone without changing the caller's
// validated request or a later attempt. The clone retains no shared byte
// slices with r.
func (r *ChatRequest) CloneForAttempt() *ChatRequest {
	if r == nil {
		return nil
	}
	clone := *r
	clone.borrowed = false
	clone.fields = make([]jsonField, len(r.fields))
	clone.excluded = append([]string(nil), r.excluded...)
	clone.requirements.topLevel = append([]string(nil), r.requirements.topLevel...)
	for index, field := range r.fields {
		clone.fields[index].name = field.name
		clone.fields[index].value = append(json.RawMessage(nil), field.value...)
	}
	return &clone
}

// ValidReasoningEffort is the common Chat and Responses reasoning effort vocabulary.
func ValidReasoningEffort(value string) bool {
	switch value {
	case "none", "minimal", "low", "medium", "high", "xhigh", "max":
		return true
	}
	return false
}

func projectCapabilities(fields []jsonField, stream bool, sameMessages *CapabilityRequirements) CapabilityRequirements {
	required := connectorcontract.CapabilitySet(connectorcontract.CapabilityText)
	projection := CapabilityRequirements{topLevel: make([]string, 0, len(fields))}
	for _, field := range fields {
		projection.topLevel = append(projection.topLevel, field.name)
		switch field.name {
		case "model", "messages", "safety_identifier", "stream_options":
		case "stream":
			if stream {
				required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityStream)
			}
		case "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k", "stop", "presence_penalty", "frequency_penalty", "seed", "n", "logprobs", "logit_bias", "response_format":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilitySampling)
		case "tools":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityTools)
			var tools []map[string]json.RawMessage
			if json.Unmarshal(field.value, &tools) == nil {
				for _, tool := range tools {
					if _, ok := tool["cache_control"]; ok {
						required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityPromptCache)
					}
				}
			}
		case "tool_choice":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityToolChoice)
		case "parallel_tool_calls":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityParallelTools)
		case "reasoning_effort":
			if !isJSONNull(field.value) {
				required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityReasoningEffort)
			}
		case "cache_control":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityPromptCache)
		case "store":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityStorage)
		default:
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
		}
		if field.name == "messages" {
			if sameMessages != nil {
				projection.messageCapabilities = sameMessages.messageCapabilities
				projection.continuation = sameMessages.continuation
			} else {
				projection.messageCapabilities = projectMessageCapabilities(field.value, &projection.continuation)
			}
			required |= projection.messageCapabilities
		}
	}
	projection.capabilities = required
	return projection
}

func projectMessageCapabilities(raw json.RawMessage, continuation *messageContinuation) connectorcontract.CapabilitySet {
	continuation.present = true
	var required connectorcontract.CapabilitySet
	var messages []json.RawMessage
	if json.Unmarshal(raw, &messages) != nil {
		continuation.invalid = true
		return connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
	}
	for _, messageRaw := range messages {
		var message map[string]json.RawMessage
		if json.Unmarshal(messageRaw, &message) != nil {
			continuation.invalid = true
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
			continue
		}
		continuation.observe(message)
		var role string
		if json.Unmarshal(message["role"], &role) != nil {
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
		}
		switch role {
		case "system":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilitySystem)
		case "developer":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityDeveloper)
		case "tool":
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityTools)
		case "user", "assistant":
		default:
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
		}
		if _, ok := message["tool_calls"]; ok {
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityTools)
		}
		content := bytes.TrimSpace(message["content"])
		if len(content) == 0 || content[0] != '[' {
			continue
		}
		var blocks []map[string]json.RawMessage
		if json.Unmarshal(content, &blocks) != nil {
			required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
			continue
		}
		for _, block := range blocks {
			if _, ok := block["cache_control"]; ok {
				required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityPromptCache)
			}
			var blockType string
			if json.Unmarshal(block["type"], &blockType) != nil {
				required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
				continue
			}
			switch blockType {
			case "text":
			case "refusal":
				if role != "assistant" {
					required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
				}
			case "image_url":
				required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityImages)
			default:
				required |= connectorcontract.CapabilitySet(connectorcontract.CapabilityUnknownOpenAIFields)
			}
		}
	}
	return required
}

// CharityTextRuneCount counts caller-provided prompt text, including function
// definitions and prior tool-call arguments. It does not count message roles,
// call IDs, media payloads or unrelated request metadata. Counting is based on
// decoded Unicode runes, not tokens, and does not change the forwarded request.
func (r *ChatRequest) CharityTextRuneCount() (int, error) {
	if r == nil {
		return 0, ErrInvalidRequest
	}
	var raw json.RawMessage
	count := 0
	for _, field := range r.fields {
		switch field.name {
		case "messages":
			raw = field.value
		case "tools":
			count += charityToolDefinitionsRunes(field.value)
		case "functions":
			for _, definition := range charityJSONArray(field.value) {
				count += charityFunctionDefinitionRunes(definition)
			}
		}
	}
	if len(raw) == 0 {
		return count, nil
	}
	var messages []json.RawMessage
	if err := json.Unmarshal(raw, &messages); err != nil {
		return 0, invalidField("messages", "expected an array of message objects")
	}
	for messageIndex, messageRaw := range messages {
		var message map[string]json.RawMessage
		if err := json.Unmarshal(messageRaw, &message); err != nil || message == nil {
			return 0, invalidField("messages["+strconv.Itoa(messageIndex)+"]", "expected a message object")
		}
		count += charityFunctionArgumentsRunes(message["function_call"])
		for _, callRaw := range charityJSONArray(message["tool_calls"]) {
			var call map[string]json.RawMessage
			if json.Unmarshal(callRaw, &call) == nil {
				count += charityFunctionArgumentsRunes(call["function"])
			}
		}
		content, ok := message["content"]
		if !ok {
			continue
		}
		var text string
		if err := json.Unmarshal(content, &text); err == nil {
			count += utf8.RuneCountInString(text)
			continue
		}
		var parts []json.RawMessage
		if err := json.Unmarshal(content, &parts); err != nil {
			continue
		}
		for partIndex, partRaw := range parts {
			var part struct {
				Type string `json:"type"`
				Text string `json:"text"`
			}
			if err := json.Unmarshal(partRaw, &part); err != nil {
				return 0, invalidField("messages["+strconv.Itoa(messageIndex)+"].content["+strconv.Itoa(partIndex)+"]", "content block type and text must be strings")
			}
			if part.Type == "text" {
				count += utf8.RuneCountInString(part.Text)
			}
		}
	}
	return count, nil
}

// marshalUpstream replaces the caller's platform model and any forged
// safety_identifier while retaining every other field. It writes a fresh JSON
// object instead of mutating caller bytes in place, so duplicate-key ambiguity
// cannot be reintroduced.
func (r *ChatRequest) marshalUpstream(upstreamModel, safetyIdentifier string) ([]byte, error) {
	return r.marshalUpstreamWithPolicy(upstreamModel, safetyIdentifier, connectorcontract.AttemptPolicy{})
}

func (r *ChatRequest) marshalUpstreamWithPolicy(upstreamModel, safetyIdentifier string, policy connectorcontract.AttemptPolicy) ([]byte, error) {
	if r == nil || !validOpaqueText(upstreamModel, MaxUpstreamModelRunes, true) || !validSafetyIdentifier(safetyIdentifier) {
		return nil, ErrInvalidRequest
	}
	modelJSON, _ := json.Marshal(upstreamModel)
	safetyJSON, _ := json.Marshal(safetyIdentifier)
	policy.ForceStoreFalse = policy.ForceStoreFalse && !r.FieldExcluded("store")

	var out bytes.Buffer
	limit := r.RequestBodyLimit() + (16 << 10)
	out.Grow(min(int(limit), 4096))
	out.WriteByte('{')
	wrote := 0
	safetySeen := false
	storeSeen := false
	storeFieldPresent := false
	if policy.ForceStoreFalse {
		for _, field := range r.fields {
			if field.name == "store" {
				storeFieldPresent = true
				break
			}
		}
	}
	for _, field := range r.fields {
		if field.name == "stream" && isJSONNull(field.value) {
			continue
		}
		if wrote != 0 {
			out.WriteByte(',')
		}
		out.WriteString(strconv.Quote(field.name))
		out.WriteByte(':')
		switch field.name {
		case "model":
			out.Write(modelJSON)
		case "safety_identifier":
			out.Write(safetyJSON)
			safetySeen = true
		case "store":
			if policy.ForceStoreFalse {
				out.WriteString("false")
				storeSeen = true
			} else {
				out.Write(field.value)
			}
		case "stream_options":
			if r.Stream {
				merged, ok := withUsageEnabled(field.value)
				if !ok {
					clear(out.Bytes())
					return nil, ErrInvalidRequest
				}
				out.Write(merged)
				clear(merged)
			} else {
				out.Write(field.value)
			}
		default:
			out.Write(field.value)
		}
		wrote++
		if policy.ForceStoreFalse && field.name == "model" && !storeFieldPresent {
			out.WriteString(`,"store":false`)
			wrote++
			storeSeen = true
		}
		if int64(out.Len()) > limit {
			clear(out.Bytes())
			return nil, ErrPayloadTooLarge
		}
	}
	if !safetySeen && !r.FieldExcluded("safety_identifier") {
		if wrote != 0 {
			out.WriteByte(',')
		}
		out.WriteString(`"safety_identifier":`)
		out.Write(safetyJSON)
		wrote++
	}
	// A valid ChatRequest always has model, so force_store_false inserts store
	// in the model-adjacent branch above. This guard is defensive for a future
	// internal request constructor that might omit model.
	if policy.ForceStoreFalse && !storeSeen {
		if wrote != 0 {
			out.WriteByte(',')
		}
		out.WriteString(`"store":false`)
	}
	if r.Stream && !hasField(r.fields, "stream_options") {
		if wrote != 0 {
			out.WriteByte(',')
		}
		out.WriteString(`"stream_options":{"include_usage":true}`)
	}
	out.WriteByte('}')
	if int64(out.Len()) > limit {
		clear(out.Bytes())
		return nil, ErrPayloadTooLarge
	}
	return out.Bytes(), nil
}

func readBounded(reader io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		clear(data)
		return nil, err
	}
	if int64(len(data)) > limit {
		clear(data)
		return nil, ErrPayloadTooLarge
	}
	return data, nil
}

// decodeJSONObject rejects duplicate decoded keys, non-object roots, invalid
// UTF-8, excessive field counts, and trailing values. Raw field values are
// copied by encoding/json and remain valid after the input buffer is cleared.
func decodeJSONObject(data []byte, maxFields int) ([]jsonField, error) {
	if len(data) == 0 || !utf8.Valid(data) || maxFields < 1 {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	first, err := decoder.Token()
	if err != nil {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	delim, ok := first.(json.Delim)
	if !ok || delim != '{' {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}

	fields := make([]jsonField, 0, min(maxFields, 16))
	seen := make(map[string]struct{}, min(maxFields, 16))
	for decoder.More() {
		if len(fields) == maxFields {
			clearFields(fields)
			return nil, invalidField("body", "too many top-level fields")
		}
		token, err := decoder.Token()
		if err != nil {
			clearFields(fields)
			return nil, invalidField("body", "expected one valid UTF-8 JSON object")
		}
		name, ok := token.(string)
		if !ok || !validFieldName(name) {
			clearFields(fields)
			return nil, invalidField("body", "invalid top-level field name")
		}
		if _, duplicate := seen[name]; duplicate {
			clearFields(fields)
			return nil, invalidField("body", "duplicate top-level field")
		}
		seen[name] = struct{}{}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			clear(value)
			clearFields(fields)
			return nil, invalidField("body", "expected one valid UTF-8 JSON object")
		}
		fields = append(fields, jsonField{name: name, value: value})
	}
	last, err := decoder.Token()
	if err != nil {
		clearFields(fields)
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	if delim, ok := last.(json.Delim); !ok || delim != '}' {
		clearFields(fields)
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		clearFields(fields)
		return nil, invalidField("body", "trailing JSON values are not allowed")
	}
	return fields, nil
}

func withUsageEnabled(raw json.RawMessage) ([]byte, bool) {
	if isJSONNull(raw) {
		return []byte(`{"include_usage":true}`), true
	}
	fields, err := decodeJSONObject(raw, 64)
	if err != nil {
		return nil, false
	}
	defer clearFields(fields)
	var output bytes.Buffer
	output.WriteByte('{')
	wrote := 0
	found := false
	for _, field := range fields {
		if wrote != 0 {
			output.WriteByte(',')
		}
		output.WriteString(strconv.Quote(field.name))
		output.WriteByte(':')
		if field.name == "include_usage" {
			output.WriteString("true")
			found = true
		} else {
			output.Write(field.value)
		}
		wrote++
	}
	if !found {
		if wrote != 0 {
			output.WriteByte(',')
		}
		output.WriteString(`"include_usage":true`)
	}
	output.WriteByte('}')
	return output.Bytes(), true
}

func hasField(fields []jsonField, name string) bool {
	for _, field := range fields {
		if field.name == name {
			return true
		}
	}
	return false
}

func fieldsByName(fields []jsonField) map[string]json.RawMessage {
	result := make(map[string]json.RawMessage, len(fields))
	for _, field := range fields {
		result[field.name] = field.value
	}
	return result
}

func clearFields(fields []jsonField) {
	for i := range fields {
		clear(fields[i].value)
		fields[i].value = nil
	}
}

func validFieldName(value string) bool {
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxFieldNameRunes {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func validOpaqueText(value string, maxRunes int, rejectEdgeSpace bool) bool {
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	if rejectEdgeSpace {
		first, _ := utf8.DecodeRuneInString(value)
		last, _ := utf8.DecodeLastRuneInString(value)
		if unicode.IsSpace(first) || unicode.IsSpace(last) {
			return false
		}
	}
	return true
}

func validSafetyIdentifier(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' {
			continue
		}
		return false
	}
	return true
}
