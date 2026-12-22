package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

func TestCacheImpactMatchesOwnerSettingsAcrossTargetChanges(t *testing.T) {
	for _, kind := range []string{"ai-sdk-gateway-v3", "ai-sdk-gateway-v4"} {
		t.Run(kind, func(t *testing.T) {
			f := newModelHTTPFixture(t, nil, kind, func(http.ResponseWriter, *http.Request) { t.Error("preview sent an upstream request") })
			f.ensureUserSession(t)
			var endpoint, model int64
			if err := f.store.DB().QueryRow("SELECT id FROM endpoints WHERE user_id=?", f.userID).Scan(&endpoint); err != nil {
				t.Fatal(err)
			}
			if err := f.store.DB().QueryRow("SELECT id FROM models WHERE user_id=? AND model='self'", f.userID).Scan(&model); err != nil {
				t.Fatal(err)
			}
			parent := fmt.Sprintf("/api/endpoints/%d/request-adaptation", endpoint)
			child := fmt.Sprintf("/api/models/%d/request-adaptation", model)
			save := func(url, body, key string) {
				t.Helper()
				rec := testApplicationRequest(t, f.app.handler, "PUT", auditUserHost, url, body, f.userCookies, map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditUserHost, "Idempotency-Key": key})
				if rec.Code != 200 || strings.Contains(rec.Body.String(), "cache_impact") {
					t.Fatalf("unexpected receipt %d", rec.Code)
				}
			}
			wantDefault := ""
			check := func(url, modelName, mapping string) requestadaptation.CachePartitions {
				t.Helper()
				rec := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, url, "", f.userCookies, nil)
				var root struct {
					Impact *requestadaptation.CacheImpact `json:"cache_impact"`
				}
				if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &root) != nil || root.Impact == nil || len(root.Impact.Targets) != 1 {
					t.Fatalf("missing preview %d", rec.Code)
				}
				c := root.Impact.Targets[0]
				if c.Connector != kind || c.UpstreamModel != modelName || c.Mapping != mapping || c.Binding != 1 || c.Position != 1 || url == parent && c.Model != "provider/self" {
					t.Fatalf("wrong candidate %+v", c)
				}
				if url == child && strings.Contains(rec.Body.String(), "PRIVATE") {
					t.Fatal("leaked inherited value")
				}
				if url == child && (c.EndpointID != fmt.Sprint(endpoint) || c.EndpointDefault != wantDefault) {
					t.Fatalf("endpoint reference or cache default: %+v", c)
				}
				if url == parent && (c.EndpointID != "" || c.EndpointDefault != "") {
					t.Fatal("an endpoint hint is only for a personal model")
				}
				return c.Related
			}
			const first = "google/gemini-example"
			setGatewayFixtureUpstreamModel(t, f, first)
			if check(parent, first, "unsupported").DefaultsMode != requestadaptation.ModeInherit {
				t.Fatal("new model should inherit")
			}
			save(parent, `{"expected_revision":"0","body_defaults":{"mode":"replace","values":{"/cache_control":{"action":"replace","value":{"ttl":"5m","type":"ephemeral"}},"/other":{"action":"replace","value":{"field":"PRIVATE"},"sensitive_paths":["/field"]}}}}`, "endpointcacheimpact000001")
			wantDefault = "5m"
			if p := check(child, first, "unsupported"); !p.HasDefault || p.OtherDefaults != 1 {
				t.Fatalf("wrong defaults %+v", p)
			}
			save(child, `{"expected_revision":"0","body_defaults":{"mode":"replace","values":{}}}`, "personalmodelcacheimpact01")
			if p := check(parent, first, "unsupported"); p.DefaultsMode != requestadaptation.ModeReplace || p.HasDefault {
				t.Fatalf("empty replacement %+v", p)
			}
			const second = "anthropic/claude-opus-5.5"
			setGatewayFixtureUpstreamModel(t, f, second)
			check(parent, second, "supported")
			check(child, second, "supported")
			save(parent, `{"expected_revision":"1","body_defaults":{"mode":"replace","values":{"/cache_control":{"action":"replace","value":{"ttl":"1h","type":"ephemeral"},"sensitive_paths":["/ttl"]},"/other":{"action":"keep"}}}}`, "endpointcacheimpact000002")
			wantDefault = "protected"
			check(child, second, "supported")
			save(parent, `{"expected_revision":"2","body_defaults":{"mode":"replace","values":{"/cache_control":{"action":"replace","value":{"ttl":"1h","type":"ephemeral"},"sensitive_paths":[]},"/other":{"action":"keep"}}}}`, "endpointcacheimpact000003")
			wantDefault = "1h"
			check(child, second, "supported")
		})
	}
}
