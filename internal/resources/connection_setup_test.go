package resources

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
)

const setupRequest = `{"name":"My provider","endpoint":{"source":"custom","connector_type":"openai-compatible","base_url":"https://example.com/v1","enabled":true,"note":"Chat","native_services":["chat_completions","responses"]},"key":{"secret":"synthetic-setup-credential","ownership_confirmed":true,"max_concurrency":3,"max_rpm":60,"concurrency_overflow":"queue","concurrency_queue_limit":7}`

type denySetupGrant struct{}

func (denySetupGrant) ProtectNewEndpointKey(context.Context, *sql.Tx, int64, int64, int64) error {
	return ErrForbidden
}

func TestConnectionSetupRollbackAndReceipt(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner := env.seedUser(t, "setup-owner")
	api := &httpAPI{repository: env.repository}
	operationKey := resourceTestKey('S')
	body := setupRequest + `,"discovery_source":{"base_url":"https://other.example/v1","list_format":"anthropic"}}`
	post := func(request string, want int) string {
		t.Helper()
		result := resourceHTTPCall(t, api.setupConnection, UserPrincipal{UserID: owner}, http.MethodPost, routeConnectionSetup, request, operationKey, nil)
		if result.Code != want {
			t.Fatalf("setup status %d, want %d", result.Code, want)
		}
		if strings.Contains(result.Body.String(), "synthetic-setup-credential") {
			t.Fatal("setup response contains the unmasked key")
		}
		return result.Body.String()
	}
	env.repository.keyCreation = denySetupGrant{}
	post(body, http.StatusForbidden)
	for _, table := range []string{"service_connections", "endpoints", "credentials", "endpoint_key_secrets", "endpoint_keys", "discovery_sources", "resource_operation_status"} {
		if n := env.rowCount(t, "SELECT count(*) FROM "+table); n != 0 {
			t.Fatalf("rolled back setup left %d rows in %s", n, table)
		}
	}
	env.repository.keyCreation = resourceTestLifecycleHook{}
	created := post(body, http.StatusCreated)
	if replay := post(body, http.StatusCreated); replay != created {
		t.Fatal("replay changed the setup result")
	}
	post(strings.Replace(body, "synthetic-setup-credential", "different-setup-credential", 1), http.StatusConflict)
	var got connectionSetupResult
	if err := json.Unmarshal([]byte(created), &got); err != nil {
		t.Fatal(err)
	}
	if got.Endpoint.ConnectionID == nil || got.Endpoint.ConnectionName != "My provider" || got.Endpoint.KeyCount != "1" ||
		got.Key.EndpointID != got.Endpoint.ID || got.Key.DiscoverySourceID == nil || !got.Key.CredentialAvailable ||
		!got.Key.Enabled || len(got.Key.NativeServices) != 2 {
		t.Fatal("incorrect endpoint, key or credential")
	}
	if got.Key.MaxConcurrency != 3 || got.Key.MaxRPM != 60 || got.Key.ConcurrencyOverflow != "queue" || got.Key.ConcurrencyQueueLimit != 7 {
		t.Fatal("key limits or queue settings changed")
	}
	if n := env.rowCount(t, "SELECT count(*) FROM endpoint_key_secrets WHERE canonical_base_url IS NULL"); n != 1 {
		t.Fatal("expected one reusable credential body")
	}
	source, err := env.repository.GetDiscoverySource(t.Context(), owner, resourceTestID(t, *got.Key.DiscoverySourceID))
	if err != nil || source.CredentialID != got.Key.CredentialID || source.ListFormat != "anthropic" || source.BaseURL != "https://other.example/v1" {
		t.Fatalf("unexpected discovery source %v", err)
	}
	status, err := env.repository.GetResourceOperationStatus(t.Context(), owner, operationKey)
	if err != nil || status.Stage != "connection" || status.Status != "recorded" || status.Result == nil {
		t.Fatalf("missing setup receipt %v", err)
	}
	if status.Result.EndpointID != got.Endpoint.ID || status.Result.EndpointKeyID != got.Key.ID ||
		status.Result.ConnectionID != *got.Endpoint.ConnectionID || status.Result.CredentialID != got.Key.CredentialID ||
		status.Result.CredentialVersion != got.Key.CredentialVersion || status.Result.DiscoverySourceID != source.ID {
		t.Fatal("incorrect setup receipt")
	}
	if env.discovery.calls != 0 {
		t.Fatal("setup must commit before a separate discovery request")
	}
}

func TestConnectionSetupDiscoveryDefaults(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner := env.seedUser(t, "setup-source-owner")
	api := &httpAPI{repository: env.repository}
	for i, suffix := range []string{`}`, `,"discovery_source":null}`} {
		post := resourceHTTPCall(t, api.setupConnection, UserPrincipal{UserID: owner}, http.MethodPost, routeConnectionSetup, setupRequest+suffix, resourceTestKey(byte('A'+i)), nil)
		var got connectionSetupResult
		if post.Code != http.StatusCreated || json.Unmarshal(post.Body.Bytes(), &got) != nil || (got.Key.DiscoverySourceID == nil) != (i == 1) {
			t.Fatalf("discovery choice %d returned %d", i, post.Code)
		}
	}
}

func TestSetupDoesNotUseASlotForUnlinkedSources(t *testing.T) {
	f := newConnectionTestFixture(t)
	if _, err := f.env.store.DB().Exec("UPDATE users SET endpoint_limit=2 WHERE id=?", f.user); err != nil {
		t.Fatal(err)
	}
	create := func(url string) error {
		in := CreateDiscoverySourceInput{BaseURL: url, ListFormat: "openai", CredentialID: f.credential, Enabled: true}
		_, err := f.env.repository.CreateDiscoverySource(context.Background(), f.user, f.connection, f.mutation(t, "POST", routeConnectionSources, []int64{f.connection}, in), in)
		return err
	}
	for _, url := range []string{"https://example.com/v1", "https://other.example/v1"} {
		if err := create(url); err != nil {
			t.Fatal(err)
		}
	}
	api := &httpAPI{repository: f.env.repository}
	body := setupRequest + `,"discovery_source":{"base_url":"https://example.com/v1","list_format":"openai"}}`
	post := resourceHTTPCall(t, api.setupConnection, UserPrincipal{UserID: f.user}, http.MethodPost, routeConnectionSetup, body, resourceTestKey('Z'), nil)
	var result connectionSetupResult
	if post.Code != http.StatusCreated || json.Unmarshal(post.Body.Bytes(), &result) != nil || result.Key.DiscoverySourceID == nil {
		t.Fatalf("setup should link the source, got HTTP %d", post.Code)
	}
	if err := create("https://example.com/v1"); !errors.Is(err, ErrResourceLimit) {
		t.Fatalf("independent source should still reach the limit, got %v", err)
	}
}
