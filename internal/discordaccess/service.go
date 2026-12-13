// Package discordaccess keeps verified Discord membership separate from
// account bans, browser sessions, credentials and balances.
package discordaccess

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/discordbot"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

type Bot interface {
	Member(context.Context, string, string) (discordbot.Member, error)
	Guild(context.Context, string) (discordbot.Guild, error)
	Run(context.Context, func(discordbot.Event)) error
}

type settings struct {
	discordgate.Policy
	revision      int64
	checksVersion int64
	raw           string
	active        bool
	events        bool
	servers       []discordgate.Guild
	scope         map[string]string
	roles         map[string][]string
	member        map[string]bool
}

func parse(raw string, revision int64) (*settings, error) {
	p := &settings{
		raw: raw, revision: revision, checksVersion: revision,
		scope: make(map[string]string), roles: make(map[string][]string), member: make(map[string]bool),
	}
	if raw == "" {
		return p, nil
	}
	var err error
	p.Policy, err = discordgate.Parse(raw)
	if err != nil {
		return nil, err
	}
	p.servers = p.ReferencedGuilds()
	for _, g := range p.servers {
		p.active = p.active || g.Mode != "login"
		p.events = p.events || g.Mode == "events"
		// Names, display order, intervals and enforcement mode never invalidate a
		// membership observation. A newly required role must be checked first.
		var ids []string
		var visit func(discordgate.Node)
		visit = func(n discordgate.Node) {
			if n.GuildID == g.ID {
				if n.Op == "member" || n.RoleID == g.ID {
					p.member[g.ID] = true
				} else if n.Op == "role" {
					ids = append(ids, n.RoleID)
				}
			}
			for _, child := range n.Children {
				visit(child)
			}
		}
		visit(p.Rule)
		slices.Sort(ids)
		p.roles[g.ID] = slices.Compact(ids)
		h := sha256.Sum256([]byte(strings.Join(p.roles[g.ID], "\x00")))
		p.scope[g.ID] = hex.EncodeToString(h[:])
	}
	return p, nil
}

// A label edit or a switch between observation and enforcement does not
// change what an in-flight response proves.
func (p *settings) accepts(raw string) bool {
	if p.raw == raw {
		return true
	}
	other, err := discordgate.Parse(raw)
	return err == nil && p.SameChecks(other)
}

type flight struct {
	done chan struct{}
	err  error
}

type Service struct {
	db, read    *sql.DB
	bot         Bot
	policy      atomic.Pointer[settings]
	now         func() time.Time
	connected   atomic.Bool
	lastEvent   atomic.Int64
	queued      map[int64]bool
	changed     chan struct{}
	jobs        chan int64
	mu          sync.Mutex
	pending     map[int64]*flight
	failedGuild map[string]bool
	catalog     map[string]guildCatalog
	retryAt     atomic.Int64
	slots       chan struct{}
}

func New(ctx context.Context, db, read *sql.DB, bot Bot) (*Service, error) {
	s := &Service{
		db: db, read: read, bot: bot, now: time.Now,
		changed: make(chan struct{}, 1), jobs: make(chan int64, 128), slots: make(chan struct{}, 4),
		pending: make(map[int64]*flight), queued: make(map[int64]bool),
		failedGuild: make(map[string]bool), catalog: make(map[string]guildCatalog),
	}
	var raw string
	var rev int64
	if err := read.QueryRowContext(ctx, `SELECT revision,(SELECT value FROM site_config WHERE key=?) FROM config_revisions WHERE domain='site'`, discordgate.ConfigKey).Scan(&rev, &raw); err != nil {
		return nil, err
	}
	cfg, err := parse(raw, rev)
	if err != nil {
		return nil, err
	}
	s.policy.Store(cfg)
	return s, nil
}

