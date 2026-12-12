package discordbot

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

type mockHTTP func(*http.Request) (*http.Response, error)

func (m mockHTTP) RoundTrip(req *http.Request) (*http.Response, error) { return m(req) }

func fakeResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func TestDiscordReadsOnlyRequestedResources(t *testing.T) {
	const token = "private-fixture"
	c := New(token)
	c.http.Transport = mockHTTP(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bot "+token || r.Header.Get("User-Agent") != userAgent {
			t.Fatal("unexpected bot authentication")
		}
		switch r.URL.String() {
		case apiBase + "/guilds/34/members/521":
			return fakeResponse(200, `{"roles":["123","456"],"user":{"id":"521","username":"unneeded"},"flags":{"new":true}}`), nil
		case apiBase + "/guilds/34/members/522":
			return fakeResponse(200, `{"roles":[]}`), nil
		case apiBase + "/guilds/34":
			return fakeResponse(200, `{"id":"34","name":"Friendly Discourse","roles":[{"id":"123","name":"Member"},{"id":"456","name":"Guest"}],"hashes":true}`), nil
		case apiBase + "/guilds/56":
			resp := fakeResponse(302, "")
			resp.Header.Set("Location", "https://discord.com/other")
			return resp, nil
		case apiBase + "/guilds/89":
			return nil, errors.New(token)
		default:
			t.Fatalf("unexpected endpoint %s", r.URL.Path)
			return nil, nil
		}
	})
	member, err := c.Member(t.Context(), "34", "521")
	if err != nil || !member.Present || !reflect.DeepEqual(member.Roles, []string{"123", "456"}) {
		t.Fatalf("member=%+v err=%v", member, err)
	}
	member, err = c.Member(t.Context(), "34", "522")
	if err != nil || !member.Present || len(member.Roles) != 0 {
		t.Fatalf("member with no roles=%+v err=%v", member, err)
	}
	g, err := c.Guild(t.Context(), "34")
	if err != nil || g.Name != "Friendly Discourse" || !reflect.DeepEqual(g.Roles, []Role{{"123", "Member"}, {"456", "Guest"}}) {
		t.Fatalf("guild=%+v err=%v", g, err)
	}
	for _, id := range []string{"34/roles", "34?", "56", "89"} {
		if _, err = c.Guild(t.Context(), id); err != ErrUnavailable {
			t.Fatalf("unexpected error for %q", id)
		}
	}
	if strings.Contains(fmt.Sprintf("%v %#v", c, c), token) {
		t.Fatal("credential appeared in diagnostics")
	}
}

func TestRemovalRequiresUnknownMember(t *testing.T) {
	for _, tt := range []struct {
		status int
		body   string
		absent bool
	}{
		{404, `{"code":10007}`, true},
		{404, `{"code":10004}`, false},
		{404, `{}`, false},
		{401, `{"code":10007}`, false},
		{403, `{"code":10007}`, false},
		{500, `{}`, false},
		{200, `{"roles":[],"user":{"id":"132"}}`, false},
		{200, `{"roles":null}`, false},
		{200, `{"roles":[""]}`, false},
		{200, `{"roles":[]}` + strings.Repeat(" ", maxResponse), false},
	} {
		c := New("fake")
		c.http.Transport = mockHTTP(func(*http.Request) (*http.Response, error) { return fakeResponse(tt.status, tt.body), nil })
		member, err := c.Member(t.Context(), "34", "521")
		if member.Present || tt.absent != (err == nil) {
			t.Fatalf("%d %.80s => %+v err=%v", tt.status, tt.body, member, err)
		}
	}
}

func TestRateLimitRespectsScopeAndDelay(t *testing.T) {
	for _, global := range []bool{false, true} {
		c := New("fake")
		requests := 0
		c.http.Transport = mockHTTP(func(*http.Request) (*http.Response, error) {
			requests++
			resp := fakeResponse(429, fmt.Sprintf(`{"retry_after":7.5,"global":%t}`, global))
			resp.Header.Set("Retry-After", "2")
			return resp, nil
		})
		for _, u := range []string{"42", "99"} {
			_, err := c.Member(t.Context(), "34", u)
			var wait *RetryError
			if !errors.Is(err, ErrUnavailable) || !errors.As(err, &wait) || wait.After < 7*time.Second {
				t.Fatalf("delay missing: %v", err)
			}
		}
		if requests != 1 {
			t.Fatal("request made during cooldown")
		}
		_, _ = c.Member(t.Context(), "35", "42")
		if global != (requests == 1) {
			t.Fatalf("scope mismatch: global=%t requests=%d", global, requests)
		}
	}
}
