package anthropic

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"hash"
	"io"
	"unicode/utf8"
)

const rollingBase uint64 = 257

// sensitiveGuard retains only keyed fingerprints and rolling windows. It is fed
// both generated wire bytes and decoded text/tool-argument deltas so JSON
// escaping or frame boundaries cannot turn a reflected credential into a
// caller-visible value.
type sensitiveGuard struct {
	fingerprintKey [sha256.Size]byte
	detectors      []*rollingDetector
	matched        bool
}

type rollingDetector struct {
	length      int
	patternHash uint64
	power       uint64
	digest      [sha256.Size]byte
	window      []byte
	position    int
	count       int
	hash        uint64
	hasher      hash.Hash
}

func newSensitiveGuard(materials ...[]byte) *sensitiveGuard {
	guard := &sensitiveGuard{detectors: make([]*rollingDetector, 0, len(materials))}
	keyReady := false
	for _, material := range materials {
		if len(material) == 0 {
			continue
		}
		if !keyReady {
			// This key is short-lived and cleared with the guard. It keeps the
			// exact-match digest scoped to this response without making every
			// candidate window pay the denial-of-service cost of a password KDF.
			if _, err := rand.Read(guard.fingerprintKey[:]); err != nil {
				panic("anthropic connector: credential fingerprint key unavailable")
			}
			keyReady = true
		}
		detector := &rollingDetector{
			length: len(material),
			window: make([]byte, len(material)),
			hasher: hmac.New(sha256.New, guard.fingerprintKey[:]),
			power:  1,
		}
		_, _ = detector.hasher.Write(material)
		sum := detector.hasher.Sum(nil)
		copy(detector.digest[:], sum)
		clear(sum)
		detector.hasher.Reset()
		for index, value := range material {
			detector.patternHash = detector.patternHash*rollingBase + uint64(value)
			if index+1 < len(material) {
				detector.power *= rollingBase
			}
		}
		guard.detectors = append(guard.detectors, detector)
	}
	return guard
}

func (g *sensitiveGuard) Contains(data []byte) bool {
	if g == nil || g.matched {
		return g != nil && g.matched
	}
	for _, value := range data {
		for _, detector := range g.detectors {
			if detector.push(value) {
				g.matched = true
				return true
			}
		}
	}
	return false
}

func (g *sensitiveGuard) clone() *sensitiveGuard {
	clone := &sensitiveGuard{}
	if g == nil {
		return clone
	}
	clone.fingerprintKey = g.fingerprintKey
	clone.detectors = make([]*rollingDetector, 0, len(g.detectors))
	for _, detector := range g.detectors {
		clone.detectors = append(clone.detectors, &rollingDetector{
			length: detector.length, patternHash: detector.patternHash, power: detector.power,
			digest: detector.digest, window: make([]byte, detector.length), hasher: hmac.New(sha256.New, clone.fingerprintKey[:]),
		})
	}
	return clone
}

// ContainsJSONStrings validates a bounded JSON value while scanning every
// decoded object key and string value. Decoding first is essential: credentials
// reflected through quote/backslash, \uXXXX, or surrogate-pair escapes must be
// rejected just like literal plaintext.
func (g *sensitiveGuard) ContainsJSONStrings(raw []byte) (bool, error) {
	if len(raw) == 0 || !utf8.Valid(raw) || validateJSONSurrogateEscapes(raw) != nil {
		return false, ErrInvalidResponse
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	fields := 0
	matched, err := scanSensitiveJSONValue(decoder, g, 0, &fields)
	if err != nil {
		return false, err
	}
	if matched {
		return true, nil
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return false, ErrInvalidResponse
	}
	return matched, nil
}

// ContainsPartialJSONStrings scans decoded string literals inside a truncated
// JSON object fragment so escaped credentials cannot slip through max_tokens
// tool_use truncation.
func (g *sensitiveGuard) ContainsPartialJSONStrings(raw []byte) (bool, error) {
	if len(raw) == 0 || !utf8.Valid(raw) || validateJSONSurrogateEscapes(raw) != nil {
		return false, ErrInvalidResponse
	}
	rawClone := g.clone()
	defer rawClone.Clear()
	if rawClone.Contains(raw) {
		g.matched = true
		return true, nil
	}
	inString := false
	var decoded bytes.Buffer
	flush := func() bool {
		if decoded.Len() == 0 {
			return false
		}
		matched := g.Contains(decoded.Bytes())
		clear(decoded.Bytes())
		decoded.Reset()
		return matched
	}
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if !inString {
			if c == '"' {
				inString = true
			}
			continue
		}
		if c == '"' {
			inString = false
			if flush() {
				return true, nil
			}
			continue
		}
		if c != '\\' {
			decoded.WriteByte(c)
			continue
		}
		if i+1 >= len(raw) {
			break
		}
		switch raw[i+1] {
		case '"', '\\', '/':
			decoded.WriteByte(raw[i+1])
			i++
		case 'b':
			decoded.WriteByte('\b')
			i++
		case 'f':
			decoded.WriteByte('\f')
			i++
		case 'n':
			decoded.WriteByte('\n')
			i++
		case 'r':
			decoded.WriteByte('\r')
			i++
		case 't':
			decoded.WriteByte('\t')
			i++
		case 'u':
			first, ok := parseHexCodeUnit(raw, i+2)
			if !ok {
				return false, ErrInvalidResponse
			}
			if first >= 0xd800 && first <= 0xdbff {
				second, ok := parseHexCodeUnit(raw, i+8)
				if !ok {
					return false, ErrInvalidResponse
				}
				r := 0x10000 + (rune(first-0xd800) << 10) + rune(second-0xdc00)
				decoded.WriteRune(r)
				i += 11
			} else {
				decoded.WriteRune(rune(first))
				i += 5
			}
		default:
			return false, ErrInvalidResponse
		}
	}
	if flush() {
		return true, nil
	}
	return false, nil
}

