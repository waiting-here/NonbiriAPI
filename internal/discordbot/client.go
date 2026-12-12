// Package discordbot reads membership facts from Discord's v10 bot API.
// It never requests a member list or uses a user's OAuth credentials.
package discordbot

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	apiBase     = "https://discord.com/api/v10"
	userAgent   = "DiscordBot (https://github.com/waiting-here/NonbiriAPI, 1.6)"
	maxResponse = 2 << 20
)

type Member struct {
	Present bool     `json:"present"`
	Roles   []string `json:"roles"`
}

type Role struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Guild struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Roles []Role `json:"roles"`
}

// Any error means eligibility is unknown, including failed authentication,
// unreachable guilds and rate limits. Only a confirmed absence has no error.
var ErrUnavailable = errors.New("Discord bot unavailable")
var errUnknownMember = errors.New("unknown Discord member")

type RetryError struct{ After time.Duration }

func (e *RetryError) Error() string { return "Discord bot request deferred" }
func (e *RetryError) Unwrap() error { return ErrUnavailable }

type Client struct {
	token  string
	http   *http.Client
	dialer websocket.Dialer
	mu     sync.Mutex
	until  map[string]time.Time
}

func New(token string) *Client {
	return &Client{
		token: strings.TrimSpace(token),
		http: &http.Client{
			Timeout:       10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		dialer: websocket.Dialer{HandshakeTimeout: 10 * time.Second, Proxy: http.ProxyFromEnvironment},
		until:  make(map[string]time.Time),
	}
}

func (*Client) String() string   { return "discordbot.Client" }
func (*Client) GoString() string { return "discordbot.Client" }

// Snowflakes are canonical decimal strings. Only validated IDs enter URL paths.
func snowflake(id string) bool {
	n, err := strconv.ParseUint(id, 10, 64)
	return err == nil && n > 0 && id[0] != '0'
}

func validRoles(roles []string) bool {
	if roles == nil {
		return false
	}
	for _, r := range roles {
		if !snowflake(r) {
			return false
		}
	}
	return true
}

func (c *Client) Member(ctx context.Context, guildID, userID string) (Member, error) {
	if !snowflake(guildID) || !snowflake(userID) {
		return Member{}, ErrUnavailable
	}
	var out struct {
		Roles []string `json:"roles"`
		User  *struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	err := c.get(ctx, "members:"+guildID, "/guilds/"+guildID+"/members/"+userID, &out)
	if errors.Is(err, errUnknownMember) {
		return Member{}, nil
	}
	if err != nil {
		return Member{}, err
	}
	// 'user' is optional in a Guild Member. Its ID must agree when present.
	if !validRoles(out.Roles) || (out.User != nil && out.User.ID != userID) {
		return Member{}, ErrUnavailable
	}
	return Member{Present: true, Roles: out.Roles}, nil
}

func (c *Client) Guild(ctx context.Context, guildID string) (Guild, error) {
	if !snowflake(guildID) {
		return Guild{}, ErrUnavailable
	}
	var guild Guild
	if err := c.get(ctx, "guild:"+guildID, "/guilds/"+guildID, &guild); err != nil {
		return Guild{}, err
	}
	// The complete role set is also used to distinguish configuration
	// failures from a user losing a role.
	if guild.ID != guildID || guild.Roles == nil {
		return Guild{}, ErrUnavailable
	}
	for _, r := range guild.Roles {
		if !snowflake(r.ID) {
			return Guild{}, ErrUnavailable
		}
	}
	return guild, nil
}

func (c *Client) get(ctx context.Context, route, path string, out any) error {
	if c == nil || c.token == "" || c.http == nil {
		return ErrUnavailable
	}
	if err := c.cooldown(route); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiBase+path, nil)
	if err != nil {
		return ErrUnavailable
	}
	req.Header.Set("Authorization", "Bot "+c.token)
	req.Header.Set("User-Agent", userAgent)
	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrUnavailable
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil || len(raw) > maxResponse {
		return ErrUnavailable
	}
	if resp.Header.Get("X-RateLimit-Remaining") == "0" {
		c.pause(route, seconds(resp.Header.Get("X-RateLimit-Reset-After")))
	}
	switch resp.StatusCode {
	case http.StatusOK:
		if json.Unmarshal(raw, out) == nil {
			return nil
		}
	case http.StatusNotFound:
		var problem struct {
			Code int `json:"code"`
		}
		if json.Unmarshal(raw, &problem) == nil && problem.Code == 10007 && strings.HasPrefix(route, "members:") {
			return errUnknownMember
		}
	case http.StatusTooManyRequests:
		return c.rateLimit(route, resp.Header, raw)
	case http.StatusUnauthorized:
		c.pause("", time.Minute)
	case http.StatusForbidden:
		c.pause(route, time.Minute)
	}
	return ErrUnavailable
}

// The key is a route plus its Discord major parameter (guild), never a user ID.
// The empty key gates all requests using this token.
func (c *Client) cooldown(key string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	wait := max(time.Until(c.until[key]), time.Until(c.until[""]))
	if wait > 0 {
		return &RetryError{After: wait}
	}
	return nil
}

func (c *Client) pause(key string, delay time.Duration) {
	if delay <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	for k, t := range c.until {
		if !t.After(now) {
			delete(c.until, k)
		}
	}
	if t := now.Add(delay); t.After(c.until[key]) {
		c.until[key] = t
	}
}

func seconds(s string) time.Duration {
	v, err := time.ParseDuration(s + "s")
	if err != nil || v < 0 {
		return 0
	}
	return v
}

func (c *Client) rateLimit(route string, headers http.Header, raw []byte) error {
	var limit struct {
		Global bool        `json:"global"`
		After  json.Number `json:"retry_after"`
	}
	_ = json.Unmarshal(raw, &limit)
	if limit.Global || headers.Get("X-RateLimit-Global") == "true" || headers.Get("X-RateLimit-Scope") == "global" {
		route = ""
	}
	delay := max(seconds(headers.Get("Retry-After")), seconds(limit.After.String()), time.Second)
	c.pause(route, delay)
	return &RetryError{After: delay}
}
