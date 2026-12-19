package whalehaven

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/internal/whalehaven/assets"
	"github.com/waiting-here/NonbiriAPI/internal/whalehaven/config"
)

type stationFixture struct {
	store   *db.Store
	service *Service
	at      time.Time
	denied  bool
	routes  map[string]resources.AuthorizedUserHandler
}

func (f *stationFixture) AuthorizeUserMutation(context.Context, *sql.Tx, int64) error {
	if f.denied {
		return authz.ErrForbidden
	}
	return nil
}
func (f *stationFixture) AuthorizeAdmin(context.Context, *sql.Tx, int64) error        { return nil }
func (f *stationFixture) AuthorizeUserActivity(context.Context, *sql.Tx, int64) error { return nil }
func (f *stationFixture) RegisterUserRoute(method, path string, handler resources.AuthorizedUserHandler) error {
	f.routes[method+" "+path] = handler
	return nil
}
func newStationFixture(t *testing.T) *stationFixture {
	t.Helper()
	v, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { v.Close() })
	path := filepath.Join(t.TempDir(), "whale.sqlite")
	dbfixture.Materialize(t, path, v)
	store, err := db.Open(path, v)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	f := &stationFixture{store: store, at: time.Unix(1794992400, 0), routes: map[string]resources.AuthorizedUserHandler{}}
	repo, err := activities.NewRepository(activities.RepositoryConfig{Store: store, UserFinalAuth: f, AdminFinalAuth: f, UserGate: f, CursorKeys: v})
	if err != nil {
		t.Fatal(err)
	}
	pools, err := activities.NewService(activities.ServiceConfig{Repository: repo})
	if err != nil {
		t.Fatal(err)
	}
	f.service = New(store, f, pools, func() time.Time { return f.at })
	if err = f.service.Register(f); err != nil {
		t.Fatal(err)
	}
	return f
}
func (f *stationFixture) enable(t *testing.T) {
	t.Helper()
	if err := f.store.SetSiteTimezoneOffsetMinutes(480); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='1',updated_at=? WHERE key='games_enabled'", f.at.Unix()); err != nil {
		t.Fatal(err)
	}
	cfg := config.Defaults()
	cfg.Enabled = true
	cfg.ExchangeEnabled = true
	raw, _ := json.Marshal(cfg)
	if _, err := f.store.DB().Exec("INSERT INTO whale_haven_settings(revision,effective_at,document) VALUES(2,?,?)", f.at.UnixMilli(), string(raw)); err != nil {
		t.Fatal(err)
	}
}
func (f *stationFixture) user(t *testing.T, nick string) (id int64) {
	t.Helper()
	ctx := t.Context()
	tx, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	row, err := tx.Exec(`INSERT INTO users(username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(?,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),?,?)`, nick, f.at.Unix(), f.at.Unix())
	if err != nil {
		t.Fatal(err)
	}
	id, err = row.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	for _, currency := range []ledger.Asset{ledger.General, ledger.Game} {
		if _, err = ledger.CreateUserAssetAccount(ctx, tx, id, currency, f.at.Unix()); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return
}
func (f *stationFixture) call(t *testing.T, id int64, route string, input map[string]any, requestKey string, status int) map[string]any {
	t.Helper()
	method := "GET"
	var raw []byte
	if input != nil {
		method = "POST"
		raw, _ = json.Marshal(input)
	}
	req := httptest.NewRequestWithContext(t.Context(), method, "/api/games/whale-haven/"+route, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", requestKey)
	rec := httptest.NewRecorder()
	handler := f.routes[method+" "+req.URL.Path]
	if handler == nil {
		t.Fatal("missing route", route)
	}
	handler(rec, req, resources.UserPrincipal{UserID: id})
	if rec.Code != status {
		t.Fatalf("%s: %d want %d: %s", route, rec.Code, status, rec.Body.String())
	}
	var value map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &value); err != nil {
		t.Fatal(err)
	}
	return value
}
func (f *stationFixture) adopt(t *testing.T, id int64, name string) map[string]any {
	return f.call(t, id, "actions", map[string]any{"type": "adopt", "name": name, "open": true, "expected_profile_revision": "1", "expected_settings_revision": "2"}, "adopt-whale-fresh-player-house", 200)
}

type whaleMutationCheck func() error

func (check whaleMutationCheck) AuthorizeUserMutation(context.Context, *sql.Tx, int64) error {
	return check()
}

func TestWhaleHTTPCanceledRequests(t *testing.T) {
	f := newStationFixture(t)
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	serverFailure := errors.New("server stopped the operation")
	for _, tc := range []struct {
		name                                           string
		cancelRequest, expired, duringBody, noResponse bool
		cause, failure                                 error
	}{
		{name: "client left during request", cancelRequest: true, failure: fmt.Errorf("read: %w", context.Canceled), noResponse: true},
		{name: "client canceled all operations", cancelRequest: true, failure: errors.Join(context.Canceled, fmt.Errorf("close: %w", context.Canceled)), noResponse: true},
		{name: "rollback failed after client canceled", cancelRequest: true, failure: errors.Join(context.Canceled, serverFailure)},
		{name: "client left while sending body", duringBody: true, cancelRequest: true, failure: context.Canceled, noResponse: true},
		{name: "body read deadline expired", duringBody: true, failure: context.DeadlineExceeded},
		{name: "dependency canceled a live request", failure: context.Canceled},
		{name: "service failed as client left", cancelRequest: true, failure: serverFailure},
		{name: "server canceled with a cause", cancelRequest: true, cause: serverFailure, failure: context.Canceled},
		{name: "request deadline expired", expired: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancelCause(t.Context())
			defer cancel(nil)
			reqCtx := ctx
			if tc.expired {
				deadline, stop := context.WithDeadline(ctx, time.Now().Add(-time.Second))
				defer stop()
				reqCtx = deadline
			}
			f.service.auth = whaleMutationCheck(func() error {
				if tc.cancelRequest {
					cancel(tc.cause)
				}
				return tc.failure
			})
			const path = "/api/games/whale-haven/actions"
			var body io.Reader = strings.NewReader(`{"type":"recall_home"}`)
			if tc.duringBody {
				if tc.cancelRequest {
					cancel(tc.cause)
				}
				body = iotest.ErrReader(tc.failure)
			}
			req := httptest.NewRequestWithContext(reqCtx, "POST", path, body)
			rec := httptest.NewRecorder()
			rec.Code = 0 // Distinguish returning without writing from sending a header.
			logs.Reset()
			f.routes["POST "+path](rec, req, resources.UserPrincipal{UserID: 1})
			logged := strings.Contains(logs.String(), "Whale Haven request failed")
			if tc.noResponse {
				if rec.Code != 0 || rec.Body.Len() != 0 || logged {
					t.Fatal(rec.Code, rec.Body.String(), logs.String())
				}
			} else if rec.Code != 500 || !strings.Contains(rec.Body.String(), "internal_error") || !logged {
				t.Fatal(rec.Code, rec.Body.String(), logs.String())
			}
		})
	}
}

