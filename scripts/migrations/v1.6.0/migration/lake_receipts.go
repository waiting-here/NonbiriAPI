package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/receipt"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

// The request digest has no route column. Only the released reply locations
// identify player views; a settings or period receipt has neither location.
func projectLakeReceipt(raw []byte) ([]byte, error) {
	var body map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&body); err != nil {
		return nil, err
	}
	if body == nil {
		return nil, rules.ErrInvalid
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return nil, rules.ErrInvalid
	}
	profile := body
	_, direct := body["rules_id"]
	if !direct {
		var ok bool
		if _, hasProfile := body["profile"]; !hasProfile {
			return nil, nil
		}
		profile, ok = body["profile"].(map[string]any)
		if !ok {
			return nil, rules.ErrInvalid
		}
	}
	identity, ok := profile["rules_id"].(string)
	if !ok || (identity != firstLakeRules && !supportedLakeCheckpoint(2, identity)) {
		return nil, rules.ErrInvalid
	}
	if identity == rules.RulesID {
		return nil, nil
	}
	casts := []any{profile["cast"]}
	if !direct {
		casts = append(casts, body["cast"])
	}
	for _, value := range casts {
		if value == nil {
			continue
		}
		view, ok := value.(map[string]any)
		if !ok {
			return nil, rules.ErrInvalid
		}
		if view["rules_id"] != identity {
			return nil, rules.ErrInvalid
		}
		state, ok := view["state"].(map[string]any)
		if !ok || state["rules_id"] != identity {
			return nil, rules.ErrInvalid
		}
		snap, snapOK := state["snapshot"].(map[string]any)
		plan, planOK := state["plan"].(map[string]any)
		effects, effectsOK := snap["effects"].(map[string]any)
		equip, equipOK := effects["barbedCount"].(json.Number)
		if !snapOK || !planOK || !effectsOK || !equipOK {
			return nil, rules.ErrInvalid
		}
		n, err := equip.Int64()
		if err != nil || n < 0 || n > 2 {
			return nil, rules.ErrInvalid
		}
		fish, _ := plan["fishKind"].(string)
		if fish != "" {
			if _, ok := rules.Fish(fish); !ok {
				return nil, rules.ErrInvalid
			}
		} else if debris, _ := plan["debris"].(string); debris == "" {
			return nil, rules.ErrInvalid
		}
		imported, ok := snap["legacyBarbedFollow"].(bool)
		if !ok && snap["legacyBarbedFollow"] != nil {
			return nil, rules.ErrInvalid
		}
		delete(snap, "legacyBarbedFollow")
		if count := sourceFollowHooks(identity, fish, int(n), imported); count != 0 {
			snap["followHooks"] = count
		}
		state["rules_id"] = rules.RulesID
		view["rules_id"] = rules.RulesID
	}
	profile["rules_id"] = rules.RulesID
	projected, err := json.Marshal(body)
	if err == nil && len(projected) > 65536 {
		// A full-size released reply can gain one followHooks field per cast.
		// Replay unmarshals into a Go Cast before writing HTTP JSON. An omitted
		// positive zero in these fields decodes to exactly the original bits.
		for _, value := range casts {
			if value == nil {
				continue
			}
			state := value.(map[string]any)["state"].(map[string]any)
			for _, key := range []string{"bitePreparationRemaining", "hitTime", "currentMissTime"} {
				if state[key] == json.Number("0") {
					delete(state, key)
				}
			}
		}
		projected, err = json.Marshal(body)
		if len(projected) > 65536 {
			return nil, rules.ErrInvalid
		}
	}
	return projected, err
}

func processLakeReceipts(ctx context.Context, tx *sql.Tx, apply, projectRules bool) error {
	// Schema 63 already has the current rules. Keep these replies opaque and
	// skip even reading them during a dry run.
	if !apply && !projectRules {
		return nil
	}
	return processStoredReceipts(ctx, tx, "lake_notes", time.Now().Unix(), apply, func(raw []byte) ([]byte, error) {
		if projectRules {
			projected, err := projectLakeReceipt(raw)
			if err != nil || !apply {
				return projected, err
			}
			if projected != nil {
				return receipt.Pack(projected), nil
			}
		}
		packed := receipt.Pack(raw)
		if len(packed) == len(raw) {
			return nil, nil
		}
		return packed, nil
	})
}
