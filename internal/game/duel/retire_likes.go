package duel

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
)

// RetireLikesRecords is called inside the explicit upgrade transaction. Both
// the catalog registry and the financial capability are supplied by the upgrader.
func RetireLikesRecords(ctx context.Context, tx *sql.Tx, registry Rules, port finance.Duel, now int64, apply bool) error {
	provider, ok := registry.(interface{ CompatibleCatalogs() ([]Catalog, error) })
	if !ok || registry.ID() != "likes" || port == nil || now < 0 || now > maxDecisionTime {
		return ErrInvariant
	}
	saved, err := provider.CompatibleCatalogs()
	if err != nil {
		return err
	}
	type identity struct {
		mode  string
		order int
		old   bool
	}
	known := map[string]identity{}
	for _, mode := range []string{"quick", "standard"} {
		c, err := registry.Catalog(mode)
		if err != nil {
			return err
		}
		known[c.Hash] = identity{mode: mode}
	}
	for i, c := range saved {
		var h struct {
			Config struct {
				Mode string `json:"mode"`
			} `json:"config"`
		}
		if json.Unmarshal(c.JSON, &h) != nil || (h.Config.Mode != "quick" && h.Config.Mode != "standard") {
			return ErrInvariant
		}
		known[c.Hash] = identity{mode: h.Config.Mode, order: i, old: true}
	}

	s := &Service{rules: registry, finance: port, queuePrefix: "likq_", sessionPrefix: "lik_", generateID: db.GenerateOpaqueID}
	rows, err := tx.QueryContext(ctx, `SELECT content_hash FROM game_duel_catalogs WHERE game_key='likes' ORDER BY content_hash`)
	if err != nil {
		return err
	}
	var hashes []string
	for rows.Next() {
		var hash string
		if err := rows.Scan(&hash); err != nil {
			rows.Close()
			return err
		}
		if _, ok := known[hash]; !ok {
			rows.Close()
			return ErrInvariant
		}
		hashes = append(hashes, hash)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	if len(hashes) == 0 {
		return nil
	}
	if err := s.validateArchives(ctx, tx); err != nil {
		return err
	}
	var guards []string
	hasRetired := false
	for _, hash := range hashes {
		id := known[hash]
		if err := s.validateCatalog(ctx, tx, id.mode, hash); err != nil {
			return err
		}
		if !id.old {
			continue
		}
		hasRetired = true
		if apply {
			if _, err := tx.ExecContext(ctx, `INSERT INTO game_likes_recorded_catalogs(content_hash,mode,catalog_order,snapshot_sha256)
 SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM game_duel_sessions WHERE game_key='likes' AND content_hash=?)
 OR EXISTS(SELECT 1 FROM game_duel_anonymous WHERE game_key='likes' AND content_hash=?)`, hash, id.mode, id.order, digest(saved[id.order].JSON), hash, hash); err != nil {
				return err
			}
		}
	}
	if !hasRetired {
		return nil
	}
	for _, table := range []string{"game_duel_queue", "game_duel_sessions"} {
		err := eachLikesRow(ctx, tx, table, func(next, hash string) error {
			if !known[hash].old {
				return nil
			}
			if table == "game_duel_queue" {
				return s.retireLikesQueue(ctx, tx, next, now, apply)
			}
			v, err := s.retireLikesMatch(ctx, tx, next, now, apply)
			if err != nil {
				return err
			}
			if apply && len(guards) == 0 {
				guards, err = openLikesRecordGuards(ctx, tx)
				if err != nil {
					return err
				}
			}
			return recordLikesSession(ctx, tx, v, apply)
		})
		if err != nil {
			return err
		}
	}

	for _, ddl := range guards {
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return err
		}
	}
	return nil
}

