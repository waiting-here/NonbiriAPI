// Package discordgate evaluates a site's Discord membership rules against
// already verified facts. Both OAuth and background checks use this policy.
package discordgate

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	ConfigKey = "discord_access_rules"
	MaxBytes  = 64 << 10
	MaxGuilds = 16
	MaxDepth  = 8
	MaxNodes  = 256
	MaxRoles  = 512
)

type Policy struct {
	Guilds        []Guild `json:"guilds"`
	Rule          Node    `json:"rule"`
	Enforcement   string  `json:"enforcement"`
	IntervalHours int     `json:"interval_hours"`
	GraceHours    int     `json:"grace_hours"`
}

type Guild struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Mode  string `json:"mode"`
	Roles []Role `json:"roles"`
}

type Role struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Node struct {
	Op       string `json:"op"`
	Children []Node `json:"children,omitempty"`
	GuildID  string `json:"guild_id,omitempty"`
	RoleID   string `json:"role_id,omitempty"`
	Negate   bool   `json:"negate,omitempty"`
}

// Single constructs the original requirement for membership with a role.
// A partially configured pair must never turn into a membership-only rule.
func Single(guild, role string) string {
	if guild == "" || role == "" {
		return ""
	}
	raw, _ := json.Marshal(Policy{
		Guilds:      []Guild{{ID: guild, Mode: "login", Roles: []Role{{ID: role}}}},
		Rule:        Node{Op: "role", GuildID: guild, RoleID: role},
		Enforcement: "observe", IntervalHours: 24, GraceHours: 6,
	})
	return string(raw)
}

