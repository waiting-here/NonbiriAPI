package limitedactivities

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type userRoutes map[string]AuthorizedUserHandler

func (r userRoutes) RegisterUserRoute(method, path string, h AuthorizedUserHandler) error {
	r[method+" "+path] = h
	return nil
}

type adminRoutes map[string]AuthorizedAdminHandler

func (r adminRoutes) RegisterAdminRoute(method, path string, h AuthorizedAdminHandler) error {
	r[method+" "+path] = h
	return nil
}

func TestExchangeOnlySpendsThePriceShownForTheSelectedAsset(t *testing.T) {
	f := newFixture(t)
	before := f.open(t, "10")
	f.fund(t, f.user, 30000)
	users := userRoutes{}
	if err := RegisterRoutes(users, adminRoutes{}, f.service); err != nil {
		t.Fatal(err)
	}
	handler := users["POST "+userExchangeRoute]
	request := func(n int, body string, want int) {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, userExchangeRoute, strings.NewReader(body)).WithContext(f.ctx(f.user))
		r.Header.Set("Idempotency-Key", key(n))
		w := httptest.NewRecorder()
		handler(w, r, UserPrincipal{f.user})
		if w.Code != want {
			t.Errorf("exchange %d responded %d instead of %d", n, w.Code, want)
		}
	}
	wallet := func(want Wallet) {
		t.Helper()
		got, err := f.service.Wallet(f.ctx(f.user), f.user)
		if err != nil || got != want {
			t.Fatalf("wallet after exchange: got %+v, want %+v (%v)", got, want, err)
		}
	}
	// An administrator changes only the price of paper while the page is open.
	edit := ConfigInput{before.Revision, true, before.StartsAt, before.EndsAt, false, module(t, "2750.5", "10000", "10")}
	if _, err := f.service.UpdateConfig(f.ctx(f.admin), f.admin, PictureBook, key(201), edit); err != nil {
		t.Fatal(err)
	}
	request(202, `{"asset":"sketch_paper","quantity":"2"}`, http.StatusConflict)
	request(203, `{"asset":"sketch_paper","quantity":"2","expected_unit_price":"1000"}`, http.StatusConflict)
	for i, price := range []string{"null", `""`, `"0"`, `"-1"`, `"10.1234"`, `"1e3"`, "2750.5"} {
		request(210+i, `{"asset":"sketch_paper","quantity":"2","expected_unit_price":`+price+`}`, http.StatusBadRequest)
	}
	wallet(Wallet{General: "30000", Paper: "0", Brush: "0"})
	request(204, `{"asset":"sketch_brush","quantity":"1","expected_unit_price":"10000.000"}`, http.StatusOK)
	const updated = `{"asset":"sketch_paper","quantity":"2","expected_unit_price":"2750.5"}`
	request(205, updated, http.StatusOK)
	wallet(Wallet{General: "14499", Paper: "2", Brush: "1"})

	// Check the original receipt after another price change, without charging again.
	f.open(t, "10")
	request(205, updated, http.StatusOK)
	request(205, `{"asset":"sketch_paper","quantity":"2","expected_unit_price":"1000"}`, http.StatusConflict)
	wallet(Wallet{General: "14499", Paper: "2", Brush: "1"})
}

func TestHTTPRejectsAmbiguousBodiesAndReturnsSafeReceipts(t *testing.T) {
	f := newFixture(t)
	f.open(t, "10")
	f.fund(t, f.user, 10000)
	users, admins := userRoutes{}, adminRoutes{}
	if e := RegisterRoutes(users, admins, f.service); e != nil {
		t.Fatal(e)
	}
	handler := users["POST "+userExchangeRoute]
	for _, body := range []string{`{"asset":"sketch_paper","quantity":1}`, `{"asset":"sketch_paper","quantity":"1","quantity":"2"}`, `{"asset":"sketch_paper","quantity":"1","prompt":"unexpected"}`, `{"asset":"sketch_paper","quantity":null}`, `[]`, `{"asset":"sketch_paper"}`, `{"asset":"sketch_paper","quantity":"1"}{}`} {
		request := httptest.NewRequest(http.MethodPost, userExchangeRoute, strings.NewReader(body)).WithContext(f.ctx(f.user))
		request.Header.Set("Idempotency-Key", key(1))
		response := httptest.NewRecorder()
		handler(response, request, UserPrincipal{f.user})
		if response.Code != http.StatusBadRequest {
			t.Fatalf("body %s accepted: %d %s", body, response.Code, response.Body.String())
		}
	}
	request := httptest.NewRequest(http.MethodPost, userExchangeRoute, strings.NewReader(`{"asset":"sketch_paper","quantity":"1","expected_unit_price":"1000"}`)).WithContext(f.ctx(f.user))
	request.Header.Set("Idempotency-Key", key(2))
	response := httptest.NewRecorder()
	handler(response, request, UserPrincipal{f.user})
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("response: %d %s", response.Code, response.Body.String())
	}
	for _, forbidden := range []string{"user_id", "secret", "upstream", "request_hash"} {
		if strings.Contains(response.Body.String(), forbidden) {
			t.Fatalf("unsafe field %s", forbidden)
		}
	}
	for _, path := range []string{userWalletRoute + "?user_id=1", userDirectoryRoute + "?hidden=true"} {
		request = httptest.NewRequest(http.MethodGet, path, nil).WithContext(f.ctx(f.user))
		response = httptest.NewRecorder()
		handler := users["GET "+strings.Split(path, "?")[0]]
		handler(response, request, UserPrincipal{f.user})
		if response.Code != http.StatusBadRequest {
			t.Fatalf("query override accepted: %s", path)
		}
	}
}