func TestBowlRefillHonorsConfirmedSpillAfterAutomaticRefill(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	user := f.user(t, "keeper")
	profile := f.adopt(t, user, "Fin")
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_settings SET document=json_set(document,'$.values.trough_grams',250) WHERE revision=2`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,
		'$.inventory.silver_fish',3,'$.home.buffs.autoRefillEnabled',json('true')) WHERE user_id=?`, user); err != nil {
		t.Fatal(err)
	}
	action := map[string]any{"type": "use_feed", "feedId": "silver_fish", "maxSpillGrams": 0,
		"expected_profile_revision":  strconv.FormatInt(int64(profile["snapshot"].(map[string]any)["revision"].(float64)), 10),
		"expected_settings_revision": profile["settings_revision"]}
	// A refill ticket adds a 180 g serving between the last snapshot and the click.
	f.at = f.at.Add(time.Second)
	f.call(t, user, "actions", action, "fill-bowl-without-any-spill", http.StatusConflict)
	afterRefusal := f.call(t, user, "profile", nil, "", http.StatusOK)["snapshot"].(map[string]any)
	if afterRefusal["inventory"].(map[string]any)["silver_fish"] != 2.0 {
		t.Fatal("an unconfirmed manual refill spent a serving")
	}
	action["maxSpillGrams"] = 110
	for range 2 {
		result := f.call(t, user, "actions", action, "fill-bowl-with-confirmed-spill", http.StatusOK)["snapshot"].(map[string]any)
		if result["inventory"].(map[string]any)["silver_fish"] != 1.0 || result["home"].(map[string]any)["troughGrams"] != 250.0 {
			t.Fatalf("unexpected confirmed refill: %v", result)
		}
	}
}

func TestConchActivityFromStoredV142Notes(t *testing.T) {
	for id, name := range map[string]string{
		"auto_refill": "定时续碗保温券", "aroma_boost": "五常新米增香包",
		"wardrobe_coupon": "深海裁缝海螺券", "affection_candy": "海盐牛奶糖",
	} {
		entry := eventView("1", 1000, "gacha", "海螺扭蛋 · "+id, 0, 0, false)
		if entry["conchReward"] != id || entry["title"] != "海螺扭蛋 · "+name {
			t.Errorf("old %s record: %v", id, entry)
		}
	}
}

