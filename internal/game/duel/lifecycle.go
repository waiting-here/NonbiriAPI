package duel

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"math/big"
	"slices"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/game/rating"
)

type finalizer struct {
	once   sync.Once
	commit func()
}

func (f *finalizer) Commit() bool {
	ran := false
	f.once.Do(func() {
		ran = true
		if f.commit != nil {
			f.commit()
		}
	})
	return ran
}
func (f *finalizer) Abort() bool { ran := false; f.once.Do(func() { ran = true }); return ran }

// CancelUserTx borrows the qualification transaction. Its caller commits the
// returned finalizer only after the ban or deletion and both games commit.
func (s *Service) CancelUserTx(ctx context.Context, tx *sql.Tx, user, now int64) (host.Finalizer, error) {
	if tx == nil || user <= 0 || now < 0 || now > maxDecisionTime {
		return nil, ErrInvalidRequest
	}
	var err error
	now, err = s.cancellationNow(ctx, tx, now)
	if err != nil {
		return nil, err
	}
	facts, err := s.cancelUser(ctx, tx, user, now)
	if err != nil {
		return nil, err
	}
	return &finalizer{commit: func() { s.publish(ctx, facts) }}, nil
}
func (s *Service) cancelUser(ctx context.Context, tx *sql.Tx, user, now int64) (activities.PublishFacts, error) {
	var qid, sid, aid sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT queue_id,session_id,ai_queue_id FROM game_duel_user_slots WHERE user_id=? AND game_key=?`, user, s.rules.ID()).Scan(&qid, &sid, &aid)
	if errors.Is(err, sql.ErrNoRows) {
		return activities.PublishFacts{}, nil
	}
	if err != nil {
		return activities.PublishFacts{}, err
	}
	if qid.Valid {
		q, err := s.queue(ctx, tx, qid.String)
		if err != nil {
			return activities.PublishFacts{}, err
		}
		err = s.releaseQueue(ctx, tx, q, 0, now)
		return activities.PublishFacts{AccountIDs: []int64{user}}, err
	}
	if aid.Valid {
		return activities.PublishFacts{}, s.releaseAIQueue(ctx, tx, aid.String, "account_unavailable", now)
	}
	if !sid.Valid {
		return activities.PublishFacts{}, ErrInvariant
	}
	v, err := s.session(ctx, tx, sid.String)
	if err != nil {
		return activities.PublishFacts{}, err
	}
	expected := v.Revision
	v.Revision, err = increment(v.Revision)
	if err != nil {
		return activities.PublishFacts{}, err
	}
	v.PhaseSeq, err = increment(v.PhaseSeq)
	if err != nil {
		return activities.PublishFacts{}, err
	}
	return s.terminal(ctx, tx, &v, expected, now, nil, "account_unavailable", true)
}
func (s *Service) PrepareDeleteTx(ctx context.Context, tx *sql.Tx, user, now int64) (host.Finalizer, error) {
	if tx == nil || user <= 0 || now < 0 || now > maxDecisionTime {
		return nil, ErrInvalidRequest
	}
	var err error
	now, err = s.cancellationNow(ctx, tx, now)
	if err != nil {
		return nil, err
	}
	facts, err := s.cancelUser(ctx, tx, user, now)
	if err != nil {
		return nil, err
	}
	if s.descriptor.ResolveBoard("wins") == nil {
		if err := rating.DeleteTx(ctx, tx, s.rules.ID(), user); err != nil {
			return nil, err
		}
	}
	if s.rules.ID() == "likes" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM game_likes_loadouts WHERE user_id=?`, user); err != nil {
			return nil, err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT p.session_id FROM game_duel_seats p JOIN game_duel_sessions g ON g.id=p.session_id WHERE p.user_id=? AND g.game_key=?`, user, s.rules.ID())
	if err != nil {
		return nil, err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, `UPDATE game_duel_seats SET user_id=NULL WHERE session_id=? AND user_id=?`, id, user); err != nil {
			return nil, err
		}
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM game_duel_seats WHERE session_id=? AND user_id IS NOT NULL`, id).Scan(&count); err != nil {
			return nil, err
		}
		if count == 0 {
			v, err := s.session(ctx, tx, id)
			if err != nil {
				return nil, err
			}
			if err := s.anonymize(ctx, tx, v); err != nil {
				return nil, err
			}
		}
	}
	facts.AccountIDs = slices.DeleteFunc(facts.AccountIDs, func(id int64) bool { return id == user })
	return &finalizer{commit: func() { s.actionMu.Lock(); delete(s.actions, user); s.actionMu.Unlock(); s.publish(ctx, facts) }}, nil
}
func (s *Service) cancellationNow(ctx context.Context, tx *sql.Tx, provided int64) (int64, error) {
	if _, err := tx.ExecContext(ctx, `UPDATE game_duel_user_slots SET game_key=game_key WHERE 0`); err != nil {
		return 0, err
	}
	now := s.now().UTC().Unix()
	if now < 0 || now > maxDecisionTime {
		return 0, ErrInvariant
	}
	return max(now, provided), nil
}

