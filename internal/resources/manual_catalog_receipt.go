package resources

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// The manual create response contains the original input plus generated
// catalog fields. Neither the request nor the stored receipt needs a larger
// budget to return all 100 entries.
const (
	manualReceiptPrefix     = "manual-create-v1:"
	maxManualCreateResponse = idempotency.MaxControlBodyBytes + idempotency.MaxResponseBytes
)

type manualCreateReceipt struct {
	Entries []CatalogEntry    `json:"entries"`
	Digest  [sha256.Size]byte `json:"digest"`
}

func finishManualCreate(ctx context.Context, tx *sql.Tx, decision idempotency.Decision, value ManualEntriesResponse) (MutationResult[ManualEntriesResponse], error) {
	body, err := json.Marshal(value)
	if err != nil {
		return MutationResult[ManualEntriesResponse]{}, ErrUnavailable
	}
	if len(body) > maxManualCreateResponse {
		return MutationResult[ManualEntriesResponse]{}, ErrResourceLimit
	}
	stored := body
	if len(body) > idempotency.MaxResponseBytes {
		rows := slices.Clone(value.Entries)
		for i := range rows {
			rows[i].UpstreamModelID, rows[i].Provider = "", ""
		}
		metadata, err := json.Marshal(manualCreateReceipt{Entries: rows, Digest: sha256.Sum256(body)})
		if err != nil {
			return MutationResult[ManualEntriesResponse]{}, ErrUnavailable
		}
		stored = append([]byte(manualReceiptPrefix), metadata...)
		if len(stored) > idempotency.MaxResponseBytes {
			return MutationResult[ManualEntriesResponse]{}, ErrResourceLimit
		}
	}
	if err := completeMutation(ctx, tx, decision, http.StatusCreated, stored); err != nil {
		return MutationResult[ManualEntriesResponse]{}, err
	}
	return MutationResult[ManualEntriesResponse]{Value: value, Status: http.StatusCreated, Body: body}, nil
}

func replayManualCreate(decision idempotency.Decision, input []ManualCatalogInput) (MutationResult[ManualEntriesResponse], error) {
	raw, compact := bytes.CutPrefix(decision.ResponseBody, []byte(manualReceiptPrefix))
	if !compact {
		return replayMutation[ManualEntriesResponse](decision)
	}
	var stored manualCreateReceipt
	if err := json.Unmarshal(raw, &stored); err != nil || len(stored.Entries) != len(input) {
		return MutationResult[ManualEntriesResponse]{}, ErrUnavailable
	}
	// beginControlMutation has matched the actor, target and full ordered
	// request. Never use current catalog rows: they can be edited or gone.
	for i, row := range input {
		stored.Entries[i].UpstreamModelID, stored.Entries[i].Provider = row.UpstreamModelID, row.Provider
	}
	value := ManualEntriesResponse{Entries: stored.Entries}
	body, err := json.Marshal(value)
	if err != nil || len(body) > maxManualCreateResponse || sha256.Sum256(body) != stored.Digest {
		return MutationResult[ManualEntriesResponse]{}, ErrUnavailable
	}
	return MutationResult[ManualEntriesResponse]{Value: value, Status: decision.HTTPStatus, Body: body, Replayed: true}, nil
}
