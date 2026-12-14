package discordaccess

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/discordbot"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

func editRule(t *testing.T, s *Service, raw string) error {
	t.Helper()
	old := s.policy.Load()
	tx, err := s.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE site_config SET value=? WHERE key=?", raw, discordgate.ConfigKey); err != nil {
		t.Fatal(err)
	}
	if err = ReconcileRules(t.Context(), tx, old.raw, raw, s.now()); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	s.Configure(raw, old.revision+1)
	return nil
}

func mustEdit(t *testing.T, s *Service, raw string) {
	t.Helper()
	if err := editRule(t, s, raw); err != nil {
		t.Fatal(err)
	}
}

func TestRoleEditRefreshesOnceBeforeUsingNewExclusion(t *testing.T) {
	ctx := t.Context()
	raw := `{"guilds":[{"id":"1","mode":"query"}],"rule":{"op":"member","guild_id":"1"},"enforcement":"enforce"}`
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{Present: true, Roles: []string{"9"}}, nil
	}}
	s, now := setup(t, raw, b)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true}}, *now)
	*now = now.Add(time.Minute)
	mustEdit(t, s, `{"guilds":[{"id":"1","mode":"query","roles":[{"id":"9"}]}],"enforcement":"enforce",
		"rule":{"op":"all","children":[{"op":"member","guild_id":"1"},{"op":"role","guild_id":"1","role_id":"9","negate":true}]}}`)
	if status, err := s.Status(ctx, ""); err != nil || status.Unknown != 1 {
		t.Fatalf("unchecked exclusion: %+v %v", status, err)
	}
	expect(t, s, "frozen")
	expect(t, s, "frozen")
	if b.calls.Load() != 1 {
		t.Fatalf("member checks = %d", b.calls.Load())
	}
}

func TestDeletedRoleDoesNotHideOtherEvidenceInTheSameServer(t *testing.T) {
	ctx := t.Context()
	raw := `{"guilds":[{"id":"1","mode":"events","roles":[{"id":"7"},{"id":"9"}]}],"enforcement":"enforce",
		"rule":{"op":"any","children":[{"op":"role","guild_id":"1","role_id":"7"},{"op":"role","guild_id":"1","role_id":"9"}]}}`
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{Present: true, Roles: []string{"9"}}, nil
	}}
	s, now := setup(t, raw, b)
	p := s.policy.Load()
	expect(t, s, "") // REST can verify role 9 despite the missing role 7.
	if status, err := s.Status(ctx, ""); err != nil || len(status.UnavailableGuilds) != 1 || status.Allowed != 1 {
		t.Fatalf("partially broken server: %+v %v", status, err)
	}
	*now = now.Add(3 * time.Minute)
	if err := s.refresh(ctx, 10); err != nil || b.calls.Load() != 1 {
		t.Fatalf("unnecessary member retry: %d %v", b.calls.Load(), err)
	}
	s.handle(ctx, p, discordbot.Event{Kind: "available", GuildID: "1", Roles: []discordbot.Role{{ID: "7"}, {ID: "9"}}})
	s.handle(ctx, p, discordbot.Event{Kind: "role_deleted", GuildID: "1", RoleID: "7"})
	member := func(roles ...string) {
		*now = now.Add(time.Second)
		s.handle(ctx, p, discordbot.Event{Kind: "member", GuildID: "1", UserID: "100", Member: discordbot.Member{Present: true, Roles: roles}})
	}
	member("7") // A stale role in an event can neither grant access nor prove a mismatch.
	expect(t, s, "unavailable")
	member("9")
	expect(t, s, "")
	member()
	expect(t, s, "unavailable")
	*now = now.Add(time.Second)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9"}}}, *now)
	expect(t, s, "")
	*now = now.Add(time.Second)
	s.handle(ctx, p, discordbot.Event{Kind: "member", GuildID: "1", UserID: "100"})
	expect(t, s, "frozen")
}

func TestDeletedRoleDoesNotSatisfyExclusionOrHideMembership(t *testing.T) {
	raw := `{"guilds":[{"id":"1","mode":"query","roles":[{"id":"7"}]}],"enforcement":"enforce",
		"rule":{"op":"all","children":[{"op":"member","guild_id":"1"},{"op":"role","guild_id":"1","role_id":"7","negate":true}]}}`
	b := &fakeBot{lookup: func(context.Context, string, string) (discordbot.Member, error) {
		return discordbot.Member{Present: true}, nil
	}}
	s, _ := setup(t, raw, b)
	expect(t, s, "unavailable")
	if b.calls.Load() != 1 {
		t.Fatal("valid membership condition was skipped")
	}
	mustEdit(t, s, strings.Replace(strings.Replace(raw, `"op":"all"`, `"op":"any"`, 1), `,"negate":true`, "", 1))
	expect(t, s, "")
}

