package resources

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func TestManualCatalogReceiptPreservesOriginalBatch(t *testing.T) {
	for _, size := range []int{1, 100} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			ctx := context.Background()
			env := newResourceTestEnvironment(t)
			user := env.seedUser(t, "manual-catalog-owner")
			endpoint := env.createEndpoint(t, user, resourceTestKey('a'))
			endpointID := resourceTestID(t, endpoint.ID)
			key := env.createEndpointKey(t, user, endpointID, resourceTestKey('b'))
			keyID := resourceTestID(t, key.ID)
			input := make([]ManualCatalogInput, size)
			for i := range input {
				input[i] = ManualCatalogInput{
					UpstreamModelID: fmt.Sprintf("%03d", i) + strings.Repeat("🐟", 509),
					Provider:        strings.Repeat("🌊", 128),
				}
			}
			requestID := resourceTestKey('c')
			submit := func(rows []ManualCatalogInput) (MutationResult[ManualEntriesResponse], error) {
				mutation := resourceTestMutation(t, requestID, "POST", routeManualCatalog, []int64{endpointID, keyID}, createManualCanonical{Entries: rows})
				return env.repository.CreateManualEntries(ctx, user, endpointID, keyID, mutation, rows)
			}
			result, err := submit(input)
			if err != nil || result.Status != 201 || result.Replayed || len(result.Value.Entries) != size {
				t.Fatalf("created %d of %d, status %d, err %v", len(result.Value.Entries), size, result.Status, err)
			}
			expected, err := json.Marshal(result.Value)
			if err != nil || !bytes.Equal(expected, result.Body) || (len(result.Body) > idempotency.MaxResponseBytes) != (size == 100) {
				t.Fatalf("invalid original response (%d bytes): %v", len(result.Body), err)
			}
			ids := make([]string, size)
			for i, got := range result.Value.Entries {
				ids[i] = got.ID
				if got.UpstreamModelID != input[i].UpstreamModelID || got.Provider != input[i].Provider || got.SourceType != "manual" || got.PairRevision != "1" {
					t.Fatalf("entry %d did not match its input", i)
				}
			}
			want := &ResourceOperationResult{EndpointID: endpoint.ID, EndpointKeyID: key.ID, CatalogEntryIDs: ids}
			assertOperationStatus(t, env, user, requestID, "recorded", "catalog_manual", want)
			hash, err := idempotency.KeyHash(requestID)
			if err != nil {
				t.Fatal(err)
			}
			var stored []byte
			if err := env.store.DB().QueryRow(`SELECT response_body FROM idempotency_records WHERE key_hash=?`, hash[:]).Scan(&stored); err != nil {
				t.Fatal(err)
			}
			if len(stored) > idempotency.MaxResponseBytes || (size == 1 && !bytes.Equal(stored, expected)) ||
				(size == 100 && (bytes.Contains(stored, []byte("🐟")) || bytes.Contains(stored, []byte("🌊")))) {
				t.Fatalf("unexpected stored receipt (%d bytes)", len(stored))
			}

			if size == 100 {
				replay := idempotency.Decision{Kind: idempotency.Replay, HTTPStatus: 201, ResponseBody: stored}
				swapped := append([]ManualCatalogInput(nil), input...)
				swapped[0], swapped[1] = swapped[1], swapped[0]
				for _, wrong := range [][]ManualCatalogInput{swapped, input[:99]} {
					if _, err := replayManualCreate(replay, wrong); !errors.Is(err, ErrUnavailable) {
						t.Fatalf("reconstructed a different request: %v", err)
					}
				}
				replay.ResponseBody = stored[:len(stored)-1]
				if _, err := replayManualCreate(replay, input); !errors.Is(err, ErrUnavailable) {
					t.Fatalf("truncated receipt: %v", err)
				}
			}

			// A later provider edit must not change the response to the first request.
			env.clock.Add(60)
			entryID := resourceTestID(t, ids[0])
			change := UpdateManualInput{UpstreamModelID: input[0].UpstreamModelID, Provider: "edited", ExpectedPairRevision: 1}
			edit := resourceTestMutation(t, resourceTestKey('d'), "PATCH", routeManualEntry, []int64{endpointID, keyID, entryID}, updateManualCanonical{
				UpstreamModelID: change.UpstreamModelID, Provider: change.Provider, ExpectedPairRevision: "1", Replacements: []bindingReplacementCanonical{},
			})
			if _, err := env.repository.UpdateManualEntry(ctx, user, endpointID, keyID, entryID, edit, change); err != nil {
				t.Fatal(err)
			}
			changed := append([]ManualCatalogInput(nil), input...)
			changed[0].Provider = change.Provider
			if _, err := submit(changed); !errors.Is(err, ErrConflict) {
				t.Fatalf("same key with a different provider: %v", err)
			}
			env.clock.Store(resourceTestNow + idempotency.ReplayWindowSeconds - 1)
			again, err := submit(input)
			if err != nil || !again.Replayed || again.Status != 201 || !bytes.Equal(again.Body, expected) || !reflect.DeepEqual(again.Value, result.Value) {
				t.Fatalf("replayed %d bytes, status %d, err %v", len(again.Body), again.Status, err)
			}
			var total, edits int
			if err := env.store.DB().QueryRow(`SELECT count(*),sum(provider='edited') FROM model_catalog_entries WHERE endpoint_key_id=?`, keyID).Scan(&total, &edits); err != nil || total != size || edits != 1 {
				t.Fatalf("catalog has %d entries and %d edits after replay: %v", total, edits, err)
			}
			assertOperationStatus(t, env, user, requestID, "recorded", "catalog_manual", want)
			env.clock.Add(1)
			assertOperationStatus(t, env, user, requestID, "expired", "", nil)
		})
	}
}

