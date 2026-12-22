package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func processDonationReceipts(ctx context.Context, tx *sql.Tx, asOf int64, apply bool) error {
	// Owner mutations and policies use donation. Reviews, key management
	// and the steward automation policy endpoint use control_mutation.
	for _, scope := range []idempotency.Scope{idempotency.ScopeDonation, idempotency.ScopeControlMutation} {
		if err := processStoredReceipts(ctx, tx, string(scope), asOf, apply, func(raw []byte) ([]byte, error) {
			return projectDonationReceipt(scope, raw)
		}); err != nil {
			return err
		}
	}
	return nil
}

// The v1.3.12 bridge can carry earlier receipts unmodified. Request hashes
// have no reversible route. Match only the donation writers' response shapes.
// Shared control receipts also include unrelated JSON and packed binary data.
func projectDonationReceipt(scope idempotency.Scope, raw []byte) ([]byte, error) {
	if len(raw) == 0 || raw[0] != '{' || !(bytes.Contains(raw, []byte(`"review_result"`)) ||
		bytes.Contains(raw, []byte(`"donation_review_receipt"`)) ||
		bytes.Contains(raw, []byte(`"smart_backoff_profile"`)) || bytes.Contains(raw, []byte(`"smart_backoff_rules"`))) {
		return nil, nil
	}
	var reply map[string]any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&reply); err != nil || len(bytes.TrimSpace(raw[dec.InputOffset():])) > 0 {
		return nil, errors.New("invalid donation receipt")
	}
	management := scope == idempotency.ScopeControlMutation
	changed := false
	if version, wrapped := reply["donation_review_receipt"]; wrapped && management {
		inner, ok := reply["response"].(map[string]any)
		_, standard := reply["standard_keys"].(map[string]any)
		if version != json.Number("1") || !ok || !standard || inner["id"] == nil || inner["status"] == nil {
			return nil, errors.New("invalid donation review envelope")
		}
		reply, changed = inner, true
	}

	_, reviewed := reply["review_result"]
	_, hasKeys := reply["keys"]
	switch {
	case reviewed && reply["id"] != nil && reply["status"] != nil && hasKeys:
		if management {
			// beta.2 initialized pre-existing donations as legacy. Binding
			// counts were not recorded in beta.1 and cannot be reconstructed.
			if _, present := reply["handling"]; !present {
				reply["handling"] = map[string]any{
					"state": "legacy", "revision": "1",
					"processed_at": nil, "processed_by_role": nil, "closed_at": nil, "closed_reason": nil,
				}
				changed = true
			}
			// A pre-v1.3.3 rejection could leave handling pending. Its own
			// status establishes closure, but no timestamp or new revision.
			handling, _ := reply["handling"].(map[string]any)
			if handling["state"] == "pending" {
				switch reply["status"] {
				case "rejected", "expired":
					handling["closed_reason"] = reply["status"]
					fallthrough
				case "deleted":
					handling["state"], changed = "closed", true
				}
			}
		}
		keys, _ := reply["keys"].([]any)
		for _, item := range keys {
			key, _ := item.(map[string]any)
			changed = removeRetiredBackoff(key) || changed
			changed = splitRecordedUsage(key) || changed
		}
	case reply["donation_id"] != nil && reply["donation_key_id"] != nil && reply["failure_disable_threshold"] != nil:
		changed = removeRetiredBackoff(reply)
	case management && reply["donation_id"] != nil && reply["key_id"] != nil && reply["donation_revision"] != nil:
		key, _ := reply["key"].(map[string]any)
		changed = removeRetiredBackoff(key)
	}
	if !changed {
		return nil, nil
	}
	return json.Marshal(reply)
}

func removeRetiredBackoff(fields map[string]any) bool {
	before := len(fields)
	delete(fields, "smart_backoff_profile")
	delete(fields, "smart_backoff_rules")
	return len(fields) != before
}

// Releases through rc.2 stored aggregate usage only. No input/output tokens
// were attributed. Keep both totals and all prices exactly as recorded.
func splitRecordedUsage(fields map[string]any) bool {
	usage, _ := fields["usage"].(map[string]any)
	total, ok := usage["tokens_used"].(string)
	if !ok || total == "" {
		return false
	}
	for _, field := range []string{"input_tokens_used", "output_tokens_used", "input_tokens_inflight", "output_tokens_inflight", "unattributed_total_tokens"} {
		if _, exists := usage[field]; exists {
			return false
		}
	}
	usage["input_tokens_used"], usage["output_tokens_used"] = "0", "0"
	usage["input_tokens_inflight"], usage["output_tokens_inflight"] = "0", "0"
	usage["unattributed_total_tokens"] = total
	return true
}
