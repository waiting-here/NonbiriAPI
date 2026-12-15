package riskaudit

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

func liveResponse(t *testing.T, f *auditFixture, actor Actor, query string, status int, dst any) {
	t.Helper()
	ctx := authz.WithStewardPermission(t.Context(), "risk.read")
	request := httptest.NewRequestWithContext(ctx, "GET", "/risk/users?"+query, nil)
	response := httptest.NewRecorder()
	serve(f.repository, "users", actor, response, request)
	if response.Code != status || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s: status=%d want=%d", query, response.Code, status)
	}
	if dst != nil {
		if err := json.Unmarshal(response.Body.Bytes(), dst); err != nil {
			t.Fatal(err)
		}
	}
}

func TestLiveUsageMatchesPastEmptyBatches(t *testing.T) {
	f := newAuditFixture(t)
	admin := Actor{Admin: true, UserID: f.admin}
	reader := Actor{UserID: f.user(5)}
	policy := authz.DefaultStewardPermissions(5)
	for key := range policy.Permissions {
		policy.Permissions[key] = key == "risk.read"
	}
	grants, _ := json.Marshal(policy.Permissions)
	limits, _ := json.Marshal(policy.Limits)
	f.exec("INSERT INTO steward_permissions(user_id,revision,permissions,limits,created_at,updated_at) VALUES(?,1,?,?,?,?)", reader.UserID, string(grants), string(limits), f.now, f.now)
	var values []Minute
	var ids []int64
	for i := 1; i <= 201; i++ {
		id := f.user(1)
		ids = append(ids, id)
		count := 1
		if i == 201 {
			count = 5
		}
		for j := 0; j < count; j++ {
			at := f.now - 600 + int64(j)*60
			values = append(values, Minute{UserID: id, Epoch: "one", Kind: "total", Minute: at, RPMLimit: 10, RPMCommitted: 9, ConcurrencyLimit: 3, ConfigRevision: 1, UpdatedAt: at + 60})
		}
	}
	if err := f.repository.SaveMinutes(t.Context(), values, nil); err != nil {
		t.Fatal(err)
	}
	var original Page[UserSummary]
	liveResponse(t, f, admin, "limit=100&signal=any", 200, &original)
	if len(original.Items) != 0 || !original.HasMore || original.Scanned != 100 || original.Next != ids[99] {
		t.Fatalf("legacy page %+v", original)
	}
	for _, actor := range []Actor{admin, {UserID: f.user(6)}, reader} {
		var page Page[UserSummary]
		liveResponse(t, f, actor, "view=matches&limit=20&signal=any&kind=self", 200, &page)
		if len(page.Items) != 1 || page.Items[0].UserID != ids[200] || page.Items[0].RPMCommitted != 0 || !page.Items[0].RPMRisk || page.HasMore || page.Scanned != 201 || page.From != f.now-86400 || page.To != f.now {
			t.Fatalf("match after empty batches: %+v", page)
		}
		if actor == reader && page.Items[0].Username != "" {
			t.Fatal("read-only profile name")
		}
	}
	var none Page[UserSummary]
	liveResponse(t, f, reader, "view=matches&signal=concurrency", 200, &none)
	if none.HasMore || none.Items == nil || len(none.Items) != 0 || none.Scanned != 201 {
		t.Fatal("empty search", none)
	}
	var all Page[UserSummary]
	liveResponse(t, f, reader, "view=matches&limit=20", 200, &all)
	if len(all.Items) != 20 || !all.HasMore || all.Next != ids[19] || all.Scanned != 20 {
		t.Fatal("all users", all)
	}
	f.exec("DELETE FROM users WHERE id=?", ids[200])
	var deleted Page[UserSummary]
	liveResponse(t, f, reader, "view=matches&signal=any", 200, &deleted)
	if len(deleted.Items) != 0 || deleted.Scanned != 200 {
		t.Fatal("deleted user", deleted)
	}
	f.exec("DELETE FROM steward_permissions WHERE user_id=?", reader.UserID)
	liveResponse(t, f, reader, "view=matches&signal=any", 403, nil)
	var scans int
	if err := f.store.DB().QueryRow("SELECT COUNT(*) FROM risk_client_scans").Scan(&scans); err != nil || scans != 0 {
		t.Fatal("live reads created scans", err, scans)
	}
}

