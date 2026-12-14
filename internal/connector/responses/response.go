package responses

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/connector/openai"
)

type partState struct {
	kind           string
	text           strings.Builder
	annotations    []chatAnnotation
	textDone, done bool
	wrapped        bool
}
type itemState struct {
	id, kind, callID, name       string
	args                         strings.Builder
	toolIndex                    int
	argsObserved, argsDone, done bool
	incomplete                   bool
	parts                        []*partState
	reasoningParts               []*partState
	final                        json.RawMessage
}
type decoder struct {
	includeUsage                                                  bool
	id, model, responseID, finish                                 string
	created, sequence                                             int64
	started, terminal, finished, roleSent, nonReasoning, toolSeen bool
	sentinelSeen                                                  bool
	items                                                         []*itemState
	toolCount                                                     int
	priorTextRunes                                                int64
	reasoningBytes                                                int
	replaySize, replayEnvelope                                    int
	usage                                                         contract.Usage
	continuationID                                                string
}

func NewDecoder(model string, now time.Time, includeUsage bool) chatwire.Decoder {
	return &decoder{id: fmt.Sprintf("chatcmpl-%x", now.UnixNano()), model: model, created: now.Unix(), sequence: -1, includeUsage: includeUsage}
}
func (d *decoder) Clear() {
	for _, item := range d.items {
		clear(item.final)
	}
	*d = decoder{}
}
func (d *decoder) Usage() contract.Usage       { return d.usage }
func (d *decoder) SetContinuationID(id string) { d.continuationID = id }
func (d *decoder) ObserveFailure(raw []byte) {
	root, err := chatwire.Object(raw)
	if err != nil {
		return
	}
	if nested, ok := root["response"]; ok {
		root, err = chatwire.Object(nested)
		if err != nil {
			return
		}
	}
	if value, ok := root["usage"]; ok && !chatwire.Null(value) {
		d.usage = openai.ParseResponseUsage(value)
	}
}
func (d *decoder) JSON(raw []byte) ([]byte, contract.Usage, error) {
	message, finish, usage, err := projectResponse(raw)
	if err != nil {
		return nil, usage, err
	}
	if _, err := bindReasoning(message, d.continuationID); err != nil {
		return nil, usage, err
	}
	out, err := chatwire.Completion(d.id, d.model, d.created, message, finish, usage)
	d.usage = usage
	return out, usage, err
}
func finishReason(root map[string]json.RawMessage, tools bool) (string, error) {
	status, _ := chatwire.String(root["status"])
	switch status {
	case "completed":
		if tools {
			return "tool_calls", nil
		}
		return "stop", nil
	case "incomplete":
		details, err := chatwire.Object(root["incomplete_details"])
		reason, _ := chatwire.String(details["reason"])
		if err != nil {
			return "", chatwire.ErrProtocol
		}
		switch reason {
		case "max_output_tokens":
			return "length", nil
		case "content_filter":
			return "content_filter", nil
		}
	}
	return "", chatwire.ErrProtocol
}
func projectResponse(raw []byte) (map[string]any, string, contract.Usage, error) {
	root, err := chatwire.Object(raw)
	if err != nil {
		return nil, "", contract.Usage{}, err
	}
	usage := openai.ParseResponseUsage(root["usage"])
	if !chatwire.Null(root["error"]) {
		return nil, "", usage, chatwire.ErrProtocol
	}
	var items []json.RawMessage
	if json.Unmarshal(root["output"], &items) != nil || chatwire.Null(root["output"]) || len(items) > 256 {
		return nil, "", usage, chatwire.ErrProtocol
	}
	status, _ := chatwire.String(root["status"])
	allowTruncatedTools := false
	if status == "incomplete" {
		if details, derr := chatwire.Object(root["incomplete_details"]); derr == nil {
			if reason, _ := chatwire.String(details["reason"]); reason == "max_output_tokens" {
				allowTruncatedTools = true
			}
		}
	}
	message, err := projectItemsMode(items, allowTruncatedTools)
	if err != nil {
		return nil, "", usage, err
	}
	_, tools := message["tool_calls"]
	finish, err := finishReason(root, tools)
	if err != nil {
		return nil, "", usage, err
	}
	return message, finish, usage, nil
}
func projectItems(items []json.RawMessage) (map[string]any, error) {
	return projectItemsMode(items, false)
}
func projectItemsMode(items []json.RawMessage, allowTruncatedTools bool) (map[string]any, error) {
	var text, refusal, summary strings.Builder
	var textRunes int64
	var annotations []any
	calls := []any{}
	reasoning := []any{}
	seen := map[string]bool{}
	nonReasoning := false
	toolSeen := false
	for _, raw := range items {
		item, err := chatwire.Object(raw)
		if err != nil {
			return nil, err
		}
		id, ok := chatwire.String(item["id"])
		if !ok || id == "" || len(id) > 512 || seen[id] {
			return nil, chatwire.ErrProtocol
		}
		seen[id] = true
		kind, _ := chatwire.String(item["type"])
		switch kind {
		case "reasoning":
			if nonReasoning || len(reasoning) >= 128 {
				return nil, chatwire.ErrProtocol
			}
			value, body, err := reasoningItem(raw)
			if err != nil {
				return nil, err
			}
			reasoning = append(reasoning, value)
			summary.WriteString(body)
		case "message":
			if toolSeen || !chatwire.Keys(item, "type", "id", "role", "content", "status", "phase") || string(item["role"]) != `"assistant"` || !validItemStatus(item) {
				return nil, chatwire.ErrProtocol
			}
			nonReasoning = true
			if !chatAnswerPhase(item["phase"]) {
				return nil, chatwire.ErrProtocol
			}
			var parts []json.RawMessage
			if json.Unmarshal(item["content"], &parts) != nil || chatwire.Null(item["content"]) {
				return nil, chatwire.ErrProtocol
			}
			for _, raw := range parts {
				kind, value, cits, err := parsePartWithAnnotations(raw, "")
				if err != nil {
					return nil, err
				}
				if kind == "output_text" {
					if len(annotations)+len(cits) > 256 {
						return nil, chatwire.ErrProtocol
					}
					annotations = append(annotations, chatCitationsJSON(cits, textRunes)...)
					textRunes += int64(utf8.RuneCountInString(value))
					text.WriteString(value)
				} else {
					refusal.WriteString(value)
				}
			}
		case "function_call":
			if !chatwire.Keys(item, "type", "id", "call_id", "name", "arguments", "status", "caller", "async", "namespace") || !openai.DirectResponseCall(item) || !validItemStatus(item) || len(calls) >= 128 {
				return nil, chatwire.ErrProtocol
			}
			nonReasoning = true
			toolSeen = true
			callID, ok := chatwire.String(item["call_id"])
			name, _ := chatwire.String(item["name"])
			args, argsOK := chatwire.String(item["arguments"])
			if !ok || callID == "" || len(callID) > 128 || seen["call:"+callID] || !namePattern.MatchString(name) || !argsOK {
				return nil, chatwire.ErrProtocol
			}
			seen["call:"+callID] = true
			itemIncomplete := string(item["status"]) == `"incomplete"`
			if itemIncomplete && !allowTruncatedTools {
				return nil, chatwire.ErrProtocol
			}
			if _, err := chatwire.Object([]byte(args)); err != nil {
				if !allowTruncatedTools || string(item["status"]) == `"completed"` || !openai.IncompleteToolArguments([]byte(args)) {
					return nil, err
				}
			}
			calls = append(calls, map[string]any{"id": callID, "type": "function", "function": map[string]string{"name": name, "arguments": args}})
		default:
			return nil, chatwire.ErrProtocol
		}
	}
	message := map[string]any{"role": "assistant", "content": text.String()}
	if len(annotations) > 0 {
		message["annotations"] = annotations
	}
	if refusal.Len() != 0 {
		message["refusal"] = refusal.String()
	}
	if len(calls) > 0 {
		message["tool_calls"] = calls
		if text.Len() == 0 && len(annotations) == 0 {
			message["content"] = nil
		}
	}
	if summary.Len() != 0 {
		message["reasoning_content"] = summary.String()
	}
	if len(reasoning) > 0 {
		message["extra_content"] = map[string]any{"openai": map[string]any{"reasoning": reasoning}}
	}
	return message, nil
}
func chatAnswerPhase(raw json.RawMessage) bool {
	return chatwire.Null(raw) || string(raw) == `"final_answer"`
}
func validItemStatus(item map[string]json.RawMessage) bool {
	raw, ok := item["status"]
	return !ok || string(raw) == `"completed"` || string(raw) == `"incomplete"`
}

