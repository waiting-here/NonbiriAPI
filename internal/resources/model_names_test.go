package resources

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestModelNameCheckIsAnExactOwnerScopedPreview(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "name-owner"), env.seedUser(t, "name-other")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	key := env.createEndpointKey(t, owner, resourceTestID(t, ep.ID), resourceTestKey('b'))
	const label = "Day shift 🐬"
	if _, err := env.store.DB().Exec(`UPDATE credentials SET note=? WHERE id=?`, label, key.CredentialID); err != nil {
		t.Fatal(err)
	}
	seedBrowseModels(t, env, owner, other, resourceTestID(t, key.ID), 1)
	env.createModel(t, owner, resourceTestKey('c'), "logical", "model-00000-2")
	env.createModel(t, other, resourceTestKey('d'), "logical", "model-00000-4")
	long := strings.Repeat("长", 64)
	env.createModel(t, owner, resourceTestKey('e'), "my/team", long)
	registrar := &resourceTestRegistrar{}
	if err := RegisterRoutes(registrar, env.repository); err != nil {
		t.Fatal(err)
	}
	before := env.rowCount(t, `SELECT total_changes()`)
	call := func(names []modelNameDraft, want int) []modelNameSuggestion {
		t.Helper()
		body, err := json.Marshal(map[string]any{"names": names})
		if err != nil {
			t.Fatal(err)
		}
		const path = "/api/models/name-check"
		rec := resourceHTTPCall(t, registrar.handlers["POST "+path], UserPrincipal{UserID: owner}, http.MethodPost, path, string(body), "", nil)
		if rec.Code != want {
			t.Fatalf("status=%d, body=%s", rec.Code, rec.Body)
		}
		if want != http.StatusOK {
			return nil
		}
		var result struct{ Data []modelNameSuggestion }
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || len(result.Data) != len(names) {
			t.Fatalf("response=%s, err=%v", rec.Body, err)
		}
		return result.Data
	}

	names := []modelNameDraft{
		{"logical", "model-00000"}, {"logical", "model-00000-3"}, {"logical", "MODEL-00000"},
		{"logical", "model-00001"}, {"[公益]reserved", "chat"}, {"my/team", long}, {"logical", "model-00000"},
		{"my", "chat"}, {"my", "chat"},
	}
	got := call(names, http.StatusOK)
	match := got[0].Existing
	if match == nil || match.FullName != "logical/model-00000" || match.BindingRevision != "1" || match.Browse == nil || len(match.Browse.Preview) != 1 {
		t.Fatalf("missing existing route: %+v", match)
	}
	preview := match.Browse.Preview[0]
	if preview.EndpointKeyID != key.ID || preview.DisplayHead != key.DisplayHead || preview.DisplayTail != key.DisplayTail || preview.UpstreamModelID != "manual" {
		t.Fatalf("incorrect source: %+v", preview)
	}
	for i, want := range []string{"model-00000-4", "model-00000-3", "MODEL-00000", "model-00001", "", strings.Repeat("长", 62) + "-2", "model-00000-5", "chat", "chat-2"} {
		if got[i].SuggestedModel != want || got[i].Invalid != (i == 4) || (got[i].Existing != nil) != (i == 0 || i == 5 || i == 6) {
			t.Fatalf("row %d = %+v, want %q", i, got[i], want)
		}
	}
	details, err := env.repository.ListBindings(context.Background(), owner, resourceTestID(t, match.ID))
	if err != nil || len(details.Bindings) != 1 || len(details.Bindings[0].Targets) != 1 {
		t.Fatalf("detail: %+v, %v", details, err)
	}
	target := details.Bindings[0].Targets[0]
	if target.DisplayHead != preview.DisplayHead || target.DisplayTail != preview.DisplayTail || target.ConnectionName != preview.ConnectionName || target.ConnectionName == "" {
		t.Fatalf("detail and preview disagree: %+v / %+v", target, preview)
	}
	if preview.CredentialNote != label || target.CredentialNote != label || target.KeyNote != key.Note || preview.KeyNote != key.Note {
		t.Fatalf("shared name or local note changed: %+v / %+v", target, preview)
	}
	tx, err := env.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	compact, readErr := listBindingsTx(context.Background(), tx, owner, resourceTestID(t, match.ID))
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if readErr != nil || len(compact) != 1 || len(compact[0].Targets) != 1 || compact[0].Targets[0].CredentialNote != "" {
		t.Fatalf("mutation results must stay compact: %+v, %v", compact, readErr)
	}
	call(nil, http.StatusBadRequest)
	full := make([]modelNameDraft, maxBindingBatch)
	for i := range full {
		full[i] = modelNameDraft{"my", "chat"}
	}
	if last := call(full, http.StatusOK)[len(full)-1]; last.SuggestedModel != "chat-256" {
		t.Fatal(last)
	}
	call(append(full, full[0]), http.StatusBadRequest)
	if after := env.rowCount(t, `SELECT total_changes()`); after != before {
		t.Fatal("checking names wrote data")
	}
}
