package lakenotes

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	storedcheckpoint "github.com/waiting-here/NonbiriAPI/internal/lakenotes/checkpoint"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.1/migration"
)

const (
	priorCastRulesID         = "lake-notes-d1be1134679327c43a38766d857cb0d3131659d2049cf7ea667034bcf727255e"
	collectionPriorRulesID   = "lake-notes-ad5825786cb2c4ac97648df2cfa865457de7dd141f51fdc95abcb99b2aec1d97"
	cloningPriorRulesID      = "lake-notes-69248b547d87b06e1d6279bfbfb27937c0015d514cbdd6040d11ad796977dba3"
	barbedPriorRulesID       = "lake-notes-b2881b03d0dc7e6fe36fe2aea79dcd67c57e0489fbee6e7e5475232b9768f8de"
	profileCodecPriorRulesID = "lake-notes-33f47677b8f2d324619d6fa55bcfee0704a7fe5734c90870e0e33911894fd3bd"
)

func decodeFixtureCast(version int, id string, raw []byte) (rules.Cast, error) {
	var row struct {
		Phase string
		Tick  uint64
	}
	if err := json.Unmarshal(raw, &row); err != nil {
		return rules.Cast{}, err
	}
	return migration.DecodeSourceLakeCast(version, id, row.Phase, row.Tick, raw)
}

func migrateFixtureLake(t *testing.T, f *fixture) {
	t.Helper()
	tx, err := f.database.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := migration.MigrateLakeStorage(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestLegacyCheckpointsPreserveEncounterAndResume(t *testing.T) {
	raw, err := os.ReadFile("testdata/legacy-casts.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name          string
		Profile, Cast json.RawMessage
	}
	if err = json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, saved := range cases {
		t.Run(saved.Name, func(t *testing.T) {
			profile, err := rules.DecodeProfile(saved.Profile)
			if err != nil {
				t.Fatal("legacy profile", err)
			}
			state, err := decodeFixtureCast(1, priorCastRulesID, saved.Cast)
			if err != nil {
				t.Fatal("legacy checkpoint", err)
			}
			if state.RulesID != rules.RulesID || state.BitePreparationRemaining != 0 {
				t.Fatal("unexpected converted checkpoint", state.RulesID)
			}
			var old struct {
				Plan struct{ FishKind string }
				Tick uint64
			}
			if err = json.Unmarshal(saved.Cast, &old); err != nil {
				t.Fatal(err)
			}
			if state.Plan.FishKind != old.Plan.FishKind || state.Tick != old.Tick {
				t.Fatal("encounter or progress replaced")
			}
			if state.Terminal() {
				if state.Reward == nil || len(profile.Basket) != 1 {
					t.Fatal("settled reward lost")
				}
				nextProfile, nextState, err := rules.Advance(profile, state, []bool{false})
				if err != nil || !reflect.DeepEqual(profile, nextProfile) || !reflect.DeepEqual(state, nextState) {
					t.Fatal("terminal checkpoint applied twice", err)
				}
				return
			}
			f := newFixture(t)
			f.enable(t)
			view := f.profile(t)
			started, err := f.service.Start(f.ctx(f.user), f.user, testKey(810), StartInput{view.Revision})
			if err != nil {
				t.Fatal(err)
			}
			id := started.Value.Cast.ID
			coins, err := db.ParseU128Decimal(string(profile.Coins))
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.database.Exec("UPDATE lake_notes_profiles SET rules_id=?,profile=?,coin_mag=? WHERE user_id=?", priorCastRulesID, []byte(saved.Profile), db.EncodeU128(coins), f.user); err != nil {
				t.Fatal(err)
			}
			if _, err = f.database.Exec("UPDATE lake_notes_casts SET storage_version=1,rules_id=?,snapshot=?,phase=?,last_tick=?,paused=1,held=0,active_elapsed_ns=?,active_started_at_ns=NULL,lease_until_ns=NULL WHERE id=?", priorCastRulesID, []byte(saved.Cast), state.Phase, state.Tick, int64(state.Tick)*int64(1e9)/60, id); err != nil {
				t.Fatal(err)
			}
			// The cast is processed before profiles. A later bad profile must leave
			// even the rewritten cast intact when the conversion transaction rolls back.
			tx, err := f.database.BeginTx(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			if _, err := tx.Exec("UPDATE lake_notes_profiles SET profile=? WHERE user_id=?", []byte("{}"), f.user); err != nil {
				t.Fatal(err)
			}
			if err := migration.MigrateLakeStorage(t.Context(), tx); err == nil {
				t.Fatal("invalid profile reached the target")
			}
			if err := tx.Rollback(); err != nil {
				t.Fatal(err)
			}
			var prior []byte
			if err := f.database.QueryRow("SELECT snapshot FROM lake_notes_casts WHERE id=?", id).Scan(&prior); err != nil || !bytes.Equal(prior, saved.Cast) {
				t.Fatal("rollback changed the original cast", err)
			}
			migrateFixtureLake(t, f)
			canonical, err := storedcheckpoint.Encode(state)
			if err != nil {
				t.Fatal(err)
			}
			draws := f.random.draws.Load()
			current, err := f.service.Cast(f.ctx(f.user), f.user, id)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(current.Cast.State.Plan, state.Plan) || current.Cast.State.Tick != state.Tick || current.Cast.State.Progress != state.Progress || current.Cast.State.Motion != state.Motion {
				t.Fatal("saved encounter changed")
			}
			var after []byte
			if err = f.database.QueryRow("SELECT snapshot FROM lake_notes_casts WHERE id=?", id).Scan(&after); err != nil || !bytes.Equal(after, canonical) {
				t.Fatal("read rewrote checkpoint", err)
			}
			resumed, err := f.service.Resume(f.ctx(f.user), f.user, id, testKey(811), control(current.Cast))
			if err != nil {
				t.Fatal(err)
			}
			advanced, err := f.service.Checkpoint(f.ctx(f.user), f.user, id, testKey(812), checkpoint(resumed.Value.Cast, 1))
			if err != nil || advanced.Value.Cast.AckTick != state.Tick+1 {
				t.Fatal("resume failed", err)
			}
			var version int
			var identity string
			if err = f.database.QueryRow("SELECT storage_version,rules_id FROM lake_notes_casts WHERE id=?", id).Scan(&version, &identity); err != nil || version != castStorageVersion || identity != rules.RulesID || f.random.draws.Load() != draws {
				t.Fatal("conversion rerolled or not stored", err)
			}
		})
	}
}

// Build a released checkpoint before testing the explicit offline converter.
// Never treat the bytes written by the target service as a historical source.
func releaseCheckpoint(t *testing.T, f *fixture, id string) []byte {
	t.Helper()
	var raw []byte
	if err := f.database.QueryRow("SELECT snapshot FROM lake_notes_casts WHERE id=?", id).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	state, err := storedcheckpoint.Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	old, err := rules.EncodeCast(state)
	if err != nil {
		t.Fatal(err)
	}
	return old
}
