package requestattempt

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/requestbody"
)

// RejectionDetail contains server-authored checks, never caller values.
type RejectionDetail struct {
	ParameterSource string `json:"parameter_source,omitempty"`
	Field           string `json:"field"`
	Reason          string `json:"reason"`
	Suggestion      string `json:"suggestion,omitempty"`
}

var rejectionFieldsAllowed = map[string]bool{
	"headers":                 true,
	"reasoning":               true,
	"reasoning.effort":        true,
	"include":                 true,
	"truncation":              true,
	"metadata":                true,
	"max_output_tokens":       true,
	"text":                    true,
	"text.format":             true,
	"instructions":            true,
	"extra_content.google":    true,
	"extra_content.openai":    true,
	"thinking":                true,
	"thinking.type":           true,
	"thinking.display":        true,
	"thinking.budget_tokens":  true,
	"extra_content.anthropic": true,
	"extra_content.gateway":   true,
	"tools":                   true,
	"tool_calls":              true,
	"tool_call_id":            true,
	"response_format":         true,
	"parallel_tool_calls":     true,
	"prompt_cache_key":        true,
	"prompt_cache_retention":  true,
	"flatten_tool_calls":      true,
	"native_extensions":       true,
	"content":                 true,
	"image_url":               true,
	"extra_content":           true,
	"reasoning_content":       true,
	"refusal":                 true,
	"messages[].role":         true,
	"messages[].tool_calls":   true,
	"messages[].tool_call_id": true,
	"questions":               true,
	"safety_identifier":       true,
	"size":                    true,
	"quality":                 true,
	"background":              true,
	"output_format":           true,
	"output_compression":      true,
	"moderation":              true,
	"prompt":                  true,
	"instruction":             true,
	"documents":               true,
	"top_n":                   true,
	"file":                    true,
	"audio":                   true,
	"language":                true,
	"timestamp_granularities": true,
	"stream_format":           true,
	"search_domain_filter":    true,

	"messages[]": true, "messages[].content[]": true,
	"cache_control": true, "tools[].cache_control": true, "messages[].content[].cache_control": true, "providerOptions.anthropic.cacheControl": true,
	"request":                          true,
	"query":                            true,
	"Content-Type":                     true,
	"Content-Encoding":                 true,
	"body":                             true,
	"model":                            true,
	"stream":                           true,
	"stream_options":                   true,
	"input":                            true,
	"encoding_format":                  true,
	"dimensions":                       true,
	"user":                             true,
	"messages":                         true,
	"reasoning_effort":                 true,
	"store":                            true,
	"max_completion_tokens/max_tokens": true,
	"max_completion_tokens":            true,
	"max_tokens":                       true,
	"tool_choice":                      true,
	"temperature":                      true,
	"top_p":                            true,
	"top_k":                            true,
	"presence_penalty":                 true,
	"frequency_penalty":                true,
	"seed":                             true,
	"stop":                             true,
	"logprobs":                         true,
	"logit_bias":                       true,
	"top_logprobs":                     true,
	"service_tier":                     true,
	"verbosity":                        true,
	"modalities":                       true,
	"prediction":                       true,
	"web_search_options":               true,
	"n":                                true,
	"request controls":                 true,
	"messages[role=tool].content":      true,
	"messages[role=tool].name":         true,
	"messages[role=tool].content[].cache_control": true,
	"messages[].thoughtSignature":                 true,
	"messages[].tool_calls[].signature":           true,
}

