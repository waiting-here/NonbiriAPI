package resources

import (
	"encoding/json"
	"errors"
	"testing"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func TestServiceKeyMatrixLargeServiceUsesPagedGrants(t *testing.T) {
	f := newConnectionTestFixture(t)
	ctx := t.Context()
	endpoint, grant := f.entry(t, f.connection, "https://example.com/v1", []contract.NativeService{contract.NativeServiceChatCompletions})
	eid := resourceTestID(t, endpoint.ID)
	if _, err := f.env.store.DB().Exec(`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<139)
INSERT INTO endpoints(user_id,connection_id,connector_type,base_url,native_service_mask,capability_origin,created_at,updated_at)
SELECT e.user_id,e.connection_id,e.connector_type,'https://api.example/'||n,e.native_service_mask,e.capability_origin,e.created_at,e.updated_at
FROM endpoints e,series WHERE e.id=?`, eid); err != nil {
		t.Fatal(err)
	}

	repo := f.env.repository
	matrix, err := repo.GetConnectionKeyMatrix(ctx, f.user, f.connection)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(matrix)
	if err != nil || string(body) != `{"paged":true}` {
		t.Fatalf("large grid response: %s, %v", body, err)
	}
	other := f.env.seedUser(t, "other-matrix-reader")
	if _, err := repo.GetConnectionKeyMatrix(ctx, other, f.connection); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign matrix: %v", err)
	}

	lastPage := pagination.Request{Page: 7, Size: 20}
	entries, err := repo.listConnectionEntries(ctx, f.user, f.connection, EndpointPageFilters{}, connectionListWindow{Page: &lastPage})
	if err != nil || len(entries.Data) != 20 || entries.Data[19].ID != endpoint.ID {
		t.Fatalf("last entry page: %v, %v", entries, err)
	}
	readGrant := func(available bool) {
		t.Helper()
		keys, err := repo.ListEndpointKeysPage(ctx, f.user, eid, pagination.Default())
		if err != nil || len(keys.Data) != 1 || keys.Data[0].ID != grant.ID || keys.Data[0].CredentialAvailable != available {
			t.Fatalf("paged grant: %+v, %v", keys.Data, err)
		}
	}
	readGrant(true)
	remove := f.mutation(t, "DELETE", routeCredential, []int64{f.credential}, map[string]string{"expected_revision": "1"})
	if _, err := repo.DeleteCredential(ctx, f.user, f.credential, remove, 1); err != nil {
		t.Fatal(err)
	}
	readGrant(false)
}

func TestServiceKeyMatrixBoundsEachDimension(t *testing.T) {
	for _, dimension := range []string{"credentials", "grants"} {
		t.Run(dimension, func(t *testing.T) {
			f := newConnectionTestFixture(t)
			ctx := t.Context()
			repo := f.env.repository
			if dimension == "credentials" {
				input := CreateCredentialInput{Secret: []byte("fixture-service-key"), OwnershipConfirmed: true}
				for range 16 {
					if _, err := repo.CreateCredential(ctx, f.user, f.connection, f.mutation(t, "POST", routeConnectionCredentials, []int64{f.connection}, input), input); err != nil {
						t.Fatal(err)
					}
				}
			} else {
				services := []contract.NativeService{contract.NativeServiceChatCompletions}
				ep, _ := f.entry(t, f.connection, "https://example.com/v1", services)
				eid := resourceTestID(t, ep.ID)
				tx, err := f.env.store.DB().BeginTx(ctx, nil)
				if err != nil {
					t.Fatal(err)
				}
				defer tx.Rollback()
				if _, err := tx.ExecContext(ctx, `UPDATE site_config SET value='150' WHERE key='default_endpoint_key_limit'`); err != nil {
					t.Fatal(err)
				}
				grant := CreateEndpointKeyInput{CredentialID: f.credential, NativeServices: &services, Enabled: true, OwnershipConfirmed: true}
				for range 128 {
					if _, err := repo.CreateEndpointKeyInTransaction(ctx, tx, f.user, eid, grant); err != nil {
						t.Fatal(err)
					}
				}
				if err := tx.Commit(); err != nil {
					t.Fatal(err)
				}
				page, err := repo.ListEndpointKeysPage(ctx, f.user, eid, pagination.Request{Page: 7, Size: 20})
				if err != nil || len(page.Data) != 9 {
					t.Fatalf("last grant page: %v, %v", page, err)
				}
			}
			matrix, err := repo.GetConnectionKeyMatrix(ctx, f.user, f.connection)
			if err != nil || !matrix.Paged || matrix.ServiceKeyGrid != nil {
				t.Fatalf("expected paged %s: %+v, %v", dimension, matrix, err)
			}
		})
	}
}
