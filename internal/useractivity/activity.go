// Package useractivity stores authoritative active-action facts in business transactions.
package useractivity

import (
	"context"
	"database/sql"
	"errors"
	"math"
)

var ErrInvalid = errors.New("useractivity: invalid input")

// Leave room for the longest account-policy audit retention interval.
func validTime(at int64) bool { return at >= 0 && at <= 253402300799-400*86400 }

type ActiveEvent struct {
	UserID, At int64
	Kind       Source
	Fresh      bool
	PolicyOnly bool // preserve the existing inactivity policy for automatic game checkpoints
}

func InitializeTx(ctx context.Context, tx *sql.Tx, userID, at int64) error {
	if tx == nil || userID <= 0 || !validTime(at) {
		return ErrInvalid
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO user_activity_state(user_id,observation_started_at) SELECT id,? FROM users WHERE id=? ON CONFLICT(user_id) DO NOTHING`, at, userID)
	return err
}

// RecordActiveTx belongs inside the winning business transaction. Replay,
// failed actions, passive income and status polling cannot refresh activity.
func RecordActiveTx(ctx context.Context, tx *sql.Tx, event ActiveEvent) error {
	if !event.Fresh {
		return nil
	}
	if tx == nil || event.UserID <= 0 || !validTime(event.At) {
		return ErrInvalid
	}
	if !event.Kind.Valid() {
		return ErrInvalid
	}
	if err := InitializeTx(ctx, tx, event.UserID, event.At); err != nil {
		return err
	}
	changed, err := tx.ExecContext(ctx, `UPDATE user_activity_state SET last_active_at=max(observation_started_at,COALESCE(last_active_at,0),?),activity_seq=activity_seq+1,activity_epoch=activity_epoch+1,last_decay_at=NULL,schedule_revision=0,next_due_at=NULL WHERE user_id=? AND activity_seq<? AND activity_epoch<? AND EXISTS(SELECT 1 FROM users WHERE id=user_id AND (is_banned=0 OR (banned_until IS NOT NULL AND banned_until<=?)))`, event.At, event.UserID, int64(math.MaxInt64), int64(math.MaxInt64), event.At)
	if err != nil {
		return err
	}
	n, err := changed.RowsAffected()
	if err != nil || n == 0 || event.PolicyOnly {
		return err
	}
	return ObserveTx(ctx, tx, event.UserID, event.At, event.Kind)
}

// ResetObservationTx must run before clearing a protective ban marker.
func ResetObservationTx(ctx context.Context, tx *sql.Tx, userID, at int64) error {
	if tx == nil || userID <= 0 || !validTime(at) {
		return ErrInvalid
	}
	_, err := tx.ExecContext(ctx, `UPDATE user_activity_state SET observation_started_at=?,last_active_at=NULL,activity_seq=activity_seq+1,activity_epoch=activity_epoch+1,last_decay_at=NULL,schedule_revision=0,next_due_at=NULL WHERE user_id=? AND activity_seq<? AND activity_epoch<? AND EXISTS(SELECT 1 FROM users WHERE id=user_id AND ban_kind='protective_inactivity')`, at, userID, int64(math.MaxInt64), int64(math.MaxInt64))
	return err
}
func RescheduleTx(ctx context.Context, tx *sql.Tx, userID int64) error {
	if tx == nil || userID <= 0 {
		return ErrInvalid
	}
	_, err := tx.ExecContext(ctx, `UPDATE user_activity_state SET schedule_revision=0,next_due_at=NULL WHERE user_id=?`, userID)
	return err
}