// reasoningKind selects the exact part type of a reasoning item's summary or content array.
// An empty kind selects ordinary message content.
func parsePart(raw []byte, reasoningKind string) (string, string, error) {
	kind, text, _, err := parsePartWithAnnotations(raw, reasoningKind)
	return kind, text, err
}

func parseResponseAnnotation(raw []byte) (chatAnnotation, error) {
	obj, err := chatwire.Object(raw)
	if err != nil || !chatwire.Keys(obj, "type", "url", "title", "start_index", "end_index") || string(obj["type"]) != `"url_citation"` {
		return chatAnnotation{}, chatwire.ErrProtocol
	}
	u, ok := validCitationURL(obj["url"])
	start, startOK := chatwire.Integer(obj["start_index"])
	end, endOK := chatwire.Integer(obj["end_index"])
	if !ok || !startOK || !endOK || start > end {
		return chatAnnotation{}, chatwire.ErrProtocol
	}
	var title *string
	if titleRaw, hasTitle := obj["title"]; hasTitle && !chatwire.Null(titleRaw) {
		t, ok := chatwire.String(titleRaw)
		if !ok || len(t) > 8192 {
			return chatAnnotation{}, chatwire.ErrProtocol
		}
		title = &t
	}
	return chatAnnotation{url: u, title: title, start: start, end: end}, nil
}

