package lakenotes

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"testing"

	storedcheckpoint "github.com/waiting-here/NonbiriAPI/internal/lakenotes/checkpoint"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.0/migration"
)

func TestCurrentCastDecoderRequiresMatchingStoredIdentity(t *testing.T) {
	_, cast, err := rules.Start(rules.InitialProfile(), &fixedRandom{value: .5}, 123)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := rules.EncodeCast(cast)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	fields["rules_id"], _ = json.Marshal(cloningPriorRulesID)
	prior, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	current, err := storedcheckpoint.Encode(cast)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range []struct {
		identity string
		raw      []byte
	}{{rules.RulesID, raw}, {rules.RulesID, prior}, {cloningPriorRulesID, current}, {rules.RulesID, []byte(`{}`)}} {
		if _, err := decodeStoredCast(castStorageVersion, row.identity, row.raw); err == nil {
			t.Fatal("mismatched or incomplete checkpoint accepted")
		}
	}
}

func TestProfileStorageSurvivesCompatibleRuleIdentityChange(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	profile := f.profile(t)
	const priorRules = cloningPriorRulesID
	if _, err := f.database.Exec("UPDATE lake_notes_profiles SET rules_id=? WHERE user_id=?", priorRules, f.user); err != nil {
		t.Fatal(err)
	}
	var before, after []byte
	if err := f.database.QueryRow("SELECT profile FROM lake_notes_profiles WHERE user_id=?", f.user).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Profile(f.ctx(f.user), f.user); !errors.Is(err, ErrInvariant) {
		t.Fatal("server accepted a previous rules identity", err)
	}
	migrateFixtureLake(t, f)
	current, err := f.service.Profile(f.ctx(f.user), f.user)
	if err != nil || current.RulesID != rules.RulesID || current.Revision != profile.Revision {
		t.Fatal("compatible stored profile rejected", current, err)
	}
	var storedRules string
	if err := f.database.QueryRow("SELECT profile,rules_id FROM lake_notes_profiles WHERE user_id=?", f.user).Scan(&after, &storedRules); err != nil ||
		!bytes.Equal(before, after) || storedRules != rules.RulesID {
		t.Fatal("read rewrote saved state", err)
	}
	result, err := f.service.Action(f.ctx(f.user), f.user, testKey(710), ActionInput{ExpectedProfileRevision: current.Revision, Action: rules.Action{Name: "rest"}})
	if err != nil || result.Value.Profile.Profile.Coins != current.Profile.Coins {
		t.Fatal("normal action changed coins", result, err)
	}
	var version int
	if err := f.database.QueryRow("SELECT rules_id,storage_version FROM lake_notes_profiles WHERE user_id=?", f.user).Scan(&storedRules, &version); err != nil ||
		storedRules != rules.RulesID || version != profileStorageVersion {
		t.Fatal("new write did not stamp current storage", storedRules, version, err)
	}
	if _, err := f.database.Exec("UPDATE lake_notes_profiles SET storage_version=2 WHERE user_id=?", f.user); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Profile(f.ctx(f.user), f.user); !errors.Is(err, ErrInvariant) {
		t.Fatal("unknown profile format accepted", err)
	}
}

func TestCastStorageRequiresKnownFormatAndExactRules(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	profile := f.profile(t)
	started, err := f.service.Start(f.ctx(f.user), f.user, testKey(720), StartInput{profile.Revision})
	if err != nil {
		t.Fatal(err)
	}
	id := started.Value.Cast.ID
	draws := f.random.draws.Load()
	var before, after []byte
	if err := f.database.QueryRow("SELECT snapshot FROM lake_notes_casts WHERE id=?", id).Scan(&before); err != nil {
		t.Fatal(err)
	}
	for _, saved := range []struct {
		version int
		rulesID string
	}{{castStorageVersion + 1, rules.RulesID}, {2, rules.RulesID}, {1, "unknown-rules"}} {
		if _, err := f.database.Exec("UPDATE lake_notes_casts SET storage_version=?,rules_id=? WHERE id=?", saved.version, saved.rulesID, id); err != nil {
			t.Fatal(err)
		}
		if _, err := f.service.Cast(f.ctx(f.user), f.user, id); !errors.Is(err, ErrInvariant) {
			t.Fatal("unrecognized checkpoint accepted", saved, err)
		}
		if err := f.database.QueryRow("SELECT snapshot FROM lake_notes_casts WHERE id=?", id).Scan(&after); err != nil ||
			!bytes.Equal(before, after) || f.random.draws.Load() != draws {
			t.Fatal("checkpoint replaced or rerolled", err)
		}
	}
	if _, err := f.database.Exec("UPDATE lake_notes_casts SET storage_version=?,rules_id=? WHERE id=?", castStorageVersion, rules.RulesID, id); err != nil {
		t.Fatal(err)
	}
	current, err := f.service.Cast(f.ctx(f.user), f.user, id)
	if err != nil || current.Cast.AckTick != started.Value.Cast.AckTick || current.Cast.State.Plan != started.Value.Cast.State.Plan {
		t.Fatal("saved checkpoint changed", current, err)
	}
	// The separately persisted reward is overlaid after snapshot decoding.
	if _, err = f.database.Exec("UPDATE lake_notes_casts SET reward_plan=? WHERE id=?", []byte(`{"coins":25,"bait":"basic","count":1}`), id); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.Cast(f.ctx(f.user), f.user, id); !errors.Is(err, ErrInvariant) {
		t.Fatal("invalid reward accepted on a waiting cast", err)
	}
	tx, err := f.database.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := migration.MigrateLakeStorage(t.Context(), tx); !errors.Is(err, rules.ErrInvalid) {
		t.Fatal("conversion accepted an invalid separately stored reward", err)
	}
}

func TestPriorBarbedCastGoldenRetainsOriginalPhysics(t *testing.T) {
	raw, err := os.ReadFile("testdata/barbed-cast.json")
	if err != nil {
		t.Fatal(err)
	}
	var saved struct {
		Profile, Cast json.RawMessage
		Held          bool
		NextHash      string
	}
	if err = json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	profile, err := rules.DecodeProfile(saved.Profile)
	if err != nil {
		t.Fatal(err)
	}
	cast, err := decodeFixtureCast(2, barbedPriorRulesID, saved.Cast)
	if err != nil {
		t.Fatal(err)
	}
	if cast.Snapshot.FollowHooks != 2 || cast.Phase != "playing" || cast.Snapshot.Effects.BarbedCount != 2 {
		t.Fatal("compatibility state missing", cast)
	}
	fish, _ := rules.Fish(cast.Plan.FishKind)
	if fish.Rarity == "common" {
		t.Fatal("golden must exercise changed rarity")
	}
	nextProfile, nextCast, err := rules.Advance(profile, cast, []bool{saved.Held})
	if err != nil || rules.StateHash(nextProfile, nextCast) != saved.NextHash {
		t.Fatal("old physics changed", err)
	}
	currentRules := cast
	currentRules.Snapshot.FollowHooks = 0
	newProfile, newCast, err := rules.Advance(profile, currentRules, []bool{saved.Held})
	if err != nil || rules.StateHash(newProfile, newCast) == saved.NextHash {
		t.Fatal("new rule did not change non-common following", err)
	}
	encoded, err := storedcheckpoint.Encode(nextCast)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := decodeStoredCast(castStorageVersion, rules.RulesID, encoded)
	if err != nil || restored.Snapshot.FollowHooks != 2 || restored.Motion != nextCast.Motion {
		t.Fatal("follow hooks lost on save", err)
	}
}
