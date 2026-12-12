package duel

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

type actionBody struct {
	PhaseSeq   string          `json:"phase_seq"`
	DecisionID string          `json:"decision_id,omitempty"`
	Action     json.RawMessage `json:"action"`
}
type surrenderBody struct {
	PhaseSeq string `json:"phase_seq"`
}

func (s *Service) Action(ctx context.Context, in ActionInput) (MutationResult, error) {
	return s.act(ctx, in, false)
}
func (s *Service) Surrender(ctx context.Context, in ActionInput) (MutationResult, error) {
	if len(in.Action) > 0 {
		return MutationResult{}, ErrInvalidRequest
	}
	return s.act(ctx, in, true)
}
func (s *Service) act(ctx context.Context, in ActionInput, surrender bool) (MutationResult, error) {
	seq, err := db.ParseU128Decimal(in.PhaseSeq)
	if err != nil || seq.Big().Sign() <= 0 || !db.ValidateOpaqueID(in.SessionID, s.sessionPrefix) {
		return MutationResult{}, ErrInvalidRequest
	}
	if !surrender && (len(in.Action) == 0 || len(in.Action) > 16384 || validateJSON(in.Action) != nil) {
		return MutationResult{}, ErrInvalidRequest
	}
	tx, now, err := s.begin(ctx)
	if err != nil {
		return MutationResult{}, err
	}
	defer tx.Rollback()
	if err := s.authorize(ctx, tx, in.Identity); err != nil {
		return MutationResult{}, err
	}
	route := "/api/games/" + s.rules.ID() + "/sessions/{id}/actions"
	var body any = actionBody{PhaseSeq: in.PhaseSeq, DecisionID: in.DecisionID, Action: in.Action}
	if surrender {
		route = "/api/games/" + s.rules.ID() + "/sessions/{id}/surrender"
		body = surrenderBody{PhaseSeq: in.PhaseSeq}
	}
	if replay, err := s.probeReplay(ctx, tx, in.Identity, in.IdempotencyKey, "POST", route, in.SessionID, body, now); err != nil {
		return MutationResult{}, err
	} else if replay != nil {
		return *replay, nil
	}
	v, err := s.session(ctx, tx, in.SessionID)
	if err != nil {
		return MutationResult{}, notFound(err)
	}
	seat, err := s.seat(&v, in.UserID)
	if err != nil {
		return MutationResult{}, err
	}
	operation := "action"
	if surrender {
		operation = "surrender"
	}
	if err := s.authorizeExisting(ctx, tx, v, in.Identity, operation, now); err != nil {
		return MutationResult{}, err
	}
	if v.State != "active" {
		return MutationResult{}, ErrConflict
	}
	if facts, changed, err := s.advance(ctx, tx, &v, now); err != nil {
		return MutationResult{}, classify(err)
	} else if changed {
		if err := tx.Commit(); err != nil {
			return MutationResult{}, classify(err)
		}
		s.publish(ctx, facts)
		return MutationResult{}, ErrConflict
	}
	validWindow := v.PhaseSeq == seq
	if rules, ok := v.rules.(SequentialRules); ok && !surrender {
		ids, err := rules.Decisions(v.Mode, v.Payload.Rules)
		if err != nil {
			return MutationResult{}, err
		}
		validWindow = ids[seat] != "" && in.DecisionID == ids[seat]
	} else if in.DecisionID != "" {
		return MutationResult{}, ErrInvalidRequest
	}
	if !validWindow || !surrender && (v.Phase == "settlement" || v.Seats[seat].Locked) {
		return MutationResult{}, ErrConflict
	}
	var action json.RawMessage
	if !surrender {
		action, err = v.rules.Accept(v.Mode, v.Payload.Rules, seat, in.Action)
		if err != nil {
			return MutationResult{}, err
		}
	}
	done, err := s.reserveAction(in.UserID)
	if err != nil {
		return MutationResult{}, err
	}
	committed := false
	defer func() { done(committed) }()
	expected := v.Revision
	v.Revision, err = increment(v.Revision)
	if err != nil {
		return MutationResult{}, err
	}
	var facts activities.PublishFacts
	if surrender {
		winner := 1 - seat
		v.PhaseSeq, err = increment(v.PhaseSeq)
		if err != nil {
			return MutationResult{}, err
		}
		facts, err = s.terminal(ctx, tx, &v, expected, now, &winner, "surrender", false)
	} else {
		facts, err = s.commitAcceptedAction(ctx, tx, &v, expected, seat, action, "human", "", now)
	}
	if err != nil {
		return MutationResult{}, classify(err)
	}
	d, err := s.replay(ctx, tx, in.Identity, in.IdempotencyKey, "POST", route, in.SessionID, body, now)
	if err != nil {
		return MutationResult{}, err
	}
	if err := useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: in.UserID, At: now, Kind: useractivity.Find(s.descriptor.ID), Fresh: true}); err != nil {
		return MutationResult{}, err
	}
	result, err := finish(ctx, tx, d, 200, ActionReceipt{SessionID: v.ID, Revision: v.Revision.Decimal(), PhaseSeq: v.PhaseSeq.Decimal(), Locked: v.Seats[seat].Locked})
	if err != nil {
		return MutationResult{}, err
	}
	committed = true
	s.publish(ctx, facts)
	s.wakeAI()
	return result, nil
}

// Both human and source decisions arrive here only after Rules.Accept and the
// authoritative actor/window/deadline checks in their transaction.
func (s *Service) commitAcceptedAction(ctx context.Context, tx *sql.Tx, v *sessionRecord, expected db.U128, seat int, action json.RawMessage, origin, failure string, now int64) (activities.PublishFacts, error) {
	if _, ok := v.rules.(SequentialRules); ok {
		recordActionSource(v, seat, action, origin, failure, now)
		return s.step(ctx, tx, v, expected, seat, action, origin == "timeout", now)
	}
	v.Seats[seat].Action = action
	v.Seats[seat].Locked = true
	recordActionSource(v, seat, action, origin, failure, now)
	if v.Seats[0].Locked && v.Seats[1].Locked {
		return s.resolve(ctx, tx, v, expected, now)
	}
	return activities.PublishFacts{}, s.saveSession(ctx, tx, v, expected)
}

func recordActionSource(v *sessionRecord, seat int, action json.RawMessage, origin, failure string, now int64) {
	v.Payload.FormatVersion = 1
	v.Payload.Sources[seat] = origin
	if v.Economy == AIEconomy {
		v.Payload.Actions = append(v.Payload.Actions, ActionSource{PhaseSeq: v.PhaseSeq.Decimal(), Round: v.Round, Phase: v.Phase, Seat: seat, Action: action, Origin: origin, Failure: failure, AcceptedAt: now})
	}
}