// Page by the stable SQLite rowid so cancelling queues cannot change a pending cursor.
func eachLikesRow(ctx context.Context, tx *sql.Tx, table string, visit func(string, string) error) error {
	var after int64
	first := true
	for {
		query := "SELECT rowid,id,content_hash FROM " + table + " NOT INDEXED WHERE game_key='likes'"
		var args []any
		if !first {
			query += " AND rowid>?"
			args = append(args, after)
		}
		rows, err := tx.QueryContext(ctx, query+" ORDER BY rowid LIMIT 64", args...)
		if err != nil {
			return err
		}
		type item struct{ id, hash string }
		var batch []item
		for rows.Next() {
			var row item
			if err := rows.Scan(&after, &row.id, &row.hash); err != nil {
				rows.Close()
				return err
			}
			batch = append(batch, row)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, row := range batch {
			if err := visit(row.id, row.hash); err != nil {
				return err
			}
		}
		if len(batch) < 64 {
			return nil
		}
		first = false
	}
}
func (s *Service) retireLikesQueue(ctx context.Context, tx *sql.Tx, next string, now int64, apply bool) error {
	q, err := s.queue(ctx, tx, next)
	if err != nil {
		return err
	}
	if err := s.validateQueue(ctx, tx, q); err != nil {
		return err
	}
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM game_duel_user_slots WHERE queue_id=? AND user_id=? AND game_key='likes'`, q.ID, q.User).Scan(&n); err != nil {
		return err
	}
	if n != 1 {
		return ErrInvariant
	}
	if apply {
		if err := s.releaseQueue(ctx, tx, q, 0, now); err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) retireLikesMatch(ctx context.Context, tx *sql.Tx, next string, now int64, apply bool) (sessionRecord, error) {
	v, err := s.session(ctx, tx, next)
	if err != nil {
		return v, err
	}
	if v.Payload.Recorded || v.Economy == "ai_challenge" {
		return v, ErrInvariant
	}
	if err := s.validateSession(ctx, tx, v); err != nil {
		return v, err
	}
	if v.State == "active" {
		for _, p := range v.Seats {
			var id string
			if p.User == nil {
				return v, ErrInvariant
			}
			if err := tx.QueryRowContext(ctx, `SELECT session_id FROM game_duel_user_slots WHERE game_key='likes' AND user_id=?`, *p.User).Scan(&id); err != nil {
				return v, err
			}
			if id != v.ID {
				return v, ErrInvariant
			}
		}
		if apply {
			expected := v.Revision
			v.Revision, err = increment(v.Revision)
			if err != nil {
				return v, err
			}
			v.PhaseSeq, err = increment(v.PhaseSeq)
			if err != nil {
				return v, err
			}
			if _, err = s.terminal(ctx, tx, &v, expected, now, nil, "server_restart", true); err != nil {
				return v, err
			}
		}
	}
	return v, nil
}

// The exclusive transaction has verified the source manifest. Reinstall these
// exact immutable guards after rewriting the recorded state representation.
func openLikesRecordGuards(ctx context.Context, tx *sql.Tx) ([]string, error) {
	var guards []string
	for _, name := range []string{"game_duel_session_frozen", "game_duel_terminal_immutable", "game_duel_round_immutable"} {
		var ddl string
		if err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?", name).Scan(&ddl); err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, "DROP TRIGGER "+name); err != nil {
			return nil, err
		}
		guards = append(guards, ddl)
	}

	return guards, nil
}

// The released rules must explicitly agree on both seats and the anonymous view.
func recordLikesState(v sessionRecord, raw json.RawMessage) (json.RawMessage, error) {
	info, err := v.rules.Inspect(v.Mode, raw)
	if err != nil {
		return nil, err
	}
	public, err := v.rules.Archive(v.Mode, raw)
	if err != nil {
		return nil, err
	}
	for seat := range 2 {
		view, err := v.rules.View(v.Mode, raw, seat, true, nil)
		if err != nil {
			return nil, err
		}
		if !bytes.Equal(view, public) {
			return nil, ErrInvariant
		}
	}
	return Encode(recordedState{Info: info, ViewData: public})
}

func recordLikesSession(ctx context.Context, tx *sql.Tx, v sessionRecord, apply bool) error {
	replay, err := beginLikesReplay(ctx, tx, v)
	if err != nil {
		return err
	}
	initial, err := recordLikesState(v, v.Initial)
	if err != nil {
		return err
	}
	final, err := recordLikesState(v, v.Payload.Rules)
	if err != nil {
		return err
	}
	payload := v.Payload
	payload.Recorded = true
	payload.Rules = final
	value, err := Encode(payload)
	if err != nil {
		return err
	}
	if apply {
		if _, err := tx.ExecContext(ctx, `UPDATE game_duel_sessions SET initial_state_json=?,server_state_json=? WHERE id=?`, string(initial), string(value), v.ID); err != nil {
			return err
		}
	}
	for round := 1; round <= v.Round; round++ {
		var raw []byte
		err := tx.QueryRowContext(ctx, `SELECT record_json FROM game_duel_rounds WHERE session_id=? AND round_no=?`, v.ID, round).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) && round == v.Round {
			break
		}
		if err != nil {
			return err
		}
		var rec roundRecord
		if Decode(raw, &rec) != nil || rec.Round != round {
			return ErrInvariant
		}
		if err := replay.checkRound(v, rec); err != nil {
			return err
		}
		rec.Before, err = recordLikesState(v, rec.Before)
		if err != nil {
			return err
		}
		rec.After, err = recordLikesState(v, rec.After)
		if err != nil {
			return err
		}
		first, err := v.rules.RoundView(v.Mode, rec.Facts, 0, true)
		if err != nil {
			return err
		}
		second, err := v.rules.RoundView(v.Mode, rec.Facts, 1, true)
		if err != nil {
			return err
		}
		if !bytes.Equal(first, second) {
			return ErrInvariant
		}
		rec.Facts = first
		value, err := Encode(rec)
		if err != nil {
			return err
		}
		if apply {
			if _, err := tx.ExecContext(ctx, `UPDATE game_duel_rounds SET record_json=? WHERE session_id=? AND round_no=?`, string(value), v.ID, round); err != nil {
				return err
			}
		}
	}
	return replay.finish(v)
}
