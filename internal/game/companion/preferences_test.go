package companion

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

type preferenceAuthorizer struct{}

func (preferenceAuthorizer) AuthorizeUserMutation(_ context.Context, _ *sql.Tx, user int64) error {
	if user == 3 {
		return resources.ErrForbidden
	}
	return nil
}

func TestIndependentCompanionPreferences(t *testing.T) {
	s := fixture(t)
	s.shared.UserAuthorizer = preferenceAuthorizer{}
	patch := func(user int64, game, body string, wantErr error) preferences {
		t.Helper()
		r := httptest.NewRequest(http.MethodPatch, "/preferences", strings.NewReader(body))
		v, err := s.request(r, user, game, "/preferences")
		if !errors.Is(err, wantErr) {
			t.Fatalf("PATCH %s: error %v, want %v", body, err, wantErr)
		}
		if err != nil {
			return preferences{}
		}
		return v.(preferences)
	}
	const remember = `{"memory":"opponent","expected_memory":"none"}`
	const share = `{"contribute":true,"expected_contribute":false}`
	const stop = `{"contribute":false,"expected_contribute":true}`
	patch(3, "bidding", remember, resources.ErrForbidden)
	for _, body := range []string{
		"{}", "null", `{"memory":"none"}`, `{"expected_memory":"shared"}`,
		`{"memory":"all","expected_memory":"none"}`, `{"memory":"none","expected_memory":"all"}`,
		`{"contribute":false}`, `{"contribute":true,"expected_contribute":null}`,
		`{"contribute":null,"expected_contribute":false}`, `{"expected_contribute":false}`,
		`{"contribute":true,"expected_contribute":false,"memory":"none","expected_memory":"shared"}`,
		`{"contribute":false,"expected_contribute":true,"extra":true}`, share + "{}",
	} {
		patch(1, "bidding", body, errInput)
	}
	var rows int
	if err := s.shared.Database.QueryRow("SELECT count(*) FROM companion_preferences").Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("a rejected edit created preferences: rows=%d err=%v", rows, err)
	}

	patch(1, "bidding", remember, nil)
	patch(1, "bidding", `{"memory":"shared","expected_memory":"none"}`, errPreferencesChanged)
	for _, body := range []string{share, remember, share} {
		if got := patch(1, "bidding", body, nil); got != (preferences{Memory: "opponent", Contribute: true}) {
			t.Fatalf("lost an independent choice after %s: %+v", body, got)
		}
	}
	patch(1, "bidding", `{"contribute":false,"expected_contribute":false}`, errPreferencesChanged)
	for _, body := range []string{stop, stop, remember} {
		if got := patch(1, "bidding", body, nil); got != (preferences{Memory: "opponent"}) {
			t.Fatalf("restored consent after %s: %+v", body, got)
		}
	}
	if got := patch(1, "likes", share, nil); got.Memory != "none" {
		t.Fatalf("memory crossed games: %+v", got)
	}
	if got := patch(2, "bidding", share, nil); got.Memory != "none" {
		t.Fatalf("memory crossed players: %+v", got)
	}
}

func TestCompanionStartChecksChoicesBeforeReserving(t *testing.T) {
	s := fixture(t)
	input := start{Mode: "standard", Program: "official", Difficulty: 1}
	key := token(20)
	no := false
	for _, tc := range []struct {
		expected preferenceCheck
		err      error
	}{
		{preferenceCheck{Memory: "none"}, errInput},
		{preferenceCheck{Contribute: &no}, errInput},
		{preferenceCheck{Memory: "opponent", Contribute: &no}, errPreferencesChanged},
	} {
		tx, err := s.shared.Database.Begin()
		if err != nil {
			t.Fatal(err)
		}
		input.Expected = &tc.expected
		m, err := s.create(t.Context(), tx, 1, "bidding", key, input)
		tx.Rollback()
		if !errors.Is(err, tc.err) || m.startReservation != nil || m.ID != "" {
			t.Fatalf("stale or incomplete choices: err=%v, reserved=%t, id=%q", err, m.startReservation != nil, m.ID)
		}
	}

	// Old clients omit the snapshot. They must still be able to recover a
	// committed start with its original request hash.
	const oldBody = `{"mode":"standard","program":"official","difficulty":1,"constraints":null,"setup":null}`
	m := createGame(t, s, 1, "bidding", "official", key)
	if _, err := s.shared.Database.Exec("UPDATE companion_matches SET start_hash=? WHERE id=?", digest([]byte(oldBody)), m.ID); err != nil {
		t.Fatal(err)
	}
	if replay := createGame(t, s, 1, "bidding", "official", key); replay.ID != m.ID {
		t.Fatal("start without expected_preferences did not recover the original match")
	}
}
