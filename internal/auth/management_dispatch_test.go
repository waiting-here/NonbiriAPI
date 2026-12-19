package auth

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

func TestManagementEffectFailsClosed(t *testing.T) {
	for _, c := range []struct {
		method, path string
		effect       ManagementEffect
	}{
		{"GET", "/admin/api/site-config", ManagementRead},
		{"POST", "/admin/api/inactivity-policy/preview", ManagementRead},
		{"POST", "/admin/api/ai/driver/models", ManagementDiscovery},
		{"POST", "/api/steward/donations/{id}/keys/{keyId}/models/refresh", ManagementDiscovery},
		{"POST", "/admin/api/users/{id}/resources/status", ""},
		{"POST", "/api/steward/users/{id}/steward-permissions/status", ""},
		{"POST", "/admin/api/donations/{id}/pending-review/status", ""},
		{"POST", "/api/steward/donations/{id}/uses/{useId}/status", ""},
		{"POST", "/admin/api/donations/{id}/uses/{useId}/failure-streak-reset/status", ""},
		{"POST", "/api/steward/donations/{id}/uses/{useId}/rate-limit-release/status", ""},
		{"POST", "/admin/api/activities/config/status", ""},
		{"POST", "/admin/api/activities/thursday/next/status", ""},
		{"POST", "/admin/api/activities/thursday/{periodId}/resume/status", ""},
		{"POST", "/admin/api/activities/thursday/{periodId}/resume", ManagementWrite},
		{"GET", "/admin/api/management-operations/cleanup/{id}/status", ManagementRead},
		{"POST", "/admin/api/future/status", ManagementWrite},
		{"PATCH", "/admin/api/activities/config/status", ManagementWrite},
		{"POST", "/admin/api/future/preview", ManagementWrite},
		{"POST", "/admin/api/future/models/refresh", ManagementWrite},
		{"POST", "/admin/api/donations/{id}/review", ManagementWrite},
		{"POST", "/admin/api/ai/chat/plans/{id}/decision", ""},
		{"POST", "/api/steward/ai/chat/messages", ""},
		{"GET", "/api/automation/donations", ""},
		{"POST", "/admin/api/login", ""},
	} {
		if got := managementEffect(c.method, c.path); got != c.effect {
			t.Errorf("%s %s = %s want %s", c.method, c.path, got, c.effect)
		}
	}
}

func TestManagementStreamAndLargeReceiptsRemainExplicit(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	w := &managementResponse{header: make(http.Header), cancel: cancel}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Flush()
	if ctx.Err() != nil {
		t.Fatal("empty initial flush stopped before any event")
	}
	_, _ = w.Write([]byte("data: example\n\n"))
	w.Flush()
	raw, err := managementReceipt(w)
	if err != nil || ctx.Err() == nil || !strings.Contains(string(raw), `"stream_sample":true`) {
		t.Fatal(string(raw), err)
	}
	w = &managementResponse{header: make(http.Header)}
	w.WriteHeader(http.StatusAccepted)
	_, _ = w.Write([]byte(strings.Repeat("x", (1<<20)+1)))
	raw, err = managementReceipt(w)
	if err != nil || !strings.Contains(string(raw), `"status_code":202`) || !strings.Contains(string(raw), "body_omitted") || len(raw) > 1024 {
		t.Fatal("large receipt invented a failed submission", string(raw), err)
	}
}

func TestManagementDeviceLoginNeverSharesTheCode(t *testing.T) {
	for _, route := range []string{"GET /admin/api/ai/codex", "POST /admin/api/ai/codex/login", "POST /admin/api/ai/codex/cancel", "POST /admin/api/ai/codex/logout"} {
		w := &managementResponse{route: route, header: make(http.Header)}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"revision":"6","login":{"id":"attempt","state":"pending","user_code":"private-code","verification_url":"https://private.invalid"}}`))
		raw, err := managementReceipt(w)
		if err != nil || strings.Contains(string(raw), "private") || !strings.Contains(string(raw), `"id":"attempt"`) || !strings.Contains(string(raw), `"state":"pending"`) || !strings.Contains(string(raw), `"revision":"6"`) {
			t.Fatal(route, "unexpected connection receipt", err)
		}
	}
}

func TestManagementNumberedLogSearch(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	r := f.runtime
	raw, _, err := r.ensureAdminAndSession(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	admin, err := r.authenticate(t.Context(), raw, authz.ActorAdminSession, "")
	if err != nil {
		t.Fatal(err)
	}
	r.captureManagementRoute("GET", "/admin/api/logs", http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Prefer") == "respond-async" {
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"search_id":"fixture"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	for _, tc := range []struct {
		query map[string]string
		async bool
	}{
		{map[string]string{"page": "1", "page_size": "5"}, true},
		{map[string]string{"cursor": "next"}, false},
	} {
		input := ManagementRequest{Route: "GET /admin/api/logs", Query: tc.query}
		result, err := r.ExecuteManagement(t.Context(), admin.actor, false, input, ManagementRead, "fixture")
		if err != nil || strings.Contains(string(result), `"retry_after_seconds":3`) != tc.async ||
			strings.Contains(string(result), `"search_id":"fixture"`) != tc.async ||
			strings.Contains(string(result), `"status_code":200`) == tc.async {
			t.Fatal(tc.query, string(result), err)
		}
	}
}

func TestManagementRequestCannotChangeRouteOrHeaders(t *testing.T) {
	for _, value := range []string{"..", "../admin", "a/b", "a\\b", "a\r\nb", ""} {
		if _, err := managementHTTPRequest(context.Background(), ManagementRequest{Route: "GET /api/steward/donations/{id}", PathParams: map[string]string{"id": value}}); err == nil {
			t.Fatal("unsafe path", value)
		}
	}
	req, err := managementHTTPRequest(context.Background(), ManagementRequest{Route: "GET /admin/api/users/{id}", PathParams: map[string]string{"id": "123"}, Query: map[string]string{"q": "a&b"}})
	if err != nil || req.PathValue("id") != "123" || req.URL.Query().Get("q") != "a&b" || strings.Contains(req.URL.RawQuery, "q=a&b") {
		t.Fatal(req, err)
	}
}
