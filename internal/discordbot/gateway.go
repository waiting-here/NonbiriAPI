package discordbot

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

// Event contains only the information needed by the eligibility checker.
// A member removal carries Present=false and no reason for the departure.
type Event struct {
	Kind    string
	GuildID string
	UserID  string
	RoleID  string
	Member  Member
	Roles   []Role
}

const (
	gatewayIntents    = 1<<0 | 1<<1 // GUILDS and GUILD_MEMBERS
	maxGatewayMessage = 8 << 20
)

var (
	lostSession = errors.New("Discord session expired")
	stopGateway = errors.New("Discord bot requires reconfiguration")
)

type session struct {
	id        string
	resumeURL string
	sequence  *int64
	connected bool
}

// Run maintains a single Discord Gateway session until cancellation or an
// unrecoverable configuration error. The callback receives events in order,
// including replayed changes before "connected". It should return promptly.
// A "gap" means changes could not be replayed and a fresh check is needed.
func (c *Client) Run(ctx context.Context, handle func(Event)) error {
	if c == nil || c.token == "" || handle == nil {
		return ErrUnavailable
	}
	var s session
	var missed int
	backoff := time.Second
	for ctx.Err() == nil {
		start := time.Now()
		err := c.connect(ctx, &s, handle)
		if s.connected {
			s.connected = false
			handle(Event{Kind: "disconnected"})
			missed = 0
		} else if s.id != "" {
			missed++
		}
		if ctx.Err() != nil {
			break
		}
		if errors.Is(err, stopGateway) {
			return ErrUnavailable
		}
		if errors.Is(err, lostSession) || missed >= 3 {
			s = session{}
			handle(Event{Kind: "gap"})
			missed = 0
		}
		if time.Since(start) > time.Minute {
			backoff = time.Second
		}
		delay := backoff + rand.N(time.Second)
		var retry *RetryError
		if errors.As(err, &retry) {
			delay = max(delay, retry.After)
		}
		backoff = min(2*backoff, 2*time.Minute)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
	return ctx.Err()
}

// Both discovery and resume URLs come from the remote service. Authenticate
// only on a secure Discord Gateway connection, with no redirects.
func gatewayURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "wss" || u.User != nil || u.Port() != "" && u.Port() != "443" {
		return "", ErrUnavailable
	}
	host := strings.ToLower(u.Hostname())
	if host != "gateway.discord.gg" && !(strings.HasPrefix(host, "gateway-") && strings.HasSuffix(host, ".discord.gg")) {
		return "", ErrUnavailable
	}
	q := u.Query()
	q.Set("v", "10")
	q.Set("encoding", "json")
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func (c *Client) discover(ctx context.Context) (string, error) {
	if err := c.cooldown("identify"); err != nil {
		return "", err
	}
	var info struct {
		URL   string `json:"url"`
		Limit struct {
			Remaining  *int  `json:"remaining"`
			ResetAfter int64 `json:"reset_after"`
		} `json:"session_start_limit"`
	}
	if err := c.get(ctx, "gateway", "/gateway/bot", &info); err != nil {
		return "", err
	}
	if info.Limit.Remaining != nil && *info.Limit.Remaining <= 0 {
		delay := time.Duration(info.Limit.ResetAfter) * time.Millisecond
		delay = max(delay, time.Minute)
		c.pause("identify", delay)
		return "", &RetryError{After: delay}
	}
	return gatewayURL(info.URL)
}

func (c *Client) connect(ctx context.Context, s *session, handle func(Event)) error {
	endpoint := s.resumeURL
	if s.id == "" {
		var err error
		endpoint, err = c.discover(ctx)
		if err != nil {
			return err
		}
	}
	conn, resp, err := c.dialer.DialContext(ctx, endpoint, http.Header{"User-Agent": {userAgent}})
	if err != nil {
		if resp != nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusTooManyRequests {
				return c.rateLimit("gateway", resp.Header, nil)
			}
		}
		return ErrUnavailable
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	return c.serve(ctx, conn, s, handle)
}

type packet struct {
	Op   int             `json:"op"`
	Data json.RawMessage `json:"d"`
	Type string          `json:"t"`
	Seq  *int64          `json:"s"`
}

func write(conn *websocket.Conn, op int, data any) error {
	if err := conn.SetWriteDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return ErrUnavailable
	}
	if err := conn.WriteJSON(map[string]any{"op": op, "d": data}); err != nil {
		return ErrUnavailable
	}
	return nil
}

func socketProblem(err error) error {
	var ce *websocket.CloseError
	if errors.As(err, &ce) {
		switch ce.Code {
		case 4004, 4010, 4011, 4012, 4013, 4014:
			return stopGateway
		case 4007, 4009:
			return lostSession
		case 4008:
			return &RetryError{After: time.Minute}
		}
	}
	return ErrUnavailable
}

