package minutestore

import (
	"bytes"
	"encoding/binary"
	"math"
	"reflect"
	"testing"
)

func TestRiskMinuteStorageOrderAndBounds(t *testing.T) {
	zero, full := int64(0), MaxSaturation
	low := Values{RPMCommitted: 1, RPMReleased: 2, RPMPending: 3, RPMDenied: 4, ConcurrencyDenied: 5, OccupancyMillis: 6, Peak: 7, RPMLimit: 8, ConcurrencyLimit: 9, Coverage: 10, ConfigRevision: 11, SaturationMicrosMillis: &zero}
	want := []byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1}
	if got, err := low.Encode(); err != nil || !bytes.Equal(got, want) {
		t.Fatalf("integer order %x %v", got, err)
	}
	high := Values{SaturationMicrosMillis: &full}
	for _, p := range high.fields() {
		*p = math.MaxInt64
	}
	for _, tc := range []struct {
		v Values
		n int
	}{{Values{ConfigRevision: 1}, 12}, {low, 12}, {high, 105}} {
		raw, err := tc.v.Encode()
		if err != nil || len(raw) != tc.n {
			t.Fatalf("size %d, expected %d, err %v", len(raw), tc.n, err)
		}
		if got, err := Decode(raw); err != nil || !reflect.DeepEqual(got, tc.v) {
			t.Fatalf("round trip %+v %v", got, err)
		}
	}
	for _, bad := range [][]byte{
		nil, make([]byte, 12), want[:11], append(bytes.Clone(want), 0),
		append([]byte{129, 0}, want[1:]...),
		append(binary.AppendUvarint(nil, math.MaxUint64), want[1:]...),
		binary.AppendUvarint(bytes.Clone(want[:11]), uint64(full)+2),
	} {
		if _, err := Decode(bad); err == nil {
			t.Fatalf("accepted invalid evidence %x", bad)
		}
	}
	for _, bad := range []Values{{}, {ConfigRevision: 1, Coverage: -1}, {ConfigRevision: 1, RPMLimit: -5}} {
		if _, err := bad.Encode(); err == nil {
			t.Fatalf("accepted invalid counters %+v", bad)
		}
	}
}
