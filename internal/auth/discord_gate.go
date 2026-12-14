package auth

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

type discordMembership struct {
	started  time.Time
	raw      string
	policy   discordgate.Policy
	members  map[string]discordgate.Member
	profiles map[string]GuildMember
}

// A guild can occur many times in one rule. Fetch it once, outside any
// database transaction, and keep the result attached to that specific guild.
func (r *Runtime) loginMembership(ctx context.Context, login DiscordLogin) *discordMembership {
	proof := &discordMembership{started: r.now()}
	if err := r.readDatabase().QueryRowContext(ctx, "SELECT value FROM site_config WHERE key=?", discordgate.ConfigKey).Scan(&proof.raw); err != nil {
		return nil
	}
	var err error
	proof.policy, err = discordgate.Parse(proof.raw)
	if err != nil {
		return nil
	}
	guilds := proof.policy.ReferencedGuilds()
	proof.members = make(map[string]discordgate.Member, len(guilds))
	proof.profiles = make(map[string]GuildMember, len(guilds))

	// Keep a multi-server login within one provider timeout budget. One
	// unresponsive community cannot block a valid alternative indefinitely.
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var mu sync.Mutex
	lookup := func(id string) {
		member, err := memberFor(ctx, login, id)
		if err != nil {
			return
		}
		present := member.Roles != nil || member.Nick != "" || member.Avatar != ""
		var unknown []string
		if present && proof.policy.Enforcement == "enforce" && r.discordUnavailableRoles != nil {
			unknown = r.discordUnavailableRoles(id)
		}
		member.Avatar = dereference(discordGuildAvatarURL(id, login.Identity.ID, member.Avatar))
		mu.Lock()
		proof.members[id] = discordgate.Member{Present: present, Roles: member.Roles, UnknownRoles: unknown}
		if present {
			proof.profiles[id] = member
		}
		mu.Unlock()
	}
	if len(guilds) == 1 {
		lookup(guilds[0].ID)
		return proof
	}
	var workers sync.WaitGroup
	queue := make(chan string, len(guilds))
	for _, guild := range guilds {
		queue <- guild.ID
	}
	close(queue)
	for range min(len(guilds), 4) {
		workers.Go(func() {
			for id := range queue {
				if ctx.Err() != nil {
					return
				}
				lookup(id)
			}
		})
	}
	workers.Wait()
	return proof
}

// Prefer the first available server in the administrator's display order,
// regardless of which request finished first. Clear a stale nickname only
// when all relevant servers have confirmed absence.
func (proof *discordMembership) profile() (GuildMember, bool) {
	if proof == nil {
		return GuildMember{}, false
	}
	guilds := proof.policy.ReferencedGuilds()
	for _, g := range guilds {
		if member, ok := proof.profiles[g.ID]; ok {
			return member, true
		}
	}
	return GuildMember{}, len(proof.members) == len(guilds)
}

func (r *Runtime) reportMembership(ctx context.Context, userID int64, discordID string, proof *discordMembership) {
	if r.onDiscordVerified == nil || proof == nil || len(proof.members) == 0 {
		return
	}
	r.onDiscordVerified(ctx, userID, discordID, proof.raw, proof.policy.FilterMembers(proof.members), proof.started)
}

func (p *discordMembership) continuous() bool {
	if p == nil || p.policy.Enforcement != "enforce" {
		return false
	}
	for _, g := range p.policy.ReferencedGuilds() {
		if g.Mode != "login" {
			return true
		}
	}
	return false
}

func (r *Runtime) refreshExistingUser(ctx context.Context, userID int64, identity DiscordIdentity, proof *discordMembership) (string, int64, error) {
	token, expiry, err := r.refreshExistingSession(ctx, userID, identity, proof, false)
	if err != nil && !errors.Is(err, ErrGuildRoleMismatch) && !errors.Is(err, ErrProviderUnavailable) {
		return "", 0, err
	}
	r.reportMembership(ctx, userID, identity.ID, proof)
	if err == nil || !proof.continuous() || r.discordAccess == nil {
		return token, expiry, err
	}
	// Only issue a recovery session when the independent per-request check
	// already restricts this account. Recheck identity, policy, bans and
	// deletion markers in the new session transaction after that decision.
	switch r.discordAccess(ctx, userID) {
	case "frozen", "unavailable":
		return r.refreshExistingSession(ctx, userID, identity, proof, true)
	default:
		return "", 0, err
	}
}

func requireDiscordGateTx(ctx context.Context, tx *sql.Tx, policy string, proof *discordMembership, recovery bool) error {
	switch policy {
	case db.DiscordGatePolicyExempt:
		return nil
	case db.DiscordGatePolicyInherit:
		value, err := configTx(ctx, tx, "discord_registered_user_gate_exempt")
		if err != nil || value != "0" && value != "1" {
			return ErrProviderUnavailable
		}
		if value == "1" {
			return nil
		}
	case db.DiscordGatePolicyRequire:
	default:
		return ErrProviderUnavailable
	}
	if proof == nil {
		return ErrProviderUnavailable
	}
	raw, err := configTx(ctx, tx, discordgate.ConfigKey)
	if err != nil {
		return ErrProviderUnavailable
	}
	if recovery {
		if raw != proof.raw || !proof.continuous() {
			return ErrProviderUnavailable
		}
		return nil
	}
	live := proof.policy
	if raw != proof.raw {
		// A new role can be checked against a complete response from the
		// same server. A newly added server has no facts and stays unknown.
		live, err = discordgate.Parse(raw)
		if err != nil {
			return ErrProviderUnavailable
		}
	}
	switch live.Evaluate(proof.members) {
	case discordgate.Allow:
		return nil
	case discordgate.Deny:
		return ErrGuildRoleMismatch
	default:
		return ErrProviderUnavailable
	}
}