func TestLiveClientMatchesResumeWithinSameSecond(t *testing.T) {
	f := newAuditFixture(t)
	actor := Actor{Admin: true, UserID: f.admin}
	user := f.user(1)
	scanRuleFixture(t, f)
	add := func(label, kind, model string) int64 {
		return f.source(user, kind, "192.0.2.1", "direct_peer", label, model, "success", 0)
	}
	seedRiskEdgesSources(t, f, 200, user)
	add("Example/2", "self", "other")
	add("Example/3", "charity", "wanted")
	first := add("Example/4", "self", "wanted")
	add("Another/1", "self", "wanted")
	second := add("Example/5", "self", "wanted")
	const filters = "view=matches&signal=client&kind=self&model=wanted&limit=1"
	var page Page[SourceRequest]
	liveResponse(t, f, actor, filters, 200, &page)
	if !page.HasMore || len(page.Items) != 1 || page.Items[0].LogID != first || page.Items[0].MatchCount != 1 || len(page.Items[0].Matches) != 1 || page.Scanned != 203 || page.NextAt != f.now-300 || page.Watermark == "" {
		t.Fatal("first", page)
	}
	add("Example/6", "self", "wanted")
	next := fmt.Sprintf("%s&from=%d&to=%d&after=%d&after_at=%d&watermark=%s", filters, page.From, page.To, page.Next, page.NextAt, page.Watermark)
	var last Page[SourceRequest]
	liveResponse(t, f, actor, next, 200, &last)
	if len(last.Items) != 1 || last.Items[0].LogID != second || last.HasMore || last.Scanned != 2 || last.Watermark != page.Watermark {
		t.Fatal("last", last)
	}
	var none Page[SourceRequest]
	liveResponse(t, f, actor, "view=matches&signal=client&model=absent", 200, &none)
	if none.HasMore || none.Scanned != 206 || none.Items == nil || len(none.Items) != 0 {
		t.Fatal("no matches", none)
	}
	for _, invalid := range []string{
		"view=other", "view=matches&view=matches", "view=matches&signal=x", "view=matches&after_at=1",
		"view=matches&signal=client&after=1", "view=matches&signal=client&after_at=1", "signal=client&after_at=1",
		"view=matches&signal=client&after=2&after_at=" + strconv.FormatInt(f.now, 10),
		"view=matches&watermark=40", "view=matches&limit=101",
	} {
		liveResponse(t, f, actor, invalid, 400, nil)
	}
}

func TestLiveUsageOnlyPublishesWholeGroups(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	first, second := f.user(1), f.user(1)
	var values []Minute
	for _, user := range []int64{first, second} {
		for j := 0; j < 5; j++ {
			at := f.now - 660 + int64(j)*60
			values = append(values, Minute{UserID: user, Epoch: "two", Kind: "total", Minute: at, RPMLimit: 10, RPMCommitted: 9, ConcurrencyLimit: 3, ConfigRevision: 1, UpdatedAt: at + 60})
		}
	}
	if err := f.repository.SaveMinutes(ctx, values, nil); err != nil {
		t.Fatal(err)
	}
	tx, err := f.repository.begin(ctx, Actor{Admin: true, UserID: f.admin}, false)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	config, err := readConfig(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	read := func(after int64, limit int) Page[UserSummary] {
		t.Helper()
		w := Window{From: f.now - 3600, To: f.now, Limit: 20, After: after}
		page, err := liveUsers(ctx, tx, w, "any", config, nil, limit, time.Time{})
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	for _, limit := range []int{5, 7, 9} {
		page := read(0, limit)
		if !page.HasMore || page.Next != first || page.Scanned != 1 || len(page.Items) != 1 || page.Items[0].RPMCommitted != 45 {
			t.Fatal("split group", limit, page)
		}
		next := read(page.Next, limit)
		if next.HasMore || next.Scanned != 1 || len(next.Items) != 1 || next.Items[0].UserID != second || next.Items[0].RPMCommitted != 45 {
			t.Fatal("lost group", limit, next)
		}
	}
	page := read(0, 4)
	if page.HasMore || page.Coverage != "bounded_scan" || len(page.Items) != 0 || page.Scanned != 0 {
		t.Fatal("unreadable group", page)
	}
}

func TestLiveReviewUsesReadPoolAndRechecksRules(t *testing.T) {
	f := newAuditFixture(t)
	admin := Actor{Admin: true, UserID: f.admin}
	user := f.user(1)
	rule := scanRuleFixture(t, f)
	f.source(user, "self", "192.0.2.1", "direct_peer", "Example/1", "model", "success", 1)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	writer, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	w := Window{From: f.now - 3600, To: f.now, Limit: 20}
	for _, signal := range []string{"any", "client"} {
		if _, err := f.repository.liveMatches(ctx, admin, w, signal, 0); err != nil {
			t.Fatal("blocked behind writer", signal, err)
		}
	}
	if err := writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	const client = "view=matches&signal=client"
	var before, after Page[SourceRequest]
	liveResponse(t, f, admin, client, 200, &before)
	if before.Revision == "" || len(before.Items) != 1 || !before.Items[0].Dispatched {
		t.Fatal(before)
	}
	rule.Enabled = false
	if _, err = f.repository.PutRule(t.Context(), admin, rule, false); err != nil {
		t.Fatal(err)
	}
	liveResponse(t, f, admin, client, 200, &after)
	if before.Revision == after.Revision || after.Scanned != 0 || len(after.Items) != 0 || after.HasMore || after.Coverage != "no_rules" {
		t.Fatal("changed rules", after)
	}
	cancel()
	if _, err := f.repository.liveMatches(ctx, admin, w, "any", 0); err == nil {
		t.Fatal("cancelled read succeeded")
	}
}