func Parse(raw string) (Policy, error) {
	p := Policy{Enforcement: "observe", IntervalHours: 24, GraceHours: 6}
	if len(raw) == 0 || len(raw) > MaxBytes || !utf8.ValidString(raw) {
		return Policy{}, errors.New("invalid Discord policy size or encoding")
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil || dec.Decode(new(any)) != io.EOF {
		return Policy{}, errors.New("invalid Discord policy JSON")
	}
	if p.Enforcement != "observe" && p.Enforcement != "enforce" {
		return Policy{}, errors.New("invalid Discord enforcement mode")
	}
	if p.IntervalHours < 1 || p.IntervalHours > 720 || p.GraceHours < 0 || p.GraceHours > 720 {
		return Policy{}, errors.New("invalid Discord recheck interval or grace period")
	}
	if len(p.Guilds) == 0 || len(p.Guilds) > MaxGuilds {
		return Policy{}, errors.New("invalid number of Discord servers")
	}
	catalog := make(map[string]map[string]bool, len(p.Guilds))
	absent := make(map[string]Member, len(p.Guilds))
	for i := range p.Guilds {
		guild := &p.Guilds[i]
		if !validID(guild.ID) || catalog[guild.ID] != nil || !validName(guild.Name) {
			return Policy{}, fmt.Errorf("invalid Discord server or duplicate ID at position %d", i+1)
		}
		if guild.Mode == "" {
			guild.Mode = "login"
		}
		if guild.Mode != "login" && guild.Mode != "query" && guild.Mode != "events" {
			return Policy{}, fmt.Errorf("invalid mode for Discord server %d", i+1)
		}
		if len(guild.Roles) > MaxRoles {
			return Policy{}, errors.New("too many Discord roles")
		}
		catalog[guild.ID] = make(map[string]bool, len(guild.Roles))
		absent[guild.ID] = Member{}
		for _, role := range guild.Roles {
			if !validID(role.ID) || !validName(role.Name) || catalog[guild.ID][role.ID] {
				return Policy{}, fmt.Errorf("invalid or repeated role for Discord server %d", i+1)
			}
			catalog[guild.ID][role.ID] = true
		}
	}
	count := 0
	if err := p.Rule.validate(catalog, 1, &count); err != nil {
		return Policy{}, err
	}
	if p.Evaluate(absent) != Deny {
		return Policy{}, errors.New("the rule must require membership of at least one server")
	}
	return p, nil
}

func validID(id string) bool {
	return id != "" && len(id) <= 128 && strings.TrimSpace(id) == id && strings.IndexFunc(id, unicode.IsControl) < 0
}

func validName(s string) bool {
	return utf8.RuneCountInString(s) <= 256 && strings.IndexFunc(s, unicode.IsControl) < 0
}

func (n Node) validate(guilds map[string]map[string]bool, depth int, count *int) error {
	*count++
	if depth > MaxDepth || *count > MaxNodes {
		return errors.New("Discord rule exceeds the nesting or condition limit")
	}
	switch n.Op {
	case "all", "any":
		if n.GuildID != "" || n.RoleID != "" || len(n.Children) == 0 {
			return errors.New("each Discord group needs at least one child and cannot be a condition")
		}
		for _, child := range n.Children {
			if err := child.validate(guilds, depth+1, count); err != nil {
				return err
			}
		}
	case "member", "role":
		if len(n.Children) != 0 || guilds[n.GuildID] == nil {
			return errors.New("invalid Discord server condition")
		}
		if n.Op == "role" && !guilds[n.GuildID][n.RoleID] || n.Op == "member" && n.RoleID != "" {
			return errors.New("role does not match the Discord server condition")
		}
	default:
		return errors.New("unknown Discord rule operation")
	}
	return nil
}

// ReferencedGuilds keeps display order but skips servers saved for later.
func (p Policy) ReferencedGuilds() []Guild {
	used := make(map[string]bool)
	p.Rule.visit(func(n Node) { used[n.GuildID] = true })
	var result []Guild
	for _, g := range p.Guilds {
		if used[g.ID] {
			result = append(result, g)
		}
	}
	return result
}

// SameChecks compares what needs to be looked up. Display names, unused
// servers and the observe/enforce switch do not stale an observation.
func (p Policy) SameChecks(other Policy) bool {
	if p.IntervalHours != other.IntervalHours || p.GraceHours != other.GraceHours || !reflect.DeepEqual(p.Rule, other.Rule) {
		return false
	}
	modes := make(map[string]string)
	for _, g := range p.ReferencedGuilds() {
		modes[g.ID] = g.Mode
	}
	for _, g := range other.ReferencedGuilds() {
		if modes[g.ID] != g.Mode {
			return false
		}
	}
	return true
}

func (n Node) visit(fn func(Node)) {
	if len(n.Children) == 0 {
		fn(n)
		return
	}
	for _, child := range n.Children {
		child.visit(fn)
	}
}

// Member records a known result. Omit a guild from the input map if the
// provider could not determine whether the user belongs to it.
type Member struct {
	Present bool     `json:"present"`
	Roles   []string `json:"roles,omitempty"`
	// A newly referenced or deleted role has no reliable membership result.
	UnknownRoles []string `json:"unknown_roles,omitempty"`
}

// FilterMembers returns only facts referenced by this rule. A user may
// belong to other communities or have unrelated roles on the same server.
func (p Policy) FilterMembers(members map[string]Member) map[string]Member {
	result := make(map[string]Member)
	p.Rule.visit(func(n Node) {
		m, ok := members[n.GuildID]
		if !ok {
			return
		}
		kept := result[n.GuildID]
		kept.Present = m.Present
		if m.Present && n.Op == "role" && n.RoleID != n.GuildID {
			switch {
			case slices.Contains(m.UnknownRoles, n.RoleID):
				if !slices.Contains(kept.UnknownRoles, n.RoleID) {
					kept.UnknownRoles = append(kept.UnknownRoles, n.RoleID)
				}
			case slices.Contains(m.Roles, n.RoleID) && !slices.Contains(kept.Roles, n.RoleID):
				kept.Roles = append(kept.Roles, n.RoleID)
			}
		}
		result[n.GuildID] = kept
	})
	return result
}

type Result int

const (
	Unknown Result = iota
	Allow
	Deny
)

func (p Policy) Evaluate(members map[string]Member) Result {
	return p.Rule.evaluate(members)
}

// A failed lookup cannot satisfy an exclusion. Only a confirmed "no" in
// an all-group or a confirmed "yes" in an any-group overrides uncertainty.
func (n Node) evaluate(members map[string]Member) Result {
	result := Unknown
	switch n.Op {
	case "all", "any":
		if len(n.Children) == 0 {
			return Unknown
		}
		fallback, decisive := Allow, Deny
		if n.Op == "any" {
			fallback, decisive = Deny, Allow
		}
		result = fallback
		for _, child := range n.Children {
			current := child.evaluate(members)
			if current == decisive {
				result = decisive
				break
			}
			if current == Unknown {
				result = Unknown
			}
		}
	case "member", "role":
		m, known := members[n.GuildID]
		if known {
			if m.Present && n.Op == "role" && n.RoleID != n.GuildID && slices.Contains(m.UnknownRoles, n.RoleID) {
				return Unknown
			}
			result = Deny
			if m.Present && (n.Op == "member" || n.RoleID == n.GuildID || slices.Contains(m.Roles, n.RoleID)) {
				result = Allow
			}
		}
	}
	if n.Negate {
		switch result {
		case Allow:
			return Deny
		case Deny:
			return Allow
		}
	}
	return result
}
