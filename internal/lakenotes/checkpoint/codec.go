// Package checkpoint handles the binary64 JSON representation of lake casts.
package checkpoint

import (
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

// The checkpoint has the public cast's JSON shape but stores its floats as
// little-endian binary64 strings. Read the tags once for the fixed cast types.
type checkpointField struct {
	name     string
	key      string
	index    int
	optional bool
}

var checkpointFields = func() map[reflect.Type][]checkpointField {
	objects := make(map[reflect.Type][]checkpointField)
	var collect func(reflect.Type)
	collect = func(t reflect.Type) {
		if t.Kind() == reflect.Pointer {
			t = t.Elem()
		}
		if t.Kind() != reflect.Struct || objects[t] != nil {
			return
		}
		fields := make([]checkpointField, t.NumField())
		objects[t] = fields
		for i := range fields {
			f := t.Field(i)
			name, option, _ := strings.Cut(f.Tag.Get("json"), ",")
			key, _ := json.Marshal(name)
			fields[i] = checkpointField{name: name, key: string(key) + ":", index: i, optional: option == "omitempty"}
			collect(f.Type)
		}
		// The released encoder marshals maps, whose JSON keys are sorted.
		slices.SortFunc(fields, func(a, b checkpointField) int { return strings.Compare(a.name, b.name) })
	}
	collect(reflect.TypeFor[rules.Cast]())
	return objects
}()

// Encode validates a cast and produces the canonical stored bytes.
func Encode(c rules.Cast) ([]byte, error) {
	if err := rules.ValidateCast(c); err != nil {
		return nil, err
	}
	return appendCheckpoint(make([]byte, 0, 2048), reflect.ValueOf(c))
}

func appendCheckpoint(dst []byte, v reflect.Value) ([]byte, error) {
	switch v.Kind() {
	case reflect.Pointer:
		return appendCheckpoint(dst, v.Elem())
	case reflect.Struct:
		dst = append(dst, '{')
		start := len(dst)
		for _, field := range checkpointFields[v.Type()] {
			part := v.Field(field.index)
			if field.optional && part.IsZero() {
				continue
			}
			if len(dst) != start {
				dst = append(dst, ',')
			}
			dst = append(dst, field.key...)
			var err error
			dst, err = appendCheckpoint(dst, part)
			if err != nil {
				return nil, err
			}
		}
		return append(dst, '}'), nil
	case reflect.Float64:
		n := v.Float()
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return nil, rules.ErrInvalid
		}
		var raw [8]byte
		binary.LittleEndian.PutUint64(raw[:], math.Float64bits(n))
		dst = append(dst, `"f64:`...)
		dst = hex.AppendEncode(dst, raw[:])
		return append(dst, '"'), nil
	case reflect.Int:
		// The released JSON tree rounds integer fields through binary64.
		// All int64/uint64 magnitudes are below encoding/json's 1e21
		// exponent threshold, including after rounding.
		return strconv.AppendFloat(dst, float64(v.Int()), 'f', -1, 64), nil
	case reflect.Uint32, reflect.Uint64:
		return strconv.AppendFloat(dst, float64(v.Uint()), 'f', -1, 64), nil
	case reflect.Bool:
		return strconv.AppendBool(dst, v.Bool()), nil
	case reflect.String:
		quoted, err := json.Marshal(v.String())
		return append(dst, quoted...), err
	default:
		return nil, rules.ErrInvalid
	}
}

// Decode validates a current-format checkpoint.
func Decode(raw []byte) (rules.Cast, error) {
	if len(raw) > 65536 {
		return rules.Cast{}, rules.ErrInvalid
	}
	var object map[string]any
	if err := json.Unmarshal(raw, &object); err != nil {
		return rules.Cast{}, err
	}
	return DecodeObject(object)
}

// DecodeObject validates a checkpoint already parsed by the offline converter.
// It accepts exact field names only, so the caller can recognize historical
// variants that need the release compatibility decoder.
func DecodeObject(object map[string]any) (rules.Cast, error) {
	var c rules.Cast
	if !restoreCheckpointValue(reflect.ValueOf(&c).Elem(), object) {
		return rules.Cast{}, rules.ErrInvalid
	}
	if err := rules.ValidateCast(c); err != nil {
		return rules.Cast{}, err
	}
	return c, nil
}

func restoreCheckpointValue(v reflect.Value, value any) bool {
	switch v.Kind() {
	case reflect.Struct:
		obj, ok := value.(map[string]any)
		if !ok {
			return false
		}
		used := 0
		for _, field := range checkpointFields[v.Type()] {
			part, present := obj[field.name]
			if !present {
				continue
			}
			if !restoreCheckpointValue(v.Field(field.index), part) {
				return false
			}
			used++
		}
		return used == len(obj)
	case reflect.Pointer:
		if value == nil {
			return false
		}
		v.Set(reflect.New(v.Type().Elem()))
		return restoreCheckpointValue(v.Elem(), value)
	case reflect.Float64:
		s, ok := value.(string)
		if !ok || len(s) != 20 || s[:4] != "f64:" {
			return false
		}
		var raw [8]byte
		for i := 4; i < len(s); i++ {
			if s[i] >= 'A' && s[i] <= 'F' {
				return false
			}
		}
		if _, err := hex.Decode(raw[:], []byte(s[4:])); err != nil {
			return false
		}
		n := math.Float64frombits(binary.LittleEndian.Uint64(raw[:]))
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return false
		}
		v.SetFloat(n)
	case reflect.String:
		s, ok := value.(string)
		if !ok {
			return false
		}
		v.SetString(s)
	case reflect.Bool:
		b, ok := value.(bool)
		if !ok {
			return false
		}
		v.SetBool(b)
	case reflect.Int, reflect.Uint32, reflect.Uint64:
		n, ok := value.(float64)
		if !ok || math.Trunc(n) != n {
			return false
		}
		if math.Abs(n) > float64(rules.MaxSafeInteger) {
			// The writer uses a JSON number here. At large magnitudes use the
			// exact decimal emitted by encoding/json to check the Go field range.
			decimal, err := json.Marshal(n)
			return err == nil && json.Unmarshal(decimal, v.Addr().Interface()) == nil
		}
		if v.Kind() == reflect.Int {
			if v.OverflowInt(int64(n)) {
				return false
			}
			v.SetInt(int64(n))
		} else {
			if math.Signbit(n) || v.OverflowUint(uint64(n)) {
				return false
			}
			v.SetUint(uint64(n))
		}
	default:
		return false
	}
	return true
}