func TestConchDrawAppliesCandyAndReplaysItsOwnPrize(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	user := f.user(t, "keeper")
	before := f.adopt(t, user, "Fin")["snapshot"].(map[string]any)
	tx, err := f.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := assets.MoveTx(t.Context(), tx, user, f.at.UnixMilli(), assets.Balance{Shards: 10}, "site_reward", ""); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`UPDATE whale_haven_settings SET document=json_set(document,
		'$.values.conch_auto_refill_weight',0,'$.values.conch_aroma_boost_weight',0,'$.values.conch_wardrobe_coupon_weight',0,
		'$.values.candy_mood',92,'$.values.candy_affection',7) WHERE revision=2`); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	spin := func(snapshot map[string]any, settings string) map[string]any {
		return map[string]any{"type": "spin_conch_gacha", "expected_profile_revision": key(int64(snapshot["revision"].(float64))), "expected_settings_revision": settings}
	}
	first := spin(before, "2")
	const firstKey = "conch-candy-draw-and-replay"
	draw := f.call(t, user, "actions", first, firstKey, 200)
	after := draw["snapshot"].(map[string]any)
	whale := after["whale"].(map[string]any)
	if draw["conch_reward"] != "affection_candy" || whale["mood"] != 92.0 || whale["affection"] != before["whale"].(map[string]any)["affection"].(float64)+7 {
		t.Fatalf("candy draw %v, whale %v", draw["conch_reward"], whale)
	}
	if !reflect.DeepEqual(before["inventory"], after["inventory"]) || !reflect.DeepEqual(before["home"].(map[string]any)["buffs"], after["home"].(map[string]any)["buffs"]) ||
		after["wallet"].(map[string]any)["conchShards"] != 5.0 {
		t.Fatal("candy should consume five shards and leave stored items alone")
	}
	fresh := f.call(t, user, "profile", nil, "", 200)
	event := fresh["snapshot"].(map[string]any)["logs"].([]any)[0].(map[string]any)
	if fresh["conch_reward"] != nil || event["title"] != "海螺扭蛋 · 海盐牛奶糖" || event["conchReward"] != draw["conch_reward"] {
		t.Fatalf("reloaded candy event %v", event)
	}
	// Replay after a different prize and after the first draw has left the 40-entry timeline.
	if _, err := f.store.DB().Exec(`INSERT INTO whale_haven_settings(revision,effective_at,document)
		SELECT 3,effective_at,json_set(document,'$.values.conch_affection_candy_weight',0,'$.values.conch_wardrobe_coupon_weight',1)
		FROM whale_haven_settings WHERE revision=2`); err != nil {
		t.Fatal(err)
	}
	second := f.call(t, user, "actions", spin(after, "3"), "conch-coupon-next-draw", 200)
	if second["conch_reward"] != "wardrobe_coupon" {
		t.Fatal(second["conch_reward"])
	}
	if _, err := f.store.DB().Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<39)
		INSERT INTO whale_haven_events(user_id,created_at,kind,text) SELECT ?,?,'interact','摸头' FROM n`, user, f.at.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	retry := f.call(t, user, "actions", first, firstKey, 200)
	if got := f.call(t, user, "actions/receipt", first, firstKey, 200)["receipt"]; !reflect.DeepEqual(got, retry) {
		t.Fatal("receipt did not return the original prize with current progress", got)
	}
	snap := retry["snapshot"].(map[string]any)
	buffs := snap["home"].(map[string]any)["buffs"].(map[string]any)
	if retry["operation_id"] != draw["operation_id"] || retry["conch_reward"] != draw["conch_reward"] ||
		snap["wallet"].(map[string]any)["conchShards"] != 0.0 || buffs["wardrobeDiscountCoupons"] != 1.0 ||
		snap["whale"].(map[string]any)["affection"] != whale["affection"] {
		t.Fatal("replay changed the original prize or awarded it twice")
	}
	logs := snap["logs"].([]any)
	if len(logs) != 40 || logs[39].(map[string]any)["conchReward"] != "wardrobe_coupon" {
		t.Fatal("expected the later coupon as the only draw on the current timeline")
	}
}

func TestStationExchangeSharedWalletAndReplay(t *testing.T) {
	f := newStationFixture(t)
	user := f.user(t, "player")
	if v := f.call(t, user, "availability", nil, "", http.StatusOK); v["enabled"] != false {
		t.Fatal(v)
	}
	f.enable(t)
	tx, err := f.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err = assets.MoveTx(t.Context(), tx, user, f.at.UnixMilli(), assets.Balance{Pearls: 80, Shards: 2}, "site_reward", ""); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	f.adopt(t, user, "蓝鲸")
	quote := f.call(t, user, "exchange/quote", map[string]any{"quantity": "1"}, "", 200)
	if quote["max_lots"] != "15" || quote["net_general_milli"] != "4550000" || quote["platform_milli"] != "150000" || quote["thursday_milli"] != "150000" || quote["welfare_milli"] != "150000" {
		t.Fatal(quote)
	}
	body := map[string]any{"quantity": "1", "expected_profile_revision": quote["profile_revision"], "expected_settings_revision": quote["settings_revision"]}
	const token = "exchange-whale-once-for-owner"
	if got := f.call(t, user, "exchange/receipt", body, token, 200)["receipt"]; got != nil {
		t.Fatal("a quote is not a completed exchange")
	}
	value := f.call(t, user, "exchange", body, token, 200)
	if got := f.call(t, user, "exchange/receipt", body, token, 200)["receipt"]; !reflect.DeepEqual(got, value) {
		t.Fatal("exchange receipt changed balance or operation", got)
	}
	got := value["snapshot"].(map[string]any)["wallet"].(map[string]any)
	if got["generalMilli"] != "4550000" || got["pearls"] != float64(75) || got["conchShards"] != float64(2) || got["dailyPearlExchanged"] != float64(5) {
		t.Fatal(got)
	}
	if f.call(t, user, "exchange", body, token, 200)["operation_id"] != value["operation_id"] {
		t.Fatal("repeat changed operation")
	}
	f.denied = true
	f.call(t, user, "exchange", body, token, 403)
	f.denied = false
	rejected := f.call(t, user, "exchange", body, token+"-stale", 409)
	if !strings.Contains(rejected["error"].(map[string]any)["message"].(string), "小筑状态有变化") {
		t.Fatal(rejected)
	}
	outdatedSettings := map[string]any{"quantity": "1", "expected_profile_revision": quote["profile_revision"], "expected_settings_revision": "1"}
	rejected = f.call(t, user, "exchange", outdatedSettings, token+"-old-rules", 409)
	if !strings.Contains(rejected["error"].(map[string]any)["message"].(string), "运营设置已有调整") {
		t.Fatal(rejected)
	}
	body["quantity"] = "2"
	f.call(t, user, "exchange", body, token, 409)
	var n int
	err = f.store.ReadDB().QueryRow("SELECT count(*) FROM whale_haven_movements WHERE user_id=? AND reason='exchange'", user).Scan(&n)
	if err != nil || n != 1 {
		t.Fatal(n, err)
	}
	// The rice bowl is charged only to the game wallet.
	snapshot := value["snapshot"].(map[string]any)
	buy := map[string]any{"type": "buy_feed", "feedId": "silver_fish", "expected_settings_revision": "2", "expected_profile_revision": strconv.Itoa(int(snapshot["revision"].(float64)))}
	f.call(t, user, "actions", buy, "buy-from-empty-game-wallet", 409)
	profile := f.call(t, user, "profile", nil, "", 200)["snapshot"].(map[string]any)
	if profile["inventory"].(map[string]any)["silver_fish"] != float64(0) {
		t.Fatal(profile["inventory"])
	}
	// Fund only game credits and buy several portions in a single operation.
	tx, err = f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	purse, err := ledger.UserAssetAccount(t.Context(), tx, user, ledger.Game)
	if err != nil {
		t.Fatal(err)
	}
	issuing, err := ledger.CodedAssetAccount(t.Context(), tx, "external", ledger.Game)
	if err != nil {
		t.Fatal(err)
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		t.Fatal(err)
	}
	price := config.Defaults().Value("feed_silver_fish_price_milli")
	plan, err := ledger.NewAdminGameAdjustment(ledger.Meta{OperationID: op, ActorUserID: user, CreatedAt: f.at.Unix()}, purse.ID, issuing.ID, ledger.AmountFromMilli(3*price), "fund purchase test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = ledger.Apply(t.Context(), tx, plan); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	buy["quantity"] = 0
	f.call(t, user, "actions", buy, "zero-portion-game-purchase", 400)
	buy["quantity"] = 3
	bought := f.call(t, user, "actions", buy, "three-portion-game-purchase", 200)["snapshot"].(map[string]any)
	if bought["inventory"].(map[string]any)["silver_fish"] != float64(3) || bought["wallet"].(map[string]any)["gameMilli"] != "0" || bought["wallet"].(map[string]any)["generalMilli"] != "4550000" {
		t.Fatal(bought)
	}

	body["quantity"] = "1"
	f.at = f.at.Add(24*time.Hour - time.Millisecond)
	if f.call(t, user, "exchange", body, token, 200)["operation_id"] != value["operation_id"] {
		t.Fatal("exchange receipt expired early")
	}
	f.at = f.at.Add(time.Millisecond)
	f.call(t, user, "exchange", body, token, 409)
	if _, err := f.service.retainReceipts(t.Context()); err != nil {
		t.Fatal(err)
	}
	f.call(t, user, "exchange", body, token, 409)
	if err := f.store.ReadDB().QueryRow("SELECT count(*) FROM whale_haven_movements WHERE user_id=? AND reason='exchange'", user).Scan(&n); err != nil || n != 1 {
		t.Fatalf("exchange movements after receipt expiry=%d err=%v", n, err)
	}
}

func TestHavenCheckReceiptNeverPlacesAnOrder(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	user, neighbor := f.user(t, "buyer"), f.user(t, "neighbor")
	f.adopt(t, user, "Ripple")
	f.adopt(t, neighbor, "Mist")
	f.fundWallet(t, user, ledger.General, 20_000_000)
	order := map[string]any{"type": "buy_feed", "feedId": "silver_fish", "quantity": 1,
		"expected_profile_revision": "2", "expected_settings_revision": "2"}
	const key = "buy-food-lost-both-replies"
	lookup := func(id int64, want any) {
		t.Helper()
		result := f.call(t, id, "actions/receipt", order, key, http.StatusOK)
		if receipt, ok := result["receipt"]; !ok || !reflect.DeepEqual(receipt, want) {
			t.Fatalf("receipt=%v, want %v", result, want)
		}
	}
	lookup(user, nil)
	first := f.call(t, user, "actions", order, key, http.StatusOK)
	lookup(user, first)
	lookup(neighbor, nil)
	f.denied = true
	f.call(t, user, "actions/receipt", order, key, http.StatusForbidden)
	f.denied = false
	f.call(t, user, "actions/receipt", order, "", http.StatusBadRequest)
	order["quantity"] = 2
	f.call(t, user, "actions/receipt", order, key, http.StatusConflict)
	order["quantity"] = 1

	// A receipt lookup must work even while another action holds the writer.
	tx, err := f.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	body, err := json.Marshal(order)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(ctx, "POST", "/api/games/whale-haven/actions/receipt", bytes.NewReader(body))
	req.Header.Set("Idempotency-Key", key)
	if _, err := f.service.handle(req, user, "actions/receipt"); err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	f.at = f.at.Add(24*time.Hour - time.Second)
	existing := f.call(t, user, "actions/receipt", order, key, http.StatusOK)["receipt"]
	if existing.(map[string]any)["operation_id"] != first["operation_id"] {
		t.Fatal("receipt lost before expiry")
	}
	f.at = f.at.Add(time.Second)
	lookup(user, nil)
	var receipts int
	if err := f.store.ReadDB().QueryRow("SELECT count(*) FROM whale_haven_receipts WHERE user_id=?", user).Scan(&receipts); err != nil || receipts != 2 {
		t.Fatalf("lookup created or deleted a receipt: count=%d err=%v", receipts, err)
	}
}

func TestWhaleReceiptsExpireInBatchesWithoutAnotherPlayerAction(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	keeper := f.user(t, "keeper")
	offline := f.user(t, "offline")
	first := f.adopt(t, keeper, "Fin")
	f.adopt(t, offline, "Misty")
	if _, err := f.store.DB().Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
INSERT INTO whale_haven_receipts(user_id,key_hash,request_hash,operation_id,created_at)
SELECT ?,randomblob(32),zeroblob(32),'test-'||i,? FROM n`, receiptBatchSize, keeper, f.at.Unix()); err != nil {
		t.Fatal(err)
	}
	count := func(want int) {
		t.Helper()
		var n int
		if err := f.store.ReadDB().QueryRow("SELECT count(*) FROM whale_haven_receipts").Scan(&n); err != nil || n != want {
			t.Fatalf("receipts=%d want %d err=%v", n, want, err)
		}
	}
	f.at = f.at.Add(24*time.Hour - time.Millisecond)
	if f.adopt(t, keeper, "Fin")["operation_id"] != first["operation_id"] {
		t.Fatal("adoption could not replay at the end of the first day")
	}
	// No expired receipts should mean no wait for the writer.
	tx, err := f.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	full, err := f.service.retainReceipts(ctx)
	cancel()
	tx.Rollback()
	if err != nil || full {
		t.Fatalf("idle receipt sweep full=%t err=%v", full, err)
	}
	count(receiptBatchSize + 2)

	// Reuse an expired key before maintenance catches up. Other expired
	// actions, even for the same player, belong to the bounded sweeper.
	f.at = f.at.Add(time.Millisecond)
	const token = "adopt-whale-fresh-player-house"
	closeDoor := map[string]any{"type": "set_open", "open": false, "expected_profile_revision": "2", "expected_settings_revision": "2"}
	fresh := f.call(t, keeper, "actions", closeDoor, token, 200)
	if fresh["operation_id"] == first["operation_id"] {
		t.Fatal("expired key kept the old operation")
	}
	count(receiptBatchSize + 2)
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='0',updated_at=? WHERE key='games_enabled'", f.at.Unix()); err != nil {
		t.Fatal(err)
	}
	sweep := func(wantFull bool, wantCount int) {
		t.Helper()
		full, err := f.service.retainReceipts(t.Context())
		if err != nil || full != wantFull {
			t.Fatalf("receipt sweep full=%t want %t err=%v", full, wantFull, err)
		}
		count(wantCount)
	}
	sweep(true, 2)
	sweep(false, 1)
	if f.call(t, keeper, "actions", closeDoor, token, 200)["operation_id"] != fresh["operation_id"] {
		t.Fatal("cleanup removed the replacement receipt")
	}
	f.at = f.at.Add(30 * 24 * time.Hour)
	sweep(false, 0)
}