type anonymousHeader struct {
	Economy          string             `json:"economy,omitempty"`
	AI               *AIArchive         `json:"ai,omitempty"`
	Sources          []ActionSource     `json:"action_sources,omitempty"`
	Game             string             `json:"game"`
	Mode             string             `json:"mode"`
	RulesVersion     int                `json:"rules_version"`
	ContentHash      string             `json:"content_hash"`
	Initial          json.RawMessage    `json:"initial"`
	Final            json.RawMessage    `json:"final"`
	TerminalActions  [2]json.RawMessage `json:"terminal_actions"`
	RoundStartEvents json.RawMessage    `json:"round_start_events"`
	Outcome          string             `json:"outcome"`
	Reason           string             `json:"reason"`
	Winner           *int               `json:"winner"`
	Scores           [2]int64           `json:"scores"`
	Ticket           string             `json:"ticket"`
	Rake             Rates              `json:"rake_bp"`
	Prize            string             `json:"prize"`
	Cuts             RakeAmounts        `json:"cuts"`
}

func (s *Service) anonymousHeader(v sessionRecord) (anonymousHeader, error) {
	initial, err := v.projection().Archive(v.Mode, v.Initial)
	if err != nil {
		return anonymousHeader{}, err
	}
	final, err := v.projection().Archive(v.Mode, v.Payload.Rules)
	if err != nil {
		return anonymousHeader{}, err
	}
	outcome := v.Outcome
	if outcome == "decided" {
		outcome = "normal"
	}
	return anonymousHeader{Economy: v.Economy, AI: archiveAI(v), Sources: publicActionSources(v, true), Game: s.rules.ID(), Mode: v.Mode, RulesVersion: 1, ContentHash: v.Terms.ContentHash, Initial: initial, Final: final, TerminalActions: v.Payload.TerminalActions, RoundStartEvents: v.Payload.RoundStartEvents, Outcome: outcome, Reason: v.Reason, Winner: v.Winner, Scores: v.Scores, Ticket: v.Terms.Ticket, Rake: v.Terms.Rake, Prize: game.FormatAmount(v.Prize), Cuts: RakeAmounts{Platform: game.FormatAmount(v.Platform), Welfare: game.FormatAmount(v.Welfare), Thursday: game.FormatAmount(v.Thursday)}}, nil
}

type archivedRound struct {
	number int
	body   string
}

type anonymousMatch struct {
	header string
	rounds []archivedRound
}

func (s *Service) prepareArchive(ctx context.Context, tx *sql.Tx, v sessionRecord) (anonymousMatch, error) {
	var out anonymousMatch
	if v.State != "terminal" {
		return out, ErrInvariant
	}
	header, err := s.anonymousHeader(v)
	if err != nil {
		return out, err
	}
	body, err := Encode(header)
	if err != nil {
		return out, err
	}
	out.header = string(body)
	rows, err := tx.QueryContext(ctx, `SELECT round_no,record_json FROM game_duel_rounds WHERE session_id=? ORDER BY round_no`, v.ID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var number int
		var raw []byte
		if err := rows.Scan(&number, &raw); err != nil {
			return out, err
		}
		view, err := s.roundView(v.projection(), v.Mode, raw, 0, true)
		if err != nil {
			return out, err
		}
		encoded, err := Encode(view)
		if err != nil {
			return out, err
		}
		out.rounds = append(out.rounds, archivedRound{number, string(encoded)})
	}
	return out, rows.Err()
}

func (s *Service) anonymize(ctx context.Context, tx *sql.Tx, v sessionRecord) error {
	archive, err := s.prepareArchive(ctx, tx, v)
	if err != nil {
		return err
	}
	return s.storeArchive(ctx, tx, v, archive)
}

