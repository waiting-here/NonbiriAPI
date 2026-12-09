// Package ratekey defines the persistent keys for report rate windows.
package ratekey

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
)

const Purpose = "credential-report-rate-scope/v1"

func Digest(key []byte, fields ...[]byte) [32]byte {
	mac := hmac.New(sha256.New, key)
	for _, field := range fields {
		var size [4]byte
		binary.BigEndian.PutUint32(size[:], uint32(len(field)))
		mac.Write(size[:])
		mac.Write(field)
	}
	var sum [32]byte
	mac.Sum(sum[:0])
	return sum
}

func Account(key, identity []byte) [32]byte {
	return Digest(key, []byte("account"), []byte("stable-identity-v1"), identity)
}
