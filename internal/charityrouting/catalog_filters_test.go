package charityrouting

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func catalogBind(t *testing.T, env *routingTestEnv, model AdminCharityModel, key int64, seed byte) int64 {
	t.Helper()
	id, err := parsePositiveID(model.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = env.service.AddBindingsAdmin(context.Background(), id,
		routingMutation(t, seed, http.MethodPost, routeAdminBindingBatch, []int64{id}, map[string]any{"bind": model.ID}),
		BindingBatch{ExpectedBindingRevision: "0", Selections: []BindingSelection{{DonationKeyID: fmt.Sprint(key), UpstreamModelID: "upstream"}}})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestCatalogIndependentLevelPersonalAndResourceFilters(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	owner := env.seedUser(t, false, nil)
	_, key, _ := env.seedCandidate(t, owner, 'k', "upstream")
	a := catalogCreate(t, env, 'a', "a", []int{1, 3}, true)
	b := catalogCreate(t, env, 'b', "b", []int{2, 4}, true)
	catalogCreate(t, env, 'c', "c", []int{}, false)
	catalogCreate(t, env, 'd', "d", []int{1, 2}, true)
	catalogBind(t, env, a, key, 'e')
	catalogBind(t, env, b, key, 'f')
	if _, err := env.store.DB().Exec(`UPDATE users SET level=1 WHERE id=?`, env.caller); err != nil {
		t.Fatal(err)
	}
	yes, no, one, two, three, five := true, false, 1, 2, 3, 5
	for _, test := range []struct {
		name   string
		filter CatalogFilter
		want   []string
	}{
		{"all", CatalogFilter{}, []string{"a", "b", "c", "d"}},
		{"level one", CatalogFilter{AllowedLevel: &one}, []string{"a", "d"}},
		{"level two", CatalogFilter{AllowedLevel: &two}, []string{"b", "d"}},
		{"level three is not cumulative", CatalogFilter{AllowedLevel: &three}, []string{"a"}},
		{"level five is not privileged", CatalogFilter{AllowedLevel: &five}, []string{}},
		{"my access", CatalogFilter{AllowedForMe: &yes}, []string{"a", "d"}},
		{"denied to me", CatalogFilter{AllowedForMe: &no}, []string{"b", "c"}},
		{"resources available", CatalogFilter{CurrentlyAvailable: &yes}, []string{"a", "b"}},
		{"resources unavailable", CatalogFilter{CurrentlyAvailable: &no}, []string{"c", "d"}},
		{"both available", CatalogFilter{CurrentlyAvailable: &yes, AvailableForMe: &yes}, []string{"a"}},
		{"denied despite supply", CatalogFilter{CurrentlyAvailable: &yes, AvailableForMe: &no}, []string{"b"}},
		{"no supply for either", CatalogFilter{CurrentlyAvailable: &no, AvailableForMe: &no}, []string{"c", "d"}},
		{"cannot use missing supply", CatalogFilter{CurrentlyAvailable: &no, AvailableForMe: &yes}, []string{}},
		{"page defaults", CatalogFilter{AllowedForMe: &yes, CurrentlyAvailable: &yes}, []string{"a"}},
		{"denied but resources available", CatalogFilter{AllowedForMe: &no, CurrentlyAvailable: &yes}, []string{"b"}},
		{"allowed but resources unavailable", CatalogFilter{AllowedForMe: &yes, CurrentlyAvailable: &no}, []string{"d"}},
		{"all three intersect", CatalogFilter{AllowedLevel: &two, AllowedForMe: &no, CurrentlyAvailable: &yes}, []string{"b"}},
		{"conflicting intersection", CatalogFilter{AllowedLevel: &three, AllowedForMe: &no, CurrentlyAvailable: &yes}, []string{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			page, err := env.service.Catalog(context.Background(), env.caller, test.filter, pagination.Request{Page: 99, Size: 10})
			if err != nil {
				t.Fatal(err)
			}
			got := make([]string, 0, len(page.Models))
			for _, model := range page.Models {
				got = append(got, model.Model)
				if model.CurrentlyAvailable != (model.Model == "a" || model.Model == "b") {
					t.Fatalf("resource state: %+v", model)
				}
				if model.Model == "b" && (model.LevelAllowed || model.Availability != "level_denied" || !model.CurrentlyAvailable) {
					t.Fatalf("independent access state: %+v", model)
				}
			}
			if !reflect.DeepEqual(got, test.want) || page.Pagination.TotalItems != fmt.Sprint(len(test.want)) || page.Pagination.Page != "1" {
				t.Fatalf("got %v metadata %+v, want %v", got, page.Pagination, test.want)
			}
		})
	}
	if _, err := env.store.DB().Exec(`UPDATE users SET level=2 WHERE id=?`, env.caller); err != nil {
		t.Fatal(err)
	}
	page, err := env.service.Catalog(context.Background(), env.caller, CatalogFilter{AllowedForMe: &yes, CurrentlyAvailable: &yes}, pagination.Default())
	if err != nil || len(page.Models) != 1 || page.Models[0].Model != "b" {
		t.Fatalf("changed current level: %+v, %v", page, err)
	}
}

func TestCatalogFilteredCountAndProjectionFollowResourceChangesWithoutWrites(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	owner := env.seedUser(t, false, nil)
	donation, key, physical := env.seedCandidate(t, owner, 'k', "upstream")
	model := catalogCreate(t, env, 'a', "resource", nil, true)
	modelID := catalogBind(t, env, model, key, 'b')
	ctx := context.Background()
	check := func(want bool) {
		t.Helper()
		var before, after int64
		if err := env.store.DB().QueryRow(`SELECT total_changes()`).Scan(&before); err != nil {
			t.Fatal(err)
		}
		if usable, err := env.service.hasUsableModel(ctx, env.caller); err != nil || usable != want {
			t.Fatalf("onboarding: got %v want %v err=%v", usable, want, err)
		}
		for _, available := range []bool{false, true} {
			page, err := env.service.Catalog(ctx, env.caller, CatalogFilter{CurrentlyAvailable: &available}, pagination.Default())
			if err != nil {
				t.Fatal(err)
			}
			expected := 0
			if want == available {
				expected = 1
			}
			if len(page.Models) != expected || page.Pagination.TotalItems != fmt.Sprint(expected) {
				t.Fatalf("availability %v: %+v", available, page)
			}
			for _, model := range page.Models {
				if model.CurrentlyAvailable != want {
					t.Fatalf("row differs from count: %+v", model)
				}
			}
		}
		if err := env.store.DB().QueryRow(`SELECT total_changes()`).Scan(&after); err != nil || after != before {
			t.Fatalf("catalog wrote state: %d/%d %v", before, after, err)
		}
		_, err := env.service.snapshot(ctx, modelID, env.clock.Load(), false, nil, connectorcontract.OperationChatCompletions)
		if (err == nil) != want {
			t.Fatalf("runtime disagrees: want=%v err=%v", want, err)
		}
		models, err := env.service.ListAvailableModels(ctx, env.caller, env.clock.Load(), MaxAvailableModels)
		if err != nil || (len(models) == 1) != want {
			t.Fatalf("model list disagrees: want=%v models=%+v err=%v", want, models, err)
		}
		capability, err := env.service.Capability(ctx, env.caller, env.clock.Load())
		if err != nil || (len(capability.Models) == 1) != want {
			t.Fatalf("capability disagrees: want=%v value=%+v err=%v", want, capability, err)
		}
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := env.store.DB().Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	mag := func(value uint64) []byte {
		t.Helper()
		n, err := db.ParseU128Decimal(fmt.Sprint(value))
		if err != nil {
			t.Fatal(err)
		}
		return db.EncodeU128(n)
	}
	check(true)
	exec(`UPDATE endpoint_keys SET enabled=0 WHERE id=?`, physical)
	check(false)
	exec(`UPDATE endpoint_keys SET enabled=1 WHERE id=?`, physical)
	check(true)
	exec(`UPDATE endpoints SET enabled=0 WHERE id=(SELECT endpoint_id FROM endpoint_keys WHERE id=?)`, physical)
	check(false)
	exec(`UPDATE endpoints SET enabled=1 WHERE id=(SELECT endpoint_id FROM endpoint_keys WHERE id=?)`, physical)
	env.seedAutomaticCatalog(t, physical)
	exec(`DELETE FROM donation_key_manual_models WHERE donation_key_id=?`, key)
	check(true)
	env.seedAutomaticCatalog(t, physical, "upstream")
	check(true)
	exec(`UPDATE donation_keys SET expires_at=? WHERE id=?`, env.clock.Load(), key)
	check(false)
	exec(`UPDATE donation_keys SET expires_at=NULL WHERE id=?`, key)
	exec(`UPDATE donation_keys SET call_limit_mag=? WHERE id=?`, mag(0), key)
	check(false)
	exec(`UPDATE donation_keys SET call_limit_mag=NULL,token_limit_mag=? WHERE id=?`, mag(9), key)
	check(false)
	exec(`UPDATE donation_keys SET token_limit_mag=?,tokens_reserved=? WHERE id=?`, mag(10), mag(1), key)
	check(false)
	exec(`UPDATE donation_keys SET tokens_reserved=?,token_limit_mag=NULL WHERE id=?`, mag(0), key)
	check(true)
	var price uint64
	if err := env.store.DB().QueryRow(`SELECT request_user_price FROM charity_models WHERE id=?`, modelID).Scan(&price); err != nil {
		t.Fatal(err)
	}
	exec(`UPDATE charity_models SET request_user_price=0 WHERE id=?`, modelID)
	exec(`UPDATE donation_keys SET price_limit_mag=?,token_reserve=0 WHERE id=?`, mag(0), key)
	check(false)
	exec(`UPDATE donation_keys SET price_limit_mag=?,token_limit_mag=? WHERE id=?`, mag(1), mag(0), key)
	check(false)
	exec(`UPDATE donation_keys SET token_limit_mag=? WHERE id=?`, mag(1), key)
	check(true)
	exec(`UPDATE donation_keys SET price_limit_mag=NULL,token_limit_mag=NULL,token_reserve=10 WHERE id=?`, key)
	exec(`UPDATE charity_models SET request_user_price=? WHERE id=?`, price, modelID)
	exec(`UPDATE charity_models SET discount_percent=100,discount_enabled=1 WHERE id=?`, modelID)
	exec(`UPDATE donation_keys SET price_limit_mag=? WHERE id=?`, mag(price-1), key)
	check(false)
	exec(`UPDATE donation_keys SET price_limit_mag=? WHERE id=?`, mag(price), key)
	check(true)
	exec(`UPDATE donation_keys SET price_reserved_mag=? WHERE id=?`, mag(1), key)
	check(false)
	exec(`UPDATE donation_keys SET price_reserved_mag=?,price_limit_mag=NULL WHERE id=?`, mag(0), key)
	exec(`INSERT INTO site_config(key,value,updated_at) VALUES('charity_token_reserve_milli','5',?)`, env.clock.Load())
	exec(`UPDATE charity_models SET pricing_mode='per_token' WHERE id=?`, modelID)
	exec(`UPDATE donation_keys SET price_limit_mag=? WHERE id=?`, mag(4), key)
	check(false)
	exec(`UPDATE donation_keys SET price_limit_mag=? WHERE id=?`, mag(5), key)
	check(true)
	exec(`UPDATE site_config SET value='6' WHERE key='charity_token_reserve_milli'`)
	check(false)
	exec(`UPDATE donation_keys SET price_limit_mag=NULL WHERE id=?`, key)
	for _, limit := range []string{"0", "1"} {
		tx, err := env.store.DB().BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		alignment := "calendar"
		if err := donationquota.Replace(ctx, tx, key, env.clock.Load(), []donationquota.RuleInput{{Mode: "reset", Interval: "day", Alignment: &alignment, TimeZone: "America/New_York", Metric: "calls", Limit: limit}}); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		check(limit == "1")
	}
	exec(`UPDATE charity_models SET enabled=0 WHERE id=?`, modelID)
	check(false)
	exec(`UPDATE charity_models SET enabled=1 WHERE id=?`, modelID)
	env.setCapabilityGates(t, "0", "0")
	check(false)
	env.setCapabilityGates(t, "1", "1")
	check(true)
	exec(`DELETE FROM donation_key_memberships WHERE donation_id=?`, donation)
	check(false)
}

func TestCatalogFilteredPagesUseCompleteCollectionAndStrictQueries(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	owner := env.seedUser(t, false, nil)
	_, key, _ := env.seedCandidate(t, owner, 'k', "upstream")
	for i := 0; i < 23; i++ {
		model := catalogCreate(t, env, byte('A'+i), fmt.Sprintf("page-%02d", 22-i), []int{1, 3}, true)
		catalogBind(t, env, model, key, byte('a'+i))
	}
	yes, level := true, 3
	filter := CatalogFilter{AllowedForMe: &yes, AllowedLevel: &level, CurrentlyAvailable: &yes}
	for _, size := range []int{10, 20, 50, 100} {
		value, err := env.service.Catalog(context.Background(), env.caller, filter, pagination.Request{Page: 999, Size: size})
		if err != nil {
			t.Fatal(err)
		}
		last := (23 + size - 1) / size
		if value.Pagination.TotalItems != "23" || value.Pagination.Page != fmt.Sprint(last) || len(value.Models) != 23-(last-1)*size {
			t.Fatalf("filtered last page: %+v", value)
		}
	}
	for page, first := range map[int64]int{1: 0, 2: 10, 3: 20, pagination.MaxPage: 20} {
		value, err := env.service.Catalog(t.Context(), env.caller, filter, pagination.Request{Page: page, Size: 10})
		if err != nil || len(value.Models) != min(10, 23-first) {
			t.Fatalf("page %d: got %d models, err=%v", page, len(value.Models), err)
		}
		for i, model := range value.Models {
			if want := fmt.Sprintf("page-%02d", first+i); model.Model != want {
				t.Fatalf("page %d index %d: got %q, want %q", page, i, model.Model, want)
			}
		}
	}
	no := false
	empty, err := env.service.Catalog(t.Context(), env.caller, CatalogFilter{CurrentlyAvailable: &no}, pagination.Request{Page: 2, Size: 10})
	if err != nil || empty.Pagination.TotalItems != "0" || empty.Pagination.Page != "1" || len(empty.Models) != 0 {
		t.Fatalf("empty result: %+v, err=%v", empty, err)
	}
	for _, query := range []string{"allowed_level=0", "allowed_level=7", "allowed_level=01", "allowed_level=1&allowed_level=2", "allowed_level=", "available_for_me=1", "available_for_me=true&available_for_me=true", "currently_available=1", "currently_available=", "currently_available=true&currently_available=false", "model_type=", "model_type=unknown", "model_type=embeddings&model_type=chat_completions"} {
		response := httptest.NewRecorder()
		(&httpAPI{service: env.service}).capability(response, httptest.NewRequest(http.MethodGet, routeCapability+"?view=catalog&"+query, nil), UserPrincipal{UserID: env.caller})
		if response.Code != 400 {
			t.Fatalf("%s: %d %s", query, response.Code, response.Body)
		}
	}
	response := httptest.NewRecorder()
	(&httpAPI{service: env.service}).capability(response, httptest.NewRequest(http.MethodGet, routeCapability+"?view=catalog&allowed_level=3&allowed_for_me=true&currently_available=true&model_type=chat_completions&page=3&page_size=10", nil), UserPrincipal{UserID: env.caller})
	if response.Code != 200 {
		t.Fatalf("combined HTTP query: %d %s", response.Code, response.Body)
	}
	level = 7
	if _, err := env.service.Catalog(context.Background(), env.caller, filter, pagination.Default()); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("invalid repository level: %v", err)
	}
}

func TestCatalogModelTypeFiltersUseCompleteMatchingSetAndIntersect(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)

	create := func(seed byte, name string, types modeltype.Set) {
		t.Helper()
		input := testModelCreate()
		input.Model = name
		input.ModelTypes = types
		result, err := env.service.CreateAdmin(context.Background(), routingMutation(t, seed,
			http.MethodPost, routeAdminModels, nil, map[string]any{"name": name}), input)
		if err != nil {
			t.Fatal(err)
		}
		if result.Value.Model != name {
			t.Fatalf("created model = %q, want %q", result.Value.Model, name)
		}
	}
	create('a', "needle-chat", modeltype.Set{connectorcontract.OperationChatCompletions})
	create('b', "needle-embedding", modeltype.Set{connectorcontract.OperationEmbeddings})
	create('c', "needle-image", modeltype.Set{connectorcontract.OperationImagesGenerations})
	create('d', "needle-chat-embedding", modeltype.Set{connectorcontract.OperationChatCompletions, connectorcontract.OperationEmbeddings})
	create('e', "needle-embedding-image", modeltype.Set{connectorcontract.OperationEmbeddings, connectorcontract.OperationImagesGenerations})
	create('f', "other-embedding", modeltype.Set{connectorcontract.OperationEmbeddings})
	for index := 0; index < 8; index++ {
		create(byte('g'+index), fmt.Sprintf("needleembedding%02d", index), modeltype.Set{connectorcontract.OperationEmbeddings})
	}

	for _, test := range []struct {
		name      string
		operation connectorcontract.Operation
		count     string
	}{
		{name: "chat", operation: connectorcontract.OperationChatCompletions, count: "2"},
		{name: "embeddings", operation: connectorcontract.OperationEmbeddings, count: "12"},
		{name: "images", operation: connectorcontract.OperationImagesGenerations, count: "2"},
	} {
		t.Run(test.name, func(t *testing.T) {
			page, err := env.service.Catalog(context.Background(), env.caller,
				CatalogFilter{ModelType: &test.operation}, pagination.Request{Page: 99, Size: 10})
			if err != nil {
				t.Fatal(err)
			}
			wantPage := "1"
			if test.count == "12" {
				wantPage = "2"
			}
			if page.Pagination.TotalItems != test.count || page.Pagination.Page != wantPage {
				t.Fatalf("filtered metadata = %+v, want total %s page %s", page.Pagination, test.count, wantPage)
			}
			for _, model := range page.Models {
				if !model.ModelTypes.Supports(test.operation) {
					t.Fatalf("type filter returned non-matching model: %+v", model)
				}
			}
		})
	}

	embeddings := connectorcontract.OperationEmbeddings
	combined, err := env.service.Catalog(context.Background(), env.caller,
		CatalogFilter{Query: "needle", ModelType: &embeddings}, pagination.Request{Page: 2, Size: 10})
	if err != nil {
		t.Fatal(err)
	}
	if combined.Pagination.TotalItems != "11" || combined.Pagination.Page != "2" || len(combined.Models) != 1 ||
		combined.Models[0].Model != "needleembedding07" {
		t.Fatalf("combined query and type filter = %+v", combined)
	}

	invalid := connectorcontract.Operation("unknown")
	if _, err := env.service.Catalog(context.Background(), env.caller,
		CatalogFilter{ModelType: &invalid}, pagination.Default()); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("invalid type filter error = %v", err)
	}
}

