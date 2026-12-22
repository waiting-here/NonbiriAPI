package charityrouting

import (
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func TestOptionalSamplingPolicyIsSeparateFromManualExclusion(t *testing.T) {
	e := newRoutingTestEnv(t)
	e.seedUser(t, true, nil)
	trainee := e.seedUser(t, false, new(int64(5)))
	steward := e.seedUser(t, false, new(int64(6)))
	e.setCapabilityGates(t, "1", "1")
	m := e.createModel(t, 'a')
	if m.AutoIgnoreUnsupportedParameters {
		t.Fatal("default on")
	}
	id, _ := parsePositiveID(m.ID)
	if _, err := e.store.DB().Exec("UPDATE charity_models SET is_mainstream=1 WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	patch := func(actor int64, key byte, input ModelPatch) (resources.MutationResult[StewardCharityModel], error) {
		return e.service.PatchSteward(t.Context(), actor, id, routingMutation(t, key, http.MethodPatch, routeStewardModel, []int64{id}, input), input)
	}
	on := ModelPatch{ExpectedRevision: "1", AutoIgnoreUnsupportedParameters: new(true)}
	if _, err := patch(trainee, 'b', on); !errors.Is(err, authz.ErrPermissionDenied) {
		t.Fatal("model settings permission", err)
	}
	for _, replay := range []bool{false, true} {
		got, err := patch(steward, 'c', on)
		if err != nil || got.Replayed != replay || got.Value.Revision != "2" || !got.Value.AutoIgnoreUnsupportedParameters || len(got.Value.ExcludedRequestFields) != 0 {
			t.Fatal("enable or replay", got, err)
		}
	}
	fields := []string{"top_p"}
	manual := ModelPatch{ExpectedRevision: "1", ExcludedRequestFields: &fields}
	if _, err := patch(steward, 'd', manual); !errors.Is(err, ErrConflict) {
		t.Fatal("stale edit", err)
	}
	manual.ExpectedRevision = "2"
	got, err := patch(steward, 'e', manual)
	if err != nil || !got.Value.AutoIgnoreUnsupportedParameters || !reflect.DeepEqual(got.Value.ExcludedRequestFields, fields) {
		t.Fatal("omitted", got, err)
	}
	frozen, err := e.service.RequestPolicy(t.Context(), steward, m.FullName, routingTestNow)
	if err != nil || !frozen.AutoIgnoreUnsupportedParameters || !reflect.DeepEqual(frozen.ExcludedRequestFields, fields) {
		t.Fatal("snapshot", frozen, err)
	}
	off := ModelPatch{ExpectedRevision: "3", AutoIgnoreUnsupportedParameters: new(false)}
	changed, err := e.service.PatchAdmin(t.Context(), id, routingMutation(t, 'f', http.MethodPatch, routeAdminModel, []int64{id}, off), off)
	if err != nil || changed.Value.AutoIgnoreUnsupportedParameters || !reflect.DeepEqual(changed.Value.ExcludedRequestFields, fields) {
		t.Fatal("disable", changed, err)
	}
	current, err := e.service.RequestPolicy(t.Context(), steward, m.FullName, routingTestNow)
	if err != nil || !frozen.AutoIgnoreUnsupportedParameters || current.AutoIgnoreUnsupportedParameters || !reflect.DeepEqual(current.ExcludedRequestFields, fields) {
		t.Fatal("policy changed for an existing call", err)
	}
}

func TestOptionalSamplingInputDistinguishesOmissionFromFalse(t *testing.T) {
	for _, raw := range []string{"null", "1", `"false"`} {
		var wire modelPatchWire
		if json.Unmarshal([]byte(`{"auto_ignore_unsupported_parameters":`+raw+`}`), &wire) == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	for _, raw := range []string{`{"expected_revision":"1","model":"old"}`, `{"expected_revision":"1","auto_ignore_unsupported_parameters":false}`} {
		var wire modelPatchWire
		if err := json.Unmarshal([]byte(raw), &wire); err != nil {
			t.Fatal(err)
		}
		input, canonical, err := parseModelPatch(wire)
		_, sent := canonical["auto_ignore_unsupported_parameters"]
		if err != nil || sent != (input.AutoIgnoreUnsupportedParameters != nil) || sent != (input.Model == nil) {
			t.Fatal(raw, canonical, err)
		}
	}
}