func TestManualBatchNamesAlreadyOnThisKey(t *testing.T) {
	env := newResourceTestEnvironment(t)
	user := env.seedUser(t, "catalog-batch-owner")
	endpoint := env.createEndpoint(t, user, resourceTestKey('a'))
	endpointID := resourceTestID(t, endpoint.ID)
	key := env.createEndpointKey(t, user, endpointID, resourceTestKey('b'))
	other := env.createEndpointKey(t, user, endpointID, resourceTestKey('c'))
	registrar := &resourceTestRegistrar{}
	if err := RegisterRoutes(registrar, env.repository); err != nil {
		t.Fatal(err)
	}
	submit := func(target string, op byte, names ...string) (int, string, string) {
		t.Helper()
		var rows []ManualCatalogInput
		for _, name := range names {
			rows = append(rows, ManualCatalogInput{UpstreamModelID: name, Provider: "optional annotation"})
		}
		body, err := json.Marshal(createManualCanonical{Entries: rows})
		if err != nil {
			t.Fatal(err)
		}
		rec := resourceHTTPCall(t, registrar.handlers["POST "+routeManualCatalog], UserPrincipal{UserID: user}, "POST", "/api/endpoints/"+endpoint.ID+"/keys/"+target+"/models/manual", string(body), resourceTestKey(op), map[string]string{"id": endpoint.ID, "keyId": target})
		return rec.Code, rec.Header().Get("X-Nonbiri-Existing-Entries"), rec.Body.String()
	}
	input := make([]string, 100)
	for i := range input {
		input[i] = fmt.Sprintf("鲸-%d", i+1)
	}
	if code, h, _ := submit(key.ID, 'd', input[99], input[0], input[18]); code != 201 || h != "" {
		t.Fatalf("initial: %d %q", code, h)
	}
	code, h, body := submit(key.ID, 'e', input...)
	if code != 409 || h != "1,19,100" || strings.Contains(body, "鲸") || strings.Contains(body, "annotation") {
		t.Fatalf("conflict: %d %q %s", code, h, body)
	}
	assertOperationStatus(t, env, user, resourceTestKey('e'), "not_recorded", "", nil)
	if current, err := env.repository.GetCatalog(t.Context(), user, endpointID, resourceTestID(t, key.ID), 100, ""); err != nil || len(current.ManualEntries) != 3 {
		t.Fatalf("batch wrote partial entries: %v", err)
	}
	if code, h, _ := submit(other.ID, 'f', input...); code != 201 || h != "" {
		t.Fatalf("other key: %d %q", code, h)
	}
	if code, h, _ := submit(key.ID, 'g', "different", "different"); code != 409 || h != "" {
		t.Fatalf("repeated input: %d %q", code, h)
	}
	if code, h, _ := submit(key.ID, 'd', input[0]); code != 409 || h != "" {
		t.Fatalf("operation conflict: %d %q", code, h)
	}
	if code, h, _ := submit(key.ID, 'e', "鲸-2"); code != 201 || h != "" {
		t.Fatalf("corrected input: %d %q", code, h)
	}
}