func TestCatalogFiltersSiteAndCallerOperationsBeforePaging(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	_, ownKey, _ := env.seedCandidate(t, env.caller, 'p', "upstream")
	owner := env.seedUser(t, false, nil)
	_, otherKey, _ := env.seedCandidate(t, owner, 'q', "upstream")
	chat := connectorcontract.OperationChatCompletions
	vector := connectorcontract.OperationEmbeddings
	responses := connectorcontract.OperationResponses
	service, _ := connectorcontract.ParseNativeServices([]connectorcontract.NativeService{connectorcontract.NativeServiceChatCompletions})
	for i := 0; i < 13; i++ {
		model := catalogCreate(t, env, byte('a'+i), fmt.Sprintf("demo%02d", i), nil, true)
		key := otherKey
		if i < 2 {
			key = ownKey
		}
		catalogBind(t, env, model, key, byte('A'+i))
	}
	update := func(query string, args ...any) {
		t.Helper()
		if _, err := env.store.DB().Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	update("UPDATE charity_models SET model_types=?", modeltype.Set{chat, vector, responses})
	update("UPDATE charity_binding_targets SET native_service_mask=?", service.Mask())
	yes, no := true, false
	check := func(filter CatalogFilter, wantTotal, wantPage string, wantCount int) []CatalogModel {
		t.Helper()
		page, err := env.service.Catalog(t.Context(), env.caller, filter, pagination.Request{Page: 77, Size: 10})
		if err != nil || page.Pagination.TotalItems != wantTotal || page.Pagination.Page != wantPage || len(page.Models) != wantCount {
			t.Fatalf("catalog metadata %+v, count=%d err=%v", page.Pagination, len(page.Models), err)
		}
		return page.Models
	}
	check(CatalogFilter{ModelType: &vector, CurrentlyAvailable: &yes}, "0", "1", 0)
	missing := check(CatalogFilter{ModelType: &vector, CurrentlyAvailable: &no}, "13", "2", 3)
	for _, model := range missing {
		if model.CurrentlyAvailable || model.AvailableForMe || model.Availability != "no_usable_key" || !model.ModelTypes.Supports(vector) || !reflect.DeepEqual(model.UsableTypes, modeltype.Default()) {
			t.Fatalf("vector: %+v", model)
		}
	}
	// A missing operation does not rule out other operations on that model.
	for _, model := range check(CatalogFilter{ModelType: &vector, AvailableForMe: &no}, "13", "2", 3) {
		if model.AvailableForMe || !reflect.DeepEqual(model.UsableTypes, modeltype.Default()) {
			t.Fatalf("personal vector filter lost another operation: %+v", model)
		}
	}
	check(CatalogFilter{ModelType: &responses, CurrentlyAvailable: &yes}, "13", "2", 3)
	other := check(CatalogFilter{ModelType: &chat, AvailableForMe: &yes}, "11", "2", 1)
	if !other[0].AvailableForMe || !other[0].CurrentlyAvailable || other[0].Model != "demo12" {
		t.Errorf("last model=%+v", other[0])
	}
	own := check(CatalogFilter{CurrentlyAvailable: &yes, AvailableForMe: &no, AllowedForMe: &yes}, "2", "1", 2)
	for _, model := range own {
		if !model.CurrentlyAvailable || model.AvailableForMe || len(model.UsableTypes) != 0 || !reflect.DeepEqual(model.AvailableTypes, modeltype.Default()) {
			t.Fatalf("own source: %+v", model)
		}
	}
	for _, level := range []int{5, 6} {
		update("UPDATE users SET level=? WHERE id=?", level, env.caller)
		check(CatalogFilter{AvailableForMe: &yes, ModelType: &responses}, "13", "2", 3)
	}
	update("UPDATE users SET charity_suspended_until=? WHERE id=?", env.clock.Load()+100, env.caller)
	check(CatalogFilter{AvailableForMe: &yes}, "0", "1", 0)
	suspended := check(CatalogFilter{AvailableForMe: &no, CurrentlyAvailable: &yes}, "13", "2", 3)
	if suspended[0].Availability != "charity_suspended" || len(suspended[0].UsableTypes) != 0 {
		t.Fatal("suspended caller received usable operations")
	}
}

func TestCatalogDonorRecheckStaysWithinPage(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	owner := env.seedUser(t, false, nil)
	_, otherKey, _ := env.seedCandidate(t, owner, 'o', "upstream")
	_, ownKey, _ := env.seedCandidate(t, env.caller, 'p', "upstream")
	other := catalogCreate(t, env, 'a', "another", nil, true)
	own := catalogCreate(t, env, 'b', "mine", nil, true)
	otherID := catalogBind(t, env, other, otherKey, 'e')
	ownID := catalogBind(t, env, own, ownKey, 'f')
	// An unbound key counts towards the scan budget as well.
	env.seedCandidate(t, env.caller, 'q', "upstream")
	check := func(want map[int64]bool) {
		t.Helper()
		tx, err := env.store.ReadDB().BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		got, err := catalogModelsWithoutOwnTx(t.Context(), tx, env.caller, []int64{ownID, otherID})
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("donor lookup %v, want %v, err=%v", got, want, err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		page, err := env.service.Catalog(t.Context(), env.caller, CatalogFilter{}, pagination.Default())
		if err != nil || len(page.Models) != 2 {
			t.Fatalf("catalog %+v, err=%v", page, err)
		}
		first, last := page.Models[0], page.Models[1]
		if first.Model != "another" || !first.CurrentlyAvailable || !first.AvailableForMe ||
			len(first.UsableTypes) == 0 || !reflect.DeepEqual(first.AvailableTypes, first.UsableTypes) ||
			last.Model != "mine" || !last.CurrentlyAvailable || last.AvailableForMe || len(last.UsableTypes) != 0 {
			t.Fatalf("caller availability changed: %+v", page.Models)
		}
		first.UsableTypes[0] = ""
		if first.AvailableTypes[0] == "" {
			t.Fatal("personal and site operations share storage")
		}
	}
	check(map[int64]bool{otherID: true})
	env.seedCandidate(t, env.caller, 'r', "upstream")
	check(nil)
}

func TestCatalogResourceAvailabilityHonorsCandidateCeiling(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	owner := env.seedUser(t, false, nil)
	level := int64(2)
	firstOwner := env.seedUser(t, false, &level)
	model := catalogCreate(t, env, 'A', "many-candidates", nil, true)
	modelID, _ := parsePositiveID(model.ID)
	selections := make([]BindingSelection, 0, MaxRuntimeCandidates+1)
	var firstKey int64
	for i := 0; i <= MaxRuntimeCandidates; i++ {
		donor := owner
		if i == 0 {
			donor = firstOwner
		}
		_, key, _ := env.seedCandidateWithConnector(t, donor, fmt.Sprintf("ceiling-%d", i), "upstream", "openai-compatible")
		if i == 0 {
			firstKey = key
		}
		selections = append(selections, BindingSelection{DonationKeyID: fmt.Sprint(key), UpstreamModelID: "upstream"})
	}
	if _, err := env.service.AddBindingsReceiptAdmin(context.Background(), modelID, routingMutation(t, 'B', http.MethodPost, routeAdminBindingReceipt, []int64{modelID}, map[string]any{"ceiling": true}), BindingBatch{ExpectedBindingRevision: "0", Selections: selections}); err != nil {
		t.Fatal(err)
	}
	yes := true
	page, err := env.service.Catalog(context.Background(), env.caller, CatalogFilter{CurrentlyAvailable: &yes}, pagination.Default())
	if err != nil || page.Pagination.TotalItems != "0" {
		t.Fatalf("oversized candidate set counted as available: %+v %v", page, err)
	}
	for userID, want := range map[int64]bool{env.caller: false, firstOwner: true} {
		if got, err := env.service.hasUsableModel(t.Context(), userID); err != nil || got != want {
			t.Fatalf("model usability at the candidate cap: got %v want %v err=%v", got, want, err)
		}
	}
	// Removing just the reader's own binding puts the same operation back
	// under the cap. A site-wide negative does not prove a personal negative.
	no := false
	donorPage, err := env.service.Catalog(t.Context(), firstOwner, CatalogFilter{
		CurrentlyAvailable: &no, AvailableForMe: &yes,
	}, pagination.Default())
	if err != nil || donorPage.Pagination.TotalItems != "1" || len(donorPage.Models) != 1 ||
		donorPage.Models[0].CurrentlyAvailable || !donorPage.Models[0].AvailableForMe ||
		len(donorPage.Models[0].AvailableTypes) != 0 || !donorPage.Models[0].UsableTypes.Supports(connectorcontract.OperationChatCompletions) {
		t.Fatalf("donor at the personal ceiling: %+v %v", donorPage, err)
	}
	// Even with a single operation, removing the caller's key can make the
	// difference between an oversized site pool and a usable personal pool.
	chat := connectorcontract.OperationChatCompletions
	if _, err := env.store.DB().Exec("UPDATE charity_models SET model_types=? WHERE id=?", modeltype.Set{chat}, modelID); err != nil {
		t.Fatal(err)
	}
	single, err := env.service.Catalog(t.Context(), firstOwner, CatalogFilter{
		ModelType: &chat, CurrentlyAvailable: &no, AvailableForMe: &yes,
	}, pagination.Default())
	if err != nil || len(single.Models) != 1 || len(single.Models[0].AvailableTypes) != 0 ||
		!reflect.DeepEqual(single.Models[0].UsableTypes, modeltype.Set{chat}) {
		t.Fatalf("single operation at the personal ceiling: %+v %v", single, err)
	}
	single.Models[0].UsableTypes[0] = connectorcontract.OperationEmbeddings
	if !single.Models[0].ModelTypes.Supports(chat) {
		t.Fatal("personal operations alias the configured model types")
	}
	if _, err := env.service.snapshot(context.Background(), modelID, env.clock.Load(), false, nil, connectorcontract.OperationChatCompletions); !errors.Is(err, ErrResourceLimit) {
		t.Fatalf("runtime ceiling: %v", err)
	}
	if _, err := env.service.ListAvailableModels(t.Context(), env.caller, env.clock.Load(), MaxAvailableModels); !errors.Is(err, ErrResourceLimit) {
		t.Fatalf("model list hid oversized candidates: %v", err)
	}
	if _, err := env.service.Capability(t.Context(), env.caller, env.clock.Load()); !errors.Is(err, ErrResourceLimit) {
		t.Fatalf("capability hid oversized candidates: %v", err)
	}
	if _, err := env.store.DB().Exec(`UPDATE donation_keys SET enabled=0 WHERE id=?`, firstKey); err != nil {
		t.Fatal(err)
	}
	page, err = env.service.Catalog(context.Background(), env.caller, CatalogFilter{CurrentlyAvailable: &yes}, pagination.Default())
	if err != nil || page.Pagination.TotalItems != "1" || !page.Models[0].CurrentlyAvailable {
		t.Fatalf("legal candidate count: %+v %v", page, err)
	}
	if _, err := env.service.snapshot(context.Background(), modelID, env.clock.Load(), false, nil, connectorcontract.OperationChatCompletions); err != nil {
		t.Fatal(err)
	}
}

func TestCatalogAndOnboardingTimingsStaySeparate(t *testing.T) {
	env := newRoutingTestEnv(t)
	env.seedUser(t, true, nil)
	performance := observability.NewPerformance()
	ctx := performance.Context(t.Context())
	for range 2 {
		if usable, err := env.service.hasUsableModel(ctx, env.caller); err != nil || usable {
			t.Fatalf("empty catalog check: usable=%v err=%v", usable, err)
		}
	}
	if _, err := env.service.Catalog(ctx, env.caller, CatalogFilter{Query: "example"}, pagination.Default()); err != nil {
		t.Fatal(err)
	}

	counts := make(map[string]int64)
	for _, row := range performance.Drain() {
		if row.Active != 0 || row.Failures != 0 || row.Canceled != 0 {
			t.Fatalf("unfinished or failed read: %+v", row)
		}
		counts[row.Route] += row.Completed
	}
	want := map[string]int64{
		"connection.catalog":        1,
		"transaction.catalog":       1,
		"connection.catalog_check":  2,
		"transaction.catalog_check": 2,
	}
	if !reflect.DeepEqual(counts, want) {
		t.Fatalf("catalog timings = %v, want %v", counts, want)
	}
}