func (s *Service) storeArchive(ctx context.Context, tx *sql.Tx, v sessionRecord, data anonymousMatch) error {
	archive, err := s.generate("dah_")
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO game_duel_anonymous(archive_id,game_key,mode,content_hash,header_json,economy) VALUES(?,?,?,?,?,?)`, archive, s.rules.ID(), v.Mode, v.Terms.ContentHash, data.header, v.Economy); err != nil {
		return err
	}
	if len(data.rounds) > 0 {
		insert, err := tx.PrepareContext(ctx, `INSERT INTO game_duel_anonymous_rounds(archive_id,round_no,record_json) VALUES(?,?,?)`)
		if err != nil {
			return err
		}
		defer insert.Close()
		for _, record := range data.rounds {
			if _, err := insert.ExecContext(ctx, archive, record.number, record.body); err != nil {
				return err
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM game_duel_rounds WHERE session_id=?`, v.ID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM game_duel_seats WHERE session_id=?`, v.ID); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM game_duel_sessions WHERE id=? AND state='terminal'`, v.ID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n != 1 {
		return ErrInvariant
	}
	return err
}

// Terminal game facts and rounds are immutable. Project a single match on
// the read pool; participant deletion can still win before the writer recheck.
func (s *Service) retainMatch(ctx context.Context, id string, now int64) (bool, error) {
	read, observed, err := s.beginRead(ctx)
	if err != nil {
		return false, err
	}
	defer read.Rollback()
	v, err := s.session(ctx, read, id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if v.State != "terminal" || v.DeleteAt == nil || *v.DeleteAt > min(now, observed) {
		return false, nil
	}
	data, err := s.prepareArchive(ctx, read, v)
	if err != nil {
		return false, err
	}
	if err = read.Rollback(); err != nil {
		return false, err
	}
	tx, actual, err := s.begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if *v.DeleteAt > actual {
		return false, nil
	}
	var eligible bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_duel_sessions WHERE id=? AND game_key=? AND state='terminal' AND delete_at=? AND revision=?)`, id, s.rules.ID(), *v.DeleteAt, db.EncodeU128(v.Revision)).Scan(&eligible)
	if err != nil || !eligible {
		return false, err
	}
	if err = s.storeArchive(ctx, tx, v, data); err != nil {
		return false, err
	}
	err = tx.Commit()
	return err == nil, err
}

func (s *Service) Retain(ctx context.Context, now int64, limit int, deadline time.Time) (WorkResult, error) {
	if now < 0 || now > maxDecisionTime || limit < 1 || limit > 100 || deadline.IsZero() {
		return WorkResult{}, ErrInvalidRequest
	}
	rows, err := s.readDatabase.QueryContext(ctx, `SELECT id FROM game_duel_sessions WHERE game_key=? AND state='terminal' AND delete_at<=? ORDER BY delete_at,id LIMIT ?`, s.rules.ID(), min(now, s.now().UTC().Unix()), limit+1)
	if err != nil {
		return WorkResult{}, err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return WorkResult{}, err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return WorkResult{}, err
	}
	result := WorkResult{More: len(ids) > limit}
	if len(ids) > limit {
		ids = ids[:limit]
	}
	// Random insertion order prevents export_seq from encoding terminal order.
	for i := len(ids) - 1; i > 0; i-- {
		pick, err := rand.Int(rand.Reader, big.NewInt(int64(i+1)))
		if err != nil {
			return result, ErrUnavailable
		}
		j := int(pick.Int64())
		ids[i], ids[j] = ids[j], ids[i]
	}
	// Leave the next match for a fresh batch if the remaining slice is
	// shorter than a match already processed. Never split an archive commit.
	var longest time.Duration
	for _, id := range ids {
		if time.Until(deadline) <= longest {
			result.More = true
			break
		}
		started := time.Now()
		committed, err := s.retainMatch(ctx, id, now)
		if err != nil {
			return result, err
		}
		if committed {
			result.Processed++
			longest = max(longest, time.Since(started))
		}
	}
	return result, nil
}

type Export struct {
	Companion     json.RawMessage `json:"companion,omitempty"`
	Competitive   *rating.Export  `json:"competitive,omitempty"`
	AI            *AIExport       `json:"ai,omitempty"`
	Queue         *Queue          `json:"queue"`
	Current       *State          `json:"current"`
	CurrentRounds []RoundView     `json:"current_rounds"`
	History       []ExportMatch   `json:"history"`
	Loadouts      []LoadoutItem   `json:"loadouts,omitempty"`
}
type ExportMatch struct {
	Detail      HistoryDetail       `json:"detail"`
	Rounds      []RoundView         `json:"rounds"`
	Competitive *rating.MatchResult `json:"competitive,omitempty"`
}

func (s *Service) ExportTx(ctx context.Context, tx *sql.Tx, user, now int64, limit int) (any, host.Finalizer, error) {
	if tx == nil || user <= 0 || now < 0 || limit < 1 || limit > 10000 {
		return nil, nil, ErrInvalidRequest
	}
	result := Export{CurrentRounds: []RoundView{}, History: []ExportMatch{}}
	remaining, size := limit, 0
	charge := func(value any) error {
		body, err := json.Marshal(value)
		if err != nil {
			return ErrInvariant
		}
		remaining--
		size += len(body)
		if remaining < 0 || size > 16<<20 {
			return ErrResourceLimit
		}
		return nil
	}
	if s.descriptor.ResolveBoard("wins") == nil {
		var err error
		result.Competitive, err = rating.ExportTx(ctx, tx, s.rules.ID(), user)
		if err != nil {
			return nil, nil, err
		}
		if result.Competitive != nil {
			if err := charge(result.Competitive); err != nil {
				return nil, nil, err
			}
		}
	}
	if s.rules.ID() == "likes" {
		var err error
		result.Loadouts, err = s.LoadoutsTx(ctx, tx, user)
		if err != nil {
			return nil, nil, err
		}
		for _, item := range result.Loadouts {
			if err := charge(item); err != nil {
				return nil, nil, err
			}
		}
	}
	var qid, sid, aid sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT queue_id,session_id,ai_queue_id FROM game_duel_user_slots WHERE user_id=? AND game_key=?`, user, s.rules.ID()).Scan(&qid, &sid, &aid)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, err
	}
	if qid.Valid {
		q, err := s.queue(ctx, tx, qid.String)
		if err != nil {
			return nil, nil, err
		}
		if q.Deadline > now {
			result.Queue = projectQueue(q)
			if err := charge(result.Queue); err != nil {
				return nil, nil, err
			}
		}
	}
	if aid.Valid {
		result.Queue, err = s.projectAIQueue(ctx, tx, aid.String)
		if err != nil {
			return nil, nil, err
		}
		if err := charge(result.Queue); err != nil {
			return nil, nil, err
		}
	}
	if s.rules.ID() == "bidding" || s.rules.ID() == "gwent" {
		result.AI, err = s.exportAI(ctx, tx, user, now, remaining, charge)
		if err != nil {
			return nil, nil, err
		}
	}
	roundList := func(v sessionRecord, seat int) ([]RoundView, error) {
		rows, err := tx.QueryContext(ctx, `SELECT record_json FROM game_duel_rounds WHERE session_id=? ORDER BY round_no`, v.ID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		items := []RoundView{}
		for rows.Next() {
			var body []byte
			if err := rows.Scan(&body); err != nil {
				return nil, err
			}
			item, err := s.roundView(v.projection(), v.Mode, body, seat, v.State == "terminal")
			if err != nil {
				return nil, err
			}
			if err := charge(item); err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		return items, rows.Err()
	}
	if sid.Valid {
		v, err := s.session(ctx, tx, sid.String)
		if err != nil {
			return nil, nil, err
		}
		seat, err := s.seat(&v, user)
		if err != nil {
			return nil, nil, err
		}
		result.Current, err = s.projectState(v, seat, now)
		if err != nil {
			return nil, nil, err
		}
		if err := charge(result.Current); err != nil {
			return nil, nil, err
		}
		result.CurrentRounds, err = roundList(v, seat)
		if err != nil {
			return nil, nil, err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT g.id FROM game_duel_sessions g JOIN game_duel_seats p ON p.session_id=g.id WHERE p.user_id=? AND g.game_key=? AND g.state='terminal' AND g.delete_at>? ORDER BY g.terminal_at,g.id LIMIT ?`, user, s.rules.ID(), now, limit+1)
	if err != nil {
		return nil, nil, err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, nil, err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, nil, err
	}
	if len(ids) > remaining {
		return nil, nil, ErrResourceLimit
	}
	for _, id := range ids {
		v, err := s.session(ctx, tx, id)
		if err != nil {
			return nil, nil, err
		}
		seat, err := s.seat(&v, user)
		if err != nil {
			return nil, nil, err
		}
		detail, err := s.detail(v, seat)
		if err != nil {
			return nil, nil, err
		}
		if err := charge(detail); err != nil {
			return nil, nil, err
		}
		rounds, err := roundList(v, seat)
		if err != nil {
			return nil, nil, err
		}
		item := ExportMatch{Detail: detail, Rounds: rounds}
		if s.descriptor.ResolveBoard("wins") == nil {
			item.Competitive, err = rating.MatchTx(ctx, tx, s.rules.ID(), id, user)
			if err != nil {
				return nil, nil, err
			}
			if item.Competitive != nil {
				if err := charge(item.Competitive); err != nil {
					return nil, nil, err
				}
			}
		}
		result.History = append(result.History, item)
	}
	body, err := json.Marshal(result)
	if err != nil {
		return nil, nil, ErrInvariant
	}
	if len(body) > 16<<20 {
		return nil, nil, ErrResourceLimit
	}
	return result, nil, nil
}