func chatCitationsJSON(cits []chatAnnotation, offset int64) []any {
	out := make([]any, 0, len(cits))
	for _, cit := range cits {
		inner := map[string]any{
			"url":         cit.url,
			"start_index": offset + cit.start,
			"end_index":   offset + cit.end,
		}
		if cit.title != nil {
			inner["title"] = *cit.title
		}
		out = append(out, map[string]any{"type": "url_citation", "url_citation": inner})
	}
	return out
}

func parsePartWithAnnotations(raw []byte, reasoningKind string) (string, string, []chatAnnotation, error) {
	part, err := chatwire.Object(raw)
	if err != nil {
		return "", "", nil, err
	}
	kind, _ := chatwire.String(part["type"])
	field := "text"
	var cits []chatAnnotation
	if reasoningKind != "" {
		if kind != reasoningKind || !chatwire.Keys(part, "type", "text") {
			return "", "", nil, chatwire.ErrProtocol
		}
	} else {
		switch kind {
		case "output_text":
			if !chatwire.Keys(part, "type", "text", "annotations", "logprobs") {
				return "", "", nil, chatwire.ErrProtocol
			}
			if rawLP, ok := part["logprobs"]; ok && !chatwire.Null(rawLP) {
				var values []json.RawMessage
				if json.Unmarshal(rawLP, &values) != nil || len(values) > 0 {
					return "", "", nil, chatwire.ErrProtocol
				}
			}
			if rawAnn, ok := part["annotations"]; ok && !chatwire.Null(rawAnn) {
				var values []json.RawMessage
				if json.Unmarshal(rawAnn, &values) != nil || values == nil || len(values) > 256 {
					return "", "", nil, chatwire.ErrProtocol
				}
				for _, v := range values {
					cit, err := parseResponseAnnotation(v)
					if err != nil {
						return "", "", nil, err
					}
					cits = append(cits, cit)
				}
			}
		case "refusal":
			field = "refusal"
			if !chatwire.Keys(part, "type", "refusal") {
				return "", "", nil, chatwire.ErrProtocol
			}
		default:
			return "", "", nil, chatwire.ErrProtocol
		}
	}
	text, ok := chatwire.String(part[field])
	if !ok {
		return "", "", nil, chatwire.ErrProtocol
	}
	textRunes := int64(utf8.RuneCountInString(text))
	for _, cit := range cits {
		if cit.end > textRunes {
			return "", "", nil, chatwire.ErrProtocol
		}
	}
	return kind, text, cits, nil
}
func sameJSON(a, b []byte) bool {
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}
func (d *decoder) Event(name string, raw []byte) ([][]byte, error) {
	if d.terminal && !d.finished && !d.sentinelSeen && (name == "" || name == "message") && bytes.Equal(bytes.TrimSpace(raw), []byte("[DONE]")) {
		d.sentinelSeen = true
		return nil, nil
	}
	root, err := chatwire.Object(raw)
	if err != nil || d.terminal || d.finished {
		return nil, chatwire.ErrProtocol
	}
	kind, ok := chatwire.String(root["type"])
	sequence, seqOK := chatwire.Integer(root["sequence_number"])
	if !ok || name != "" && name != "message" && name != kind || !seqOK || sequence <= d.sequence {
		return nil, chatwire.ErrProtocol
	}
	d.sequence = sequence
	terminalEvent := kind == "response.completed" || kind == "response.incomplete"
	if value, present := root["response_id"]; present {
		id, ok := chatwire.String(value)
		if !ok || !d.started && !terminalEvent || d.started && id != d.responseID {
			return nil, chatwire.ErrProtocol
		}
	}
	var delta map[string]any
	switch kind {
	case "response.created", "response.in_progress":
		response, err := chatwire.Object(root["response"])
		id, ok := chatwire.String(response["id"])
		if err != nil || !ok || id == "" || len(id) > 512 || string(response["status"]) != `"in_progress"` {
			return nil, chatwire.ErrProtocol
		}
		if kind == "response.created" {
			if d.started {
				return nil, chatwire.ErrProtocol
			}
			d.started = true
			d.responseID = id
		} else if !d.started || id != d.responseID {
			return nil, chatwire.ErrProtocol
		}
		return nil, nil
	case "response.completed", "response.incomplete":
		response, err := chatwire.Object(root["response"])
		id, valid := chatwire.String(response["id"])
		eventID, hasID := chatwire.String(root["response_id"])
		if err != nil || !valid || id == "" || len(id) > 512 || d.started && id != d.responseID || hasID && eventID != id {
			return nil, chatwire.ErrProtocol
		}
		output := make([]json.RawMessage, len(d.items))
		for i, item := range d.items {
			if !item.done {
				return nil, chatwire.ErrProtocol
			}
			output[i] = item.final
		}
		completed, err := openai.CompleteResponseTerminal(root["response"], kind, d.responseID, output)
		if err != nil {
			return nil, chatwire.ErrProtocol
		}
		defer clear(completed)
		message, finish, usage, err := projectResponse(completed)
		if err != nil {
			return nil, err
		}
		d.finish = finish
		if finish == "stop" && d.toolCount > 0 {
			d.finish = "tool_calls"
		}
		d.usage = usage
		if len(d.items) == 0 {
			delta, err = d.snapshotDelta(message, 0)
			if err != nil {
				return nil, err
			}
		}
		d.terminal = true
	case "response.output_item.added":
		if !d.started || len(d.items) >= 256 {
			return nil, chatwire.ErrProtocol
		}
		index, ok := chatwire.Integer(root["output_index"])
		item, err := chatwire.Object(root["item"])
		if !ok || index != int64(len(d.items)) || err != nil {
			return nil, chatwire.ErrProtocol
		}
		id, ok := chatwire.String(item["id"])
		itemType, _ := chatwire.String(item["type"])
		if !ok || id == "" || len(id) > 512 {
			return nil, chatwire.ErrProtocol
		}
		for _, existing := range d.items {
			if existing.id == id {
				return nil, chatwire.ErrProtocol
			}
		}
		state := &itemState{id: id, kind: itemType, toolIndex: -1}
		switch itemType {
		case "reasoning":
			if d.nonReasoning || len(d.items) >= 128 {
				return nil, chatwire.ErrProtocol
			}
			var summary []json.RawMessage
			if json.Unmarshal(item["summary"], &summary) != nil || len(summary) > 0 {
				return nil, chatwire.ErrProtocol
			}
			if content := item["content"]; !chatwire.Null(content) && (json.Unmarshal(content, &summary) != nil || len(summary) != 0) {
				return nil, chatwire.ErrProtocol
			}
		case "message":
			if d.toolSeen || string(item["role"]) != `"assistant"` || !chatAnswerPhase(item["phase"]) {
				return nil, chatwire.ErrProtocol
			}
			var content []json.RawMessage
			if json.Unmarshal(item["content"], &content) != nil || len(content) > 0 {
				return nil, chatwire.ErrProtocol
			}
			d.nonReasoning = true
		case "function_call":
			if d.toolCount >= 128 || !openai.DirectResponseCall(item) {
				return nil, chatwire.ErrProtocol
			}
			d.nonReasoning = true
			d.toolSeen = true
			state.callID, ok = chatwire.String(item["call_id"])
			state.name, _ = chatwire.String(item["name"])
			args, argsOK := chatwire.String(item["arguments"])
			if !ok || state.callID == "" || len(state.callID) > 128 || !namePattern.MatchString(state.name) || !argsOK || args != "" {
				return nil, chatwire.ErrProtocol
			}
			for _, existing := range d.items {
				if existing.kind == "function_call" && existing.callID == state.callID {
					return nil, chatwire.ErrProtocol
				}
			}
			state.toolIndex = d.toolCount
			d.toolCount++
			delta = map[string]any{"tool_calls": []any{map[string]any{"index": state.toolIndex, "id": state.callID, "type": "function", "function": map[string]string{"name": state.name, "arguments": ""}}}}
		default:
			return nil, chatwire.ErrProtocol
		}
		d.items = append(d.items, state)
	default:
		if !d.started {
			return nil, chatwire.ErrProtocol
		}
		index, ok := chatwire.Integer(root["output_index"])
		if root["output_index"] == nil && kind == "response.output_item.done" {
			final, err := chatwire.Object(root["item"])
			id, valid := chatwire.String(final["id"])
			if err != nil || !valid {
				return nil, chatwire.ErrProtocol
			}
			index, ok = int64(len(d.items)), true
			open := false
			for i, candidate := range d.items {
				if candidate.id == id {
					index, ok = int64(i), true
					break
				}
				open = open || !candidate.done
			}
			if index == int64(len(d.items)) && open {
				return nil, chatwire.ErrProtocol
			}
		}
		if kind == "response.output_item.done" && ok && index == int64(len(d.items)) {
			delta, err = d.completedItemSnapshot(root["item"])
			if err != nil {
				return nil, err
			}
			break
		}
		if !ok || index >= int64(len(d.items)) {
			return nil, chatwire.ErrProtocol
		}
		item := d.items[index]
		if item.done {
			return nil, chatwire.ErrProtocol
		}
		if kind != "response.output_item.done" {
			id, ok := chatwire.String(root["item_id"])
			if !ok || id != item.id {
				return nil, chatwire.ErrProtocol
			}
		}
		if item.kind == "reasoning" {
			switch kind {
			case "response.reasoning_text.delta", "response.reasoning_text.done",
				"response.content_part.added", "response.content_part.done",
				"response.reasoning_part.added", "response.reasoning_part.done",
				"response.reasoning_summary_part.added", "response.reasoning_summary_part.done",
				"response.reasoning_summary_text.delta", "response.reasoning_summary_text.done":
				delta, err = d.observeReasoningPart(item, kind, root)
				if err != nil {
					return nil, err
				}
				return d.emitDelta(delta)
			}
		}
		switch kind {
		case "response.output_item.done":
			final, err := chatwire.Object(root["item"])
			id, _ := chatwire.String(final["id"])
			if err != nil || id != item.id || string(final["type"]) != fmt.Sprintf("%q", item.kind) {
				return nil, chatwire.ErrProtocol
			}
			isIncomplete := string(final["status"]) == `"incomplete"`
			message, err := projectItemsMode([]json.RawMessage{root["item"]}, isIncomplete)
			if err != nil {
				return nil, err
			}
			if item.kind == "function_call" {
				args, _ := chatwire.String(final["arguments"])
				name, _ := chatwire.String(final["name"])
				callID, _ := chatwire.String(final["call_id"])
				if name != item.name || callID != item.callID {
					return nil, chatwire.ErrProtocol
				}
				if !item.argsObserved && !item.argsDone {
					if args != "" {
						delta = item.argumentsDelta(args)
					}
				} else if isIncomplete {
					if args != item.args.String() {
						return nil, chatwire.ErrProtocol
					}
				} else if !item.argsDone || args != item.args.String() {
					return nil, chatwire.ErrProtocol
				}
				item.incomplete = isIncomplete
			} else if item.kind == "reasoning" {
				if !finalPartsMatch(final["summary"], item.parts, "summary_text") ||
					!finalPartsMatch(final["content"], item.reasoningParts, "reasoning_text") {
					return nil, chatwire.ErrProtocol
				}
				for _, part := range item.parts {
					if part.text.Len() > 0 {
						delete(message, "reasoning_content") // summary deltas were already emitted
						break
					}
				}
				delta, err = d.snapshotDelta(message, 0)
			} else if len(item.parts) == 0 {
				if d.priorTextRunes > 0 {
					shiftMessageAnnotations(message, d.priorTextRunes)
				}
				if msgText, ok := message["content"].(string); ok {
					d.priorTextRunes += int64(utf8.RuneCountInString(msgText))
				}
				delta, err = d.snapshotDelta(message, 0)
			} else if !finalPartsMatch(final["content"], item.parts, "") {
				return nil, chatwire.ErrProtocol
			} else {
				for _, p := range item.parts {
					if p.kind == "output_text" {
						d.priorTextRunes += int64(utf8.RuneCountInString(p.text.String()))
					}
				}
			}
			if err != nil {
				return nil, err
			}
			item.done = true
			item.final = append([]byte(nil), root["item"]...)
		case "response.function_call_arguments.delta", "response.function_call_arguments.done":
			if item.kind != "function_call" || item.argsDone {
				return nil, chatwire.ErrProtocol
			}
			if kind == "response.function_call_arguments.delta" {
				value, ok := chatwire.String(root["delta"])
				if !ok {
					return nil, chatwire.ErrProtocol
				}
				item.argsObserved = true
				item.args.WriteString(value)
				delta = item.argumentsDelta(value)
			} else {
				value, ok := chatwire.String(root["arguments"])
				if !ok || item.argsObserved && value != item.args.String() {
					return nil, chatwire.ErrProtocol
				}
				if !item.argsObserved && value != "" {
					delta = item.argumentsDelta(value)
					item.args.WriteString(value)
				}
				item.argsDone = true
			}
		case "response.content_part.added":
			if item.kind != "message" {
				return nil, chatwire.ErrProtocol
			}
			partIndex, ok := chatwire.Integer(root["content_index"])
			kind, text, cits, err := parsePartWithAnnotations(root["part"], "")
			if !ok || partIndex != int64(len(item.parts)) || err != nil || text != "" || len(cits) != 0 {
				return nil, chatwire.ErrProtocol
			}
			item.parts = append(item.parts, &partState{kind: kind})
		case "response.output_text.annotation.added":
			if item.kind != "message" {
				return nil, chatwire.ErrProtocol
			}
			partIndex, ok := chatwire.Integer(root["content_index"])
			annIndex, annOK := chatwire.Integer(root["annotation_index"])
			if !ok || !annOK || partIndex >= int64(len(item.parts)) {
				return nil, chatwire.ErrProtocol
			}
			part := item.parts[partIndex]
			if part.done || part.kind != "output_text" || annIndex != int64(len(part.annotations)) || len(part.annotations) >= 256 {
				return nil, chatwire.ErrProtocol
			}
			cit, err := parseResponseAnnotation(root["annotation"])
			if err != nil {
				return nil, err
			}
			part.annotations = append(part.annotations, cit)
		case "response.output_text.delta", "response.output_text.done", "response.refusal.delta", "response.refusal.done", "response.content_part.done":
			if item.kind != "message" {
				return nil, chatwire.ErrProtocol
			}
			partIndex, ok := chatwire.Integer(root["content_index"])
			if !ok || partIndex >= int64(len(item.parts)) {
				return nil, chatwire.ErrProtocol
			}
			part := item.parts[partIndex]
			if part.done {
				return nil, chatwire.ErrProtocol
			}
			switch kind {
			case "response.content_part.done":
				partKind, text, cits, err := parsePartWithAnnotations(root["part"], "")
				if err != nil || partKind != part.kind || text != part.text.String() || !part.textDone {
					return nil, chatwire.ErrProtocol
				}
				if len(part.annotations) > 0 && len(cits) > 0 && !reflect.DeepEqual(part.annotations, cits) {
					return nil, chatwire.ErrProtocol
				}
				if len(part.annotations) == 0 && len(cits) > 0 {
					part.annotations = cits
				}
				textRunes := int64(utf8.RuneCountInString(text))
				for _, cit := range part.annotations {
					if cit.end > textRunes {
						return nil, chatwire.ErrProtocol
					}
				}
				if len(part.annotations) > 0 {
					offset := d.priorTextRunes
					for p := 0; p < int(partIndex); p++ {
						if item.parts[p].kind == "output_text" {
							offset += int64(utf8.RuneCountInString(item.parts[p].text.String()))
						}
					}
					delta = map[string]any{"annotations": chatCitationsJSON(part.annotations, offset)}
				}
				part.done = true
			default:
				want, field := "output_text", "content"
				if kind == "response.refusal.delta" || kind == "response.refusal.done" {
					want = "refusal"
					field = "refusal"
				}
				if part.kind != want || part.textDone {
					return nil, chatwire.ErrProtocol
				}
				isDelta := kind == "response.output_text.delta" || kind == "response.refusal.delta"
				key := "text"
				if want == "refusal" {
					key = "refusal"
				}
				if isDelta {
					key = "delta"
				}
				value, ok := chatwire.String(root[key])
				if !ok {
					return nil, chatwire.ErrProtocol
				}
				if isDelta {
					part.text.WriteString(value)
					delta = map[string]any{field: value}
				} else {
					if part.text.Len() == 0 && value != "" {
						part.text.WriteString(value)
						delta = map[string]any{field: value}
					} else if value != part.text.String() {
						return nil, chatwire.ErrProtocol
					}
					part.textDone = true
				}
			}
		default:
			return nil, chatwire.ErrProtocol
		}
	}
	return d.emitDelta(delta)
}

func (d *decoder) emitDelta(delta map[string]any) ([][]byte, error) {
	if len(delta) == 0 {
		return nil, nil
	}
	// Replay material can repeat the readable text inside a complete reasoning item.
	// Keep the two in separate SSE lines so a valid source frame does not double in size.
	if extra, ok := delta["extra_content"]; ok && len(delta) > 1 {
		delete(delta, "extra_content")
		first, err := d.emitDelta(delta)
		if err != nil {
			return nil, err
		}
		last, err := d.emitDelta(map[string]any{"extra_content": extra})
		return append(first, last...), err
	}
	if !d.roleSent {
		delta["role"] = "assistant"
		d.roleSent = true
	}
	frame, err := chatwire.Chunk(d.id, d.model, d.created, delta, "", contract.Usage{})
	if err != nil {
		return nil, err
	}
	return [][]byte{frame}, nil
}
func (d *decoder) Finish() ([][]byte, error) {
	if !d.terminal || d.finished {
		return nil, chatwire.ErrProtocol
	}
	d.finished = true
	delta := map[string]any{}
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
