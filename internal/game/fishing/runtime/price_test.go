package runtime

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func TestFishingQuoteBoundsWholeBatchBeforeAnyCharge(t *testing.T) {
	f := newGameFixture(t, nil)
	user := f.seedUser("quoted-catch", fixtureFunding)
	api := &httpAPI{service: f.service}
	setPrice := func(milli string) {
		t.Helper()
		if _, err := f.database.Exec(`UPDATE site_config SET value=? WHERE key='game_fishing_bait_worm_price_milli'`, milli); err != nil {
			t.Fatal(err)
		}
	}
	post := func(body string, status int, code string) FishingBatchResult {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, RouteFishingBatches, strings.NewReader(body))
		r.Header.Set("Idempotency-Key", validTestKey(700))
		w := httptest.NewRecorder()
		api.start(w, r, resources.UserPrincipal{UserID: user})
		if w.Code != status {
			t.Fatalf("%s: got %d %s, want %d", body, w.Code, w.Body.String(), status)
		}
		if status != 200 {
			var failure struct{ Error struct{ Code string } }
			if json.Unmarshal(w.Body.Bytes(), &failure) != nil || failure.Error.Code != code {
				t.Fatal(w.Body.String())
			}
			return FishingBatchResult{}
		}
		var result FishingBatchResult
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	const quoted = `{"bait":"worm","count":10,"expected_price":"25000"}`
	before := f.scalar(`SELECT COUNT(*) FROM credit_operations`)
	setPrice("2500001")
	post(`{"bait":"worm","count":10}`, 409, "refresh_required")
	for _, bad := range []string{`null`, `""`, `25000`, `"-1"`, `"25000.00"`, `"25000.0001"`, `"25000","expected_price":"26000"`} {
		post(`{"bait":"worm","count":10,"expected_price":`+bad+`}`, 400, "invalid_request")
	}
	post(quoted, 409, "refresh_required")
	post(`{"bait":"worm","count":10,"expected_price":"0"}`, 409, "refresh_required")
	if f.random.callCount() != 0 || f.scalar(`SELECT COUNT(*) FROM credit_operations`) != before || f.scalar(`SELECT COUNT(*) FROM game_fishing_batches`) != 0 || f.scalar(`SELECT COUNT(*) FROM idempotency_records WHERE scope='game_fishing'`) != 0 || f.scalar(`SELECT COUNT(*) FROM user_activity_daily WHERE user_id=?`, user) != 0 {
		t.Fatal("a rejected price drew, charged or recorded a start")
	}

	// A cut of one millicredit per bait reduces a ten-catch total by 0.01.
	setPrice("2499999")
	result := post(quoted, 200, "")
	if result.EntryTotal != "24999.99" || result.UnitPrice != "2499.999" || result.Payment.General != "24999.99" || result.IdempotentReplay {
		t.Fatalf("price cut not passed through: %+v", result)
	}
	setPrice("3000000")
	calls := f.random.callCount()
	replay := post(quoted, 200, "")
	if !replay.IdempotentReplay || replay.BatchID != result.BatchID || replay.Payment != result.Payment {
		t.Fatalf("price change lost original receipt: %+v", replay)
	}
	post(`{"bait":"worm","count":10,"expected_price":"30000"}`, 409, "conflict")
	post(`{"bait":"worm","count":10}`, 409, "conflict")
	if f.random.callCount() != calls || f.scalar(`SELECT COUNT(*) FROM game_fishing_batches`) != 1 || f.scalar(`SELECT COUNT(*) FROM credit_operations WHERE kind='fishing_reserve'`) != 1 {
		t.Fatal("replayed or conflicting price started another batch")
	}
}

func TestFishingUnquotedRequestOnlyFindsExistingBatch(t *testing.T) {
	f := newGameFixture(t, nil)
	ctx := t.Context()
	user := f.seedUser("old-catch", fixtureFunding)
	f.service.beforeSettlement = func(string) error { return errInjected }
	input := quotedStart(user, "worm", 1, validTestKey(710))
	_, pending, err := f.service.StartFishing(ctx, input)
	if err != nil || pending == nil {
		t.Fatal("reserve", err)
	}

	// Reproduce the released request digest without deriving it from today's DTO.
	old := StartInput{UserID: user, Bait: "worm", Count: 1, IdempotencyKey: validTestKey(711)}
	actor, err := idempotency.ActorScopeHash("user", strconv.FormatInt(user, 10))
	if err != nil {
		t.Fatal(err)
	}
	digest, err := idempotency.RequestDigest(idempotency.DigestInput{ActorScopeHash: actor, Method: "POST", Route: RouteFishingBatches, Body: []byte(`{"bait":"worm","count":1}`)})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := f.database.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	decision, err := idempotency.Begin(ctx, tx, idempotency.BeginInput{Scope: idempotency.ScopeGameFishing, ActorHash: actor, Key: old.IdempotencyKey, RequestHash: digest, DecisionNow: fixtureNow})
	if err != nil || decision.Kind != idempotency.Proceed {
		t.Fatal(decision.Kind, err)
	}
	if err = idempotency.Complete(ctx, tx, decision, 202, []byte(`{"batch_id":"`+pending.BatchID+`"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`UPDATE site_config SET value='2750000' WHERE key='game_fishing_bait_worm_price_milli'`); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	calls := f.random.callCount()
	for _, op := range []StartInput{old, input} {
		_, got, err := f.service.StartFishing(ctx, op)
		if err != nil || got == nil || got.BatchID != pending.BatchID || got.EntryTotal != "2500" {
			t.Fatal("lost pending batch", got, err)
		}
	}
	input.IdempotencyKey = old.IdempotencyKey
	if _, _, err := f.service.StartFishing(ctx, input); !errors.Is(err, ErrConflict) {
		t.Fatal("old key accepted a different request", err)
	}
	f.service.beforeSettlement = nil
	if _, err = f.service.settle(ctx, pending.BatchID, user, fixtureNow, false); err != nil {
		t.Fatal(err)
	}
	replay, _, err := f.service.StartFishing(ctx, old)
	if err != nil || replay == nil || !replay.IdempotentReplay || replay.BatchID != pending.BatchID || replay.EntryTotal != "2500" || f.random.callCount() != calls {
		t.Fatal("old request did not return the original catch", replay, err)
	}
}
