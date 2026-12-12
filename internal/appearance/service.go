// Package appearance manages account-scoped site cosmetics.
package appearance

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/artwork"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/limitedactivities"
)

var ErrInvalid = errors.New("appearance: invalid selection")

type Definition struct {
	ID     string `json:"id"`
	Unlock string `json:"unlock"`
}

//go:embed catalog.json
var catalogJSON []byte

var catalog = func() []Definition {
	var values []Definition
	if err := json.Unmarshal(catalogJSON, &values); err != nil {
		panic(err)
	}
	return values
}()

type State struct {
	Selected  string   `json:"selected"`
	Moment    string   `json:"moment"`
	Moments   []string `json:"moments,omitempty"`
	Unlocked  []string `json:"unlocked"`
	Visible   []string `json:"visible,omitempty"`
	UpdatedAt *int64   `json:"updated_at"`
}
type Config struct {
	Artwork      *artwork.Catalog
	Database     *sql.DB
	ReadDatabase *sql.DB
	Users        limitedactivities.UserAuthorizer
	Gate         limitedactivities.AdmissionGate
	// Options returns owned moments and offered card keys in the same snapshot.
	Options func(context.Context, *sql.Tx, int64) (moments []string, offered map[string]bool, err error)
	Now     func() time.Time
}
type Service struct{ config Config }

func New(c Config) (*Service, error) {
	if c.Database == nil || c.Users == nil || c.Gate == nil || c.Options == nil {
		return nil, ErrInvalid
	}
	if c.Artwork == nil {
		c.Artwork = artwork.Default()
	}
	if c.ReadDatabase == nil {
		c.ReadDatabase = c.Database
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	return &Service{config: c}, nil
}
func (s *Service) authorize(ctx context.Context, tx *sql.Tx, user int64) error {
	if user <= 0 {
		return authz.ErrUnauthorized
	}
	if err := s.config.Users.AuthorizeUserMutation(ctx, tx, user); err != nil {
		return err
	}
	var admin, banned bool
	var until sql.NullInt64
	err := tx.QueryRowContext(ctx, "SELECT is_admin,is_banned,banned_until FROM users WHERE id=?", user).Scan(&admin, &banned, &until)
	if errors.Is(err, sql.ErrNoRows) {
		return authz.ErrUnauthorized
	}
	if err != nil {
		return err
	}
	if admin || banned && (!until.Valid || until.Int64 > s.config.Now().Unix()) {
		return authz.ErrForbidden
	}
	return nil
}
func (s *Service) ExportUserTx(ctx context.Context, tx *sql.Tx, user int64) (State, error) {
	out, err := s.stateTx(ctx, tx, user)
	// Catalogue visibility and moment choices are projections, not saved preferences.
	out.Moments, out.Visible = nil, nil
	return out, err
}

func (s *Service) stateTx(ctx context.Context, tx *sql.Tx, user int64) (State, error) {
	out := State{Selected: "default", Moment: "cover:permanent", Unlocked: []string{}}
	options, offered, err := s.config.Options(ctx, tx, user)
	if err != nil {
		return out, err
	}
	out.Moments = options
	for _, d := range catalog {
		// Card moments and their SP appearances unlock together, even while art is restricted.
		unlocked := d.Unlock == "" || slices.Contains(options, d.Unlock)
		if unlocked {
			out.Unlocked = append(out.Unlocked, d.ID)
		}
		if unlocked || offered[d.Unlock] {
			out.Visible = append(out.Visible, d.ID)
		}
	}
	var selected, moment string
	var at int64
	err = tx.QueryRowContext(ctx, "SELECT selected,moment,updated_at FROM user_appearance WHERE user_id=?", user).Scan(&selected, &moment, &at)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	if err == nil {
		out.UpdatedAt = &at
		if slices.Contains(options, moment) {
			out.Moment = moment
		}
		if slices.Contains(out.Unlocked, selected) {
			out.Selected = selected
		}
	}
	return out, nil
}

func (s *Service) State(ctx context.Context, user int64) (State, error) {
	tx, err := s.config.ReadDatabase.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return State{}, err
	}
	defer tx.Rollback()
	if err = s.authorize(ctx, tx, user); err != nil {
		return State{}, err
	}
	out, err := s.stateTx(ctx, tx, user)
	if err != nil {
		return out, err
	}
	return out, tx.Commit()
}

// Select replaces the preference; repeating the same choice has no side effects.
func (s *Service) Select(ctx context.Context, user int64, selected, moment string) (State, error) {
	known := false
	for _, d := range catalog {
		known = known || d.ID == selected
	}
	if !known || len(moment) > 64 || (moment != "" && selected != "heart-moment") {
		return State{}, ErrInvalid
	}
	tx, err := s.config.Database.BeginTx(ctx, nil)
	if err != nil {
		return State{}, err
	}
	defer tx.Rollback()
	if err = s.authorize(ctx, tx, user); err != nil {
		return State{}, err
	}
	if err = s.config.Gate.AuthorizeUserActivity(ctx, tx, user); err != nil {
		return State{}, err
	}
	out, err := s.stateTx(ctx, tx, user)
	if err != nil {
		return out, err
	}
	unlocked := false
	for _, id := range out.Unlocked {
		unlocked = unlocked || id == selected
	}
	if !unlocked {
		return State{}, authz.ErrForbidden
	}
	if moment == "" {
		moment = out.Moment
	}
	if !slices.Contains(out.Moments, moment) {
		return State{}, authz.ErrForbidden
	}
	disabled, err := artwork.R18DisabledTx(ctx, tx)
	if err != nil {
		return State{}, err
	}
	if !s.config.Artwork.Allowed("appearance:"+selected, disabled) || selected == "heart-moment" && !s.config.Artwork.MomentAllowed(moment, disabled) {
		return State{}, authz.ErrForbidden
	}
	if out.Selected != selected || out.Moment != moment {
		at := s.config.Now().Unix()
		_, err = tx.ExecContext(ctx, `INSERT INTO user_appearance(user_id,selected,moment,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET selected=excluded.selected,moment=excluded.moment,updated_at=excluded.updated_at`, user, selected, moment, at)
		if err != nil {
			return out, err
		}
		out.Selected = selected
		out.Moment = moment
		out.UpdatedAt = &at
	}
	return out, tx.Commit()
}
func DeleteUserTx(ctx context.Context, tx *sql.Tx, user int64) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM user_appearance WHERE user_id=?", user)
	return err
}
