package discordaccess

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

type fact struct {
	discordgate.Member
	At    int64  `json:"at"`
	Scope string `json:"scope"`
	Retry bool   `json:"retry,omitempty"`
	Login bool   `json:"login,omitempty"`
}

type observations map[string]fact

func withinGrace(p *settings, c check, now time.Time) bool {
	var saved observations
	if c.next == 0 || json.Unmarshal([]byte(c.facts), &saved) != nil {
		return false
	}
	status, _, _ := p.evaluate(saved, now, time.Minute)
	return status == "allow"
}

func (p *settings) evaluate(saved observations, now time.Time, backoff time.Duration) (string, int64, int64) {
	next := now.Add(time.Duration(p.IntervalHours) * time.Hour).Unix()
	members := map[string]discordgate.Member{}
	var recent int64
	for _, g := range p.servers {
		v, ok := saved[g.ID]
		if !ok || v.Scope != p.scope[g.ID] {
			if g.Mode != "login" {
				next = min(next, now.Add(backoff).Unix())
			}
			continue
		}
		t := time.Unix(0, v.At)
		recent = max(recent, t.Unix())
		if g.Mode != "login" {
			if v.Retry {
				next = min(next, now.Add(backoff).Unix())
			}
			due := t.Add(time.Duration(p.IntervalHours) * time.Hour)
			until := due.Add(time.Duration(p.GraceHours) * time.Hour)
			if !now.Before(due) {
				next = min(next, now.Add(backoff).Unix())
				if !now.Before(until) {
					continue
				}
				next = min(next, until.Unix())
			} else {
				next = min(next, due.Unix())
			}
		}
		members[g.ID] = v.Member
	}
	result := "unavailable"
	switch p.Evaluate(members) {
	case discordgate.Allow:
		result = "allow"
	case discordgate.Deny:
		result = "frozen"
	}
	return result, next, recent
}

// OAuth, member events and REST all merge with the latest observation in a
// short transaction. A slow response cannot reverse a more recent removal.
func (s *Service) merge(ctx context.Context, p *settings, id int64, discordID string, updates observations, wait time.Duration) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var rawRule string
	if err = tx.QueryRowContext(ctx, "SELECT value FROM site_config WHERE key=?", discordgate.ConfigKey).Scan(&rawRule); err != nil || s.policy.Load().checksVersion != p.checksVersion || !p.accepts(rawRule) {
		return err
	}
	c, err := load(ctx, tx, id)
	if err != nil || c.exempt || c.discordID != discordID {
		return err
	}
	saved := observations{}
	if err = json.Unmarshal([]byte(c.facts), &saved); err != nil {
		return err
	}
	for gid, old := range saved {
		if scope, ok := p.scope[gid]; !ok || old.Scope != scope {
			delete(saved, gid)
		} else if c.next == 0 {
			// A gap needs a fresh result even for facts younger than the
			// normal interval. A failed first check keeps its retry schedule.
			old.Retry = true
			saved[gid] = old
		}
	}
	members := make(map[string]discordgate.Member, len(updates))
	for gid, v := range updates {
		if v.At <= saved[gid].At {
			continue
		}
		if v.Present {
			missing := s.UnavailableRoles(gid)
			if !p.usable(gid, missing) {
				// No new evidence. Keep the last check and its original expiry.
				continue
			}
			v.UnknownRoles = append(missing, v.UnknownRoles...)
		}
		members[gid] = v.Member
	}
	for gid, m := range p.FilterMembers(members) {
		v := updates[gid]
		v.Member = m
		saved[gid] = v
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	status, next, at := p.evaluate(saved, s.now(), wait)
	if c.status == status && c.next == next && c.facts == string(raw) {
		return nil
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO discord_access_checks(user_id,status,checked_at,next_check,facts) VALUES(?,?,?,?,?)
 ON CONFLICT(user_id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,next_check=excluded.next_check,facts=excluded.facts`, id, status, at, next, string(raw))
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) Record(ctx context.Context, id int64, discordID, raw string, members map[string]discordgate.Member, started time.Time) {
	p := s.policy.Load()
	if !p.active || !p.accepts(raw) {
		return
	}
	updates := observations{}
	for gid, m := range members {
		updates[gid] = fact{Member: m, At: started.UnixNano(), Scope: p.scope[gid], Login: true}
	}
	logFailure(s.merge(ctx, p, id, discordID, updates, time.Minute))
}

func (s *Service) record(ctx context.Context, p *settings, discordID string, updates observations) error {
	var id int64
	err := s.read.QueryRowContext(ctx, `SELECT id FROM users WHERE discord_id=? AND is_admin=0`, discordID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.merge(ctx, p, id, discordID, updates, time.Minute)
}
