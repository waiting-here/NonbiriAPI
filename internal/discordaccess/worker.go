package discordaccess

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/discordbot"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

// Run owns the optional Gateway session and two bounded refresh workers.
// A login-only deployment has no Gateway connection or membership timer.
func (s *Service) Run(ctx context.Context) {
	var workers sync.WaitGroup
	for range 2 {
		workers.Go(func() {
			for {
				select {
				case <-ctx.Done():
					return
				case id := <-s.jobs:
					s.mu.Lock()
					delete(s.queued, id)
					s.mu.Unlock()
					logFailure(s.refresh(ctx, id))
				}
			}
		})
	}
	defer workers.Wait()
	for ctx.Err() == nil {
		cfg := s.policy.Load()
		session, cancel := context.WithCancel(ctx)
		finished := make(chan struct{})
		if !cfg.events || s.bot == nil {
			close(finished)
		} else {
			go func() {
				defer close(finished)
				s.gap(session)
				if err := s.bot.Run(session, func(e discordbot.Event) { s.handle(session, cfg, e) }); err != nil && !errors.Is(err, context.Canceled) {
					slog.Warn("Discord member events unavailable; check the bot token and Server Members Intent")
				}
				s.connected.Store(false)
			}()
		}
		select {
		case <-ctx.Done():
		case <-s.changed:
		}
		cancel()
		<-finished
	}
}

// A failed resume invalidates the schedule, never all member records. Idle
// users wait for the next access. The most recent users are checked first.
func (s *Service) gap(ctx context.Context) {
	if _, err := s.db.ExecContext(ctx, "UPDATE discord_access_checks SET next_check=0 WHERE next_check<>0"); err != nil {
		logFailure(err)
		return
	}
	rows, err := s.read.QueryContext(ctx, "SELECT user_id FROM discord_access_checks WHERE checked_at>=? ORDER BY checked_at DESC LIMIT 64", s.now().Add(-24*time.Hour).Unix())
	if err != nil {
		logFailure(err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			logFailure(err)
			return
		}
		s.queue(id)
	}
	logFailure(rows.Err())
}

func (s *Service) handle(ctx context.Context, p *settings, e discordbot.Event) {
	// A retiring Gateway must not interpret a late event under a new rule.
	if s.policy.Load().checksVersion != p.checksVersion {
		return
	}
	switch e.Kind {
	case "connected":
		s.connected.Store(true)
		return
	case "disconnected":
		s.connected.Store(false)
		return
	case "gap":
		s.gap(ctx)
		return
	}
	// Discord sends member events for the entire bot, not a selected server.
	// Drop unrelated events before looking up or retaining any member data.
	i := slices.IndexFunc(p.servers, func(g discordgate.Guild) bool { return g.ID == e.GuildID && g.Mode == "events" })
	if i < 0 {
		return
	}
	s.lastEvent.Store(s.now().Unix())
	switch e.Kind {
	case "available":
		if e.Roles != nil {
			s.cacheGuild(p, e.GuildID, e.Roles, nil)
		}
	case "role_deleted", "unavailable":
		if e.Kind == "role_deleted" && !slices.Contains(p.roles[e.GuildID], e.RoleID) {
			return
		}
		if e.Kind == "role_deleted" {
			s.roleDeleted(p, e.GuildID, e.RoleID)
		} else {
			s.cacheGuild(p, e.GuildID, nil, discordbot.ErrUnavailable)
		}
		slog.Warn("Discord server or configured role unavailable")
	case "member":
		s.mu.Lock()
		catalog, known := s.catalog[e.GuildID]
		s.mu.Unlock()
		if e.Member.Present && known && !catalog.valid && len(p.roles[e.GuildID]) != 0 {
			return
		}
		record := fact{At: s.now().UnixNano(), Scope: p.scope[e.GuildID], Member: discordgate.Member{Present: e.Member.Present, Roles: e.Member.Roles}}
		if err := s.record(ctx, p, e.UserID, observations{e.GuildID: record}); err != nil {
			logFailure(err)
			s.gap(ctx)
		}
	}
}

type Status struct {
	Configured        bool              `json:"configured"`
	Connected         bool              `json:"connected"`
	LastEventAt       int64             `json:"last_event_at"`
	LastCheckAt       int64             `json:"last_check_at"`
	Allowed           int               `json:"allowed"`
	Denied            int               `json:"denied"`
	Unknown           int               `json:"unknown"`
	Guild             *discordbot.Guild `json:"guild,omitempty"`
	LookupError       bool              `json:"lookup_error,omitempty"`
	RetryAt           int64             `json:"retry_at,omitempty"`
	UnavailableGuilds []string          `json:"unavailable_guilds,omitempty"`
}

func (s *Service) Status(ctx context.Context, guildID string) (Status, error) {
	r := Status{Configured: s.bot != nil, Connected: s.connected.Load(), LastEventAt: s.lastEvent.Load()}
	if until := s.retryAt.Load(); until > s.now().Unix() {
		r.RetryAt = until
	}
	s.mu.Lock()
	for _, g := range s.policy.Load().servers {
		if s.failedGuild[g.ID] || len(s.catalog[g.ID].missing) > 0 {
			r.UnavailableGuilds = append(r.UnavailableGuilds, g.ID)
		}
	}
	s.mu.Unlock()
	if err := s.read.QueryRowContext(ctx, `SELECT coalesce(max(checked_at),0),count(*) FILTER(WHERE status='allow'),
 count(*) FILTER(WHERE status='frozen'),count(*) FILTER(WHERE status='unavailable')
 FROM discord_access_checks d JOIN users u ON u.id=d.user_id
 WHERE u.discord_gate_policy='require' OR (u.discord_gate_policy='inherit'
 AND (SELECT value FROM site_config WHERE key='discord_registered_user_gate_exempt')='0')`).Scan(&r.LastCheckAt, &r.Allowed, &r.Denied, &r.Unknown); err != nil {
		return r, err
	}
	if guildID != "" {
		if s.bot == nil {
			r.LookupError = true
			return r, nil
		}
		g, err := s.bot.Guild(ctx, guildID)
		if err != nil {
			r.LookupError = true
		} else {
			r.Guild = &g
		}
	}
	return r, nil
}
