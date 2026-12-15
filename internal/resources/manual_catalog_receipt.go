package resources

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// The manual create response contains the original input plus generated
// catalog fields. Neither the request nor the stored receipt needs a larger
// budget to return all 100 entries.
const (
	manualUpdatePrefix = "manual-update-v1:"
	manualCreatePrefix = "manual-create-v1:"
	maxManualResponse  = idempotency.MaxControlBodyBytes + idempotency.MaxResponseBytes
)

type manualCatalogReceipt struct {
	Entries []CatalogEntry    `json:"entries"`
	Digest  [sha256.Size]byte `json:"digest"`
}

func encodeManualReceipt(prefix string, entries []CatalogEntry, body []byte) ([]byte, error) {
	metadata, err := json.Marshal(manualCatalogReceipt{Entries: entries, Digest: sha256.Sum256(body)})
	if err != nil {
		return nil, ErrUnavailable
	}
	stored := append([]byte(prefix), metadata...)
	if len(stored) > idempotency.MaxResponseBytes {
		return nil, ErrResourceLimit
	}
	return stored, nil
}

func finishManualCreate(ctx context.Context, tx *sql.Tx, decision idempotency.Decision, value ManualEntriesResponse) (MutationResult[ManualEntriesResponse], error) {
	body, err := json.Marshal(value)
	if err != nil {
		return MutationResult[ManualEntriesResponse]{}, ErrUnavailable
	}
	if len(body) > maxManualResponse {
		return MutationResult[ManualEntriesResponse]{}, ErrResourceLimit
	}
	stored := body
	if len(body) > idempotency.MaxResponseBytes {
		rows := slices.Clone(value.Entries)
		for i := range rows {
			rows[i].UpstreamModelID, rows[i].Provider = "", ""
		}
		stored, err = encodeManualReceipt(manualCreatePrefix, rows, body)
		if err != nil {
			return MutationResult[ManualEntriesResponse]{}, err
		}
	}
	if err := completeMutation(ctx, tx, decision, http.StatusCreated, stored); err != nil {
		return MutationResult[ManualEntriesResponse]{}, err
	}
	return MutationResult[ManualEntriesResponse]{Value: value, Status: http.StatusCreated, Body: body}, nil
}

func replayManualCreate(decision idempotency.Decision, input []ManualCatalogInput) (MutationResult[ManualEntriesResponse], error) {
	raw, compact := bytes.CutPrefix(decision.ResponseBody, []byte(manualCreatePrefix))
	if !compact {
		return replayMutation[ManualEntriesResponse](decision)
	}
	var stored manualCatalogReceipt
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
	if err != nil || len(body) > maxManualResponse || sha256.Sum256(body) != stored.Digest {
		return MutationResult[ManualEntriesResponse]{}, ErrUnavailable
	}
	return MutationResult[ManualEntriesResponse]{Value: value, Status: decision.HTTPStatus, Body: body, Replayed: true}, nil
}

// The caller can request just the saved entry and the bindings checked by
// applyBindingReplacementsTx. Other bindings of those models can be large,
// and are not part of this edit.
type manualUpdateReceipt struct {
	Entries      []CatalogEntry                `json:"entries"`
	Replacements []bindingReplacementCanonical `json:"replacements"`
}

func manualUpdateReceiptBody(entries []CatalogEntry, replacements []BindingReplacement) ([]byte, error) {
	checked := make([]bindingReplacementCanonical, len(replacements))
	for i, r := range replacements {
		checked[i] = bindingReplacementCanonical{BindingID: strconv.FormatInt(r.BindingID, 10), ReplacementUpstreamModelID: r.ReplacementUpstreamModelID}
	}
	body, err := json.Marshal(manualUpdateReceipt{Entries: entries, Replacements: checked})
	if err != nil {
		return nil, ErrUnavailable
	}
	if len(body) > maxManualResponse {
		return nil, ErrResourceLimit
	}
	return body, nil
}

func finishManualUpdateReceipt(ctx context.Context, tx *sql.Tx, decision idempotency.Decision, entry CatalogEntry, replacements []BindingReplacement) (MutationResult[ManualUpdateResponse], error) {
	entries := []CatalogEntry{entry}
	body, err := manualUpdateReceiptBody(entries, replacements)
	if err != nil {
		return MutationResult[ManualUpdateResponse]{}, err
	}
	// The request digest binds every replacement in order. Store only the
	// generated entry and verify the exact response when the request returns.
	stored, err := encodeManualReceipt(manualUpdatePrefix, entries, body)
	if err != nil {
		return MutationResult[ManualUpdateResponse]{}, err
	}
	if err := completeMutation(ctx, tx, decision, http.StatusOK, stored); err != nil {
		return MutationResult[ManualUpdateResponse]{}, err
	}
	return MutationResult[ManualUpdateResponse]{Value: ManualUpdateResponse{Entries: entries}, Status: http.StatusOK, Body: body}, nil
}

func replayManualUpdateReceipt(decision idempotency.Decision, replacements []BindingReplacement) (MutationResult[ManualUpdateResponse], error) {
	raw, ok := bytes.CutPrefix(decision.ResponseBody, []byte(manualUpdatePrefix))
	var stored manualCatalogReceipt
	if !ok || json.Unmarshal(raw, &stored) != nil || len(stored.Entries) != 1 {
		return MutationResult[ManualUpdateResponse]{}, ErrUnavailable
	}
	body, err := manualUpdateReceiptBody(stored.Entries, replacements)
	if err != nil || sha256.Sum256(body) != stored.Digest {
		return MutationResult[ManualUpdateResponse]{}, ErrUnavailable
	}
	return MutationResult[ManualUpdateResponse]{Value: ManualUpdateResponse{Entries: stored.Entries}, Status: decision.HTTPStatus, Body: body, Replayed: true}, nil
}
