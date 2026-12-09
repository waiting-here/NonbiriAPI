package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"time"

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

func processLakeReceipts(ctx context.Context, tx *sql.Tx, apply bool) (result error) {
	var guard string
	defer func() {
		if guard != "" {
			_, err := tx.ExecContext(context.WithoutCancel(ctx), guard)
			result = errors.Join(result, err)
		}
	}()

	afterActor, afterKey := []byte{}, []byte{}
	now := time.Now().Unix()
	type change struct{ actor, key, body []byte }
	for {
		rows, err := tx.QueryContext(ctx, `SELECT actor_scope_hash,key_hash,response_body FROM idempotency_records
   WHERE scope='lake_notes' AND state='completed' AND expires_at>? AND (actor_scope_hash,key_hash)>(?,?)
   ORDER BY actor_scope_hash,key_hash LIMIT 64`, now, afterActor, afterKey)
		if err != nil {
			return err
		}
		var changes []change
		count := 0
		for rows.Next() {
			var raw sql.RawBytes
			if err = rows.Scan(&afterActor, &afterKey, &raw); err != nil {
				break
			}
			var projected []byte
			if projected, err = projectLakeReceipt(raw); err != nil {
				break
			}
			if apply && projected != nil {
				changes = append(changes, change{afterActor, afterKey, projected})
			}
			count++
		}
		if err = errors.Join(err, rows.Close(), rows.Err()); err != nil {
			return err
		}
		if len(changes) > 0 && guard == "" {
			// The exclusive source transaction and its verified manifest fix this
			// definition. Suspend only the terminal-reply guard, until the last page.
			var definition string
			if err := tx.QueryRowContext(ctx, `SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='idempotency_records' AND name='idempotency_identity_update_guard'`).Scan(&definition); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DROP TRIGGER idempotency_identity_update_guard"); err != nil {
				return err
			}
			guard = definition
		}
		for _, c := range changes {
			if _, err := tx.ExecContext(ctx, `UPDATE idempotency_records SET response_body=? WHERE scope='lake_notes' AND actor_scope_hash=? AND key_hash=?`, c.body, c.actor, c.key); err != nil {
				return err
			}
		}
		if count < 64 {
			return nil
		}
	}
}
