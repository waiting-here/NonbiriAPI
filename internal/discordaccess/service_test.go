package discordaccess

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/discordbot"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

type fakeBot struct {
	calls  atomic.Int64
	lookup func(context.Context, string, string) (discordbot.Member, error)
}

func (f *fakeBot) Guild(context.Context, string) (discordbot.Guild, error) {
	return discordbot.Guild{ID: "1", Name: "Moon", Roles: []discordbot.Role{{ID: "9", Name: "Reader"}}}, nil
}

func (f *fakeBot) Member(ctx context.Context, g, u string) (discordbot.Member, error) {
	f.calls.Add(1)
	return f.lookup(ctx, g, u)
}

func (*fakeBot) Run(ctx context.Context, handle func(discordbot.Event)) error {
	handle(discordbot.Event{Kind: "connected"})
	<-ctx.Done()
	return ctx.Err()
}

func rule(mode, enforcement string) string {
	p, _ := discordgate.Parse(discordgate.Single("1", "9"))
	p.Guilds[0].Mode = mode
	p.Enforcement = enforcement
	raw, _ := json.Marshal(p)
	return string(raw)
}

func execute(t *testing.T, d *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := d.ExecContext(t.Context(), q, args...); err != nil {
		t.Fatal(err)
	}
}

func setup(t *testing.T, raw string, bot Bot) (*Service, *time.Time) {
	t.Helper()
	d, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	d.SetMaxOpenConns(1)
	t.Cleanup(func() { d.Close() })
	execute(t, d, `PRAGMA foreign_keys=ON;
 CREATE TABLE config_revisions(domain TEXT,revision INTEGER);
 INSERT INTO config_revisions VALUES ('site',1);
 CREATE TABLE site_config(key TEXT PRIMARY KEY,value TEXT);
 INSERT INTO site_config VALUES('discord_registered_user_gate_exempt','0');
 CREATE TABLE users(id INTEGER PRIMARY KEY, discord_id TEXT UNIQUE,is_admin INTEGER,discord_gate_policy TEXT,is_banned INTEGER);
 INSERT INTO users VALUES(10,'100',0,'inherit',0),(20,'200',0,'require',1);
 CREATE TABLE user_deletion_markers(user_id INTEGER PRIMARY KEY);
 `+db.DiscordAccessSchema)
	execute(t, d, "INSERT INTO site_config VALUES('discord_access_rules',?)", raw)
	s, err := New(t.Context(), d, d, bot)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1900000000, 0)
	s.now = func() time.Time { return now }
	return s, &now
}

func expect(t *testing.T, s *Service, want string) {
	t.Helper()
	if got := s.Access(t.Context(), 10); got != want {
		t.Fatalf("access %q, want %q", got, want)
	}
	var frozen bool
	if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM discord_frozen_users WHERE user_id=10)").Scan(&frozen); err != nil || frozen != (want != "") {
		t.Fatalf("persisted freeze %t, want %q: %v", frozen, want, err)
	}
}

func TestNoBotAndObservation(t *testing.T) {
	ctx := t.Context()
	s, _ := setup(t, rule("login", "enforce"), nil)
	expect(t, s, "")
	if len(s.jobs) != 0 {
		t.Fatal("unexpected bot request")
	}
	raw := rule("query", "observe")
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) { return discordbot.Member{}, nil }}
	s, _ = setup(t, raw, b)
	for range 5 {
		expect(t, s, "")
	}
	if len(s.jobs) != 1 {
		t.Fatal("not coalesced")
	}
	if err := s.refresh(ctx, 10); err != nil {
		t.Fatal(err)
	}
	expect(t, s, "")
	status, err := s.Status(ctx, "1")
	if err != nil || status.Guild == nil || status.Guild.Name != "Moon" || status.Denied != 1 || !status.Configured {
		t.Fatal(status, err)
	}
	raw = rule("query", "enforce")
	execute(t, s.db, "UPDATE site_config SET value=? WHERE key='discord_access_rules'", raw)
	s.Configure(raw, 2)
	s.Configure("", 1)
	expect(t, s, "frozen")
	execute(t, s.db, "UPDATE site_config SET value='1' WHERE key='discord_registered_user_gate_exempt'")
	expect(t, s, "")
	execute(t, s.db, "UPDATE users SET discord_gate_policy='require' WHERE id=10")
	expect(t, s, "frozen")
	execute(t, s.db, "UPDATE users SET discord_gate_policy='exempt' WHERE id=10")
	expect(t, s, "")
}

