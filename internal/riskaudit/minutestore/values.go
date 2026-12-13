// Package minutestore defines the current on-disk payload for one category
// of a risk minute. The account, epoch, minute and independent update clock
// stay in SQLite, so reading or replacing one category needs no other data.
package minutestore

import (
	"encoding/binary"
	"errors"
	"math"
)

const (
	MaxSaturation int64 = 60_000_000_000
	minBytes            = 12
	maxBytes            = 11*9 + 6
)

var errInvalid = errors.New("invalid risk minute values")

// Values uses zero for a missing limit. A present limit is always positive.
// Saturation distinguishes missing (historical occupancy calculation) from
// zero (measured, with no saturation).
type Values struct {
	RPMCommitted, RPMReleased, RPMPending, RPMDenied     int64
	ConcurrencyDenied, OccupancyMillis, Peak             int64
	RPMLimit, ConcurrencyLimit, Coverage, ConfigRevision int64
	SaturationMicrosMillis                               *int64
}

// The storage order is fixed. The eleven non-negative SQLite integers each
// take 1..9 bytes in unsigned LEB128, followed by 1..6 bytes for saturation.
func (v *Values) fields() [11]*int64 {
	return [11]*int64{&v.RPMCommitted, &v.RPMReleased, &v.RPMPending, &v.RPMDenied,
		&v.ConcurrencyDenied, &v.OccupancyMillis, &v.Peak, &v.RPMLimit,
		&v.ConcurrencyLimit, &v.Coverage, &v.ConfigRevision}
}

func (v Values) Encode() ([]byte, error) {
	if v.ConfigRevision < 1 {
		return nil, errInvalid
	}
	var saturation uint64
	if s := v.SaturationMicrosMillis; s != nil {
		if *s < 0 || *s > MaxSaturation {
			return nil, errInvalid
		}
		saturation = uint64(*s) + 1
	}
	// Most observations have small counters and fit in the first allocation.
	buf := make([]byte, 0, 24)
	for _, p := range v.fields() {
		if *p < 0 {
			return nil, errInvalid
		}
		buf = binary.AppendUvarint(buf, uint64(*p))
	}
	return binary.AppendUvarint(buf, saturation), nil
}

func Decode(buf []byte) (Values, error) {
	if len(buf) < minBytes || len(buf) > maxBytes {
		return Values{}, errInvalid
	}
	var v Values
	for _, p := range v.fields() {
		x, n := binary.Uvarint(buf)
		if n <= 0 || x > math.MaxInt64 || n > 1 && buf[n-1] == 0 {
			return Values{}, errInvalid
		}
		*p = int64(x)
		buf = buf[n:]
	}
	s, n := binary.Uvarint(buf)
	if n <= 0 || n != len(buf) || n > 1 && buf[n-1] == 0 || s > uint64(MaxSaturation)+1 || v.ConfigRevision < 1 {
		return Values{}, errInvalid
	}
	if s != 0 {
		value := int64(s) - 1
		v.SaturationMicrosMillis = &value
	}
	return v, nil
}
