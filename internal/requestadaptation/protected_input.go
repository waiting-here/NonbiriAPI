package requestadaptation

import (
	"encoding/json"
	"maps"
	"slices"
	"strconv"
)

// FillProtectedInputs binds operator input only to explicitly protected empty
// strings on replacement edits. A nil input lists the labels for approval.
// Use a stable order independent of Go's map iteration and preserve JSON numbers.
func FillProtectedInputs(raw json.RawMessage, inputs []string) (json.RawMessage, []string, error) {
	patch, err := ParsePatch(raw)
	if err != nil {
		return nil, nil, err
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, nil, ErrInvalid
	}
	var labels []string
	for _, section := range []struct {
		name string
		edit *MapEdit
	}{
		{"fixed_headers", patch.FixedHeaders},
		{"body_defaults", patch.BodyDefaults},
		{"body_forced", patch.BodyForced},
	} {
		if section.edit == nil {
			continue
		}
		for _, key := range slices.Sorted(maps.Keys(section.edit.Values)) {
			edit := section.edit.Values[key]
			if edit.Action != "replace" || edit.SensitivePaths == nil {
				continue
			}
			value, err := decodedValue(edit.Value)
			if err != nil {
				return nil, nil, err
			}
			seen := map[string]bool{}
			for _, path := range *edit.SensitivePaths {
				if seen[path] || len(labels) == MaxSensitiveValues || section.edit == patch.FixedHeaders && path != "" {
					return nil, nil, ErrInvalid
				}
				seen[path] = true
				var input string
				if inputs != nil {
					if len(labels) >= len(inputs) || inputs[len(labels)] == "" {
						return nil, nil, ErrInvalid
					}
					input = inputs[len(labels)]
				}
				value, err = fillProtectedString(value, path, input)
				if err != nil {
					return nil, nil, err
				}
				label := section.name + " · " + strconv.Quote(key)
				if path != "" {
					label += " " + strconv.Quote(path)
				}
				labels = append(labels, label)
			}
			edit.Value, _ = json.Marshal(value)
			section.edit.Values[key] = edit
		}
		body[section.name], _ = json.Marshal(section.edit)
	}
	if len(labels) == 0 || inputs != nil && len(inputs) != len(labels) {
		return nil, nil, ErrInvalid
	}
	if inputs == nil {
		return raw, labels, nil
	}
	out, err := json.Marshal(body)
	return out, labels, err
}

func fillProtectedString(root any, path, input string) (any, error) {
	if path == "" {
		if root != "" {
			return nil, ErrInvalid
		}
		return input, nil
	}
	parts, err := decodePointer(path)
	if err != nil {
		return nil, err
	}
	cur := root
	for i, part := range parts {
		last := i == len(parts)-1
		switch obj := cur.(type) {
		case map[string]any:
			cur = obj[part]
			if last && cur == "" {
				obj[part] = input
			}
		case []any:
			n, err := strconv.Atoi(part)
			if err != nil || n < 0 || n >= len(obj) || strconv.Itoa(n) != part {
				return nil, ErrInvalid
			}
			cur = obj[n]
			if last && cur == "" {
				obj[n] = input
			}
		default:
			return nil, ErrInvalid
		}
	}
	if cur != "" {
		return nil, ErrInvalid
	}
	return root, nil
}
