package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

const firstLakeRules = "lake-notes-d1be1134679327c43a38766d857cb0d3131659d2049cf7ea667034bcf727255e"

// DecodeSourceLakeCast projects the saved encounter into the release's storage
// format without advancing its simulation or awarding its outcome.
func DecodeSourceLakeCast(version int, identity, phase string, tick uint64, raw []byte) (rules.Cast, error) {
	var fields map[string]json.RawMessage
	var savedID string
	if len(raw) > 65536 || json.Unmarshal(raw, &fields) != nil || json.Unmarshal(fields["rules_id"], &savedID) != nil || savedID != identity {
		return rules.Cast{}, rules.ErrInvalid
	}
	if identity != rules.RulesID || version != 2 {
		switch identity {
		case firstLakeRules:
			if version != 1 {
				return rules.Cast{}, rules.ErrInvalid
			}
		case "lake-notes-ad5825786cb2c4ac97648df2cfa865457de7dd141f51fdc95abcb99b2aec1d97",
			"lake-notes-69248b547d87b06e1d6279bfbfb27937c0015d514cbdd6040d11ad796977dba3",
			"lake-notes-b2881b03d0dc7e6fe36fe2aea79dcd67c57e0489fbee6e7e5475232b9768f8de",
			"lake-notes-33f47677b8f2d324619d6fa55bcfee0704a7fe5734c90870e0e33911894fd3bd":
			if version != 2 {
				return rules.Cast{}, rules.ErrInvalid
			}
		default:
			return rules.Cast{}, rules.ErrInvalid
		}
		var snapshot map[string]json.RawMessage
		if json.Unmarshal(fields["snapshot"], &snapshot) != nil || snapshot == nil {
			return rules.Cast{}, rules.ErrInvalid
		}
		snapshot["legacyBarbedFollow"] = json.RawMessage("true")
		fields["snapshot"], _ = json.Marshal(snapshot)
		fields["rules_id"], _ = json.Marshal(rules.RulesID)
	}
	if phase == "cancelled" && string(fields["phase"]) == `"cancelled"` {
		var plan struct {
			BiteTick uint64 `json:"biteTick"`
		}
		if err := json.Unmarshal(fields["plan"], &plan); err != nil {
			return rules.Cast{}, rules.ErrInvalid
		}
		fields["phase"] = json.RawMessage(`"playing"`)
		if tick < plan.BiteTick {
			fields["phase"] = json.RawMessage(`"waiting"`)
		}
	}
	projected, err := json.Marshal(fields)
	if err != nil {
		return rules.Cast{}, err
	}
	c, err := rules.DecodeCast(projected)
	if err != nil || c.Tick != tick {
		return rules.Cast{}, rules.ErrInvalid
	}
	if phase == "cancelled" {
		if (c.Phase != "playing" && c.Phase != "waiting") || !c.Paused || c.Held || c.Result != nil || c.Reward != nil {
			return rules.Cast{}, rules.ErrInvalid
		}
	} else if c.Phase != phase {
		return rules.Cast{}, rules.ErrInvalid
	}
	return c, nil
}

// MigrateLakeStorage runs inside the stopped-database conversion transaction.
// Keyset pages cap memory even for an installation with a long cast history.
func MigrateLakeStorage(ctx context.Context, tx *sql.Tx) error {
	return processLakeStorage(ctx, tx, true)
}

func processLakeStorage(ctx context.Context, tx *sql.Tx, apply bool) error {
	type rewrite struct {
		id       string
		snapshot []byte
	}
	after := ""
	for {
		rows, err := tx.QueryContext(ctx, "SELECT id,storage_version,rules_id,phase,last_tick,snapshot,paused,held,reward_plan FROM lake_notes_casts WHERE id>? ORDER BY id LIMIT 64", after)
		if err != nil {
			return err
		}
		var changes []rewrite
		count := 0
		for rows.Next() {
			var version int
			var identity, phase string
			var tick uint64
			var raw, reward []byte
			var paused, held bool
			if err = rows.Scan(&after, &version, &identity, &phase, &tick, &raw, &paused, &held, &reward); err != nil {
				break
			}
			var cast rules.Cast
			cast, err = DecodeSourceLakeCast(version, identity, phase, tick, raw)
			if err != nil {
				break
			}
			// The lifecycle columns are authoritative when a lease or reward was
			// recorded independently of the checkpoint. Validate the same view
			// that the new service will expose, while preserving both records.
			view := cast
			view.Paused, view.Held = paused, held
			if phase == "cancelled" && (!paused || held || string(reward) != "{}") {
				err = rules.ErrInvalid
				break
			}
			if string(reward) != "{}" {
				if cast.Reward != nil {
					saved := *cast.Reward
					view.Reward = &saved
				}
				if err = json.Unmarshal(reward, &view.Reward); err != nil {
					break
				}
			}
			if err = rules.ValidateCast(view); err != nil {
				break
			}
			var canonical []byte
			canonical, err = rules.EncodeCast(cast)
			if err != nil {
				break
			}
			if apply && (version != 2 || identity != rules.RulesID || !bytes.Equal(canonical, raw)) {
				changes = append(changes, rewrite{after, canonical})
			}
			count++
		}
		if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, c := range changes {
			if _, err := tx.ExecContext(ctx, "UPDATE lake_notes_casts SET storage_version=2,rules_id=?,snapshot=? WHERE id=?", rules.RulesID, c.snapshot, c.id); err != nil {
				return err
			}
		}
		if count < 64 {
			break
		}
	}
	// The profile encoding was stable across these rules identities. Validate
	// every stored clock and balance before relabelling the rows.
	rows, err := tx.QueryContext(ctx, "SELECT storage_version,coin_mag,profile FROM lake_notes_profiles")
	if err != nil {
		return err
	}
	for rows.Next() {
		var version int
		var amount, raw []byte
		if err = rows.Scan(&version, &amount, &raw); err != nil {
			break
		}
		profile, decodeErr := rules.DecodeProfile(raw)
		coin, coinErr := db.DecodeU128(amount)
		if version != 1 || decodeErr != nil || coinErr != nil || coin.Decimal() != string(profile.Coins) {
			err = rules.ErrInvalid
			break
		}
	}
	if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
		return err
	}
	if !apply {
		return nil
	}
	_, err = tx.ExecContext(ctx, "UPDATE lake_notes_profiles SET rules_id=? WHERE rules_id<>?", rules.RulesID, rules.RulesID)
	return err
}
