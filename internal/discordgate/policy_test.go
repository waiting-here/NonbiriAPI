package discordgate

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestGroupedRequirementsDistinguishAbsenceFromUnavailable(t *testing.T) {
	p, err := Parse(`{
        "guilds":[{"id":"first","roles":[{"id":"member"},{"id":"blocked"}]},{"id":"second"},{"id":"later"}],
        "rule":{"op":"all","children":[
            {"op":"any","children":[{"op":"role","guild_id":"first","role_id":"member"},{"op":"member","guild_id":"second"}]},
            {"op":"role","guild_id":"first","role_id":"blocked","negate":true}
        ]}
    }`)
	if err != nil {
		t.Fatal(err)
	}
	if got := p.ReferencedGuilds(); len(got) != 2 || got[0].ID != "first" || got[1].ID != "second" {
		t.Fatalf("unrelated server included or order lost: %v", got)
	}
	for _, tc := range []struct {
		name  string
		facts map[string]Member
		want  Result
	}{
		{"known alternative", map[string]Member{"first": {Present: true, Roles: []string{"member"}}}, Allow},
		{"absence known", map[string]Member{"first": {}, "second": {Present: true}}, Allow},
		{"exclusion unknown", map[string]Member{"second": {Present: true}}, Unknown},
		{"exclusion wins", map[string]Member{"first": {Present: true, Roles: []string{"blocked"}}}, Deny},
		{"missing role and unavailable alternative", map[string]Member{"first": {Present: true}}, Unknown},
		{"left both", map[string]Member{"first": {}, "second": {}}, Deny},
	} {
		if got := p.Evaluate(tc.facts); got != tc.want {
			t.Errorf("%s: got %d want %d", tc.name, got, tc.want)
		}
	}
	facts := p.FilterMembers(map[string]Member{"first": {Present: true, Roles: []string{"member", "private"}}, "second": {}, "later": {Present: true}})
	if len(facts) != 2 || len(facts["first"].Roles) != 1 || facts["first"].Roles[0] != "member" || p.Evaluate(facts) != Allow {
		t.Fatal("unexpected retained facts", facts)
	}
}

func TestNegativeRuleCannotAdmitOutsiders(t *testing.T) {
	p, err := Parse(Single("a", "r"))
	if err != nil {
		t.Fatal(err)
	}
	if p.Enforcement != "observe" || p.Guilds[0].Mode != "login" || p.GraceHours != 6 || p.IntervalHours != 24 {
		t.Fatal(p)
	}
	leaf := p.Rule
	for _, bad := range []Node{
		{Op: "role", GuildID: "a", RoleID: "r", Negate: true},
		{Op: "any", Children: []Node{leaf, {Op: "member", GuildID: "a", Negate: true}}},
		{Op: "all", Negate: true, Children: []Node{leaf}},
		{Op: "member", GuildID: "a", RoleID: "r"},
		{Op: "role", GuildID: "a", RoleID: "other"},
		{Op: "member", GuildID: "missing"},
		{Op: "any"},
	} {
		p.Rule = bad
		raw, _ := json.Marshal(p)
		if _, err := Parse(string(raw)); err == nil {
			t.Errorf("invalid rule accepted: %v", bad)
		}
	}
	p.Rule = Node{Op: "all", Negate: true, Children: []Node{{Op: "member", GuildID: "a", Negate: true}}}
	raw, _ := json.Marshal(p)
	parsed, err := Parse(string(raw))
	if err != nil || parsed.Evaluate(nil) != Unknown || parsed.Evaluate(map[string]Member{"a": {Present: true}}) != Allow {
		t.Fatal("nested negation", err)
	}
}

func TestParseBoundedAndEveryoneMeansMember(t *testing.T) {
	p, err := Parse(Single("100", "100"))
	if err != nil || p.Evaluate(map[string]Member{"100": {Present: true}}) != Allow {
		t.Fatal("everyone", err)
	}
	for range MaxDepth {
		p.Rule = Node{Op: "all", Children: []Node{p.Rule}}
	}
	raw, _ := json.Marshal(p)
	for _, bad := range []string{string(raw), Single("", "role"), Single("guild", ""), Single("guild", "role") + "{}", strings.Repeat(" ", MaxBytes+1)} {
		if _, err := Parse(bad); err == nil {
			t.Error("incomplete, trailing or oversized policy admitted")
		}
	}
}
