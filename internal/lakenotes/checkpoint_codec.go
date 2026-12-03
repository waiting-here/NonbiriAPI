package lakenotes

import (
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math"
	"reflect"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

// The checkpoint has the public cast's JSON shape but stores its floats as
// little-endian binary64 strings. Read the tags once for the fixed cast types.
type checkpointField struct {
	name     string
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
			fields[i] = checkpointField{name: name, optional: option == "omitempty"}
			collect(f.Type)
		}
	}
	collect(reflect.TypeFor[rules.Cast]())
	return objects
}()

func encodeStoredCast(c rules.Cast) ([]byte, error) {
	if err := rules.ValidateCast(c); err != nil {
		return nil, err
	}
	obj, err := checkpointValue(reflect.ValueOf(c))
	if err != nil {
		return nil, err
	}
	return json.Marshal(obj)
}

func checkpointValue(v reflect.Value) (any, error) {
	switch v.Kind() {
	case reflect.Pointer:
		return checkpointValue(v.Elem())
	case reflect.Struct:
		fields := checkpointFields[v.Type()]
		obj := make(map[string]any, len(fields))
		for i, field := range fields {
			part := v.Field(i)
			if field.optional && part.IsZero() {
				continue
			}
			value, err := checkpointValue(part)
			if err != nil {
				return nil, err
			}
			obj[field.name] = value
		}
		return obj, nil
	case reflect.Float64:
		n := v.Float()
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return nil, rules.ErrInvalid
		}
		var raw [8]byte
		binary.LittleEndian.PutUint64(raw[:], math.Float64bits(n))
		var tag [20]byte
		copy(tag[:], "f64:")
		hex.Encode(tag[4:], raw[:])
		return string(tag[:]), nil
	case reflect.Int:
		// Preserve the existing JSON-number representation, even for a large
		// integer in a field that does not participate in this encounter.
		return float64(v.Int()), nil
	case reflect.Uint32, reflect.Uint64:
		return float64(v.Uint()), nil
	case reflect.Bool, reflect.String:
		return v.Interface(), nil
	default:
		return nil, rules.ErrInvalid
	}
}

// The release migration canonicalizes stored checkpoints before the service opens them.
func decodeCurrentCast(raw []byte) (rules.Cast, error) {
	if len(raw) > 65536 {
		return rules.Cast{}, rules.ErrInvalid
	}
	var object map[string]any
	if err := json.Unmarshal(raw, &object); err != nil {
		return rules.Cast{}, err
	}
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
		for i, field := range checkpointFields[v.Type()] {
			part, present := obj[field.name]
			if !present {
				continue
			}
			if !restoreCheckpointValue(v.Field(i), part) {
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
