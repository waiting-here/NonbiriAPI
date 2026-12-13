package riskaudit

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClientRuleSearchAppliesBeforePagingAndHonorsCurrentActions(t *testing.T) {
	f := newAuditFixture(t)
	actor := Actor{Admin: true, UserID: f.admin}
	for i := 0; i < 21; i++ {
		rule := actionRule(fmt.Sprintf("Tool %02d", i))
		rule.EvidenceNote = "Companion"
		if _, err := f.repository.PutRule(t.Context(), actor, rule, true); err != nil {
			t.Fatal(err)
		}
	}
	current := actionRule("Companion Desktop")
	current.AutoBan = &AutoBan{Enabled: true}
	saved, err := f.repository.PutRule(t.Context(), actor, current, true)
	if err != nil {
		t.Fatal(err)
	}
	disabled := actionRule("Companion Mobile")
	disabled.AutoBan = &AutoBan{Enabled: true}
	disabled.Enabled = false
	if _, err = f.repository.PutRule(t.Context(), actor, disabled, true); err != nil {
		t.Fatal(err)
	}
	type result struct {
		Items    []Rule `json:"items"`
		Count    string `json:"total_items"`
		Changed  bool   `json:"changed"`
		Revision string `json:"revision"`
	}
	search := func(query string) result {
		t.Helper()
		rec := httptest.NewRecorder()
		serve(f.repository, "rules", actor, rec, httptest.NewRequest(http.MethodGet, "/client-rules?page=1&page_size=20&"+query, nil))
		var response result
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &response) != nil {
			t.Fatal(query, rec.Code, rec.Body.String())
		}
		return response
	}
	if all := search(""); len(all.Items) != 20 || all.Count != "23" {
		t.Fatal(all.Count)
	}
	if both := search("q=COMPANION"); len(both.Items) != 2 || both.Count != "2" {
		t.Fatal(both.Count)
	}
	for _, q := range []string{"q=" + saved.ID, "state=auto_ban", "q=companion&state=enabled"} {
		found := search(q)
		if len(found.Items) != 1 || found.Items[0].ID != saved.ID || found.Count != "1" {
			t.Fatal(q, found)
		}
	}
	if inactive := search("state=disabled"); inactive.Count != "1" || inactive.Items[0].Enabled {
		t.Fatal(inactive)
	}
	prev := search("state=auto_ban")
	if err = f.repository.DeleteRule(t.Context(), actor, saved.ID, saved.Revision); err != nil {
		t.Fatal(err)
	}
	if after := search("state=auto_ban&revision=" + prev.Revision); after.Count != "0" || !after.Changed {
		t.Fatal(after)
	}
	if deleted := search("q=" + saved.ID); len(deleted.Items) != 0 {
		t.Fatal(deleted)
	}
}
