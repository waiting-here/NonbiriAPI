package bluewhale

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
)

type RuleClosure struct {
	ID            string          `json:"id"`
	Mode          string          `json:"mode"`
	Challenge     int             `json:"challenge"`
	Status        string          `json:"status"`
	CreatedAt     int64           `json:"created_at"`
	TerminalAt    int64           `json:"terminal_at"`
	ClosureReason string          `json:"closure_reason"`
	Payment       game.Payment    `json:"payment"`
	Score         int             `json:"score"`
	ElapsedCentis int             `json:"elapsed_centis"`
	Standard      *StandardResult `json:"standard,omitempty"`
	Mark          *RankMark       `json:"mark,omitempty"`
}
type RuleClosurePage struct {
	Items      []RuleClosure `json:"items"`
	NextCursor *string       `json:"next_cursor"`
}

type State struct {
	PendingClosure *View           `json:"pending_closure,omitempty"`
	Current        *View           `json:"current"`
	Sealed         []View          `json:"sealed"`
	Progress       config.Progress `json:"progress"`
}

// Preserve the original A0 scopes, including across account recreation.
func awardScope(mode string, challenge int) string {
	scope := clearScope(mode)
	if challenge > 0 {
		scope += ":a" + strconv.Itoa(challenge)
	}
	return scope
}

const badgePrefix = "bluewhale:badge:"
const badgeClaimPrefix = "bluewhale:badge_claim:"

func progress(ctx context.Context, tx *sql.Tx, user int64) (config.Progress, error) {
	p := config.Progress{Clears: map[string][]int{}, Badges: []string{}, ClaimedBadges: []string{}}
	key, err := continuity.BoundKeyTx(ctx, tx, user)
	if err != nil {
		return p, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT scope FROM identity_continuity_facts WHERE identity_key=? AND kind=? AND scope GLOB 'bluewhale:*' AND window_key='v1' AND expires_at IS NULL`, key[:], continuity.GameOnboarding)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var scope string
		if err = rows.Scan(&scope); err != nil {
			return p, err
		}
		seen[scope] = true
	}
	if err = rows.Err(); err != nil {
		return p, err
	}
	for _, mode := range []string{"express", "voyage", "endless", "bossrush", "escort"} {
		p.Clears[mode] = []int{}
		last := replay.MaxChallenge
		if mode == "bossrush" || mode == "escort" {
			last = 0
		}
		for level := 0; level <= last; level++ {
			if seen[awardScope(mode, level)] {
				p.Clears[mode] = append(p.Clears[mode], level)
			}
		}
	}
	for _, goal := range badgeGoals {
		if seen[badgePrefix+goal.id] {
			p.Badges = append(p.Badges, goal.id)
			if seen[badgeClaimPrefix+goal.id] {
				p.ClaimedBadges = append(p.ClaimedBadges, goal.id)
			}
		}
	}
	return p, nil
}

func receipt(ctx context.Context, tx *sql.Tx, r record) (View, error) {
	p, err := progress(ctx, tx, r.User)
	r.Progress = &p
	return r.View, err
}

// All four slots, unlocks and the current voyage share one read snapshot.
func (s *Service) State(ctx context.Context, identity Identity) (State, error) {
	return s.stateWithPending(ctx, identity, "")
}

func (s *Service) stateWithPending(ctx context.Context, identity Identity, pendingID string) (State, error) {
	out := State{Sealed: []View{}}
	tx, ms, err := s.beginRead(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return out, err
	}
	if pendingID != "" {
		// A retained operation can belong to a different ticket than the active voyage or latest receipt.
		r, e := scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE id=? AND user_id=? AND status IN ('cancelled','returned') AND closure_reason='rules_changed' AND terminal_at>?`, pendingID, identity.UserID, ms/1000-retentionSeconds))
		if e != nil && !errors.Is(e, ErrNotFound) {
			return out, e
		}
		if e == nil {
			if e = s.authorizeExisting(ctx, tx, r, identity, "read"); e == nil {
				out.PendingClosure = &r.View
			} else if !errors.Is(e, maintenance.ErrContinuationDenied) {
				return out, e
			}
		}
	}
	out.Progress, err = progress(ctx, tx, identity.UserID)
	if err != nil {
		return out, err
	}
	rows, err := tx.QueryContext(ctx, selectSession+` WHERE user_id=? AND status='sealed' ORDER BY mode`, identity.UserID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		r, err := scanSession(rows)
		if err != nil {
			return out, err
		}
		if err = s.authorizeExisting(ctx, tx, r, identity, "read"); err != nil {
			return out, err
		}
		out.Sealed = append(out.Sealed, r.View)
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	r, err := scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE user_id=? AND status='playing'`, identity.UserID))
	if errors.Is(err, ErrNotFound) {
		r, err = scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE user_id=? AND terminal_at>? ORDER BY terminal_at DESC,rowid DESC LIMIT 1`, identity.UserID, ms/1000-retentionSeconds))
	}
	if errors.Is(err, ErrNotFound) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, "read"); err != nil {
		return out, err
	}
	if r.Status == "playing" && ms/1000 >= r.ExpiresAt {
		if err = tx.Rollback(); err != nil {
			return out, err
		}
		v, err := s.settle(ctx, identity, r.ID, "read", nil, replay.Result{}, r.Segment)
		out.Current = &v
		return out, err
	}
	out.Current = &r.View
	return out, nil
}

const closureHistorySQL = selectSession + ` WHERE user_id=? AND terminal_at>? AND status IN ('cancelled','returned') AND closure_reason='rules_changed'`
const closureOrder = " ORDER BY terminal_at DESC,rowid LIMIT 21"

func (s *Service) RuleClosures(ctx context.Context, userID int64, cursor string) (RuleClosurePage, error) {
	page := RuleClosurePage{Items: []RuleClosure{}}
	if cursor != "" && !db.ValidateOpaqueID(cursor, "bw_") {
		return page, ErrInvalid
	}
	tx, ms, err := s.beginRead(ctx)
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, userID); err != nil {
		return page, err
	}
	since := ms/1000 - retentionSeconds
	query := closureHistorySQL
	args := []any{userID, since}
	if cursor != "" {
		var at, rowID int64
		err = tx.QueryRowContext(ctx, `SELECT terminal_at,rowid FROM game_bluewhale_sessions WHERE id=? AND user_id=? AND terminal_at>? AND closure_reason='rules_changed'`, cursor, userID, since).Scan(&at, &rowID)
		if errors.Is(err, sql.ErrNoRows) {
			return page, nil
		}
		if err != nil {
			return page, err
		}
		query += " AND terminal_at<=? AND (terminal_at<? OR rowid>?)"
		args = append(args, at, at, rowID)
	}
	rows, err := tx.QueryContext(ctx, query+closureOrder, args...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Items) == 20 {
			page.NextCursor = &page.Items[len(page.Items)-1].ID
			break
		}
		r, err := scanSession(rows)
		if err != nil {
			return page, err
		}
		page.Items = append(page.Items, RuleClosure{ID: r.ID, Mode: r.Mode, Challenge: r.Challenge, Status: r.Status, CreatedAt: r.CreatedAt, TerminalAt: *r.TerminalAt, ClosureReason: r.ClosureReason, Payment: r.Payment, Score: r.Score, ElapsedCentis: r.ElapsedCentis, Standard: r.Standard, Mark: r.Mark})
	}
	return page, rows.Err()
}