func TestManualUpdateReceiptIgnoresUnrelatedBindingSize(t *testing.T) {
	ctx := t.Context()
	env := newResourceTestEnvironment(t)
	user := env.seedUser(t, "catalog-replacement-owner")
	endpoint := env.createEndpoint(t, user, resourceTestKey('a'))
	endpointID := resourceTestID(t, endpoint.ID)
	key := env.createEndpointKey(t, user, endpointID, resourceTestKey('b'))
	keyID := resourceTestID(t, key.ID)
	rows := make([]ManualCatalogInput, 50)
	choices := make([]BindingSelection, len(rows))
	wire := make([]bindingSelectionCanonical, len(rows))
	for i := range rows {
		name := fmt.Sprintf("%03d", i) + strings.Repeat("界", 509)
		if i == 0 {
			name = "old"
		}
		rows[i] = ManualCatalogInput{UpstreamModelID: name}
		choices[i] = BindingSelection{EndpointKeyID: keyID, UpstreamModelID: name}
		wire[i] = bindingSelectionCanonical{EndpointKeyID: key.ID, UpstreamModelID: name}
	}
	create := resourceTestMutation(t, resourceTestKey('c'), "POST", routeManualCatalog, []int64{endpointID, keyID}, createManualCanonical{Entries: rows})
	created, err := env.repository.CreateManualEntries(ctx, user, endpointID, keyID, create, rows)
	if err != nil {
		t.Fatal(err)
	}
	first := created.Value.Entries[0]
	entryID := resourceTestID(t, first.ID)
	model := env.createModel(t, user, resourceTestKey('d'), "team", "assistant")
	modelID := resourceTestID(t, model.ID)
	batch := resourceTestMutation(t, resourceTestKey('e'), "POST", routeBindingBatchReceipt, []int64{modelID}, addBindingsCanonical{ExpectedBindingRevision: "0", Selections: wire})
	if _, err := env.repository.addBindings(ctx, user, modelID, batch, 0, choices, true); err != nil {
		t.Fatal(err)
	}
	bindings, err := env.repository.ListBindings(ctx, user, modelID)
	if err != nil || len(bindings.Bindings) != 50 {
		t.Fatalf("binding list: %v", err)
	}
	id := bindings.Bindings[0].ID
	replace := []bindingReplacementCanonical{{BindingID: id, ReplacementUpstreamModelID: "new"}}
	path := []int64{endpointID, keyID, entryID}
	body := updateManualCanonical{UpstreamModelID: "new", ExpectedPairRevision: "1", Replacements: replace}
	input := UpdateManualInput{UpstreamModelID: "new", ExpectedPairRevision: 1, Replacements: []BindingReplacement{{BindingID: resourceTestID(t, id), ReplacementUpstreamModelID: "new"}}}
	full := resourceTestMutation(t, resourceTestKey('f'), "PATCH", routeManualEntry, path, body)
	if _, err := env.repository.UpdateManualEntry(ctx, user, endpointID, keyID, entryID, full, input); !errors.Is(err, ErrResourceLimit) {
		t.Fatalf("full projection: %v", err)
	}
	assertOperationStatus(t, env, user, resourceTestKey('f'), "not_recorded", "", nil)
	mode := "receipt"
	body.Response = &mode
	mutation := resourceTestMutation(t, resourceTestKey('f'), "PATCH", routeManualEntry, path, body)
	run := func() (MutationResult[ManualUpdateResponse], error) {
		return env.repository.updateManualEntry(ctx, user, endpointID, keyID, entryID, mutation, input, true)
	}
	if _, err := env.store.DB().Exec(`CREATE TRIGGER reject_manual_receipt BEFORE INSERT ON resource_operation_status WHEN NEW.stage='catalog_manual' BEGIN SELECT RAISE(ABORT,'receipt rejected'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := run(); err == nil || !strings.Contains(err.Error(), "receipt rejected") {
		t.Fatalf("failed status write: %v", err)
	}
	if _, err := env.store.DB().Exec(`DROP TRIGGER reject_manual_receipt`); err != nil {
		t.Fatal(err)
	}
	assertOperationStatus(t, env, user, resourceTestKey('f'), "not_recorded", "", nil)
	if rolledBack, err := env.repository.ListBindings(ctx, user, modelID); err != nil || !reflect.DeepEqual(rolledBack, bindings) {
		t.Fatalf("bindings changed on receipt failure: %v", err)
	}
	got, err := run()
	if err != nil || got.Status != 200 || got.Replayed || len(got.Body) > 1024 || bytes.Contains(got.Body, []byte("affected_models")) || bytes.Contains(got.Body, []byte("界")) {
		t.Fatalf("compact response: %v (%d bytes)", err, len(got.Body))
	}
	var saved struct {
		Entries      []CatalogEntry                `json:"entries"`
		Replacements []bindingReplacementCanonical `json:"replacements"`
	}
	if err := json.Unmarshal(got.Body, &saved); err != nil || !reflect.DeepEqual(saved.Replacements, replace) || len(saved.Entries) != 1 || saved.Entries[0].UpstreamModelID != "new" || saved.Entries[0].ID != first.ID || saved.Entries[0].PairRevision != "2" {
		t.Fatalf("manual update response: %s (%v)", got.Body, err)
	}
	if _, err := env.repository.UpdateManualEntry(ctx, user, endpointID, keyID, entryID, full, input); !errors.Is(err, ErrConflict) {
		t.Fatalf("changed response mode: %v", err)
	}
	replay, err := run()
	if err != nil || !replay.Replayed || replay.Status != 200 || !bytes.Equal(got.Body, replay.Body) {
		t.Fatalf("receipt replay: %v", err)
	}
	assertOperationStatus(t, env, user, resourceTestKey('f'), "recorded", "catalog_manual", &ResourceOperationResult{EndpointID: endpoint.ID, EndpointKeyID: key.ID, CatalogEntryIDs: []string{first.ID}, BindingIDs: []string{id}})
	after, err := env.repository.ListBindings(ctx, user, modelID)
	if err != nil || len(after.Bindings) != 50 || after.BindingRevision != "2" || after.Bindings[0].UpstreamModelID != "new" || !reflect.DeepEqual(bindings.Bindings[1:], after.Bindings[1:]) {
		t.Fatalf("unexpected binding changes: %v", err)
	}
}

func TestManualUpdateReceiptReplaysExactLargeTargets(t *testing.T) {
	entries := []CatalogEntry{{ID: "31", SourceType: "manual", PairRevision: "4", UpstreamModelID: "new"}}
	replacements := make([]BindingReplacement, maxBindingBatch)
	for i := range replacements {
		replacements[i] = BindingReplacement{BindingID: int64(i + 1), ReplacementUpstreamModelID: fmt.Sprintf("%03d", i) + strings.Repeat("界", 200)}
	}
	body, err := manualUpdateReceiptBody(entries, replacements)
	if err != nil || len(body) <= idempotency.MaxResponseBytes || len(body) > idempotency.MaxControlBodyBytes {
		t.Fatalf("large update response: %d, %v", len(body), err)
	}
	stored, err := encodeManualReceipt(manualUpdatePrefix, entries, body)
	if err != nil || len(stored) > idempotency.MaxResponseBytes || bytes.Contains(stored, []byte("界")) {
		t.Fatalf("unexpected stored response: %d, %v", len(stored), err)
	}
	decision := idempotency.Decision{Kind: idempotency.Replay, HTTPStatus: 200, ResponseBody: stored}
	replay, err := replayManualUpdateReceipt(decision, replacements)
	if err != nil || !replay.Replayed || !bytes.Equal(body, replay.Body) {
		t.Fatalf("replay: %v", err)
	}
	replacements[0], replacements[1] = replacements[1], replacements[0]
	if _, err := replayManualUpdateReceipt(decision, replacements); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("reordered targets: %v", err)
	}
	replacements[0], replacements[1] = replacements[1], replacements[0]
	decision.ResponseBody = bytes.Replace(stored, []byte("\"new\""), []byte("\"old\""), 1)
	if _, err := replayManualUpdateReceipt(decision, replacements); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("changed entry: %v", err)
	}
}