var rejectionReasonsAllowed = map[string]bool{
	"expected a number from -2 to 2":                                                  true,
	"expected 1 to 4096 messages":                                                     true,
	"message attribute cannot be preserved by Gemini":                                 true,
	"the native message cannot represent a participant name":                          true,
	"message contains an unsupported attribute":                                       true,
	"expected a supported message role":                                               true,
	"tool results must follow their assistant call before the next turn":              true,
	"Gemini accepts system and developer instructions only before conversation turns": true,
	"message attribute is not valid for this role":                                    true,
	"tool result must match an unanswered tool call":                                  true,
	"tool result content must be a string":                                            true,
	"assistant reasoning content must be a string":                                    true,
	"invalid Google continuation metadata":                                            true,
	"conflicting Google thought signatures":                                           true,
	"thought signature has no matching message part":                                  true,
	"expected an array of up to 128 function calls":                                   true,
	"expected a function call with supported attributes":                              true,
	"expected a unique nonempty tool call ID of at most 128 bytes":                    true,
	"expected a function object containing name and arguments":                        true,
	"expected a supported function name":                                              true,
	"function arguments must be a JSON object encoded as a string":                    true,
	"Google continuation parts do not match the assistant history":                    true,
	"a conversation turn needs content or an assistant tool call":                     true,
	"assistant tool calls are missing one or more results":                            true,
	"at least one conversation turn must follow the instructions":                     true,
	"expected text or an array of supported content blocks":                           true,
	"expected a content block object":                                                 true,
	"content block contains an unsupported attribute":                                 true,
	"text block must contain a string":                                                true,
	"unsupported Gemini content block type":                                           true,
	"image content requires a user message":                                           true,
	"expected an image URL object containing url and optional detail":                 true,
	"Gemini image detail must be auto or omitted":                                     true,
	"Gemini requires an inline base64 PNG, JPEG, GIF or WebP image":                   true,
	"reasoning effort conflicts with native thinking settings":                        true,
	"sampling parameter is not supported by this model":                               true,
	"expected a number from -2 inclusive to 2 exclusive":                              true,
	"expected a signed 32-bit integer":                                                true,
	"native thinking setting is not supported by this model":                          true,

	"tool thinking requires the original signed content blocks":                                                 true,
	"expected a supported thinking configuration":                                                               true,
	"expected summarized, omitted, or updates":                                                                  true,
	"this model uses adaptive thinking and does not support a manual budget":                                    true,
	"manual thinking requires auto or none tool choice":                                                         true,
	"manual thinking requires an integer budget of at least 1024":                                               true,
	"the thinking budget must be below max_tokens without supported interleaved thinking":                       true,
	"this thinking mode does not accept a manual budget":                                                        true,
	"this model requires manual thinking with a budget":                                                         true,
	"this model does not support forced tool use":                                                               true,
	"unsupported thinking mode":                                                                                 true,
	"expected supported continuation parts and metadata":                                                        true,
	"continuation parts must match the assistant message":                                                       true,
	"provider continuation requires the original permitted model connection":                                    true,
	"no usable model resource is available for this request":                                                    true,
	"shared model resources are temporarily at capacity":                                                        true,
	"expected valid and consistent output-token limits":                                                         true,
	"Gateway image generation does not support streaming":                                                       true,
	"Gateway images require b64_json":                                                                           true,
	"Responses fields cannot be represented by the selected Chat protocol":                                      true,
	"Responses input cannot be represented as complete Chat messages":                                           true,
	"System One option headers require a single true value; images and box questions require the images opt-in": true,
	"a nonempty prompt is required":                                                                             true,
	"a query and 1 to 1000 documents are required":                                                              true,
	"a query is required":                           true,
	"a required inference field cannot be excluded": true,
	"a text prompt is required":                     true,
	"an uploaded audio file is required":            true,
	"decisions do not support streaming":            true,
	"dimensions require Gateway v4":                 true,
	"duplicate multipart field":                     true,
	"expected 1 to 1000 documents":                  true,
	"expected 1 to 400 predicate, choice, or score questions within request limits": true,
	"expected a Gateway embedding request":                                          true,
	"expected a Gateway endpoint":                                                   true,
	"expected a count no larger than documents":                                     true,
	"expected a nonempty message array with matching tool calls":                    true,
	"expected a nonempty query":                                                     true,
	"expected a nonempty string":                                                    true,
	"expected a number":                                                             true,
	"expected a number within the supported sampling range":                         true,
	"expected a positive count no larger than documents":                            true,
	"expected a safely representable integer":                                       true,
	"expected a string of at most 128 characters or null":                           true,
	"expected a string of at most 64 characters or null":                            true,
	"expected a string without control characters":                                  true,
	"expected a supported tool choice":                                              true,
	"expected a valid model name":                                                   true,
	"expected an array of supported function tools":                                 true,
	"expected an image count from 1 to 10":                                          true,
	"expected an image generation request":                                          true,
	"expected an integer from 1 to 128":                                             true,
	"expected an integer in the supported range":                                    true,
	"expected audio or sse":                                                         true,
	"expected false for this connector":                                             true,
	"expected inline text or input items":                                           true,
	"expected multipart/form-data with a boundary":                                  true,
	"expected one JSON object":                                                      true,
	"expected only include_usage with a boolean value":                              true,
	"expected strings or document objects":                                          true,
	"expected supported messages or matching tool history with at most 128 images":  true,
	"expected supported stop sequences":                                             true,
	"expected text, tokens, or a nonempty batch":                                    true,
	"expected the integer 1":                                                        true,
	"expected two positive integers separated by x":                                 true,
	"expected two positive integers separated by :":                                 true,
	"field cannot be represented by this connector":                                 true,
	"inline image URLs or uploaded image parts are required":                        true,
	"inline input is required":                                                      true,
	"invalid System One request field":                                              true,
	"invalid multipart body":                                                        true,
	"invalid multipart field":                                                       true,
	"invalid number of uploaded files":                                              true,
	"invalid upload":                                                                true,
	"invalid upload content type":                                                   true,
	"mixed text and object documents cannot be represented":                         true,
	"model does not support this request type":                                      true,
	"moderations do not support streaming":                                          true,
	"multipart text fields must be UTF-8":                                           true,
	"native extension conflicts with translated input":                              true,
	"only rerank is supported by this entry point":                                  true,
	"only text embedding inputs are supported":                                      true,
	"persistent and background requests are not supported":                          true,
	"persistent resource references are not supported":                              true,
	"request validation failed without a recorded field":                            true,
	"rerank does not support streaming":                                             true,
	"rerank field is not supported by the selected protocol":                        true,
	"stored prompt references are not supported":                                    true,
	"text input and a built-in voice name are required":                             true,
	"text or image input is required":                                               true,
	"the first multipart part must contain the JSON request":                        true,
	"the selected protocol requires text documents":                                 true,
	"this operation does not support streaming":                                     true,
	"too many completion results":                                                   true,
	"tool flattening is unavailable for Responses conversion":                       true,
	"tools requiring hosted resources are not supported":                            true,
	"translations do not support streaming":                                         true,
	"unsupported Gateway image field":                                               true,
	"unsupported Gateway rerank field":                                              true,
	"unsupported audio upload field":                                                true,
	"unsupported cache options":                                                     true,
	"unsupported decisions field":                                                   true,
	"unsupported embedding field":                                                   true,
	"unsupported image upload field":                                                true,
	"unsupported message role or content":                                           true,
	"use only one result count field":                                               true,
	"variations do not support streaming":                                           true,

	"expected an array of message objects":        true,
	"expected a message object":                   true,
	"content block type and text must be strings": true,

	"expected an ephemeral cache marker":                     true,
	"cache lifetime must be 5m or 1h":                        true,
	"cache mapping is not enabled for this model":            true,
	"duplicate cache controls":                               true,
	"no eligible cache block":                                true,
	"final cache block has a conflicting lifetime":           true,
	"at most four cache breakpoints are allowed":             true,
	"1h cache breakpoints must precede 5m cache breakpoints": true,

	"messages could not be restored from flattened tool calls":  true,
	"messages do not match the configured role policy":          true,
	"no connector supports the required request features":       true,
	"request adaptation contains an unsupported field or value": true,

	"query parameters are not supported":                                                  true,
	"expected application/json with optional UTF-8 charset":                               true,
	"content encoding is not supported":                                                   true,
	"request body could not be read":                                                      true,
	"request body exceeds the configured limit":                                           true,
	"expected one valid UTF-8 JSON object":                                                true,
	"too many top-level fields":                                                           true,
	"invalid top-level field name":                                                        true,
	"duplicate top-level field":                                                           true,
	"trailing JSON values are not allowed":                                                true,
	"required field is missing":                                                           true,
	"expected a nonempty model name of at most 133 characters without control characters": true,
	"expected a boolean or null":                                                          true,
	"expected false or null":                                                              true,
	"expected false; embeddings do not support streaming":                                 true,
	"expected a nonempty string, token array, or batch of at most 2048 inputs":            true,
	"expected float or base64":                                                            true,
	"expected a positive integer up to 2147483647":                                        true,
	"expected a string of at most 512 characters without control characters":              true,
	"expected an object or null":                                                          true,
	"GET model discovery does not accept a request body":                                  true,
	"model identity is invalid or ambiguous":                                              true,
	"model was not found or is unavailable":                                               true,
	"account level does not allow this model":                                             true,
	"unsupported operation":                                                               true,
	"unsupported request feature or unknown field":                                        true,
	"request cannot be represented by this connector":                                     true,
	"output budget exceeds the configured model limit":                                    true,
	"unsupported effort value":                                                            true,
	"effort is not enabled for this model":                                                true,
	"expected a boolean":                                                                  true,
	"only false is allowed by the configured omission policy":                             true,
	"storage control is not verified for this model":                                      true,
	"unsupported top-level field":                                                         true,
	"expected an integer from 1 to 2147483647":                                            true,
	"conflicting output budgets":                                                          true,
	"native extension conflicts with translated controls":                                 true,
	"configured provider cannot require a tool call":                                      true,
	"configured provider requires a value from 0 to 1":                                    true,
	"configured provider omits top_p when temperature is present":                         true,
	"configured provider would omit this field":                                           true,
	"expected text or text blocks":                                                        true,
	"only text blocks are supported":                                                      true,
	"an intermediate tool-result cache position cannot be represented":                    true,
	"OpenAI key storage policy is incompatible with this connector":                       true,
	"stream options cannot be converted":                                                  true,
	"role cannot be passed through to this connector":                                     true,
	"expected a nonempty opaque signature":                                                true,
	"expected a nonempty opaque thought signature":                                        true,
	"expected a boolean strict setting":                                                   true,
	"strict schema enforcement is not verified for this model":                            true,
	"developer role requires role_policy conversion for this connector":                   true,
	"expected a string tool name":                                                         true,
	"tool result name does not match paired tool call":                                    true,

	string(AdmissionRPM):          true,
	string(AdmissionConcurrency):  true,
	string(AdmissionBoth):         true,
	string(AdmissionQueueFull):    true,
	string(AdmissionQueueTimeout): true,
	string(AdmissionBudget):       true,
	string(AdmissionCooldown):     true,
	string(AdmissionMixed):        true,
	string(AdmissionRouting):      true,
	string(AdmissionQuotaStore):   true,
	string(AdmissionLedgerBusy):   true,
	string(AdmissionLedgerSpace):  true,
}

