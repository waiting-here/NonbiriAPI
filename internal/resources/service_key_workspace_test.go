package resources

import (
	"context"
	"errors"
	"strconv"
	"testing"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestServiceKeyWorkspaceSingleAndMultiEndpointLifecycle(t *testing.T) {
	f := newConnectionTestFixture(t)
	ctx := context.Background()

	// Create a clean single-endpoint service connection.
	connMut := f.mutation(t, "POST", routeConnections, nil, map[string]string{"name": "Unified Provider", "note": ""})
	connRes, err := f.env.repository.CreateConnection(ctx, f.user, connMut, ConnectionInput{Name: "Unified Provider"})
	if err != nil {
		t.Fatal(err)
	}
	connID := resourceTestID(t, connRes.Value.ID)

	services := []contract.NativeService{contract.NativeServiceChatCompletions, contract.NativeServiceResponses}
	epInput := CreateEndpointInput{
		ConnectionID:   connID,
		Source:         "custom",
		ConnectorType:  string(contract.TypeOpenAICompatible),
		NativeServices: &services,
		BaseURL:        "https://example.com/v1",
		Enabled:        true,
	}
	epRes, err := f.env.repository.CreateEndpoint(ctx, f.user, f.mutation(t, "POST", routeEndpoints, nil, epInput), epInput)
	if err != nil {
		t.Fatal(err)
	}
	ep1ID := resourceTestID(t, epRes.Value.ID)

	// 1. Single-endpoint service: omitting EndpointIDs automatically attaches to the sole endpoint.
	createBody := map[string]any{
		"secret":              "sk-unified-single-secret-123456",
		"note":                "Primary Key",
		"enabled":             true,
		"ownership_confirmed": true,
	}
	keyRes, err := f.env.repository.CreateServiceKey(ctx, f.user, connID, f.mutation(t, "POST", routeConnectionUnifiedKeys, []int64{connID}, createBody), CreateServiceKeyInput{
		Secret:             []byte("sk-unified-single-secret-123456"),
		Note:               "Primary Key",
		Enabled:            true,
		OwnershipConfirmed: true,
	})
	if err != nil {
		t.Fatalf("CreateServiceKey single-endpoint failed: %v", err)
	}
	if len(keyRes.Value.Grants) != 1 || keyRes.Value.Grants[0].EndpointID != epRes.Value.ID {
		t.Fatalf("expected 1 auto-attached grant on endpoint %s, got %+v", epRes.Value.ID, keyRes.Value.Grants)
	}

	matrix, err := f.env.repository.GetConnectionKeyMatrix(ctx, f.user, connID)
	if err != nil {
		t.Fatalf("GetConnectionKeyMatrix failed: %v", err)
	}
	if len(matrix.Endpoints) != 1 || len(matrix.Credentials) != 1 || len(matrix.Credentials[0].Grants) != 1 || len(matrix.OrphanedEndpointKeys) != 0 {
		t.Fatalf("unexpected single-endpoint matrix: %+v", matrix)
	}

	// Purging the key atomically deletes both the endpoint grant and the credential.
	cred1ID := resourceTestID(t, keyRes.Value.ID)
	purgeMut := f.mutation(t, "POST", routeCredentialPurge, []int64{cred1ID}, map[string]string{"expected_revision": keyRes.Value.Revision})
	if _, err := f.env.repository.PurgeCredential(ctx, f.user, cred1ID, purgeMut, 1); err != nil {
		t.Fatalf("PurgeCredential failed: %v", err)
	}
	// Idempotent replay succeeds with 204.
	if replay, err := f.env.repository.PurgeCredential(ctx, f.user, cred1ID, purgeMut, 1); err != nil || replay.Status != 204 {
		t.Fatalf("PurgeCredential replay failed: %+v %v", replay, err)
	}
	afterPurge, err := f.env.repository.GetConnectionKeyMatrix(ctx, f.user, connID)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterPurge.Credentials) != 0 || len(afterPurge.OrphanedEndpointKeys) != 0 || afterPurge.Connection.CredentialCount != "0" || afterPurge.Endpoints[0].KeyCount != "0" {
		t.Fatalf("expected zero credentials and zero zombie endpoint keys after purge, got %+v", afterPurge)
	}
	if _, err := f.env.repository.GetCredential(ctx, f.user, cred1ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected purged credential to be NotFound, got %v", err)
	}

	// 2. Multi-endpoint service: attach a new key across two protocols in one atomic operation.
	ep2Input := CreateEndpointInput{
		ConnectionID:  connID,
		Source:        "custom",
		ConnectorType: string(contract.TypeAnthropicCompatible),
		BaseURL:       "https://example.com/v1",
		Enabled:       true,
	}
	ep2Res, err := f.env.repository.CreateEndpoint(ctx, f.user, f.mutation(t, "POST", routeEndpoints, nil, ep2Input), ep2Input)
	if err != nil {
		t.Fatal(err)
	}
	ep2ID := resourceTestID(t, ep2Res.Value.ID)

	multiBody := map[string]any{
		"secret":              "sk-unified-multi-secret-789012",
		"note":                "Shared Key",
		"endpoint_ids":        []string{strconv.FormatInt(ep1ID, 10), strconv.FormatInt(ep2ID, 10)},
		"enabled":             true,
		"ownership_confirmed": true,
		"force_store_false":   true,
	}
	multiRes, err := f.env.repository.CreateServiceKey(ctx, f.user, connID, f.mutation(t, "POST", routeConnectionUnifiedKeys, []int64{connID}, multiBody), CreateServiceKeyInput{
		Secret:             []byte("sk-unified-multi-secret-789012"),
		Note:               "Shared Key",
		EndpointIDs:        []int64{ep1ID, ep2ID},
		Enabled:            true,
		OwnershipConfirmed: true,
		ForceStoreFalse:    true,
	})
	if err != nil {
		t.Fatalf("CreateServiceKey multi-endpoint failed: %v", err)
	}
	if len(multiRes.Value.Grants) != 2 {
		t.Fatalf("expected 2 grants across OpenAI and Anthropic endpoints, got %+v", multiRes.Value.Grants)
	}
	if !multiRes.Value.Grants[0].ForceStoreFalse || multiRes.Value.Grants[1].ForceStoreFalse {
		t.Fatalf("ForceStoreFalse should apply only to native Chat endpoint: %+v", multiRes.Value.Grants)
	}

	cred2ID := resourceTestID(t, multiRes.Value.ID)
	purgeMulti := f.mutation(t, "POST", routeCredentialPurge, []int64{cred2ID}, map[string]string{"expected_revision": multiRes.Value.Revision})
	if _, err := f.env.repository.PurgeCredential(ctx, f.user, cred2ID, purgeMulti, 1); err != nil {
		t.Fatalf("PurgeCredential multi-endpoint failed: %v", err)
	}
	finalMatrix, err := f.env.repository.GetConnectionKeyMatrix(ctx, f.user, connID)
	if err != nil {
		t.Fatal(err)
	}
	if len(finalMatrix.Credentials) != 0 || len(finalMatrix.OrphanedEndpointKeys) != 0 || finalMatrix.Endpoints[0].KeyCount != "0" || finalMatrix.Endpoints[1].KeyCount != "0" {
		t.Fatalf("expected clean multi-endpoint purge, got %+v", finalMatrix)
	}
}