func TestEventsAndDelayedResponses(t *testing.T) {
	ctx := t.Context()
	raw := rule("events", "enforce")
	s, now := setup(t, raw, nil)
	older := *now
	m := map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9", "23"}}}
	s.Record(ctx, 10, "100", raw, m, older)
	expect(t, s, "")
	drop := discordbot.Event{Kind: "member", GuildID: "1", UserID: "100"}
	*now = now.Add(time.Second)
	s.handle(ctx, s.policy.Load(), drop)
	expect(t, s, "frozen")
	s.Record(ctx, 10, "100", raw, m, older)
	expect(t, s, "frozen")
	*now = now.Add(time.Second)
	drop.Member = discordbot.Member{Present: true, Roles: []string{"9", "37"}}
	s.handle(ctx, s.policy.Load(), drop)
	expect(t, s, "")
	current, err := load(ctx, s.read, 10)
	if err != nil || strings.Contains(current.facts, "\"37\"") {
		t.Fatal("unrelated role saved", err)
	}
	execute(t, s.db, "DELETE FROM users WHERE id=10")
	execute(t, s.db, "INSERT INTO users VALUES(30,'100',0,'require',0)")
	s.Record(ctx, 10, "100", raw, m, older)
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM discord_access_checks").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestGraceAndRetryAfter(t *testing.T) {
	ctx := t.Context()
	raw := rule("query", "enforce")
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{}, &discordbot.RetryError{After: 2 * time.Hour}
	}}
	s, now := setup(t, raw, b)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9"}}}, *now)
	*now = now.Add(29 * time.Hour)
	expect(t, s, "")
	if err := s.refresh(ctx, 10); err != nil {
		t.Fatal(err)
	}
	expect(t, s, "")
	*now = now.Add(time.Hour)
	expect(t, s, "unavailable")
	expect(t, s, "unavailable")
	if b.calls.Load() != 2 {
		t.Fatal(b.calls.Load())
	}
	*now = now.Add(2 * time.Hour)
	b.lookup = func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{Present: true, Roles: []string{"9"}}, nil
	}
	expect(t, s, "")
}

func TestMixedServersShareColdLookup(t *testing.T) {
	raw := `{"guilds":[{"id":"1","mode":"login"},{"id":"2","mode":"query"}],"rule":{"op":"all","children":[{"op":"member","guild_id":"1"},{"op":"member","guild_id":"2"}]},"enforcement":"enforce"}`
	b := &fakeBot{lookup: func(_ context.Context, gid, uid string) (discordbot.Member, error) {
		if gid != "2" || uid != "100" {
			return discordbot.Member{}, errors.New("wrong target")
		}
		return discordbot.Member{Present: true}, nil
	}}
	s, now := setup(t, raw, b)
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			if got := s.Access(t.Context(), 10); got != "unavailable" {
				t.Errorf("missing login evidence %q", got)
			}
		})
	}
	wg.Wait()
	if b.calls.Load() != 1 {
		t.Fatal(b.calls.Load())
	}
	s.Record(t.Context(), 10, "100", raw, map[string]discordgate.Member{"1": {Present: true}}, *now)
	expect(t, s, "")
	*now = now.Add(31 * time.Hour)
	expect(t, s, "")
	if b.calls.Load() != 2 {
		t.Fatal(b.calls.Load())
	}
}

func TestGapRechecksBeforeNormalIntervalAndDoesNotTreatDeletedRoleAsLoss(t *testing.T) {
	ctx := t.Context()
	raw := rule("events", "enforce")
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{}, &discordbot.RetryError{After: 90 * time.Second}
	}}
	s, now := setup(t, raw, b)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9"}}}, *now)
	*now = now.Add(time.Minute)
	s.gap(ctx)
	if err := s.refresh(ctx, 10); err != nil {
		t.Fatal(err)
	}
	c, err := load(ctx, s.read, 10)
	if err != nil || c.next != now.Unix()+90 {
		t.Fatalf("retry %d: %v", c.next, err)
	}
	status, err := s.Status(ctx, "")
	if err != nil || status.RetryAt != c.next || len(status.UnavailableGuilds) != 1 {
		t.Fatal(status, err)
	}
	*now = now.Add(90 * time.Second)
	b.lookup = func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{Present: true, Roles: []string{"9"}}, nil
	}
	if err := s.refresh(ctx, 10); err != nil {
		t.Fatal(err)
	}
	if b.calls.Load() != 2 {
		t.Fatal(b.calls.Load())
	}
	*now = now.Add(time.Second)
	s.handle(ctx, s.policy.Load(), discordbot.Event{Kind: "role_deleted", GuildID: "1", RoleID: "9"})
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true}}, *now)
	expect(t, s, "")
	s.handle(ctx, s.policy.Load(), discordbot.Event{Kind: "member", GuildID: "1", UserID: "100", Member: discordbot.Member{Present: true}})
	expect(t, s, "")
	s.handle(ctx, s.policy.Load(), discordbot.Event{Kind: "member", GuildID: "1", UserID: "100"})
	expect(t, s, "frozen")
}

func TestUnknownConfiguredRoleDoesNotCountAsMissingMembership(t *testing.T) {
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{Present: true}, nil
	}}
	raw := strings.ReplaceAll(rule("query", "enforce"), `"9"`, `"11"`)
	s, _ := setup(t, raw, b)
	expect(t, s, "unavailable")
	if b.calls.Load() != 0 {
		t.Fatal("queried member despite a broken role reference")
	}
}