func NewDetail(field, reason string) *RejectionDetail {
	if !rejectionReasonsAllowed[reason] && !validContentLengthReason(reason) {
		return nil
	}
	if !validRejectionField(field) {
		field = "request"
	}
	return &RejectionDetail{Field: field, Reason: reason, Suggestion: rejectionSuggestion(field, reason)}
}

// TopLevelField identifies a known API field or its one-based position without
// retaining arbitrary caller-controlled names, which can contain secrets.
func TopLevelField(name string, position int) string {
	if rejectionFieldsAllowed[name] {
		return name
	}
	if position >= 1 && position <= 1024 {
		return fmt.Sprintf("request.fields[%d]", position)
	}
	return "request"
}

// Indexed message fields consist only of canonical zero-based indices and
// fixed protocol keys. No caller-supplied object member names are retained.
func validRejectionField(field string) bool {
	if rejectionFieldsAllowed[field] || validTopLevelPosition(field) {
		return true
	}
	suffix, ok := indexedFieldSuffix(field, "messages[", 4096)
	if !ok {
		return false
	}
	switch suffix {
	case "", ".role", ".content", ".name", ".refusal", ".audio", ".annotations", ".function_call", ".tool_calls", ".tool_call_id", ".reasoning_content", ".extra_content", ".thoughtSignature", ".extra_content.google.thoughtSignature", ".extra_content.google.thought_signature":
		return true
	}
	if sub, ok := indexedFieldSuffix(suffix, ".tool_calls[", 128); ok {
		switch sub {
		case "", ".type", ".id", ".function", ".function.name", ".function.arguments", ".extra_content", ".signature", ".extra_content.google.thoughtSignature", ".extra_content.google.thought_signature":
			return true
		}
	}
	// Even the shortest JSON array item and its separator consume two bytes.
	if sub, ok := indexedFieldSuffix(suffix, ".content[", int(requestbody.MaximumBytes/2)); ok {
		switch sub {
		case "", ".type", ".text", ".image_url", ".image_url.url", ".image_url.detail":
			return true
		}
	}
	return false
}

