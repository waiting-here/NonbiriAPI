package gateway

import (
	"bytes"
	"encoding/json"
	"strconv"
)

// Complete JSON strings take the ordinary strict path. A producer slicing a
// JavaScript string may leave a UTF-16 code unit at either edge of a delta.
func parseStreamPart(raw []byte, containsSecret func([]byte) bool) (object, rune, rune, error) {
	part, err := parseObject(raw)
	if err == nil || !bytes.Contains(raw, []byte("\\u")) {
		return part, 0, 0, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return nil, 0, 0, errResponse
	}
	for dec.More() {
		key, err := dec.Token()
		var value json.RawMessage
		if err != nil || dec.Decode(&value) != nil {
			break
		}
		if key != "delta" {
			continue
		}
		if len(value) < 8 || value[0] != '"' || value[len(value)-1] != '"' {
			break
		}
		body := value[1 : len(value)-1]
		var low, high rune
		if n := surrogateEscape(body[:6]); n >= 0xdc00 && n <= 0xdfff {
			low, body = n, body[6:]
		}
		if len(body) >= 6 {
			end := len(body) - 6
			if n := surrogateEscape(body[end:]); n >= 0xd800 && n <= 0xdbff {
				// A doubled backslash spells literal text, not a Unicode escape.
				i := end
				for i > 0 && body[i-1] == '\\' {
					i--
				}
				if (end-i)%2 == 0 {
					high, body = n, body[:end]
				}
			}
		}
		if low == 0 && high == 0 || containsSecret != nil && containsSecret(value) {
			break
		}
		// Validate the original object, including duplicate names and all other
		// strings, with only the identified edge escapes removed.
		end := int(dec.InputOffset())
		start := end - len(value)
		fixed := make([]byte, 0, len(raw))
		fixed = append(fixed, raw[:start+1]...)
		fixed = append(fixed, body...)
		fixed = append(fixed, raw[end-1:]...)
		part, err = parseObject(fixed)
		clear(fixed)
		kind, _ := text(part["type"])
		if err != nil || (kind != "text-delta" && kind != "reasoning-delta") {
			break
		}
		return part, low, high, nil
	}
	return nil, 0, 0, errResponse
}

func surrogateEscape(raw []byte) rune {
	if raw[0] != '\\' || raw[1] != 'u' {
		return 0
	}
	code, err := strconv.ParseUint(string(raw[2:]), 16, 16)
	if err != nil {
		return 0
	}
	return rune(code)
}
