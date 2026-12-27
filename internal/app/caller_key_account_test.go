package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestCallerKeyRegenerationChecksAccountBeforeGeneration(t *testing.T) {
	f := newActivityWireFixture(t)
	principal := f.users[0]
	other := f.users[1].ID
	const path = "/api/caller-key"
	const regenerate = path + "/regenerate"
	generation := func() string {
		t.Helper()
		r := f.request("GET", path, nil, principal.Cookie, false)
		value := r.Header().Get("X-Nonbiri-CallerKey-Generation")
		if r.Code != 200 || value == "" {
			t.Fatal("missing caller key generation")
		}
		return value
	}

	before := generation()
	body := fmt.Sprintf(`{"expected_generation":%q}`, before)
	rewardRequest(t, f, "GET", path, "", "", 409, other)
	rewardRequest(t, f, "GET", path, "", "", 400, principal.ID, principal.ID)
	rewardRequest(t, f, "POST", regenerate, body, "", 409, other)
	rewardRequest(t, f, "POST", regenerate, body, "", 400, principal.ID, principal.ID)
	if generation() != before {
		t.Fatal("a mismatched page replaced the caller key")
	}
	rewardRequest(t, f, "GET", path, "", "", 200, principal.ID)
	rewardRequest(t, f, "POST", regenerate, body, "", 200, principal.ID)
	after := generation()
	if after == before {
		t.Fatal("the current account could not replace its key")
	}
	replay := f.request("POST", regenerate, map[string]string{"expected_generation": before}, principal.Cookie, false)
	if replay.Code != 409 || strings.Contains(replay.Body.String(), "account_changed") || generation() != after {
		t.Fatal("a stale generation should conflict without a second replacement")
	}
}