func (s *Service) Configure(raw string, revision int64) {
	next, err := parse(raw, revision)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.policy.Load()
	if prev.revision >= revision {
		return
	}
	if prev.raw == raw || prev.SameChecks(next.Policy) {
		next.checksVersion = prev.checksVersion
		s.policy.Store(next)
		return
	}
	s.policy.Store(next)
	clear(s.catalog)
	clear(s.failedGuild)
	s.retryAt.Store(0)
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

func (s *Service) queue(id int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.queued[id] || s.pending[id] != nil {
		return
	}
	select {
	case s.jobs <- id:
		s.queued[id] = true
	default:
	}
}

type check struct {
	id        int64
	discordID string
	status    string
	next      int64
	facts     string
	exempt    bool
}

type queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func load(ctx context.Context, q queryer, id int64) (check, error) {
	return loadDue(ctx, q, id, 1<<63-1)
}

// Active keys are checked on every request. Avoid copying a potentially
// large set of role facts for an account with a current decision.
func loadDue(ctx context.Context, q queryer, id, now int64) (check, error) {
	c := check{id: id}
	err := q.QueryRowContext(ctx, `SELECT u.discord_id,u.discord_gate_policy='exempt' OR
 (u.discord_gate_policy='inherit' AND (SELECT value FROM site_config WHERE key='discord_registered_user_gate_exempt')='1'),
 coalesce(d.status,''),coalesce(d.next_check,0),CASE WHEN d.next_check>? THEN '{}' ELSE coalesce(d.facts,'{}') END
 FROM users u LEFT JOIN discord_access_checks d ON d.user_id=u.id
 WHERE u.id=? AND u.is_admin=0 AND NOT EXISTS (SELECT 1 FROM user_deletion_markers m WHERE m.user_id=u.id)`, now, id).Scan(&c.discordID, &c.exempt, &c.status, &c.next, &c.facts)
	return c, err
}

func restriction(p *settings, status string) string {
	if p.Enforcement != "enforce" || status == "allow" {
		return ""
	}
	if status == "frozen" {
		return "frozen"
	}
	return "unavailable"
}

// Access is called only after a valid identity is known, never inside a
// database transaction. A login-only site needs no extra database read.
func (s *Service) Access(ctx context.Context, id int64) string {
	p := s.policy.Load()
	if !p.active {
		return ""
	}
	now := s.now()
	c, err := loadDue(ctx, s.read, id, now.Unix())
	if err != nil {
		return restriction(p, "unavailable")
	}
	if c.exempt {
		return ""
	}
	if c.next > now.Unix() {
		return restriction(p, c.status)
	}
	if p.Enforcement == "observe" {
		s.queue(id)
		return ""
	}
	if c.status == "allow" && withinGrace(p, c, now) {
		s.queue(id)
		return ""
	}
	if err = s.refresh(ctx, id); err != nil {
		return restriction(p, "unavailable")
	}
	c, err = loadDue(ctx, s.read, id, s.now().Unix())
	if err != nil {
		return restriction(p, "unavailable")
	}
	if c.exempt {
		return ""
	}
	current := s.policy.Load()
	if !current.active {
		return ""
	}
	if current.checksVersion != p.checksVersion {
		return restriction(current, "unavailable")
	}
	return restriction(current, c.status)
}

// Concurrent calls using the same account share one round of network checks.
func (s *Service) refresh(ctx context.Context, id int64) (result error) {
	s.mu.Lock()
	if f := s.pending[id]; f != nil {
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-f.done:
			return f.err
		}
	}
	f := &flight{done: make(chan struct{})}
	s.pending[id] = f
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.pending, id); f.err = result; close(f.done); s.mu.Unlock() }()
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	case <-ctx.Done():
		return ctx.Err()
	}
	p := s.policy.Load()
	if !p.active {
		return nil
	}
	now := s.now()
	c, err := loadDue(ctx, s.read, id, now.Unix())
	if err != nil || c.exempt || c.next > now.Unix() {
		return err
	}
	var facts observations
	if err = json.Unmarshal([]byte(c.facts), &facts); err != nil {
		return err
	}
	updates := observations{}
	started := s.now()
	wait := time.Minute
	lookup, cancelLookup := context.WithTimeout(ctx, 7*time.Second)
	defer cancelLookup()
	for _, g := range p.servers {
		if g.Mode == "login" || s.bot == nil {
			continue
		}
		old, ok := facts[g.ID]
		if ok && !old.Retry && old.Scope == p.scope[g.ID] && c.next != 0 &&
			old.At > started.Add(-time.Duration(p.IntervalHours)*time.Hour).UnixNano() {
			continue
		}
		if !s.guildUsable(lookup, p, g.ID) {
			continue
		}
		v, e := s.bot.Member(lookup, g.ID, c.discordID)
		s.noteResult(p, g.ID, e)
		if e != nil {
			var retry *discordbot.RetryError
			if errors.As(e, &retry) {
				wait = max(wait, retry.After)
			}
			continue
		}
		updates[g.ID] = fact{Member: discordgate.Member{Present: v.Present, Roles: v.Roles}, At: started.UnixNano(), Scope: p.scope[g.ID]}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return s.merge(ctx, p, c.id, c.discordID, updates, wait)
}

