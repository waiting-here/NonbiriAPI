package openai

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
	"github.com/waiting-here/NonbiriAPI/internal/requestbody"
)

// RequestEnvelope retains bounded ingress JSON before optional parameter
// validation. It exposes no input value to policy lookup or ordinary logging.
type RequestEnvelope struct {
	operation contract.Operation
	bodyLimit int64
	fields    []jsonField
	Model     string
	Stream    bool
}

func (*RequestEnvelope) String() string   { return "[redacted request envelope]" }
func (*RequestEnvelope) GoString() string { return "[redacted request envelope]" }
func (*RequestEnvelope) LogValue() slog.Value {
	return slog.StringValue("[redacted request envelope]")
}

// NormalizeExcludedRequestFields shares protected-field rules with model adaptation.
func NormalizeExcludedRequestFields(fields []string) ([]string, error) {
	result, err := requestadaptation.NormalizeExcludedRequestFields(fields)
	if err != nil {
		return nil, ErrInvalidRequest
	}
	return result, nil
}

// DecodeRequestEnvelope checks the complete JSON boundary and protected
// routing/input fields without interpreting optional business parameters.
// The ordinary operation decoder validates the independently filtered copy.
func DecodeRequestEnvelope(body io.Reader, limit int64, operation contract.Operation) (*RequestEnvelope, error) {
	if body == nil || !operation.Valid() {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	limit = requestbody.DecoderLimit(limit)
	data, err := readBounded(body, limit)
	if err != nil {
		return nil, err
	}
	defer clear(data)
	return InspectRequestEnvelope(data, limit, operation)
}

// InspectRequestEnvelope reads an already bounded ingress buffer. The envelope
// owns its parsed fields, so its lifetime is independent from data.
func InspectRequestEnvelope(data []byte, limit int64, operation contract.Operation) (*RequestEnvelope, error) {
	if !operation.Valid() {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	limit = requestbody.DecoderLimit(limit)
	if int64(len(data)) > limit {
		return nil, ErrPayloadTooLarge
	}
	if operation == contract.OperationEmbeddings && !validateEmbeddingJSON(data) {
		return nil, invalidField("body", "expected one valid UTF-8 JSON object")
	}
	fields, err := decodeJSONObject(data, maxTopLevelFields)
	if err != nil {
		return nil, err
	}
	result := &RequestEnvelope{fields: fields, bodyLimit: limit, operation: operation}
	valid := false
	defer func() {
		if !valid {
			result.Clear()
		}
	}()
	inputSeen := false
	for _, field := range fields {
		raw := bytes.TrimSpace(field.value)
		switch field.name {
		case "model":
			if json.Unmarshal(raw, &result.Model) != nil || !validOpaqueText(result.Model, MaxPlatformModelRunes, true) {
				return nil, invalidField("model", "expected a nonempty model name of at most 133 characters without control characters")
			}
		case "stream":
			if isJSONNull(raw) {
				continue
			}
			if operation == contract.OperationEmbeddings {
				if !bytes.Equal(raw, []byte("false")) {
					return nil, invalidField("stream", "expected false or null")
				}
			} else {
				if !bytes.Equal(raw, []byte("true")) && !bytes.Equal(raw, []byte("false")) || json.Unmarshal(raw, &result.Stream) != nil {
					return nil, invalidField("stream", "expected a boolean or null")
				}
			}
		case "input":
			if operation == contract.OperationEmbeddings {
				if embeddingInputCount(raw) == 0 {
					return nil, invalidField("input", "expected a nonempty string, token array, or batch of at most 2048 inputs")
				}
				inputSeen = true
			}
		case "encoding_format":
			if operation == contract.OperationEmbeddings {
				var value string
				if json.Unmarshal(raw, &value) != nil || value != "float" && value != "base64" {
					return nil, invalidField("encoding_format", "expected float or base64")
				}
			}
		}
	}
	if operation == contract.OperationEmbeddings && !inputSeen {
		return nil, invalidField("input", "required field is missing")
	}
	if result.Model == "" {
		return nil, invalidField("model", "required field is missing")
	}
	if operation == contract.OperationAudioSpeech {
		for _, field := range fields {
			if field.name == "stream_format" {
				result.Stream = bytes.Equal(bytes.TrimSpace(field.value), []byte(`"sse"`))
			}
		}
	}
	valid = true
	return result, nil
}

// TakeChatRequest transfers the validated envelope fields into a chat request.
// The caller must have retained the original field set without exclusions.
func (r *RequestEnvelope) TakeChatRequest() (*ChatRequest, error) {
	if r == nil || r.operation != contract.OperationChatCompletions || r.fields == nil {
		return nil, ErrInvalidRequest
	}
	request := &ChatRequest{fields: r.fields, bodyLimit: r.bodyLimit, Model: r.Model, Stream: r.Stream}
	r.fields = nil
	return finishChatRequest(request)
}

func (r *RequestEnvelope) Clear() {
	if r != nil {
		clearFields(r.fields)
		r.fields, r.Model, r.Stream = nil, "", false
	}
}

// WithoutFields writes a separate JSON object, never the original input.
// The exclusion names must also be attached to the decoded request through
// ExcludeFields so connector-added defaults cannot recreate them.
func (r *RequestEnvelope) WithoutFields(names []string) ([]byte, error) {
	if r == nil || r.Model == "" || len(r.fields) == 0 {
		return nil, ErrInvalidRequest
	}
	fields, err := NormalizeExcludedRequestFields(names)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	out.WriteByte('{')
	wrote := false
	for _, field := range r.fields {
		if excludedField(fields, field.name) {
			continue
		}
		if wrote {
			out.WriteByte(',')
		}
		out.WriteString(strconv.Quote(field.name))
		out.WriteByte(':')
		out.Write(field.value)
		wrote = true
	}
	out.WriteByte('}')
	if int64(out.Len()) > requestbody.DecoderLimit(r.bodyLimit) {
		clear(out.Bytes())
		return nil, ErrPayloadTooLarge
	}
	return out.Bytes(), nil
}

func excludedField(fields []string, name string) bool {
	for _, field := range fields {
		if field == name {
			return true
		}
	}
	return false
}

func excludeRequestFields(fields []jsonField, names []string, borrowed bool) []jsonField {
	if len(names) == 0 {
		return fields
	}
	result := fields[:0]
	if borrowed {
		result = make([]jsonField, 0, len(fields))
	}
	for _, field := range fields {
		if excludedField(names, field.name) {
			if !borrowed {
				clear(field.value)
			}
		} else {
			result = append(result, field)
		}
	}
	if !borrowed {
		clear(fields[len(result):])
	}
	return result
}

func (r *ChatRequest) ExcludeFields(names []string) error {
	if r == nil {
		return ErrInvalidRequest
	}
	fields, err := NormalizeExcludedRequestFields(names)
	if err != nil {
		return err
	}
	r.excluded = fields
	r.fields = excludeRequestFields(r.fields, fields, r.borrowed)
	if len(fields) > 0 {
		r.requirements = projectCapabilities(r.fields, r.Stream, &r.requirements)
	}
	return nil
}

func (r *ChatRequest) FieldExcluded(name string) bool {
	return r != nil && excludedField(r.excluded, name)
}

func (r *EmbeddingRequest) ExcludeFields(names []string) error {
	if r == nil {
		return ErrInvalidRequest
	}
	fields, err := NormalizeExcludedRequestFields(names)
	if err != nil {
		return err
	}
	r.excluded = fields
	r.fields = excludeRequestFields(r.fields, fields, r.borrowed)
	if r.FieldExcluded("dimensions") {
		r.Dimensions = 0
	}
	return nil
}

func (r *EmbeddingRequest) FieldExcluded(name string) bool {
	return r != nil && excludedField(r.excluded, name)
}
