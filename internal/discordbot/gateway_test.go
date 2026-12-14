package discordbot

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func loopback(t *testing.T, serve func(*websocket.Conn)) *Client {
	t.Helper()
	// Route every request through the test server, including the regional
	// resume URL. No Discord hostname is looked up.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("v") != "10" || r.URL.Query().Get("encoding") != "json" {
			t.Error("missing Gateway parameters")
		}
		u := websocket.Upgrader{}
		conn, err := u.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		serve(conn)
	}))
	t.Cleanup(srv.Close)
	c := New("test-token")
	c.dialer.Proxy = nil
	c.dialer.NetDialTLSContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}
	c.http.Transport = mockHTTP(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != apiBase+"/gateway/bot" {
			t.Error("unexpected discovery path")
		}
		return fakeResponse(200, `{"url":"wss://gateway.discord.gg/","session_start_limit":{"remaining":7}}`), nil
	})
	return c
}

func TestGatewayReconnectReplayAndGap(t *testing.T) {
	var connects atomic.Int32
	c := loopback(t, func(conn *websocket.Conn) {
		_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"op":10,"d":{"heartbeat_interval":45000}}`))
		var auth struct {
			Op int
			D  struct {
				Token     string
				Intents   int
				SessionID string `json:"session_id"`
				Seq       int
			}
		}
		if err := conn.ReadJSON(&auth); err != nil || auth.D.Token != "test-token" {
			t.Error("missing authentication")
			return
		}
		switch connects.Add(1) {
		case 1:
			if auth.Op != 2 || auth.D.Intents != 3 {
				t.Error("expected only GUILDS and GUILD_MEMBERS")
			}
			for _, frame := range []string{
				`{"op":0,"t":"READY","s":1,"d":{"session_id":"abc","resume_gateway_url":"wss://gateway-us-east1-b.discord.gg"}}`,
				`{"op":0,"t":"GUILD_CREATE","s":2,"d":{"id":"123","members":[{"user":{"id":"456"}}]}}`,
				`{"op":0,"t":"GUILD_MEMBER_UPDATE","s":3,"d":{"guild_id":"123","user":{"id":"42"},"roles":["57"],"extra":true}}`,
				`{"op":1}`,
			} {
				if err := conn.WriteMessage(websocket.TextMessage, []byte(frame)); err != nil {
					t.Error(err)
					return
				}
			}
			for {
				var hb struct {
					Op int
					D  int
				}
				if err := conn.ReadJSON(&hb); err != nil || hb.Op != 1 {
					t.Error("heartbeat missing")
					return
				}
				_ = conn.WriteJSON(map[string]int{"op": 11})
				if hb.D == 3 {
					break
				}
			}
			_ = conn.WriteJSON(map[string]int{"op": 7})
		case 2:
			if auth.Op != 6 || auth.D.SessionID != "abc" || auth.D.Seq != 3 {
				t.Error("invalid resume cursor")
			}
			for _, frame := range []string{
				`{"op":0,"t":"GUILD_MEMBER_REMOVE","s":4,"d":{"guild_id":"123","user":{"id":"42"}}}`,
				`{"op":0,"t":"RESUMED","s":5,"d":{}}`,
				`{"op":0,"t":"GUILD_ROLE_DELETE","s":6,"d":{"guild_id":"123","role_id":"57"}}`,
				`{"op":0,"t":"GUILD_DELETE","s":7,"d":{"id":"123","unavailable":true}}`,
				`{"op":9,"d":false}`,
			} {
				if err := conn.WriteMessage(websocket.TextMessage, []byte(frame)); err != nil {
					t.Error(err)
					return
				}
			}
		default:
			t.Error("unexpected reconnect")
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	var got []Event
	err := c.Run(ctx, func(e Event) {
		got = append(got, e)
		if e.Kind == "gap" {
			cancel()
		}
	})
	want := []Event{
		{Kind: "connected"}, {Kind: "available", GuildID: "123"},
		{Kind: "member", GuildID: "123", UserID: "42", Member: Member{Present: true, Roles: []string{"57"}}},
		{Kind: "disconnected"},
		{Kind: "member", GuildID: "123", UserID: "42"},
		{Kind: "connected"}, {Kind: "role_deleted", GuildID: "123", RoleID: "57"},
		{Kind: "unavailable", GuildID: "123"}, {Kind: "disconnected"}, {Kind: "gap"},
	}
	if !errors.Is(err, context.Canceled) || !reflect.DeepEqual(got, want) {
		t.Fatalf("events: %+v err=%v", got, err)
	}
}

func TestMissingHeartbeatAckClosesSocket(t *testing.T) {
	done := make(chan struct{})
	c := loopback(t, func(conn *websocket.Conn) {
		defer close(done)
		_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"op":10,"d":{"heartbeat_interval":50}}`))
		for _, expected := range []int{2, 1} {
			var msg struct{ Op int }
			if conn.ReadJSON(&msg) != nil || msg.Op != expected {
				t.Errorf("expected opcode %d", expected)
				return
			}
		}
		if _, _, err := conn.ReadMessage(); err == nil {
			t.Error("sent another heartbeat before ACK")
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if err := c.connect(ctx, &session{}, func(Event) {}); err != ErrUnavailable || ctx.Err() != nil {
		t.Fatalf("missing ACK not handled: %v context=%v", err, ctx.Err())
	}
	<-done
}

func TestGatewayFatalAndAbort(t *testing.T) {
	for _, denied := range []bool{false, true} {
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		done := make(chan struct{})
		c := loopback(t, func(conn *websocket.Conn) {
			defer close(done)
			if denied {
				_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(4014, "not allowed"))
			} else {
				cancel()
				_, _, _ = conn.ReadMessage()
			}
		})
		err := c.Run(ctx, func(Event) { t.Error("unexpected event") })
		cancel()
		<-done
		if (denied && err != ErrUnavailable) || (!denied && err != context.Canceled) {
			t.Fatalf("denied=%t err=%v", denied, err)
		}
	}
}

func TestGatewayDestinationAndIdentifyBudget(t *testing.T) {
	for _, s := range []string{"ws://gateway.discord.gg", "wss://gateway.discord.gg.evil.test/", "wss://x@gateway.discord.gg", "wss://other.discord.gg", "wss://gateway.discord.gg:8080"} {
		if _, err := gatewayURL(s); err == nil {
			t.Errorf("accepted %s", s)
		}
	}
	c := New("test-token")
	c.http.Transport = mockHTTP(func(*http.Request) (*http.Response, error) {
		return fakeResponse(200, `{"url":"wss://gateway.discord.gg/","session_start_limit":{"remaining":0,"reset_after":1728000}}`), nil
	})
	_, err := c.discover(t.Context())
	var wait *RetryError
	if !errors.As(err, &wait) || wait.After != 1728*time.Second {
		t.Fatalf("exhausted identify budget: %v", err)
	}
}

func TestGatewayIncompleteMemberIsUnknown(t *testing.T) {
	var got []string
	s := session{}
	for _, roles := range []string{"null", `[]`, `["34"]`} {
		d := strings.Replace(`{"guild_id":"24","user":{"id":"123"},"roles":ROLES}`, "ROLES", roles, 1)
		err := s.dispatch(packet{Type: "GUILD_MEMBER_ADD", Data: []byte(d)}, func(e Event) {
			got = append(got, e.Kind)
			if e.Kind == "member" && !e.Member.Present {
				t.Error("false removal")
			}
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if !reflect.DeepEqual(got, []string{"gap", "member", "member"}) {
		t.Fatalf("unexpected %v", got)
	}
}
