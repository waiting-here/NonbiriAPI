package bluewhale

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
)

type State struct {
	Current  *View           `json:"current"`
	Sealed   []View          `json:"sealed"`
	Progress config.Progress `json:"progress"`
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

func progress(ctx context.Context, tx *sql.Tx, user int64) (config.Progress, error) {
	p := config.Progress{Clears: map[string][]int{}, Badges: []string{}}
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
		last := 10
		if mode == "bossrush" || mode == "escort" {
			last = 0
		}
		for level := 0; level <= last; level++ {
			if seen[awardScope(mode, level)] {
				p.Clears[mode] = append(p.Clears[mode], level)
			}
		}
	}
	for _, badge := range []string{"express_a10", "voyage_a10", "bossrush_10", "escort_3"} {
		if seen[badgePrefix+badge] {
			p.Badges = append(p.Badges, badge)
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
	out := State{Sealed: []View{}}
	tx, ms, err := s.beginRead(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return out, err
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
