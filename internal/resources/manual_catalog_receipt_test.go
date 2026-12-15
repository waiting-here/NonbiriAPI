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
