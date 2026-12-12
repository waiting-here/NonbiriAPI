package lakenotes

import (
	"bytes"
	"compress/zlib"
	"io"
	"sync"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// Keep small receipts as JSON. A NUL byte (never a JSON prefix) marks a zlib
// stream containing the exact original response. The replay window, response
// limit and idempotency digest all apply to the uncompressed data.
const compressedReceipt = byte(0)

var receiptWriters = sync.Pool{New: func() any { return zlib.NewWriter(io.Discard) }}

func packReceipt(raw []byte) []byte {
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

func unpackReceipt(body []byte) ([]byte, error) {
	if len(body) == 0 || len(body) > idempotency.MaxResponseBytes {
		return nil, ErrInvariant
	}
	if body[0] != compressedReceipt {
		return body, nil
	}
	input := bytes.NewReader(body[1:])
	reader, err := zlib.NewReader(input)
	if err != nil {
		return nil, ErrInvariant
	}
	raw, err := io.ReadAll(io.LimitReader(reader, idempotency.MaxResponseBytes+1))
	closeErr := reader.Close()
	if err != nil || closeErr != nil || input.Len() != 0 || len(raw) == 0 || len(raw) > idempotency.MaxResponseBytes {
		return nil, ErrInvariant
	}
	return raw, nil
}
