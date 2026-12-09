package donation

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
)

// Recorded donations and failure policies use tagged public DTOs. Keep the
// fields the writer actually supplied, including explicit nulls and exact
// numeric spellings. Marshaling a newer DTO alone would add its zero values.
type receiptShape map[string]receiptShape

func receiptShapeOf(t reflect.Type) receiptShape {
	switch t.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Array:
		return receiptShapeOf(t.Elem())
	case reflect.Struct:
		fields := make(receiptShape)
		for _, f := range reflect.VisibleFields(t) {
			name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
			if f.IsExported() && name != "" && name != "-" {
				fields[name] = receiptShapeOf(f.Type)
			}
		}
		return fields
	default:
		return nil
	}
}

var (
	ownerReceiptFields  = receiptShapeOf(reflect.TypeFor[Donation]())
	adminReceiptFields  = receiptShapeOf(reflect.TypeFor[AdminDonation]())
	policyReceiptFields = receiptShapeOf(reflect.TypeFor[FailurePolicy]())
)

func (fields receiptShape) retain(v any) {
	if fields == nil {
		return
	}
	switch v := v.(type) {
	case []any:
		for _, item := range v {
			fields.retain(item)
		}
	case map[string]any:
		for name, item := range v {
			if child, ok := fields[name]; ok {
				child.retain(item)
			} else {
				delete(v, name)
			}
		}
	}
}

func (fields receiptShape) decode(body []byte, out any) ([]byte, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err == nil && len(bytes.TrimSpace(body[decoder.InputOffset():])) == 0 {
		return body, nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return nil, err
	}
	var recorded any
	decoder = json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(&recorded); err != nil {
		return nil, err
	}
	fields.retain(recorded)
	return json.Marshal(recorded)
}
