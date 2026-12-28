package resources

import (
	"bytes"
	"errors"
	"slices"
	"strings"
	"testing"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestSavedTargetOffersOnlyCurrentOptionsWithoutExpandingIt(t *testing.T) {
	f := newConnectionTestFixture(t)
	ctx := t.Context()
	services := []contract.NativeService{contract.NativeServiceChatCompletions, contract.NativeServiceResponses}
	chat := services[:1]
	endpoint, key := f.entry(t, f.connection, "https://example.com/v1", services)
	eid, kid := resourceTestID(t, endpoint.ID), resourceTestID(t, key.ID)
	repo := f.env.repository
	entries := []ManualCatalogInput{{UpstreamModelID: "chosen"}, {UpstreamModelID: "other"}}
	if _, err := repo.CreateManualEntries(ctx, f.user, eid, kid, f.mutation(t, "POST", routeManualCatalog, []int64{eid, kid}, entries), entries); err != nil {
		t.Fatal(err)
	}
	mid := resourceTestID(t, f.env.createModel(t, f.user, resourceTestKey('m'), "test", "choice").ID)
	target := BindingTargetSelection{EndpointKeyID: kid, UpstreamModelID: "chosen", NativeServices: chat}
	groups := []BindingSelection{{Targets: []BindingTargetSelection{target}}}
	mutation := f.mutation(t, "POST", routeBindingBatch, []int64{mid}, groups)
	add, err := repo.AddBindings(ctx, f.user, mid, mutation, 0, groups)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(add.Body, []byte("available_native_services")) {
		t.Fatal("edit options leaked into a stored write receipt")
	}
	bid := resourceTestID(t, add.Value.Bindings[0].ID)
	current, err := repo.ListBindings(ctx, f.user, mid)
	if err != nil {
		t.Fatal(err)
	}
	saved := current.Bindings[0].Targets[0]
	if !slices.Equal(saved.NativeServices, chat) || !slices.Equal(saved.AvailableNativeServices, services) || !saved.Capabilities.CanBind {
		t.Fatalf("saved target and available choices: %+v", saved)
	}
	for _, route := range saved.ServiceRoutes {
		if route.NativeService != contract.NativeServiceChatCompletions {
			t.Fatalf("an unselected service is routed: %+v", route)
		}
	}
	if _, err := repo.ListBindings(ctx, f.user+1, mid); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another owner's model: %v", err)
	}
	one, err := contract.ParseNativeServices(chat)
	if err != nil {
		t.Fatal(err)
	}
	caseID := "rpc_" + strings.Repeat("A", 22)
	if _, err := f.env.store.DB().ExecContext(ctx, `INSERT INTO report_cases(
id,fingerprint,connector_type,canonical_base_url,status,progress_state,material_version,target_version,deadline,material_count,target_count,distinct_owner_count,created_at)
VALUES(?,zeroblob(32),?,?,'pending_review','complete',1,1,?,0,0,0,?)`,
		caseID, endpoint.ConnectorType, endpoint.BaseURL, resourceTestNow+3600, resourceTestNow); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name, sql string
		args      []any
	}{
		{"endpoint disabled", "UPDATE endpoints SET enabled=0 WHERE id=?", []any{eid}},
		{"key disabled", "UPDATE endpoint_keys SET enabled=0 WHERE id=?", []any{kid}},
		{"key suspended", "INSERT INTO endpoint_key_suspensions(endpoint_key_id,reason_type,report_case_id,created_at) VALUES(?,'report_case',?,?)", []any{kid, caseID, resourceTestNow}},
		{"narrowed endpoint", "UPDATE endpoints SET native_service_mask=? WHERE id=?", []any{one.Mask(), eid}},
		{"no current discovery", "UPDATE model_pair_catalog SET manual_supports=0,automatic_supports=1,automatic_revision=1 WHERE endpoint_key_id=? AND normalized_model_id='chosen'", []any{kid}},
		{"only a sibling remains", "DELETE FROM model_pair_catalog WHERE endpoint_key_id=? AND normalized_model_id='chosen'", []any{kid}},
	} {
		t.Run(test.name, func(t *testing.T) {
			tx, err := f.env.store.DB().BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			result, err := tx.ExecContext(ctx, test.sql, test.args...)
			if err != nil {
				t.Fatal(err)
			}
			if n, err := result.RowsAffected(); n != 1 || err != nil {
				t.Fatalf("fixture change: %d, %v", n, err)
			}
			bindings, err := readBindingsTx(ctx, tx, f.user, mid, true)
			if err != nil {
				t.Fatal(err)
			}
			got := bindings[0].Targets[0]
			if !slices.Equal(got.NativeServices, chat) || len(got.AvailableNativeServices) != 0 {
				t.Fatalf("expected the stored selection alone: %+v", got)
			}
		})
	}
	target.NativeServices = services
	payload := []BindingTargetSelection{target}
	changeGrant := func(revision int64, options []contract.NativeService) {
		t.Helper()
		input := PatchEndpointKeyInput{ExpectedRevision: revision, NativeServices: &options}
		if _, err := repo.PatchEndpointKey(ctx, f.user, eid, kid, f.mutation(t, "PATCH", routeEndpointKey, []int64{eid, kid}, input), input); err != nil {
			t.Fatal(err)
		}
	}
	expand := func() error {
		_, err := repo.ReplaceBindingTargets(ctx, f.user, mid, bid, f.mutation(t, "PUT", routeBindingTargets, []int64{mid, bid}, payload), 1, payload)
		return err
	}
	changeGrant(1, chat)
	narrowed, err := repo.ListBindings(ctx, f.user, mid)
	if err != nil {
		t.Fatal(err)
	}
	if row := narrowed.Bindings[0].Targets[0]; !row.Capabilities.CanBind || len(row.AvailableNativeServices) != 0 || !slices.Equal(row.NativeServices, chat) {
		t.Fatalf("expected only the narrowed grant: %+v", row)
	}
	if err := expand(); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("stale option after narrowing the grant: %v", err)
	}
	changeGrant(2, services)
	if err := expand(); err != nil {
		t.Fatal(err)
	}
	after, err := repo.ListBindings(ctx, f.user, mid)
	if err != nil {
		t.Fatal(err)
	}
	expanded := after.Bindings[0].Targets[0]
	if expanded.ID != saved.ID || !slices.Equal(expanded.NativeServices, services) || len(expanded.AvailableNativeServices) != 0 {
		t.Fatalf("expected an in-place expansion without duplicate choices: %+v", expanded)
	}
	replay, err := repo.AddBindings(ctx, f.user, mid, mutation, 0, groups)
	if err != nil || !replay.Replayed || !bytes.Equal(add.Body, replay.Body) {
		t.Fatalf("original write receipt changed: %v", err)
	}
}
