package agentrequest

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
)

func TestRecreatedBindingRejectsStaleSource(t *testing.T) {
	for _, mode := range []string{"inherit", "replace"} {
		t.Run(mode, func(t *testing.T) {
			f := newFixture(t, func(http.ResponseWriter, *http.Request) { t.Error("binding a profile contacted upstream") })
			ctx := t.Context()
			first := responsesProfile(t, f, "shared")
			second := responsesProfile(t, f, "shared")
			third := responsesProfile(t, f, "third")
			const scope = "steward_chat"
			const actor = 8
			other := bindProfile(t, f, scope, 7, third.ID)
			original := bindProfile(t, f, scope, actor, first.ID)
			old := BindingUpdate{Scope: scope, ActorID: actor, ExpectedRevision: original.Revision, ExpectedDriverID: &original.DriverID}
			if _, err := f.runtime.PutBinding(ctx, old); err != nil {
				t.Fatal(err)
			}
			current := bindProfile(t, f, scope, actor, second.ID)
			if original.Revision != current.Revision || original.DriverID == current.DriverID || first.Name != second.Name {
				t.Fatal("expected distinct same-name assignments sharing a revision")
			}
			if mode == "replace" {
				old.DriverID = &third.ID
			}
			if _, err := f.runtime.PutBinding(ctx, old); !errors.Is(err, ErrConflict) {
				t.Fatalf("stale %s: %v", mode, err)
			}
			list, err := f.runtime.Drivers(ctx)
			if err != nil || len(list.Bindings) != 2 || list.Bindings[0] != other || list.Bindings[1] != current {
				t.Fatalf("after conflict: %v, %v", list.Bindings, err)
			}
			old.ExpectedDriverID = &current.DriverID
			result, err := f.runtime.PutBinding(ctx, old)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "replace" && (result.DriverID != third.ID || result.Revision != current.Revision+1) || mode == "inherit" && result.Revision != 0 {
				t.Fatalf("after review: %+v", result)
			}
		})
	}
}

func TestBindingOriginalSourceIncludesZeroAndKeepsLegacyWrites(t *testing.T) {
	f := newFixture(t, func(http.ResponseWriter, *http.Request) { t.Error("binding a profile contacted upstream") })
	ctx := t.Context()
	p := responsesProfile(t, f, "named")
	var request BindingUpdate
	if err := json.Unmarshal([]byte(`{"scope":"admin_chat","actor_id":"0","expected_driver_id":"0","expected_revision":"0","driver_id":null}`), &request); err != nil {
		t.Fatal(err)
	}
	if request.ExpectedDriverID == nil || *request.ExpectedDriverID != 0 {
		t.Fatal("lost the explicit default driver")
	}
	if _, err := f.runtime.PutBinding(ctx, request); !errors.Is(err, ErrConflict) {
		t.Fatalf("inherited assignment matched driver zero: %v", err)
	}
	zero := bindProfile(t, f, request.Scope, 0, 0)
	request.DriverID = &p.ID
	if _, err := f.runtime.PutBinding(ctx, request); !errors.Is(err, ErrConflict) {
		t.Fatalf("outdated revision accepted: %v", err)
	}
	request.ExpectedRevision = zero.Revision
	next, err := f.runtime.PutBinding(ctx, request)
	if err != nil || next.DriverID != p.ID {
		t.Fatal(next, err)
	}
	request.ExpectedRevision = next.Revision
	request.DriverID = nil
	if _, err := f.runtime.PutBinding(ctx, request); !errors.Is(err, ErrConflict) {
		t.Fatalf("named assignment matched driver zero: %v", err)
	}
	request.ExpectedDriverID = nil
	if _, err := f.runtime.PutBinding(ctx, request); err != nil {
		t.Fatalf("legacy revision-only request: %v", err)
	}
}

func TestBindingCompetingWritersKeepOneDecision(t *testing.T) {
	f := newFixture(t, func(http.ResponseWriter, *http.Request) { t.Error("binding a profile contacted upstream") })
	original := bindProfile(t, f, "auto_review", 0, 0)
	one := responsesProfile(t, f, "one")
	two := responsesProfile(t, f, "two")
	ctx := t.Context()
	type result struct {
		id  int64
		err error
	}
	start := make(chan struct{})
	done := make(chan result, 2)
	for _, choice := range []int64{one.ID, two.ID} {
		go func() {
			<-start
			_, err := f.runtime.PutBinding(ctx, BindingUpdate{Scope: original.Scope, DriverID: &choice, ExpectedRevision: original.Revision, ExpectedDriverID: &original.DriverID})
			done <- result{choice, err}
		}()
	}
	close(start)
	winner, other := <-done, <-done
	if winner.err != nil {
		winner, other = other, winner
	}
	if winner.err != nil || !errors.Is(other.err, ErrConflict) {
		t.Fatalf("competing writes: %v and %v", winner.err, other.err)
	}
	list, err := f.runtime.Drivers(ctx)
	if err != nil || len(list.Bindings) != 1 || list.Bindings[0].DriverID != winner.id || list.Bindings[0].Revision != original.Revision+1 {
		t.Fatalf("result: %v, %v", list.Bindings, err)
	}
}
