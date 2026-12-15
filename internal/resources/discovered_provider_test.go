package resources

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestDiscoveredProviderCatalogAndSourcePages(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner := env.seedUser(t, "long-provider-owner")
	other := env.seedUser(t, "long-provider-other")
	eid := resourceTestID(t, env.createEndpoint(t, owner, resourceTestKey('a')).ID)
	kid := resourceTestID(t, env.createEndpointKey(t, owner, eid, resourceTestKey('b')).ID)
	prefix := strings.Repeat("供", 256)
	common := strings.Repeat("🐋", 511)
	models := []DiscoveredModel{
		{UpstreamModelID: common + "a", Provider: prefix + "甲"},
		{UpstreamModelID: common + "b", Provider: prefix + "乙"},
	}
	env.discovery.mu.Lock()
	env.discovery.result = DiscoveryClaimResult{Succeeded: true, Models: models}
	env.discovery.mu.Unlock()
	receipt, err := env.repository.RefreshDiscovery(t.Context(), owner, eid, kid, discoveryMutation(resourceTestKey('c'), eid, kid))
	if err != nil {
		t.Fatal(err)
	}
	waitForDiscoveryOperationState(t, env, receipt.Value.OperationID, "completed")
	view, err := env.repository.GetCatalog(t.Context(), owner, eid, kid, 100, "")
	if err != nil || len(view.AutomaticEntries) != 2 || view.AutomaticEntries[0].Provider != models[0].Provider || view.AutomaticEntries[1].Provider != models[1].Provider {
		t.Fatalf("cached catalog mismatch: %v", err)
	}
	var sourceID int64
	if err := env.store.DB().QueryRow("SELECT source_id FROM endpoint_key_discovery_sources WHERE endpoint_key_id=?", kid).Scan(&sourceID); err != nil {
		t.Fatal(err)
	}
	id := strconv.FormatInt(sourceID, 10)
	api := &httpAPI{repository: env.repository}
	path := "/api/discovery-sources/" + id + "/models"
	get := func(user int64, query string, status int) Page[DiscoverySourceModel] {
		t.Helper()
		response := resourceHTTPCall(t, api.listSourceModels, UserPrincipal{UserID: user}, "GET", path+query, "", "", map[string]string{"id": id})
		if response.Code != status {
			t.Fatalf("source list status=%d want=%d", response.Code, status)
		}
		var page Page[DiscoverySourceModel]
		if status == 200 {
			if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
		}
		return page
	}
	first := get(owner, "?limit=1", 200)
	if len(first.Data) != 1 || first.Data[0].Provider != models[1].Provider || first.NextCursor == nil {
		t.Fatal("first page lost provider or cursor")
	}
	next := get(owner, "?limit=1&cursor="+url.QueryEscape(*first.NextCursor), 200)
	if len(next.Data) != 1 || next.Data[0].Provider != models[0].Provider {
		t.Fatal("second page lost provider")
	}
	selected := get(owner, "?page=1&provider="+url.QueryEscape(models[1].Provider), 200)
	if len(selected.Data) != 1 || selected.Data[0].Provider != models[1].Provider || selected.Data[0].UpstreamModelID != common+"b" {
		t.Fatal("exact filter conflated providers")
	}
	name := url.QueryEscape(common + "b")
	for _, window := range []string{"?page=1", "?limit=1"} {
		exact := get(owner, window+"&q="+name, 200)
		if len(exact.Data) != 1 || exact.Data[0].Provider != models[1].Provider || exact.Data[0].UpstreamModelID != common+"b" {
			t.Fatal("a complete search must distinguish the final character")
		}
		get(owner, window+"&q="+name+"x", 400)
		get(other, window+"&q="+name, 404)
	}
	get(other, "?limit=1", 404)
	oversized := strings.Repeat("x", contract.OpenAIModelListBytes/2+1)
	if ValidDiscoveredModels([]DiscoveredModel{{UpstreamModelID: "a", Provider: oversized}, {UpstreamModelID: "b", Provider: oversized}}) {
		t.Fatal("accepted typed provider data exceeding the directory byte budget")
	}
}