func TestStationInteractionAwardsPersistAndRenewAtSiteMidnight(t *testing.T) {
	f := newStationFixture(t)
	// The fixture's site day changes at 16:00 UTC.
	f.at = time.Date(2026, 11, 20, 15, 59, 55, 0, time.UTC)
	f.enable(t)
	user := f.user(t, "keeper")
	other := f.user(t, "neighbor")
	read := func(v map[string]any) map[string]any { return v["snapshot"].(map[string]any) }
	value := read(f.adopt(t, user, "小鲸"))
	f.adopt(t, other, "鲸鲸")
	var body map[string]any
	for i := 1; i <= 4; i++ {
		body = map[string]any{"type": "chat", "expected_profile_revision": strconv.Itoa(int(value["revision"].(float64))), "expected_settings_revision": "2"}
		value = read(f.call(t, user, "actions", body, "award-on-chat-number-"+strconv.Itoa(i), 200))
		if value["interactionAffectionRemaining"] != float64(max(0, 3-i)) || value["whale"].(map[string]any)["affection"] != float64(120+2*min(i, 3)) {
			t.Fatalf("chat %d: %+v", i, value["whale"])
		}
	}
	if v := read(f.call(t, other, "profile", nil, "", 200)); v["interactionAffectionRemaining"] != float64(3) {
		t.Fatal("another player lost an award")
	}
	tx, err := f.store.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	exported, err := Export(t.Context(), tx, user, f.at.Unix(), 100)
	_ = tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	var saved struct {
		Profile map[string]any `json:"profile"`
	}
	if err := json.Unmarshal(exported, &saved); err != nil || saved.Profile["daily_interaction_affection_remaining"] != float64(0) {
		t.Fatalf("exported interaction allowance = %v, error = %v", saved.Profile["daily_interaction_affection_remaining"], err)
	}
	f.at = f.at.Add(6 * time.Second)
	value = read(f.call(t, user, "actions", body, "award-on-chat-number-4", 200))
	if value["interactionAffectionRemaining"] != float64(3) || value["whale"].(map[string]any)["affection"] != float64(126) {
		t.Fatal("replayed chat at site midnight consumed an award")
	}
	body["expected_profile_revision"] = strconv.Itoa(int(value["revision"].(float64)))
	value = read(f.call(t, user, "actions", body, "new-day-interaction-award", 200))
	if value["interactionAffectionRemaining"] != float64(2) || value["whale"].(map[string]any)["affection"] != float64(128) {
		t.Fatal("first chat on the new site day missing")
	}
}

