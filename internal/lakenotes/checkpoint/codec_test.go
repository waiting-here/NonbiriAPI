package checkpoint

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"math"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

// Populate every scalar with a distinct non-zero value, including fields not
// normally found together in a playable encounter. A newly added field that
// the storage layout omits must fail this test.
func TestEveryCheckpointFieldSurvivesStorage(t *testing.T) {
	next := 0
	var fill func(reflect.Value)
	fill = func(v reflect.Value) {
		next++
		switch v.Kind() {
		case reflect.Pointer:
			v.Set(reflect.New(v.Type().Elem()))
			fill(v.Elem())
		case reflect.Struct:
			for i := range v.NumField() {
				fill(v.Field(i))
			}
		case reflect.Bool:
			v.SetBool(true)
		case reflect.String:
			v.SetString(strings.Repeat("鱼", next))
		case reflect.Uint32, reflect.Uint64:
			v.SetUint(uint64(next + 512))
		case reflect.Int:
			v.SetInt(-int64(next))
		case reflect.Float64:
			v.SetFloat(float64(next) / 97)
		default:
			t.Fatalf("unknown field type %v", v.Type())
		}
	}
	var before rules.Cast
	fill(reflect.ValueOf(&before).Elem())
	before.RulesID = rules.RulesID
	w := wire{}
	w.cast(&before)
	r := wire{reading: true, data: w.data}
	after := rules.Cast{RulesID: rules.RulesID}
	r.cast(&after)
	if w.bad || r.bad || len(r.data) != 0 || !reflect.DeepEqual(before, after) {
		t.Fatal("storage layout and encounter state do not agree")
	}
}

// Exercise the decoder below the checksum as well as damaged on-disk bytes.
func TestMalformedScalars(t *testing.T) {
	for _, test := range []struct {
		name string
		data []byte
		read func(*wire)
	}{
		{"bad flag", []byte{2}, func(r *wire) { r.flag(new(bool)) }},
		{"short float", []byte{0}, func(r *wire) { r.floats(new(float64)) }},
		{"infinity", binary.LittleEndian.AppendUint64(nil, math.Float64bits(math.Inf(1))), func(r *wire) { r.floats(new(float64)) }},
		{"truncated length", []byte{0xff}, func(r *wire) { r.text(new(string)) }},
		{"oversize length", binary.AppendUvarint(nil, math.MaxUint64), func(r *wire) { r.text(new(string)) }},
		{"invalid UTF-8", []byte{1, 0xff}, func(r *wire) { r.text(new(string)) }},
		{"wide varint", bytes.Repeat([]byte{0xff}, 11), func(r *wire) { r.integer(new(int)) }},
		{"padded varint", []byte{0x80, 0}, func(r *wire) { r.natural(new(uint64)) }},
	} {
		t.Run(test.name, func(t *testing.T) {
			r := wire{data: test.data, reading: true}
			test.read(&r)
			if !r.bad {
				t.Fatal("accepted malformed value")
			}
		})
	}
	// Correct checksum alone does not imply a playable encounter.
	w := wire{}
	w.cast(&rules.Cast{})
	b := binary.LittleEndian.AppendUint32(w.data, crc32.Update(formatCRC, crcTable, w.data))
	if _, err := Decode(b); err == nil {
		t.Fatal("accepted invalid encounter")
	}
}
