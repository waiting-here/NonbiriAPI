package donation

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

// Permissions are checked now, but the values belong to the completed
// operation. A subsequent change in bindings must not change its receipt.
func TestDonationReceiptKeepsTheRecordedDecision(t *testing.T) {
	e := newDonationTestEnv(t)
	owner := e.seedUser(t, "receipt-owner", nil, false)
	level := int64(6)
	viewer := e.seedUser(t, "receipt-reviewer", &level, false)
	e.seedUser(t, "", nil, true)
	_, key := e.seedEndpointKey(t, owner, 'r')
	d := e.createDonation(t, owner, key)
	id := parseTestID(t, d.ID)
	snapshot, err := e.service.GetAdmin(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	const exact = "340282366920938463463374607431768211455"
	snapshot.Keys[0].BindingCount, snapshot.Keys[0].Idle = "3", false
	snapshot.Keys[0].Usage.TokensUsed = exact
	snapshot.Keys[0].Usage.UnattributedTotalTokens = exact
	snapshot.Handling = DonationHandling{State: "processed", Revision: "2"}
	body, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := e.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, role := range []reviewerRole{reviewerAdmin, reviewerSteward} {
		got, err := replayRoleDonation(t.Context(), tx, idempotency.Decision{ResponseBody: body, HTTPStatus: http.StatusOK}, role, viewer, id)
		if err != nil || !got.replayed || got.status != http.StatusOK {
			t.Fatalf("replay %s: %v", role, err)
		}
		var receipt AdminDonation
		if json.Unmarshal(got.body, &receipt) != nil || receipt.ID != d.ID || receipt.Handling.State != "processed" ||
			receipt.Owner == nil || receipt.Owner.UserID != strconv.FormatInt(owner, 10) || len(receipt.Keys) != 1 ||
			receipt.Keys[0].BindingCount != "3" || receipt.Keys[0].Idle || receipt.Keys[0].Usage.UnattributedTotalTokens != exact {
			t.Fatalf("replay %s changed the recorded donation", role)
		}
	}
}

func TestPublicReceiptsKeepPresenceAndNeverExposePrivateFields(t *testing.T) {
	const policy = `"donation_id":"1","donation_key_id":"2","failure_disable_threshold":"3","failure_streak":"4","failure_disabled":true,"revision":"5"`
	for _, status := range []string{"", `"smart_backoff":null,`, `"smart_backoff":{"state":"waiting","reason":"quota","source":"custom_rule","retry_at":42},`} {
		stored := []byte("{" + status + policy + "}")
		got, err := ReplayFailurePolicy(idempotency.Decision{ResponseBody: stored, HTTPStatus: http.StatusOK})
		if err != nil || !got.Replayed || !bytes.Equal(got.Body, stored) || got.Value.FailureStreak != "4" {
			t.Fatalf("failure policy changed: %v", err)
		}
	}
	for _, raw := range []string{`{"id":"1","keys":[{"id":"2","safe_note":"private"}]}`, `{"id":"1"}{"extra":true}`} {
		if _, err := replay[Donation](idempotency.Decision{ResponseBody: []byte(raw)}); !errors.Is(err, ErrInvariant) {
			t.Fatal("a non-public field or trailing data could be returned")
		}
	}
}

func TestNarrowRecordedDonationPreservesAbsentFields(t *testing.T) {
	stored := []byte(`{"id":"1","owner":{"user_id":"7"},"can_force_reject":true,"keys":[{"id":"2","endpoint_key_id":"5","can_manage":true,"usage":{"tokens_used":"9007199254740993"}}]}`)
	got, err := narrowRecordedDonation(stored, StewardDonation{Keys: []StewardDonationKey{{}}})
	var view StewardDonation
	if err != nil || json.Unmarshal(got, &view) != nil || view.Owner != nil || view.CanForceReject ||
		len(view.Keys) != 1 || view.Keys[0].EndpointKeyID != nil || view.Keys[0].CanManage ||
		view.Keys[0].Usage.TokensUsed != "9007199254740993" || bytes.Contains(got, []byte("binding_count")) ||
		bytes.Contains(got, []byte("idle")) {
		t.Fatal("narrowed replay gained unrecorded fields or retained a private identity", err)
	}
}
