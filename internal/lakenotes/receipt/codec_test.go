package receipt

import (
	"bytes"
	"errors"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func TestCheckpointSharesOnlyExactCompressedLines(t *testing.T) {
	for _, size := range []int{128, 4096, idempotency.MaxResponseBytes - 1, idempotency.MaxResponseBytes} {
		raw := append(append([]byte{'"'}, bytes.Repeat([]byte{'a'}, size-2)...), '"')
		body, stored, stream := PackCheckpoint(bytes.Clone(raw))
		saved, err := Unpack(stored)
		if err != nil || !bytes.Equal(saved, body) || len(body) > idempotency.MaxResponseBytes {
			t.Fatalf("lost replay data at %d bytes: %v", size, err)
		}
		if size == 128 || size == idempotency.MaxResponseBytes {
			if stream != nil || !bytes.Equal(body, raw) {
				t.Fatalf("unexpected change at %d bytes", size)
			}
			continue
		}
		if !bytes.Equal(body, append(raw, '\n')) || len(stream) == 0 || len(stream) >= size || &stream[0] != &stored[1] {
			t.Fatalf("did not share the exact zlib stream at %d bytes", size)
		}
	}
}

func TestLakeReceiptBytesAndLimits(t *testing.T) {
	small := []byte(`{"cast":{"id":"lnc_example"}}`)
	if got := Pack(small); !bytes.Equal(small, got) {
		t.Fatal("small identity changed")
	}
	long := []byte(`{"lines":"`)
	long = append(long, bytes.Repeat([]byte("v"), idempotency.MaxResponseBytes-len(long)-2)...)
	long = append(long, '"', '}')
	packed := Pack(long)
	if len(packed) >= len(long) || packed[0] != compressedReceipt {
		t.Fatal("large repeated body not compressed")
	}
	for _, input := range [][]byte{long, packed} {
		got, err := Unpack(input)
		if err != nil || !bytes.Equal(got, long) {
			t.Fatal("lost exact JSON bytes", err)
		}
	}
	corrupt := bytes.Clone(packed)
	corrupt[len(corrupt)-1] ^= 1
	for _, input := range [][]byte{nil, packed[:1], packed[:len(packed)-1], corrupt, append(bytes.Clone(packed), 1), Pack(append(long, ' '))} {
		if _, err := Unpack(input); !errors.Is(err, ErrInvalid) {
			t.Fatal("invalid receipt accepted", len(input), err)
		}
	}
}
