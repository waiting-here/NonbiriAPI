package donation

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// These replies can be returned verbatim. Never forward fields outside the
// public projection, or fill absent facts from the current donation.
func decodePublicReceipt(body []byte, out any) bool {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	return decoder.Decode(out) == nil && len(bytes.TrimSpace(body[decoder.InputOffset():])) == 0
}

func replayRoleDonation(ctx context.Context, tx *sql.Tx, decision idempotency.Decision, role reviewerRole, actorID, donationID int64) (roleDonationMutation, error) {
	var snapshot AdminDonation
	if !decodePublicReceipt(decision.ResponseBody, &snapshot) || snapshot.ID != strconv.FormatInt(donationID, 10) {
		return roleDonationMutation{}, ErrInvariant
	}
	result := roleDonationMutation{status: decision.HTTPStatus, replayed: true, body: decision.ResponseBody}
	if role == reviewerAdmin {
		result.admin = snapshot
		return result, nil
	}
	access, err := readDonationAccessScope(ctx, tx, role, actorID)
	if err != nil {
		return roleDonationMutation{}, err
	}
	projected, err := access.projectReceiptTx(ctx, tx, snapshot)
	if err != nil {
		return roleDonationMutation{}, err
	}
	result.steward = stewardFromAdmin(projected, actorID)
	if access.redact || !access.manage || !access.review || !access.force {
		result.body, err = narrowRecordedDonation(result.body, result.steward)
		if err != nil {
			return roleDonationMutation{}, ErrInvariant
		}
	}
	return result, nil
}

// Apply only the restrictions from the authorized view. Re-encoding the
// entire DTO would turn an absent binding count or idle flag into a claim
// about an earlier decision. Preserve the original bytes if nothing changed.
func narrowRecordedDonation(body []byte, view StewardDonation) ([]byte, error) {
	var recorded map[string]any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(&recorded); err != nil {
		return nil, err
	}
	changed := false
	restrict := func(fields map[string]any, name string, denied bool, replacement any) {
		if value := fields[name]; denied && value != nil && value != replacement {
			fields[name], changed = replacement, true
		}
	}
	restrict(recorded, "owner", view.Owner == nil, nil)
	restrict(recorded, "reviewer", view.Reviewer == nil, nil)
	restrict(recorded, "discord_public_thanks", view.DiscordPublicThanks == nil, nil)
	restrict(recorded, "can_force_reject", !view.CanForceReject, false)
	restrict(recorded, "force_reject_unavailable_reason", view.ForceRejectUnavailableReason == nil, nil)
	keys, _ := recorded["keys"].([]any)
	if len(keys) != len(view.Keys) {
		return nil, ErrInvariant
	}
	for i, item := range keys {
		fields, _ := item.(map[string]any)
		restrict(fields, "endpoint_key_id", view.Keys[i].EndpointKeyID == nil, nil)
		restrict(fields, "can_manage", !view.Keys[i].CanManage, false)
	}
	if !changed {
		return body, nil
	}
	return json.Marshal(recorded)
}