func TestRuleEditsRetainOnlyProvenConditions(t *testing.T) {
	ctx := t.Context()
	const base = `{"guilds":[{"id":"1","mode":"login","roles":[{"id":"7"},{"id":"9"}]},{"id":"2","mode":"query"}],"enforcement":"enforce","rule":{"op":"all","children":[{"op":"member","guild_id":"2"},`
	const reader = `{"op":"role","guild_id":"1","role_id":"9"}`
	const extra = `{"op":"role","guild_id":"1","role_id":"7"}`
	const end = `]}}`
	raw := base + reader + end
	s, now := setup(t, raw, nil)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{
		"1": {Present: true, Roles: []string{"9"}}, "2": {Present: true},
	}, *now)
	*now = now.Add(time.Hour)
	mustEdit(t, s, base+`{"op":"any","children":[`+reader+","+extra+`]}`+end)
	expect(t, s, "") // The old role already decides the new OR.
	mustEdit(t, s, base+reader+","+extra+end)
	expect(t, s, "unavailable")
	exclusion := base + reader + "," + strings.TrimSuffix(extra, "}") + `,"negate":true}` + end
	mustEdit(t, s, exclusion)
	expect(t, s, "unavailable") // Unknown does not satisfy a negative condition.
	s.Record(ctx, 10, "100", exclusion, map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9"}}}, *now)
	expect(t, s, "")
	mustEdit(t, s, base+reader+","+extra+end)
	expect(t, s, "frozen") // The absence of role 7 is now known.
	mustEdit(t, s, raw)
	expect(t, s, "")
	*now = now.Add(30 * time.Hour)
	mustEdit(t, s, strings.Replace(raw, `"op":"role","guild_id":"1","role_id":"9"`, `"op":"member","guild_id":"1"`, 1))
	expect(t, s, "unavailable") // Saving cannot renew server 2's grace period.
}

