package openai

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strconv"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/requestbody"
)

const MaxEmbeddingBatch = 2048

// EmbeddingRequest owns one validated protocol snapshot. It never represents
// a chat message or guesses model capabilities from a model name.
type EmbeddingRequest struct {
	borrowed       bool
	bodyLimit      int64
	fields         []jsonField
	excluded       []string
	Model          string
	InputCount     int
	EncodingFormat string
	Dimensions     int
}

// LogicalBody returns a fresh, bounded pre-dispatch object for adaptation.
func (r *EmbeddingRequest) LogicalBody() ([]byte, error) {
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

// TopLevelFields returns an immutable field-name projection for fidelity checks.
func (r *EmbeddingRequest) TopLevelFields() []string {
	if r == nil {
		return nil
	}
	names := make([]string, len(r.fields))
	for i, field := range r.fields {
		names[i] = field.name
	}
	return names
}

func (*EmbeddingRequest) String() string   { return "[redacted embedding request]" }
func (*EmbeddingRequest) GoString() string { return "[redacted embedding request]" }
func (*EmbeddingRequest) LogValue() slog.Value {
	return slog.StringValue("[redacted embedding request]")
}

func DecodeEmbeddingRequest(body io.Reader, limit int64) (*EmbeddingRequest, error) {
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
	if !validateEmbeddingJSON(data) {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	fields, ok := borrowedObjectFields(data)
	if !ok {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	r := &EmbeddingRequest{EncodingFormat: "float", bodyLimit: limit}
	nullStream := -1
	for i, field := range fields {
		switch field.name {
		case "model":
			if json.Unmarshal(field.value, &r.Model) != nil || !validOpaqueText(r.Model, MaxPlatformModelRunes, true) {
				return nil, invalidField("model", "expected a nonempty model name of at most 133 characters without control characters")
			}
		case "input":
			r.InputCount = embeddingInputCount(field.value)
			if r.InputCount == 0 {
				return nil, invalidField("input", "expected a nonempty string, token array, or batch of at most 2048 inputs")
			}
		case "encoding_format":
			if json.Unmarshal(field.value, &r.EncodingFormat) != nil || (r.EncodingFormat != "float" && r.EncodingFormat != "base64") || isJSONNull(field.value) {
				return nil, invalidField("encoding_format", "expected float or base64")
			}
		case "dimensions":
			value, ok := embeddingInteger(field.value)
			if !ok || value == 0 {
				return nil, invalidField("dimensions", "expected a positive integer up to 2147483647")
			}
			r.Dimensions = int(value)
		case "user":
			var value string
			if isJSONNull(field.value) || json.Unmarshal(field.value, &value) != nil || utf8.RuneCountInString(value) > 512 {
				return nil, invalidField("user", "expected a string of at most 512 characters without control characters")
			}
			for _, r := range value {
				if unicode.IsControl(r) {
					return nil, invalidField("user", "expected a string of at most 512 characters without control characters")
				}
			}
		case "stream":
			if isJSONNull(field.value) {
				nullStream = i
			} else if !bytes.Equal(field.value, []byte("false")) {
				return nil, invalidField("stream", "expected false or null")
			}
		}
	}
	if r.InputCount == 0 {
		return nil, invalidField("input", "required field is missing")
	}
	if r.Model == "" {
		return nil, invalidField("model", "required field is missing")
	}
	if nullStream >= 0 {
		fields = slices.Delete(fields, nullStream, nullStream+1)
	}
	r.fields = make([]jsonField, len(fields))
	for i, field := range fields {
		r.fields[i] = jsonField{name: field.name, value: append(json.RawMessage(nil), field.value...)}
	}
	return r, nil
}

func embeddingInteger(raw []byte) (int64, bool) {
	if len(raw) == 0 || len(raw) > 10 {
		return 0, false
	}
	for _, ch := range raw {
		if ch < '0' || ch > '9' {
			return 0, false
		}
	}
	value, err := strconv.ParseInt(string(raw), 10, 32)
	return value, err == nil
}

func embeddingInputCount(raw []byte) int {
	if len(raw) == 0 {
		return 0
	}
	validText := func(value []byte) bool {
		var text string
		return len(value) > 0 && value[0] == '"' && json.Unmarshal(value, &text) == nil && text != ""
	}
	if raw[0] == '"' {
		if validText(raw) {
			return 1
		}
		return 0
	}
	count := 0
	var kind byte
	if !visitJSONArray(raw, func(value []byte) bool {
		if count == 0 {
			kind = value[0]
		}
		count++
		switch kind {
		case '"':
			return count <= MaxEmbeddingBatch && validText(value)
		case '[':
			if count > MaxEmbeddingBatch {
				return false
			}
			tokens := 0
			ok := visitJSONArray(value, func(token []byte) bool {
				tokens++
				_, valid := embeddingInteger(token)
				return valid
			})
			return ok && tokens > 0
		default:
			_, ok := embeddingInteger(value)
			return ok
		}
	}) || count == 0 {
		return 0
	}
	if kind == '"' || kind == '[' {
		return count
	}
	return 1
}

func (r *EmbeddingRequest) Clear() {
	if r == nil {
		return
	}
	if r.borrowed {
		*r = EmbeddingRequest{}
		return
	}
	clearFields(r.fields)
	r.fields = nil
	clear(r.excluded)
	r.excluded = nil
	r.Model, r.EncodingFormat = "", ""
	r.InputCount, r.Dimensions = 0, 0
}

// BorrowForAttempt creates a physical view valid until its prepared source is
// changed or cleared. Field selection and scalar settings are local to the view.
func (r *EmbeddingRequest) BorrowForAttempt() *EmbeddingRequest {
	if r == nil {
		return nil
	}
	view := *r
	view.borrowed = true
	return &view
}

func (r *EmbeddingRequest) CloneForAttempt() *EmbeddingRequest {
	if r == nil {
		return nil
	}
	clone := *r
	clone.borrowed = false
	clone.excluded = append([]string(nil), r.excluded...)
	clone.fields = make([]jsonField, len(r.fields))
	for i, field := range r.fields {
		clone.fields[i] = jsonField{name: field.name, value: append(json.RawMessage(nil), field.value...)}
	}
	return &clone
}

func (r *EmbeddingRequest) RawField(name string) ([]byte, bool) {
	if r != nil {
		for _, field := range r.fields {
			if field.name == name {
				return append([]byte(nil), field.value...), true
			}
		}
	}
	return nil, false
}

func (r *EmbeddingRequest) marshalUpstream(upstreamModel, identifier string) ([]byte, error) {
	if r == nil || len(r.fields) == 0 || !validOpaqueText(upstreamModel, MaxUpstreamModelRunes, true) || !validSafetyIdentifier(identifier) {
		return nil, ErrInvalidRequest
	}
	modelJSON, _ := json.Marshal(upstreamModel)
	defer clear(modelJSON)
	identifierJSON, _ := json.Marshal(identifier)
	defer clear(identifierJSON)
	var out bytes.Buffer
	out.WriteByte('{')
	userSeen := false
	for i, field := range r.fields {
		if i > 0 {
			out.WriteByte(',')
		}
		name, _ := json.Marshal(field.name)
		out.Write(name)
		out.WriteByte(':')
		switch field.name {
		case "model":
			out.Write(modelJSON)
		case "user":
			out.Write(identifierJSON)
			userSeen = true
		case "safety_identifier":
			out.Write(identifierJSON)
		default:
			out.Write(field.value)
		}
	}
	if !userSeen && !r.FieldExcluded("user") {
		out.WriteString(`,"user":`)
		out.Write(identifierJSON)
	}
	out.WriteByte('}')
	if int64(out.Len()) > r.RequestBodyLimit()+(16<<10) {
		clear(out.Bytes())
		return nil, ErrPayloadTooLarge
	}
	return out.Bytes(), nil
}
