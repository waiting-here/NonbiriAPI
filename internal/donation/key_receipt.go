package donation

import (
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/charityscope"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func replayManagedKeyReceipt(ctx context.Context, tx *sql.Tx, decision idempotency.Decision, scope charityscope.Scope, value ManagedKeyReceipt) (roleDonationMutation, error) {
	value.Key.EndpointKeyID = nil
	if scope.Trainee && len(value.Key.VisibleModels) > 0 {
		// Preserve the recorded binding snapshot, omitting targets no longer visible.
		visible := value.Key.VisibleModels[:0]
		for _, model := range value.Key.VisibleModels {
			var allowed bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM charity_models WHERE id=? AND is_mainstream=1)`, model.ModelID).Scan(&allowed); err != nil {
				return roleDonationMutation{}, err
			}
			if allowed {
				visible = append(visible, model)
			}
		}
		value.Key.VisibleModels = visible
	}
	body, err := json.Marshal(value)
	if err != nil {
		return roleDonationMutation{}, ErrInvariant
	}
	return roleDonationMutation{trainee: &value, status: decision.HTTPStatus, body: body, replayed: true}, nil
}

// KeyManagementResult contains recorded facts about the authorized target of
// one successful mutation. The result never grants actions on another key.
type KeyManagementResult struct {
	Kind             string                     `json:"receipt_kind"`
	DonationID       string                     `json:"donation_id"`
	KeyID            string                     `json:"key_id"`
	DonationRevision string                     `json:"donation_revision,omitempty"`
	Result           map[string]json.RawMessage `json:"result"`
}

func replayKeyManagementResult(decision idempotency.Decision, donationID, keyID int64, canonical []byte) (roleDonationMutation, error) {
	var stored struct {
		ID               string                       `json:"id"`
		Revision         string                       `json:"revision"`
		Keys             []map[string]json.RawMessage `json:"keys"`
		DonationID       string                       `json:"donation_id"`
		KeyID            string                       `json:"key_id"`
		DonationRevision string                       `json:"donation_revision"`
		Key              map[string]json.RawMessage   `json:"key"`
	}
	if err := json.Unmarshal(decision.ResponseBody, &stored); err != nil {
		return roleDonationMutation{}, ErrInvariant
	}
	did, kid := strconv.FormatInt(donationID, 10), strconv.FormatInt(keyID, 10)
	var target map[string]json.RawMessage
	revision := stored.Revision
	switch {
	case stored.ID == did && stored.DonationID == "":
		for _, key := range stored.Keys {
			var id string
			if json.Unmarshal(key["id"], &id) == nil && id == kid {
				if target != nil {
					return roleDonationMutation{}, ErrInvariant
				}
				target = key
			}
		}
	case stored.ID == "" && stored.DonationID == did && stored.KeyID == kid:
		target, revision = stored.Key, stored.DonationRevision
	}
	var recordedID string
	if target == nil || json.Unmarshal(target["id"], &recordedID) != nil || recordedID != kid {
		return roleDonationMutation{}, ErrInvariant
	}
	result := KeyManagementResult{Kind: "key_management_result", DonationID: did, KeyID: kid, DonationRevision: revision, Result: make(map[string]json.RawMessage)}
	// The idempotency digest binds these canonical field names to the original
	// operation. Every returned value comes from the matching stored key.
	var requested map[string]json.RawMessage
	if err := json.Unmarshal(canonical, &requested); err != nil {
		return roleDonationMutation{}, ErrInvariant
	}
	var limitNames []string
	for name := range requested {
		switch name {
		case "safe_note", "expires_at", "token_reserve", "input_token_reserve", "output_token_reserve":
			copyRecordedField(result.Result, target, name)
		case "enabled":
			copyRecordedField(result.Result, target, "charity_state")
		case "max_concurrency", "max_rpm", "concurrency_overflow", "rpm_overflow", "concurrency_queue_limit", "rpm_queue_limit":
			copyRecordedField(result.Result, target, name)
			copyRecordedField(result.Result, target, "key_limits_revision")
		case "price_limit", "calls_limit", "tokens_limit", "input_tokens_limit", "output_tokens_limit":
			limitNames = append(limitNames, strings.TrimSuffix(name, "_limit"))
		case "reset_failure_streak":
			if err := copyRecordedGroup(result.Result, target, "streak", []string{"generation", "count", "failure_disabled"}); err != nil {
				return roleDonationMutation{}, ErrInvariant
			}
		}
	}
	if err := copyRecordedGroup(result.Result, target, "limits", limitNames); err != nil {
		return roleDonationMutation{}, ErrInvariant
	}
	body, err := json.Marshal(result)
	if err != nil {
		return roleDonationMutation{}, ErrInvariant
	}
	return roleDonationMutation{originalKey: &result, status: decision.HTTPStatus, body: body, replayed: true}, nil
}

func copyRecordedField(dst, src map[string]json.RawMessage, name string) {
	if raw, ok := src[name]; ok {
		dst[name] = raw
	}
}

func copyRecordedGroup(dst, src map[string]json.RawMessage, group string, names []string) error {
	raw, ok := src[group]
	if !ok || len(names) == 0 {
		return nil
	}
	var stored map[string]json.RawMessage
	if err := json.Unmarshal(raw, &stored); err != nil {
		return err
	}
	fields := make(map[string]json.RawMessage, len(names))
	for _, name := range names {
		copyRecordedField(fields, stored, name)
	}
	if len(fields) == 0 {
		return nil
	}
	body, err := json.Marshal(fields)
	if err == nil {
		dst[group] = body
	}
	return err
}
