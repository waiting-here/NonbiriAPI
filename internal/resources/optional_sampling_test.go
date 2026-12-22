package resources

import (
	"errors"
	"testing"
)

func TestOptionalSamplingPolicyIsOwnerScopedAndVersioned(t *testing.T) {
	e := newResourceTestEnvironment(t)
	owner := e.seedUser(t, "sampling-owner")
	other := e.seedUser(t, "sampling-other")
	created := e.createModel(t, owner, resourceTestKey('a'), "sampling", "old")
	id := resourceTestID(t, created.ID)
	if created.AutoIgnoreUnsupportedParameters {
		t.Fatal("default on")
	}
	patch := func(actor int64, key byte, value PatchModelInput) (MutationResult[Model], error) {
		mutation := resourceTestMutation(t, resourceTestKey(key), "PATCH", routeModel, []int64{id}, value)
		return e.repository.PatchModel(t.Context(), actor, id, mutation, value)
	}
	on := PatchModelInput{ExpectedRevision: 1, AutoIgnoreUnsupportedParameters: new(true)}
	if _, err := patch(other, 'b', on); !errors.Is(err, ErrNotFound) {
		t.Fatal("another account", err)
	}
	for _, replay := range []bool{false, true} {
		got, err := patch(owner, 'c', on)
		if err != nil || got.Replayed != replay || got.Value.Revision != "2" || !got.Value.AutoIgnoreUnsupportedParameters {
			t.Fatal("enable or replay", got, err)
		}
	}
	rename := PatchModelInput{ExpectedRevision: 1, Model: new("renamed")}
	if _, err := patch(owner, 'd', rename); !errors.Is(err, ErrConflict) {
		t.Fatal("stale edit", err)
	}
	rename.ExpectedRevision = 2
	updated, err := patch(owner, 'e', rename)
	if err != nil || !updated.Value.AutoIgnoreUnsupportedParameters || updated.Value.FullName != "sampling/renamed" {
		t.Fatal("omitted", updated, err)
	}
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	exported, err := e.repository.ExportLifecycleResources(t.Context(), tx, owner, resourceTestNow, 100)
	tx.Rollback()
	if err != nil || len(exported.Models) != 1 || !exported.Models[0].AutoIgnoreUnsupportedParameters {
		t.Fatal("export", exported.Models, err)
	}
	disabled, err := patch(owner, 'f', PatchModelInput{ExpectedRevision: 3, AutoIgnoreUnsupportedParameters: new(false)})
	if err != nil || disabled.Value.AutoIgnoreUnsupportedParameters {
		t.Fatal("disabled", disabled, err)
	}
	create := CreateModelInput{Provider: "sampling", Model: "another", RouteStrategy: "ordered", AutoIgnoreUnsupportedParameters: new(true)}
	copy, err := e.repository.CreateModel(t.Context(), owner, resourceTestMutation(t, resourceTestKey('g'), "POST", routeModels, nil, create), create)
	if err != nil || !copy.Value.AutoIgnoreUnsupportedParameters {
		t.Fatal("opt in at creation", copy, err)
	}
}