func indexedFieldSuffix(field, prefix string, limit int) (string, bool) {
	raw, ok := strings.CutPrefix(field, prefix)
	if !ok {
		return "", false
	}
	digits, suffix, ok := strings.Cut(raw, "]")
	if !ok || len(digits) == 0 || len(digits) > 8 {
		return "", false
	}
	index, err := strconv.Atoi(digits)
	return suffix, err == nil && index >= 0 && index < limit && digits == strconv.Itoa(index)
}

func validTopLevelPosition(field string) bool {
	var position int
	n, err := fmt.Sscanf(field, "request.fields[%d]", &position)
	return err == nil && n == 1 && position >= 1 && position <= 1024 && field == fmt.Sprintf("request.fields[%d]", position)
}
func Detail(ctx context.Context, detail *RejectionDetail) {
	if detail == nil {
		return
	}
	safe := NormalizeDetail(detail)
	if safe == nil {
		return
	}
	if a := get(ctx); a != nil {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.fact.Detail = safe
	}
}
func EncodeDetail(detail *RejectionDetail) string {
	if detail == nil {
		return ""
	}
	safe := NormalizeDetail(detail)
	if safe == nil {
		return ""
	}
	data, _ := json.Marshal(safe)
	return string(data)
}
func DecodeDetail(data string) *RejectionDetail {
	if len(data) > 512 {
		return nil
	}
	var detail RejectionDetail
	if json.Unmarshal([]byte(data), &detail) != nil {
		if validContentLengthReason(data) {
			return NewDetail("messages", data)
		}
		return nil
	}
	return NormalizeDetail(&detail)
}

func validContentLengthReason(reason string) bool {
	var actual, minimum int
	n, err := fmt.Sscanf(reason, "content has %d characters; minimum is %d", &actual, &minimum)
	return err == nil && n == 2 && actual >= 0 && actual < minimum && minimum <= 1<<20 && reason == fmt.Sprintf("content has %d characters; minimum is %d", actual, minimum)
}
