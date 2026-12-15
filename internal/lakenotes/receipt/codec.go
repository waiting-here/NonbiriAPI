// Package receipt stores Lake Notes replies for exact replay after a retry.
package receipt

import (
	"bytes"
	"compress/zlib"
	"errors"
	"io"
	"sync"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

var ErrInvalid = errors.New("invalid Lake Notes receipt")

// Keep small receipts as JSON. A NUL byte (never a JSON prefix) marks a zlib
// stream containing the exact original response. The replay window, response
// limit and idempotency digest all apply to the uncompressed data.
const compressedReceipt = byte(0)

var receiptWriters = sync.Pool{New: func() any { return zlib.NewWriter(io.Discard) }}

// Pack returns the input without copying it when compression does not save space.
// The caller checks the size of the original reply before storing it.
func Pack(raw []byte) []byte {
	if len(raw) < 1024 {
		return raw
	}
	var buf bytes.Buffer
	buf.WriteByte(compressedReceipt)
	w := receiptWriters.Get().(*zlib.Writer)
	w.Reset(&buf)
	_, writeErr := w.Write(raw)
	closeErr := w.Close()
	w.Reset(io.Discard)
	receiptWriters.Put(w)
	if writeErr != nil || closeErr != nil || buf.Len() >= len(raw) {
		return raw
	}
	return buf.Bytes()
}

// PackCheckpoint shares one compressed JSON line between storage and a fresh
// HTTP response. Only the stored copy includes the receipt marker. Keep the
// previous representation when a newline would exceed the replay limit.
func PackCheckpoint(raw []byte) (reply, stored, deflate []byte) {
	if len(raw) >= idempotency.MaxResponseBytes {
		return raw, Pack(raw), nil
	}
	line := append(raw, '\n')
	packed := Pack(line)
	if packed[0] != compressedReceipt {
		return raw, raw, nil
	}
	return line, packed, packed[1:]
}

// Unpack returns the exact response bytes within the replay size limit.
func Unpack(body []byte) ([]byte, error) {
	if len(body) == 0 || len(body) > idempotency.MaxResponseBytes {
		return nil, ErrInvalid
	}
	if body[0] != compressedReceipt {
		return body, nil
	}
	input := bytes.NewReader(body[1:])
	reader, err := zlib.NewReader(input)
	if err != nil {
		return nil, ErrInvalid
	}
	raw, err := io.ReadAll(io.LimitReader(reader, idempotency.MaxResponseBytes+1))
	closeErr := reader.Close()
	if err != nil || closeErr != nil || input.Len() != 0 || len(raw) == 0 || len(raw) > idempotency.MaxResponseBytes {
		return nil, ErrInvalid
	}
	return raw, nil
}