func TestStationNeighborVisibilityAndGrantBeforeAdoption(t *testing.T) {
	f := newStationFixture(t)
	a := f.user(t, "public-captain")
	b := f.user(t, "never-leak-this-private-name")
	f.enable(t)
	f.adopt(t, a, "海")
	v := f.adopt(t, b, "雾")
	door := v["social"].(map[string]any)["door"].(string)
	for _, q := range []struct {
		search string
		size   int
	}{{"never-leak-this-private-name", 0}, {door, 1}, {"雾", 1}} {
		items := f.call(t, a, "neighbors/search?q="+q.search, nil, "", 200)["items"].([]any)
		if len(items) != q.size {
			t.Fatal(q, items)
		}
		if len(items) > 0 {
			p := items[0].(map[string]any)
			if p["uid"] != nil || p["discordUsername"] != nil || p["discordId"] != nil || p["publicNickname"] != "" {
				t.Fatal(p)
			}
		}
	}
	f.call(t, b, "actions", map[string]any{"type": "set_open", "open": false, "expected_profile_revision": "2", "expected_settings_revision": "2"}, "close-neighbor-whale-home", 200)
	if len(f.call(t, a, "neighbors/search?q="+door, nil, "", 200)["items"].([]any)) != 0 {
		t.Fatal("closed home listed")
	}
	f.call(t, b, "neighbors/search", nil, "", 409)
}

