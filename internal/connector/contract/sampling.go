package contract

import (
	"bytes"
	"strconv"
	"strings"
)

// SamplingMask is the stable on-disk encoding of omitted top-level fields.
// Never derive it from provider messages, nested fields or capability guesses.
type SamplingMask uint8

const (
	SamplingPresencePenalty SamplingMask = 1 << iota
	SamplingFrequencyPenalty
	SamplingTemperature
	SamplingTopP
	SamplingTopK
	SamplingSeed

	SamplingPenalties = SamplingPresencePenalty | SamplingFrequencyPenalty
	SamplingAll       = SamplingPenalties | SamplingTemperature | SamplingTopP | SamplingTopK | SamplingSeed
)

var samplingNames = [...]string{"presence_penalty", "frequency_penalty", "temperature", "top_p", "top_k", "seed"}

func SamplingField(name string) SamplingMask {
	for i, key := range samplingNames {
		if name == key {
			return 1 << i
		}
	}
	return 0
}

func (mask SamplingMask) Names() []string {
	names := make([]string, 0, len(samplingNames))
	for i, key := range samplingNames {
		if mask&(1<<i) != 0 {
			names = append(names, key)
		}
	}
	return names
}

// ValidValue checks one field in an already parsed JSON object. These are the
// common input bounds, not a reason to constrain an opaque pass-through route.
func (field SamplingMask) ValidValue(raw []byte) bool {
	raw = bytes.TrimSpace(raw)
	switch field {
	case SamplingSeed:
		n, err := strconv.ParseInt(string(raw), 10, 64)
		return err == nil && n >= -9007199254740991 && n <= 9007199254740991
	case SamplingTopK:
		n, err := strconv.ParseInt(string(raw), 10, 32)
		return err == nil && n >= 1
	case SamplingPresencePenalty, SamplingFrequencyPenalty:
		return ValidPenalty(raw, false)
	case SamplingTemperature:
		return decimalInRange(raw, "2", false, false, false)
	case SamplingTopP:
		return decimalInRange(raw, "1", false, false, false)
	}
	return false
}

// ValidGatewayValue also accepts integral JSON numbers in exponent or decimal
// form and a literal zero top_k, as permitted by the native Gateway compiler.
func (field SamplingMask) ValidGatewayValue(raw []byte) bool {
	switch field {
	case SamplingSeed:
		return decimalInRange(bytes.TrimSpace(raw), "9007199254740991", true, true, false)
	case SamplingTopK:
		return decimalInRange(bytes.TrimSpace(raw), "2147483647", false, true, false)
	}
	return field.ValidValue(raw)
}

func ValidPenalty(raw []byte, upperExclusive bool) bool {
	return decimalInRange(bytes.TrimSpace(raw), "2", true, false, upperExclusive)
}

// Compare an already validated JSON token to a positive integer without
// rounding either boundary or expanding an untrusted exponent.
func decimalInRange(raw []byte, limit string, signed, integral, upperExclusive bool) bool {
	if len(raw) == 0 || raw[0] != '-' && (raw[0] < '0' || raw[0] > '9') {
		return false
	}
	negative := raw[0] == '-'
	if negative {
		raw = raw[1:]
	}
	value := string(raw)
	exp := ""
	if i := strings.IndexAny(value, "eE"); i >= 0 {
		exp, value = value[i+1:], value[:i]
	}
	integer, fraction, _ := strings.Cut(value, ".")
	digits := strings.TrimLeft(integer+fraction, "0")
	if digits == "" {
		return true
	}
	if negative && !signed {
		return false
	}
	power := int64(0)
	if exp != "" {
		var err error
		power, err = strconv.ParseInt(exp, 10, 64)
		if err != nil {
			return !integral && exp[0] == '-'
		}
	}
	if integral && power < int64(len(fraction)-(len(digits)-len(strings.TrimRight(digits, "0")))) {
		return false
	}
	// This exponent aligns the most significant digits. Never add an
	// untrusted exponent to a length, even for a number close to zero.
	boundary := int64(len(limit) + len(fraction) - len(digits))
	if power != boundary {
		return power < boundary
	}
	for i := 0; i < len(limit); i++ {
		digit := byte('0')
		if i < len(digits) {
			digit = digits[i]
		}
		if digit != limit[i] {
			return digit < limit[i]
		}
	}
	return (negative || !upperExclusive) && (len(digits) <= len(limit) || strings.Trim(digits[len(limit):], "0") == "")
}
