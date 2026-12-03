package resources

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"io"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// Each of up to 128 new grants repeats the shared credential and grant notes.
// Keep the complete original HTTP response available even after a key is edited.
const maxServiceKeyResponse = 4 << 20

func finishServiceKeyMutation[T any](ctx context.Context, tx *sql.Tx, decision idempotency.Decision, status int, value T) (MutationResult[T], error) {
	body, err := json.Marshal(value)
	if err != nil {
		return MutationResult[T]{}, ErrUnavailable
	}
	if len(body) > maxServiceKeyResponse {
		return MutationResult[T]{}, ErrResourceLimit
	}
	receipt := body
	if len(body) > idempotency.MaxResponseBytes {
		var packed bytes.Buffer
		writer := gzip.NewWriter(&packed)
		if _, err := writer.Write(body); err != nil {
			return MutationResult[T]{}, err
		}
		if err := writer.Close(); err != nil {
			return MutationResult[T]{}, err
		}
		receipt = packed.Bytes()
	}
	if len(receipt) > idempotency.MaxResponseBytes {
		return MutationResult[T]{}, ErrResourceLimit
	}
	if err := completeMutation(ctx, tx, decision, status, receipt); err != nil {
		return MutationResult[T]{}, err
	}
	return MutationResult[T]{Value: value, Status: status, Body: body}, nil
}

func unpackServiceKeyReceipt(body []byte) ([]byte, error) {
	if !bytes.HasPrefix(body, []byte{0x1f, 0x8b}) {
		return body, nil
	}
	reader, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		return nil, ErrUnavailable
	}
	defer reader.Close()
	plain, err := io.ReadAll(io.LimitReader(reader, maxServiceKeyResponse+1))
	if err != nil || len(plain) > maxServiceKeyResponse {
		return nil, ErrUnavailable
	}
	return plain, nil
}