func TestAvailabilityHomeStatusReflectsKeeperStates(t *testing.T) {
	f := newStationFixture(t)
	a := f.user(t, "keeper-a")
	b := f.user(t, "keeper-b")
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["enabled"] != false || v["home_status"] != nil {
		t.Fatalf("disabled availability: %v", v)
	}
	f.enable(t)
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["enabled"] != true || v["home_status"] != "unadopted" {
		t.Fatalf("unadopted availability: %v", v)
	}

	f.adopt(t, a, "汐")
	adoptedB := f.adopt(t, b, "澜")
	doorB := adoptedB["social"].(map[string]any)["door"].(string)

	// Fresh adoption starts with an empty bowl until fed, so it surfaces hungry.
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["home_status"] != "hungry" {
		t.Fatalf("empty bowl availability: %v", v)
	}

	// Fill B's bowl first so B is home_ok while A (still hungry) can visit B.
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.inventory.silver_fish',2) WHERE user_id IN (?,?)`, a, b); err != nil {
		t.Fatal(err)
	}
	revB := strconv.Itoa(int(adoptedB["snapshot"].(map[string]any)["revision"].(float64)))
	f.call(t, b, "actions", map[string]any{
		"type":                       "use_feed",
		"feedId":                     "silver_fish",
		"expected_profile_revision":  revB,
		"expected_settings_revision": "2",
	}, "feed-initial-bowl-keeper-b", http.StatusOK)
	if v := f.call(t, b, "availability", nil, "", http.StatusOK); v["home_status"] != "home_ok" {
		t.Fatalf("fed home availability: %v", v)
	}

	// Send A to visit B -> A sees visiting, B sees guest_visiting.
	profA := f.call(t, a, "profile", nil, "", http.StatusOK)["snapshot"].(map[string]any)
	f.call(t, a, "actions", map[string]any{
		"type":                       "send_visit",
		"target":                     doorB,
		"allowHire":                  true,
		"expected_profile_revision":  strconv.Itoa(int(profA["revision"].(float64))),
		"expected_settings_revision": "2",
	}, "visit-neighbor-for-home-status", http.StatusOK)
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["home_status"] != "visiting" {
		t.Fatalf("visiting availability: %v", v)
	}
	if v := f.call(t, b, "availability", nil, "", http.StatusOK); v["home_status"] != "guest_visiting" {
		t.Fatalf("guest_visiting availability: %v", v)
	}

	// Recall A, feed A -> home_ok, then mark foraging -> foraging.
	profA = f.call(t, a, "profile", nil, "", http.StatusOK)["snapshot"].(map[string]any)
	recalled := f.call(t, a, "actions", map[string]any{
		"type":                       "recall_home",
		"expected_profile_revision":  strconv.Itoa(int(profA["revision"].(float64))),
		"expected_settings_revision": "2",
	}, "recall-whale-for-home-status", http.StatusOK)["snapshot"].(map[string]any)
	f.call(t, a, "actions", map[string]any{
		"type":                       "use_feed",
		"feedId":                     "silver_fish",
		"expected_profile_revision":  strconv.Itoa(int(recalled["revision"].(float64))),
		"expected_settings_revision": "2",
	}, "feed-initial-bowl-keeper-a", http.StatusOK)
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["home_status"] != "home_ok" {
		t.Fatalf("recalled fed home availability: %v", v)
	}
	// Low satiety with food in the bowl and no keeper-meal restriction stays home_ok (not hungry).
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.whale.satiety',10,'$.whale.needsKeeperMeal',json('false')) WHERE user_id=?`, a); err != nil {
		t.Fatal(err)
	}
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["home_status"] != "home_ok" {
		t.Fatalf("low satiety with food in bowl should be home_ok, got: %v", v)
	}
	// Food in bowl with needsKeeperMeal=true surfaces needs_keeper_meal.
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.whale.needsKeeperMeal',json('true')) WHERE user_id=?`, a); err != nil {
		t.Fatal(err)
	}
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["home_status"] != "needs_keeper_meal" {
		t.Fatalf("needsKeeperMeal with food in bowl should be needs_keeper_meal, got: %v", v)
	}
	f.at = f.at.Add(49 * time.Hour)
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["enabled"] != true || v["home_status"] != nil {
		t.Fatalf("old save should still open the home without an unchecked status: %v", v)
	}
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_set(snapshot,'$.whale.location.kind','foraging') WHERE user_id=?`, a); err != nil {
		t.Fatal(err)
	}
	if v := f.call(t, a, "availability", nil, "", http.StatusOK); v["home_status"] != "foraging" {
		t.Fatalf("foraging availability: %v", v)
	}
}

func (f *stationFixture) fundWallet(t *testing.T, uid int64, asset ledger.Asset, milli int64) {
	t.Helper()
	tx, err := f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	wallet, err := ledger.UserAssetAccount(t.Context(), tx, uid, asset)
	if err != nil {
		t.Fatal(err)
	}
	ext, err := ledger.CodedAssetAccount(t.Context(), tx, "external", asset)
	if err != nil {
		t.Fatal(err)
	}
	op, _ := db.GenerateOpaqueID("op_")
	meta := ledger.Meta{OperationID: op, ActorUserID: uid, CreatedAt: f.at.Unix()}
	var plan ledger.Plan
	if asset == ledger.Game {
		plan, err = ledger.NewAdminGameAdjustment(meta, wallet.ID, ext.ID, ledger.AmountFromMilli(milli), "test game fund")
	} else {
		plan, err = ledger.NewAdminUserAdjustment(meta, wallet.ID, ext.ID, ledger.AmountFromMilli(milli), 0, ledger.Amount{}, "test general fund")
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err = ledger.Apply(t.Context(), tx, plan); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestChazukeMixedPurchaseAndGuestFlickRecovery(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	host := f.user(t, "host-keeper")
	guest := f.user(t, "guest-keeper")

	hostAdopted := f.adopt(t, host, "茶鲸")
	hostDoor := hostAdopted["social"].(map[string]any)["door"].(string)
	guestAdopted := f.adopt(t, guest, "客鲸")
	guestDoor := guestAdopted["social"].(map[string]any)["door"].(string)

	// Profiles created before the new staple was introduced have no such key.
	if _, err := f.store.DB().Exec(`UPDATE whale_haven_profiles SET snapshot=json_remove(snapshot,'$.inventory.chazuke') WHERE user_id=?`, guest); err != nil {
		t.Fatal(err)
	}
	if initial := f.call(t, guest, "profile", nil, "", http.StatusOK)["snapshot"].(map[string]any)["inventory"].(map[string]any); initial["chazuke"] != 0.0 {
		t.Fatal(initial)
	}

	revHost := strconv.Itoa(int(hostAdopted["snapshot"].(map[string]any)["revision"].(float64)))
	revGuest := strconv.Itoa(int(guestAdopted["snapshot"].(map[string]any)["revision"].(float64)))
	f.fundWallet(t, guest, ledger.Game, 625_000)
	f.fundWallet(t, guest, ledger.General, 19_374_999)
	buyOne := map[string]any{
		"type":                       "buy_feed",
		"feedId":                     "chazuke",
		"quantity":                   1,
		"expected_profile_revision":  revGuest,
		"expected_settings_revision": "2",
	}
	rejected := f.call(t, guest, "actions", buyOne, "guest-buy-exact-one-chazuke", http.StatusConflict)
	if rejected["error"].(map[string]any)["code"] != "insufficient_balance" {
		t.Fatal(rejected)
	}
	before := f.call(t, guest, "profile", nil, "", 200)["snapshot"].(map[string]any)
	if before["inventory"].(map[string]any)["chazuke"] != 0.0 || before["wallet"].(map[string]any)["generalMilli"] != "19374999" || before["wallet"].(map[string]any)["gameMilli"] != "625000" {
		t.Fatal(before)
	}
	f.fundWallet(t, guest, ledger.General, 1)
	boughtOne := f.call(t, guest, "actions", buyOne, "guest-buy-exact-one-chazuke", http.StatusOK)
	replayOne := f.call(t, guest, "actions", buyOne, "guest-buy-exact-one-chazuke", http.StatusOK)
	if replayOne["operation_id"] != boughtOne["operation_id"] {
		t.Fatalf("idempotent chazuke purchase changed operation_id")
	}
	guestSnap := replayOne["snapshot"].(map[string]any)
	if guestSnap["inventory"].(map[string]any)["chazuke"] != 1.0 || guestSnap["wallet"].(map[string]any)["generalMilli"] != "0" || guestSnap["wallet"].(map[string]any)["gameMilli"] != "0" {
		t.Fatalf("unexpected guest chazuke purchase state: %v", guestSnap)
	}

	// A reused token cannot change the quantity, spend again or switch wallets.
	buyOne["quantity"] = 2
	f.call(t, guest, "actions", buyOne, "guest-buy-exact-one-chazuke", http.StatusConflict)
	tx, err := f.store.ReadDB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	history, err := ledger.UserHistory(t.Context(), tx, guest, f.at.Unix(), ledger.HistoryFilter{Asset: "all", Category: "whale_haven", Page: 1, PageSize: 10})
	tx.Rollback()
	if err != nil || len(history.Data) != 2 {
		t.Fatal(history, err)
	}
	deltas := map[ledger.Asset]string{}
	for _, row := range history.Data {
		if row.Kind != ledger.KindWhaleFeedPurchase || row.OperationID != boughtOne["operation_id"] {
			t.Fatal(row)
		}
		deltas[row.Asset] = row.Delta
	}
	if deltas[ledger.Game] != "-625" || deltas[ledger.General] != "-19375" {
		t.Fatal(deltas)
	}

	f.fundWallet(t, host, ledger.General, -1234)
	f.fundWallet(t, host, ledger.Game, 50_000_000)
	boughtTwo := f.call(t, host, "actions", map[string]any{
		"type":                       "buy_feed",
		"feedId":                     "chazuke",
		"quantity":                   2,
		"expected_profile_revision":  revHost,
		"expected_settings_revision": "2",
	}, "host-buy-two-chazuke-portions", http.StatusOK)["snapshot"].(map[string]any)
	if boughtTwo["inventory"].(map[string]any)["chazuke"] != 2.0 || boughtTwo["wallet"].(map[string]any)["generalMilli"] != "-1234" || boughtTwo["wallet"].(map[string]any)["gameMilli"] != "10000000" {
		t.Fatalf("unexpected host two-portion chazuke state: %v", boughtTwo)
	}

	// Put host whale to sleep (after serving chazuke) so ONLY the guest eats from host's chazuke bowl, making recovered grams exact!
	revHost = strconv.Itoa(int(boughtTwo["revision"].(float64)))
	fedHost := f.call(t, host, "actions", map[string]any{
		"type":                       "use_feed",
		"feedId":                     "chazuke",
		"expected_profile_revision":  revHost,
		"expected_settings_revision": "2",
	}, "host-serve-chazuke-portion-1", http.StatusOK)["snapshot"].(map[string]any)
	if fedHost["home"].(map[string]any)["troughFeedType"] != "chazuke" || fedHost["home"].(map[string]any)["troughGrams"] != 180.0 {
		t.Fatalf("unexpected fed chazuke bowl: %v", fedHost["home"])
	}
	forceSleep := true
	revHost = strconv.Itoa(int(fedHost["revision"].(float64)))
	sleepingHost := f.call(t, host, "actions", map[string]any{
		"type":                       "toggle_sleep",
		"forceSleep":                 forceSleep,
		"expected_profile_revision":  revHost,
		"expected_settings_revision": "2",
	}, "host-sleep-before-guest-sneak", http.StatusOK)["snapshot"].(map[string]any)

	// Send guest to visit host, advance 1000 seconds so guest sneaks chazuke, persist visit via profile read, then host flicks guest!
	revGuest = strconv.Itoa(int(guestSnap["revision"].(float64)))
	f.call(t, guest, "actions", map[string]any{
		"type":                       "send_visit",
		"target":                     hostDoor,
		"allowHire":                  false,
		"expected_profile_revision":  revGuest,
		"expected_settings_revision": "2",
	}, "guest-visit-host-chazuke-bowl", http.StatusOK)

	sneakSeconds := int64(1000)
	f.at = f.at.Add(time.Duration(sneakSeconds) * time.Second)
	hostBeforeFlick := f.call(t, host, "profile", nil, "", http.StatusOK)["snapshot"].(map[string]any)
	troughBeforeFlick := hostBeforeFlick["home"].(map[string]any)["troughGrams"].(float64)
	eatenByGuest := 180.0 - troughBeforeFlick
	if eatenByGuest <= 0 {
		t.Fatalf("expected guest to eat chazuke, troughBeforeFlick=%v (sleepingHost=%v)", troughBeforeFlick, sleepingHost["whale"])
	}
	wantRecover := eatenByGuest * float64(config.Defaults().Value("flick_recover_bp")) / 10000.0

	revHost = strconv.Itoa(int(hostBeforeFlick["revision"].(float64)))
	afterFlick := f.call(t, host, "actions", map[string]any{
		"type":                       "catch_guest",
		"neighborId":                 guestDoor,
		"action":                     "flick",
		"expected_profile_revision":  revHost,
		"expected_settings_revision": "2",
	}, "host-flick-chazuke-sneaker", http.StatusOK)["snapshot"].(map[string]any)
	gotTrough := afterFlick["home"].(map[string]any)["troughGrams"].(float64)
	if gotTrough < troughBeforeFlick+wantRecover-1e-6 || gotTrough > troughBeforeFlick+wantRecover+1e-6 {
		t.Fatalf("chazuke flick recovery mismatch: got trough=%.6f, want %.6f (before=%.6f, eaten=%.6f, recover=%.6f)",
			gotTrough, troughBeforeFlick+wantRecover, troughBeforeFlick, eatenByGuest, wantRecover)
	}
}

func TestAllHavenFoodUsesAvailableWallets(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	for _, tc := range []struct {
		name, food            string
		game, general         int64
		wantGame, wantGeneral string
	}{
		{"rice", "silver_fish", 1, 9_999_999, "0", "0"},
		{"token", "sweet_shrimp", 100, 25_000_000, "0", "100"},
		{"snack", "berry_teacake", 2_990_000, 10_000, "0", "0"},
		{"game_debt", "berry_teacake", -1, 3_000_000, "-1", "0"},
		{"general_only", "silver_fish", 0, 10_000_000, "0", "0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			player := f.user(t, tc.name)
			snap := f.adopt(t, player, "小鲸")["snapshot"].(map[string]any)
			if tc.game != 0 {
				f.fundWallet(t, player, ledger.Game, tc.game)
			}
			f.fundWallet(t, player, ledger.General, tc.general)
			before := snap["inventory"].(map[string]any)[tc.food].(float64)
			snap = f.call(t, player, "actions", map[string]any{
				"type": "buy_feed", "feedId": tc.food, "quantity": 1,
				"expected_profile_revision": fmt.Sprint(snap["revision"]), "expected_settings_revision": "2",
			}, "buy-one-food-with-all-available-credits", 200)["snapshot"].(map[string]any)
			if snap["inventory"].(map[string]any)[tc.food] != before+1 || snap["wallet"].(map[string]any)["gameMilli"] != tc.wantGame || snap["wallet"].(map[string]any)["generalMilli"] != tc.wantGeneral {
				t.Fatal(snap)
			}
		})
	}
}

func TestConcurrentHavenFoodPurchases(t *testing.T) {
	f := newStationFixture(t)
	f.enable(t)
	player := f.user(t, "parallel")
	snap := f.adopt(t, player, "小鲸")["snapshot"].(map[string]any)
	f.fundWallet(t, player, ledger.Game, 625_000)
	f.fundWallet(t, player, ledger.General, 39_375_000)
	body, _ := json.Marshal(map[string]any{"type": "buy_feed", "feedId": "chazuke", "quantity": 2, "expected_profile_revision": fmt.Sprint(snap["revision"]), "expected_settings_revision": "2"})
	start := make(chan struct{})
	results := make(chan int, 2)
	for _, key := range []string{"first-two-portions-purchase", "second-two-portions-purchase"} {
		go func() {
			<-start
			req := httptest.NewRequestWithContext(t.Context(), "POST", "/api/games/whale-haven/actions", bytes.NewReader(body))
			req.Header.Set("Idempotency-Key", key)
			rec := httptest.NewRecorder()
			f.routes["POST "+req.URL.Path](rec, req, resources.UserPrincipal{UserID: player})
			results <- rec.Code
		}()
	}
	close(start)
	first, second := <-results, <-results
	if !(first == 200 && second == 409 || first == 409 && second == 200) {
		t.Fatal(first, second)
	}
	snap = f.call(t, player, "profile", nil, "", 200)["snapshot"].(map[string]any)
	if snap["inventory"].(map[string]any)["chazuke"] != 2.0 || snap["wallet"].(map[string]any)["gameMilli"] != "0" || snap["wallet"].(map[string]any)["generalMilli"] != "0" {
		t.Fatal(snap)
	}
}

func TestHavenInsufficientBalanceLanguages(t *testing.T) {
	for _, tc := range []struct{ header, lang, message string }{
		{"en-US", "en", "available game and general credits"},
		{"zh-CN", "zh", "游戏积分和通用积分合计不足"},
	} {
		rec := httptest.NewRecorder()
		writeFailure(httperr.WithLanguage(rec, tc.header), ledger.ErrInsufficientBalance)
		if rec.Code != 409 || rec.Header().Get("Content-Language") != tc.lang || !strings.Contains(rec.Body.String(), tc.message) || !strings.Contains(rec.Body.String(), "insufficient_balance") {
			t.Fatal(rec)
		}
	}
}