func TestRuleEditsHandleIdleExemptAndPendingChecksAtomically(t *testing.T) {
	ctx := t.Context()
	raw := `{"guilds":[{"id":"1","mode":"query"},{"id":"2","mode":"query"}],"rule":{"op":"all","children":[{"op":"member","guild_id":"1"},{"op":"member","guild_id":"2"}]}}`
	next := `{"guilds":[{"id":"2","mode":"query"}],"rule":{"op":"member","guild_id":"2"}}`
	s, now := setup(t, raw, nil)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"2": {Present: true}}, *now)
	checked := now.Unix()
	*now = now.Add(time.Hour)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {}}, *now)
	// More than one page. The exempt account and one requiring an immediate
	// recheck must be cleaned even if neither ever appears in the work queue.
	execute(t, s.db, `WITH RECURSIVE ids(n) AS (SELECT 21 UNION ALL SELECT n+1 FROM ids WHERE n<160)
 INSERT INTO users SELECT n,CAST(n AS TEXT)||'x',0,'require',0 FROM ids;
 INSERT INTO discord_access_checks SELECT u.id, d.facts, d.status, d.checked_at,d.next_check
 FROM users u JOIN discord_access_checks d ON d.user_id=10 WHERE u.id<>10;
 UPDATE users SET discord_gate_policy='exempt' WHERE id=20;
 UPDATE discord_access_checks SET next_check=0 WHERE user_id=10;
 CREATE TRIGGER fail_last BEFORE UPDATE ON discord_access_checks WHEN OLD.user_id=160
 BEGIN SELECT RAISE(ABORT,'injected failure'); END;`)
	if err := editRule(t, s, next); err == nil {
		t.Fatal("injected failure was ignored")
	}
	var stored string
	if err := s.db.QueryRow("SELECT value FROM site_config WHERE key=?", discordgate.ConfigKey).Scan(&stored); err != nil || stored != raw {
		t.Fatalf("failed edit changed the rule: %v", err)
	}
	read := func() Status {
		t.Helper()
		r, err := s.Status(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	if r := read(); r.Denied != 141 || r.LastCheckAt != now.Unix() {
		t.Fatalf("failed edit changed the first page: %+v", r)
	}
	execute(t, s.db, "DROP TRIGGER fail_last")
	mustEdit(t, s, next)
	if r := read(); r.Allowed != 141 || r.LastCheckAt != checked || r.Denied != 0 {
		t.Fatalf("stale decision, timestamp or exempt account counted: %+v", r)
	}
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM discord_access_checks
 WHERE status='allow' AND checked_at=? AND json_type(facts,'$."1"') IS NULL
 AND (next_check=0)=(user_id=10)`, checked).Scan(&count); err != nil || count != 142 {
		t.Fatalf("retained records = %d, err=%v", count, err)
	}
}

func TestInFlightMembershipAndRuleEdits(t *testing.T) {
	ctx := t.Context()
	started, finish := make(chan struct{}), make(chan struct{})
	b := &fakeBot{lookup: func(ctx context.Context, _, _ string) (discordbot.Member, error) {
		close(started)
		select {
		case <-finish:
			return discordbot.Member{}, nil
		case <-ctx.Done():
			return discordbot.Member{}, ctx.Err()
		}
	}}
	raw := rule("events", "enforce")
	s, now := setup(t, raw, b)
	p := s.policy.Load()
	done := make(chan error, 1)
	go func() { done <- s.refresh(ctx, 10) }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("lookup never started: %v", err)
	}
	label := strings.Replace(raw, `"name":""`, `"name":"Library"`, 1)
	mustEdit(t, s, label)
	close(finish)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	expect(t, s, "frozen") // A rename cannot discard a departure.
	*now = now.Add(time.Minute)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9"}}}, *now)
	expect(t, s, "")
	before, err := load(ctx, s.db, 10)
	if err != nil {
		t.Fatal(err)
	}
	mustEdit(t, s, raw)
	if after, err := load(ctx, s.db, 10); err != nil || after != before {
		t.Fatalf("rename changed evidence or schedule: %v", err)
	}
	mustEdit(t, s, strings.ReplaceAll(raw, `"9"`, `"7"`))
	*now = now.Add(time.Minute)
	s.handle(ctx, p, discordbot.Event{Kind: "member", GuildID: "1", UserID: "100"})
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {}}, *now)
	if err = s.merge(ctx, p, 10, "100", observations{"1": {Scope: p.scope["1"], At: now.UnixNano()}}, time.Minute); err != nil {
		t.Fatal(err)
	}
	if r, err := s.Status(ctx, ""); err != nil || r.Unknown != 1 || r.Denied != 0 {
		t.Fatalf("late old observations changed status: %+v, err=%v", r, err)
	}
	c, err := load(ctx, s.db, 10)
	var facts observations
	if err != nil || json.Unmarshal([]byte(c.facts), &facts) != nil || len(facts["1"].Roles) != 0 {
		t.Fatalf("old role survived replacement: %v", err)
	}
}

func TestRestoringRuleDoesNotReactivateRetiredGateway(t *testing.T) {
	ctx := t.Context()
	raw := rule("events", "enforce")
	s, now := setup(t, raw, nil)
	old := s.policy.Load()
	mustEdit(t, s, rule("login", "enforce"))
	mustEdit(t, s, raw)
	s.Record(ctx, 10, "100", raw, map[string]discordgate.Member{"1": {Present: true, Roles: []string{"9"}}}, *now)
	*now = now.Add(time.Minute)
	late := discordbot.Event{Kind: "member", GuildID: "1", UserID: "100"}
	s.handle(ctx, old, late)
	expect(t, s, "")
	s.handle(ctx, s.policy.Load(), late)
	expect(t, s, "frozen")
}

func TestMovingOneServerToSignInDoesNotMakeBotChecksPermanent(t *testing.T) {
	ctx := t.Context()
	raw := `{"guilds":[{"id":"1","mode":"events"},{"id":"2","mode":"query"}],"rule":{"op":"all","children":[{"op":"member","guild_id":"1"},{"op":"member","guild_id":"2"}]},"enforcement":"enforce"}`
	s, now := setup(t, raw, nil)
	for id, discord := range map[int64]string{10: "100", 20: "200"} {
		s.Record(ctx, id, discord, raw, map[string]discordgate.Member{"1": {Present: true}, "2": {Present: true}}, *now)
	}
	*now = now.Add(time.Minute)
	s.handle(ctx, s.policy.Load(), discordbot.Event{Kind: "member", GuildID: "1", UserID: "100"})
	mustEdit(t, s, strings.Replace(raw, "events", "login", 1))
	expect(t, s, "unavailable")
	if r, err := s.Status(ctx, ""); err != nil || r.Unknown != 1 || r.Allowed != 1 {
		t.Fatalf("login evidence lost or bot evidence retained: %+v, err=%v", r, err)
	}
}