// Keep one reader and a single writer. No event queue is retained after a
// disconnect. Resume uses the last sequence actually handed to the caller.
func (c *Client) serve(ctx context.Context, conn *websocket.Conn, s *session, handle func(Event)) error {
	conn.SetReadLimit(maxGatewayMessage)
	if err := conn.SetReadDeadline(time.Now().Add(12 * time.Second)); err != nil {
		return ErrUnavailable
	}
	var hello struct {
		Op   int `json:"op"`
		Data struct {
			Interval int64 `json:"heartbeat_interval"`
		} `json:"d"`
	}
	if err := conn.ReadJSON(&hello); err != nil {
		return socketProblem(err)
	}
	if hello.Op != 10 || hello.Data.Interval <= 0 || hello.Data.Interval > 300000 {
		return ErrUnavailable
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		return ErrUnavailable
	}
	interval := time.Duration(hello.Data.Interval) * time.Millisecond
	beat := time.NewTimer(rand.N(interval))
	defer beat.Stop()
	var err error
	if s.id == "" {
		c.pause("identify", 5*time.Second)
		err = write(conn, 2, map[string]any{
			"token": c.token, "intents": gatewayIntents,
			"properties": map[string]string{"os": runtime.GOOS, "browser": "NonbiriAPI", "device": "NonbiriAPI"},
		})
	} else {
		err = write(conn, 6, map[string]any{"token": c.token, "session_id": s.id, "seq": s.sequence})
	}
	if err != nil {
		return err
	}
	type received struct {
		p   packet
		err error
	}
	incoming := make(chan received)
	done := make(chan struct{})
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			var m received
			m.err = conn.ReadJSON(&m.p)
			select {
			case incoming <- m:
			case <-done:
				return
			}
			if m.err != nil {
				return
			}
		}
	}()
	defer func() {
		close(done)
		_ = conn.Close()
		<-stopped
	}()

	pending := false
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-beat.C:
			if pending || write(conn, 1, s.sequence) != nil {
				return ErrUnavailable
			}
			pending = true
			beat.Reset(interval)
		case msg := <-incoming:
			if msg.err != nil {
				return socketProblem(msg.err)
			}
			p := msg.p
			switch p.Op {
			case 0:
				if p.Seq == nil || p.Type == "" {
					return lostSession
				}
				if err := s.dispatch(p, handle); err != nil {
					return err
				}
				s.sequence = p.Seq
			case 1:
				if err := write(conn, 1, s.sequence); err != nil {
					return err
				}
				pending = true
				beat.Reset(interval)
			case 7:
				return ErrUnavailable
			case 9:
				var resumable bool
				if json.Unmarshal(p.Data, &resumable) != nil || !resumable {
					return lostSession
				}
				return ErrUnavailable
			case 11:
				pending = false
			}
		}
	}
}

func (s *session) dispatch(p packet, handle func(Event)) error {
	switch p.Type {
	case "READY":
		var ready struct {
			ID        string `json:"session_id"`
			ResumeURL string `json:"resume_gateway_url"`
		}
		if json.Unmarshal(p.Data, &ready) != nil || ready.ID == "" {
			return lostSession
		}
		endpoint, err := gatewayURL(ready.ResumeURL)
		if err != nil {
			return lostSession
		}
		s.id = ready.ID
		s.resumeURL = endpoint
		s.connected = true
		handle(Event{Kind: "connected"})
	case "RESUMED":
		s.connected = true
		handle(Event{Kind: "connected"})
	case "GUILD_MEMBER_ADD", "GUILD_MEMBER_UPDATE", "GUILD_MEMBER_REMOVE":
		var d struct {
			GuildID string `json:"guild_id"`
			User    struct {
				ID string `json:"id"`
			} `json:"user"`
			Roles []string `json:"roles"`
		}
		if json.Unmarshal(p.Data, &d) != nil || !snowflake(d.GuildID) || !snowflake(d.User.ID) {
			handle(Event{Kind: "gap"})
			return nil
		}
		e := Event{Kind: "member", GuildID: d.GuildID, UserID: d.User.ID}
		if p.Type != "GUILD_MEMBER_REMOVE" {
			if !validRoles(d.Roles) {
				handle(Event{Kind: "gap"})
				return nil
			}
			e.Member = Member{Present: true, Roles: d.Roles}
		}
		handle(e)
	case "GUILD_ROLE_DELETE":
		var d struct {
			GuildID string `json:"guild_id"`
			RoleID  string `json:"role_id"`
		}
		if json.Unmarshal(p.Data, &d) != nil || !snowflake(d.GuildID) || !snowflake(d.RoleID) {
			handle(Event{Kind: "gap"})
			return nil
		}
		handle(Event{Kind: "role_deleted", GuildID: d.GuildID, RoleID: d.RoleID})
	case "GUILD_CREATE", "GUILD_DELETE":
		// The CREATE payload can include a partial member list. Never use it
		// for access decisions or store it.
		var d struct {
			ID          string `json:"id"`
			Unavailable bool   `json:"unavailable"`
			Roles       []Role `json:"roles"`
		}
		if json.Unmarshal(p.Data, &d) != nil || !snowflake(d.ID) {
			handle(Event{Kind: "gap"})
			return nil
		}
		e := Event{Kind: "available", GuildID: d.ID, Roles: d.Roles}
		if p.Type == "GUILD_DELETE" || d.Unavailable {
			e.Kind = "unavailable"
		}
		handle(e)
	}
	return nil
}