// UnavailableRoles reports only role IDs known to be missing. A temporary
// bot error must not invalidate independent OAuth evidence.
func (s *Service) UnavailableRoles(gid string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.catalog[gid].missing)
}

type guildCatalog struct {
	missing []string
	valid   bool
	until   time.Time
}

// A member lookup can still settle a different condition in this server.
func (p *settings) usable(gid string, missing []string) bool {
	return p.member[gid] || len(missing) < len(p.roles[gid])
}

func (s *Service) noteResult(p *settings, gid string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.policy.Load().checksVersion == p.checksVersion {
		s.noteResultLocked(gid, err)
	}
}

func (s *Service) noteResultLocked(gid string, err error) {
	if err == nil {
		delete(s.failedGuild, gid)
		return
	}
	s.failedGuild[gid] = true
	var retry *discordbot.RetryError
	if errors.As(err, &retry) {
		s.retryAt.Store(max(s.retryAt.Load(), s.now().Add(retry.After).Unix()))
	}
}

func (s *Service) roleDeleted(p *settings, gid, role string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.policy.Load().checksVersion != p.checksVersion {
		return
	}
	c, known := s.catalog[gid]
	if !slices.Contains(c.missing, role) {
		c.missing = append(c.missing, role)
	}
	c.valid = (!known || c.valid) && p.usable(gid, c.missing)
	c.until = s.now().Add(time.Minute)
	s.catalog[gid] = c
}

func (s *Service) cacheGuild(p *settings, gid string, roles []discordbot.Role, err error) bool {
	var missing []string
	if err == nil {
		for _, id := range p.roles[gid] {
			if !slices.ContainsFunc(roles, func(role discordbot.Role) bool { return id == role.ID }) {
				missing = append(missing, id)
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.policy.Load().checksVersion != p.checksVersion {
		return false
	}
	s.noteResultLocked(gid, err)
	ttl := 10 * time.Minute
	if err != nil {
		missing = s.catalog[gid].missing
	}
	if err != nil || len(missing) > 0 {
		ttl = time.Minute
	}
	valid := err == nil && p.usable(gid, missing)
	s.catalog[gid] = guildCatalog{missing: missing, valid: valid, until: s.now().Add(ttl)}
	return valid
}

func (s *Service) guildUsable(ctx context.Context, p *settings, gid string) bool {
	s.mu.Lock()
	catalog, known := s.catalog[gid]
	s.mu.Unlock()
	if known && s.now().Before(catalog.until) {
		return catalog.valid
	}
	if len(p.roles[gid]) == 0 && !known {
		return true
	}
	meta, err := s.bot.Guild(ctx, gid)
	return s.cacheGuild(p, gid, meta.Roles, err)
}

func logFailure(err error) {
	if err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Discord membership refresh could not be saved")
	}
}
