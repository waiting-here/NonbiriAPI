package bluewhale

import (
	"bytes"
	"context"
	"crypto/sha256"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

func (s *Service) Finish(ctx context.Context, i Identity, id string, body []byte) (View, error) {
	return s.submit(ctx, i, id, body, "finish")
}
func (s *Service) Seal(ctx context.Context, i Identity, id string, body []byte) (View, error) {
	return s.submit(ctx, i, id, body, "seal")
}
func (s *Service) Checkpoint(ctx context.Context, i Identity, id string, body []byte) (View, error) {
	return s.submit(ctx, i, id, body, "checkpoint")
}
func (r record) duplicate(action string, digest []byte) bool {
	switch action {
	case "checkpoint":
		return bytes.Equal(r.CheckpointHash, digest)
	case "seal":
		return r.Status == "sealed" && bytes.Equal(r.LastHash, digest)
	case "finish":
		return r.TerminalAt != nil && bytes.Equal(r.LastHash, digest)
	case "abandon":
		return r.Status == "abandoned"
	case "read":
		return r.TerminalAt != nil
	}
	return false
}

// Release both pools before CPU-bound verification. Recheck the exact segment
// and ownership under the writer so a concurrent resume cannot change its base.
func (s *Service) submit(ctx context.Context, i Identity, id string, body []byte, action string) (View, error) {
	if !db.ValidateOpaqueID(id, "bw_") || len(body) == 0 || len(body) > replay.MaxBodyBytes {
		return View{}, ErrInvalid
	}
	sum := sha256.Sum256(body)
	tx, ms, err := s.beginRead(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, i.UserID); err != nil {
		return View{}, err
	}
	r, err := loadRetainedSession(ctx, tx, id, i.UserID, ms/1000)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, i, action); err != nil {
		return View{}, err
	}
	if r.closedForRulesChange() || r.duplicate(action, sum[:]) {
		return receipt(ctx, tx, r)
	}
	if i.Segment != nil && *i.Segment != r.Segment {
		return View{}, ErrConflict
	}
	if r.Status != "playing" {
		return View{}, ErrConflict
	}
	if action == "checkpoint" && r.Mode != "voyage" {
		return View{}, ErrInvalid
	}
	if err = tx.Rollback(); err != nil {
		return View{}, err
	}
	if ms/1000 >= r.ExpiresAt {
		return s.settle(ctx, i, id, "read", nil, replay.Result{}, r.Segment)
	}
	if _, busy := s.verifying.LoadOrStore(r.User, true); busy {
		return View{}, replay.ErrBusy
	}
	defer s.verifying.Delete(r.User)
	select {
	case s.verifySlots <- struct{}{}:
		defer func() { <-s.verifySlots }()
	default:
		return View{}, replay.ErrBusy
	}
	ticks, err := replay.TickCount(body)
	if err != nil {
		return View{}, err
	}
	start := r.CreatedAt
	if r.ResumedAt != nil {
		start = *r.ResumedAt
	}
	if int64(ticks) > (ms/1000-start+2)*60 {
		return View{}, ErrInvalid
	}
	result, err := s.verifyRun(ctx, r.Seed, r.Mode, r.Challenge, r.SnapshotRaw, body, action)
	if err != nil {
		return View{}, err
	}
	return s.settle(ctx, i, id, action, sum[:], result, r.Segment)
}

func (s *Service) settle(ctx context.Context, i Identity, id, action string, digest []byte, result replay.Result, segment int) (View, error) {
	tx, ms, err := s.begin(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, i.UserID); err != nil {
		return View{}, err
	}
	r, err := loadRetainedSession(ctx, tx, id, i.UserID, ms/1000)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, i, action); err != nil {
		return View{}, err
	}
	if r.closedForRulesChange() || r.duplicate(action, digest) {
		return receipt(ctx, tx, r)
	}
	if action != "read" && i.Segment != nil && *i.Segment != r.Segment {
		return View{}, ErrConflict
	}
	if r.TerminalAt != nil || action != "abandon" && (r.Status != "playing" || segment != r.Segment) {
		return View{}, ErrConflict
	}
	now := ms / 1000
	if action == "read" && now < r.ExpiresAt {
		return r.View, nil
	}
	status := "abandoned"
	if action != "abandon" && action != "read" && now < r.ExpiresAt {
		if err = s.confirm(ctx, tx, &r, result, action, now); err != nil {
			return View{}, err
		}
		if err = useractivity.ObserveTx(ctx, tx, i.UserID, now, useractivity.BlueWhale); err != nil {
			return View{}, err
		}
		switch action {
		case "finish":
			status = "failed"
			if result.Won {
				status = "completed"
			} else if result.Returned {
				status = "returned"
			}
		case "seal", "checkpoint":
			if err = saveCheckpoint(ctx, tx, r, result, action, digest, now); err != nil {
				return View{}, err
			}
			r, err = loadSession(ctx, tx, id, i.UserID)
			if err != nil {
				return View{}, err
			}
			status = ""
		}
	}
	if status != "" {
		r.LastHash = digest
		if err = finishVoyage(ctx, tx, s.finance, &r, status, now); err != nil {
			return View{}, err
		}
	}
	v, err := receipt(ctx, tx, r)
	if err != nil {
		return View{}, err
	}
	return v, tx.Commit()
}