func scanSensitiveJSONValue(decoder *json.Decoder, guard *sensitiveGuard, depth int, fields *int) (bool, error) {
	if depth > maxJSONDepth {
		return false, ErrInvalidResponse
	}
	token, err := decoder.Token()
	if err != nil {
		return false, ErrInvalidResponse
	}
	if text, ok := token.(string); ok {
		value := []byte(text)
		matched := guard.Contains(value)
		clear(value)
		return matched, nil
	}
	delim, ok := token.(json.Delim)
	if !ok {
		return false, nil
	}
	switch delim {
	case '{':
		seen := make(map[string]struct{})
		for decoder.More() {
			keyToken, err := decoder.Token()
			key, ok := keyToken.(string)
			if err != nil || !ok {
				return false, ErrInvalidResponse
			}
			if _, duplicate := seen[key]; duplicate {
				return false, ErrInvalidResponse
			}
			seen[key] = struct{}{}
			*fields++
			if *fields > maxJSONFields {
				return false, ErrInvalidResponse
			}
			keyBytes := []byte(key)
			matched := guard.Contains(keyBytes)
			clear(keyBytes)
			if matched {
				return true, nil
			}
			matched, err = scanSensitiveJSONValue(decoder, guard, depth+1, fields)
			if err != nil || matched {
				return matched, err
			}
		}
		end, err := decoder.Token()
		if err != nil || end != json.Delim('}') {
			return false, ErrInvalidResponse
		}
	case '[':
		for decoder.More() {
			matched, err := scanSensitiveJSONValue(decoder, guard, depth+1, fields)
			if err != nil || matched {
				return matched, err
			}
		}
		end, err := decoder.Token()
		if err != nil || end != json.Delim(']') {
			return false, ErrInvalidResponse
		}
	default:
		return false, ErrInvalidResponse
	}
	return false, nil
}

func (d *rollingDetector) push(value byte) bool {
	if d.count < d.length {
		d.window[d.position] = value
		d.position = (d.position + 1) % d.length
		d.count++
		d.hash = d.hash*rollingBase + uint64(value)
	} else {
		oldest := d.window[d.position]
		d.window[d.position] = value
		d.position = (d.position + 1) % d.length
		d.hash = (d.hash-uint64(oldest)*d.power)*rollingBase + uint64(value)
	}
	if d.count != d.length || d.hash != d.patternHash {
		return false
	}
	d.hasher.Reset()
	_, _ = d.hasher.Write(d.window[d.position:])
	_, _ = d.hasher.Write(d.window[:d.position])
	sum := d.hasher.Sum(nil)
	matched := hmac.Equal(sum, d.digest[:])
	clear(sum)
	return matched
}

func (g *sensitiveGuard) Clear() {
	if g == nil {
		return
	}
	for _, detector := range g.detectors {
		clear(detector.window)
		detector.window = nil
		detector.hasher.Reset()
		detector.hasher = nil
		clear(detector.digest[:])
	}
	clear(g.fingerprintKey[:])
	g.detectors = nil
	g.matched = false
}
