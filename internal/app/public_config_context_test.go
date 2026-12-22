package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

func openBootstrapStore(t *testing.T) *db.Store {
	t.Helper()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { vault.Close() })
	path := filepath.Join(t.TempDir(), "bootstrap.db")
	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	return store
}

func TestFreshSiteConfigView(t *testing.T) {
	store := openBootstrapStore(t)
	legal := []string{"legal_terms_override_zh", "legal_terms_override_en", "legal_privacy_override_zh", "legal_privacy_override_en"}
	for _, key := range legal {
		if err := store.SetSiteConfigValue(key, strings.Repeat(key+"\n", 1024)); err != nil {
			t.Fatal(err)
		}
	}
	handler := freshSafeMux(auditConfig(), store)
	read := func(path string) map[string]any {
		t.Helper()
		rec := testHTTPResponse(t, handler, http.MethodGet, auditUserHost, path)
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: status %d, cache %q", path, rec.Code, rec.Header().Get("Cache-Control"))
		}
		var fields map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &fields); err != nil {
			t.Fatal(err)
		}
		return fields
	}
	full := read("/api/config")
	for _, key := range legal {
		if full[key] != strings.Repeat(key+"\n", 1024) {
			t.Fatalf("full response lost %s", key)
		}
		delete(full, key)
	}
	if site := read("/api/config?view=site"); !maps.Equal(site, full) || len(site) != 9 {
		t.Fatal("site response must omit only the four legal overrides")
	}
	for _, query := range []string{"", "view", "view=", "view=other", "view=site&view=site", "view=site&other=1", "view=site&", "view=site%", "view=terms-text&", "view=terms-text&code=1", "view=terms-text&view=site"} {
		rec := testHTTPResponse(t, handler, http.MethodGet, auditUserHost, "/api/config?"+query)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("query %q: status %d", query, rec.Code)
		}
	}
	for _, tc := range []struct {
		method, body string
		want         int
	}{
		{http.MethodGet, "{}", http.StatusBadRequest},
		{http.MethodPost, "", http.StatusMethodNotAllowed},
	} {
		rec := testApplicationRequest(t, handler, tc.method, auditUserHost, "/api/config?view=site", tc.body, nil, nil)
		if rec.Code != tc.want {
			t.Errorf("%s with body %q: status %d", tc.method, tc.body, rec.Code)
		}
	}
}

func TestScriptFreeTermsUseOnlyPublishedTerms(t *testing.T) {
	store := openBootstrapStore(t)
	handler := freshSafeMux(auditConfig(), store)
	const path = "/api/config?view=terms-text"
	read := func() string {
		t.Helper()
		rec := testHTTPResponse(t, handler, http.MethodGet, auditUserHost, path)
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" ||
			rec.Header().Get("Content-Type") != "text/plain; charset=utf-8" ||
			rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("status=%d headers=%v", rec.Code, rec.Header())
		}
		if strings.Contains(rec.Body.String(), "privacy-only") {
			t.Fatal("a privacy address must not become an appeal channel")
		}
		return rec.Body.String()
	}
	for key, value := range map[string]string{"legal_privacy_override_zh": "privacy-only", "legal_privacy_override_en": "privacy-only"} {
		if err := store.SetSiteConfigValue(key, value); err != nil {
			t.Fatal(err)
		}
	}
	if s := read(); !strings.Contains(s, "求助渠道") || !strings.Contains(s, "not published") {
		t.Fatal(s)
	}
	const raw = "## Alternate heading\n<script>literal</script> contact@example.invalid"
	if err := store.SetSiteConfigValue("legal_terms_override_en", raw); err != nil {
		t.Fatal(err)
	}
	if s := read(); !strings.Contains(s, raw) || strings.Contains(s, "not published") {
		t.Fatal(s)
	}
	if err := store.SetSiteConfigValue("legal_terms_override_zh", "## 申诉\n站务处"); err != nil {
		t.Fatal(err)
	}
	if s := read(); !strings.Contains(s, raw) || !strings.Contains(s, "站务处") {
		t.Fatal(s)
	}
	if code := testApplicationRequest(t, handler, http.MethodGet, auditUserHost, path, "{}", nil, nil).Code; code != http.StatusBadRequest {
		t.Fatalf("GET with body returned %d", code)
	}
}

func TestPublicBootstrapCancellationReleasesPoolWait(t *testing.T) {
	store := openBootstrapStore(t)
	for _, endpoint := range []struct {
		path  string
		serve func(*db.Store, http.ResponseWriter, *http.Request)
	}{
		{"/api/config", servePublicConfig},
		{"/api/config?view=site", servePublicConfig},
		{"/api/config?view=terms-text", servePublicConfig},
		{"/admin/api/branding", servePublicBranding},
	} {
		t.Run(endpoint.path, func(t *testing.T) {
			var held []*sql.Conn
			defer func() {
				for _, conn := range held {
					_ = conn.Close()
				}
			}()
			for range store.ReadDB().Stats().MaxOpenConnections {
				conn, err := store.ReadDB().Conn(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				held = append(held, conn)
			}
			ctx, cancel := context.WithCancel(t.Context())
			cancel()
			request := httptest.NewRequestWithContext(ctx, http.MethodGet, endpoint.path, nil)
			response := httptest.NewRecorder()
			done := make(chan struct{})
			go func() { endpoint.serve(store, response, request); close(done) }()
			select {
			case <-done:
				if response.Code != http.StatusInternalServerError {
					t.Fatalf("canceled bootstrap status=%d", response.Code)
				}
			case <-time.After(2 * time.Second):
				for _, conn := range held {
					_ = conn.Close()
				}
				held = nil
				<-done
				t.Fatal("canceled bootstrap kept waiting for a read connection")
			}
		})
	}
}
