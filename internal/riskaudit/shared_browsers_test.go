package riskaudit

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
)

func (f *auditFixture) browser(user int64, digest string, issued, seen int64) {
	f.t.Helper()
	f.exec("INSERT INTO browser_associations VALUES(?,?,?,?,?,?)", user, digest, issued, issued, seen, issued+2592000)
}

func TestSharedBrowsersPaginationRetentionAndCurrentAccounts(t *testing.T) {
	f := newAuditFixture(t)
	a, b := f.user(1), f.user(1)
	for i := range 21 {
		for _, user := range []int64{a, b} {
			f.browser(user, fmt.Sprintf("%064x", i), f.now-100, f.now-int64(i))
		}
	}
	f.browser(a, strings.Repeat("a", 64), f.now-100, f.now)
	f.browser(f.admin, strings.Repeat("a", 64), f.now-100, f.now)
	for _, user := range []int64{a, b} {
		f.browser(user, strings.Repeat("b", 64), f.now-2592000, f.now-1)
	}
	actor := Actor{Admin: true, UserID: f.admin}
	first, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 10, BrowserGroupFilter{})
	if err != nil || len(first.Items) != 10 || first.TotalItems != "21" || first.TotalPages != "3" || !first.HasMore || first.Items[0].Users != 2 {
		t.Fatalf("page: %+v %v", first, err)
	}
	last, err := f.repository.SharedBrowsers(t.Context(), actor, 99, 10, BrowserGroupFilter{})
	if err != nil || len(last.Items) != 1 || last.Page != "3" || last.HasMore {
		t.Fatalf("last page: %+v %v", last, err)
	}
	result, err := f.repository.CleanupBatch(t.Context(), time.Unix(f.now, 0), 1)
	if err != nil || result.Deleted != 1 || !result.More {
		t.Fatal("bounded expiry", result, err)
	}
	result, err = f.repository.CleanupBatch(t.Context(), time.Unix(f.now, 0), 1)
	if err != nil || result.Deleted != 1 || result.More {
		t.Fatal("expiry completion", result, err)
	}
	f.exec("DELETE FROM users WHERE id=?", b)
	page, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 20, BrowserGroupFilter{})
	if err != nil || page.TotalItems != "0" || len(page.Items) != 0 {
		t.Fatal("deleted account remained in grouping", page, err)
	}
}

func TestSharedBrowsersPermissionsAndHTTPParameters(t *testing.T) {
	f := newAuditFixture(t)
	ctx := authz.WithStewardPermission(t.Context(), "risk.read")
	for _, level := range []int{1, 5, 6} {
		id := f.user(level)
		_, err := f.repository.SharedBrowsers(ctx, Actor{UserID: id}, 1, 20, BrowserGroupFilter{})
		if level == 1 && !errors.Is(err, ErrForbidden) {
			t.Fatal("ordinary user accessed associations", err)
		}
		if level > 1 {
			policy := authz.DefaultStewardPermissions(level)
			policy.Permissions["risk.read"] = true
			grants, _ := json.Marshal(policy.Permissions)
			limits, _ := json.Marshal(policy.Limits)
			f.exec("INSERT INTO steward_permissions(user_id,revision,permissions,limits,created_at,updated_at) VALUES(?,1,?,?,?,?)", id, string(grants), string(limits), f.now, f.now)
			if _, err = f.repository.SharedBrowsers(ctx, Actor{UserID: id}, 1, 20, BrowserGroupFilter{}); err != nil {
				t.Fatal("granted steward rejected", level, err)
			}
			policy.Permissions["risk.read"] = false
			grants, _ = json.Marshal(policy.Permissions)
			f.exec("UPDATE steward_permissions SET permissions=?,revision=2 WHERE user_id=?", string(grants), id)
			_, err = f.repository.SharedBrowsers(ctx, Actor{UserID: id}, 1, 20, BrowserGroupFilter{})
			if level == 5 && !errors.Is(err, authz.ErrPermissionDenied) || level == 6 && err != nil {
				t.Fatal("live steward grant semantics changed", level, err)
			}
		}
	}
	for _, query := range []string{"user_id=0", "user_id=1&user_id=2", "user_id=bad", "sort=unknown", "lookback_hours=7", "min_users=-1", "q=a&q=b", "page=0", "page_size=11", "page=1&page=2", "from=1", "page=%zz", "page=1;page_size=20"} {
		rec := httptest.NewRecorder()
		serveSharedBrowsers(f.repository, Actor{Admin: true, UserID: f.admin}, rec, httptest.NewRequest("GET", "/shared-browsers?"+query, nil))
		if rec.Code != 400 {
			t.Fatal("invalid query accepted", query, rec.Code)
		}
	}
	for _, size := range []string{"10", "20", "50", "100"} {
		rec := httptest.NewRecorder()
		serveSharedBrowsers(f.repository, Actor{Admin: true, UserID: f.admin}, rec, httptest.NewRequest("GET", "/shared-browsers?page_size="+size, nil))
		if rec.Code != 200 {
			t.Fatal("page size rejected", size, rec.Code)
		}
	}
}

func TestSharedBrowsersReadersDoNotBlockWriterAndCancellationReleases(t *testing.T) {
	f := newAuditFixture(t)
	a, b := f.user(1), f.user(1)
	for _, user := range []int64{a, b} {
		f.browser(user, strings.Repeat("c", 64), f.now-100, f.now)
	}
	actor := Actor{Admin: true, UserID: f.admin}
	dbtest.WithoutWriter(t, f.store.DB(), f.store.ReadDB(), func(ctx context.Context) {
		if _, err := f.repository.SharedBrowsers(ctx, actor, 1, 20, BrowserGroupFilter{}); err != nil {
			t.Fatal("audit read used writer", err)
		}
		if work, err := f.repository.CleanupBatch(ctx, time.Unix(f.now, 0), 100); err != nil || work.Processed != 0 {
			t.Fatal("idle retention used writer", work, err)
		}
	})
	gate := &pausedReadAuthority{FinalAuthorizer: f.authority, entered: make(chan struct{}), release: make(chan struct{})}
	f.repository.finalAuth = gate
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := f.repository.SharedBrowsers(ctx, actor, 1, 20, BrowserGroupFilter{}); done <- err }()
	select {
	case <-gate.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("reader did not authorize")
	}
	writeCtx, writeCancel := context.WithTimeout(t.Context(), time.Second)
	_, err := f.store.DB().ExecContext(writeCtx, "DELETE FROM browser_associations WHERE user_id=?", b)
	writeCancel()
	if err != nil {
		t.Fatal("reader blocked writer", err)
	}
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("cancel accepted")
		}
	case <-time.After(time.Second):
		t.Fatal("cancel stalled")
	}
	f.repository.finalAuth = f.authority
	if _, err = f.repository.SharedBrowsers(t.Context(), actor, 1, 20, BrowserGroupFilter{}); err != nil {
		t.Fatal("reader not reusable", err)
	}
}

func TestSharedBrowsersQueryPlans(t *testing.T) {
	f := newAuditFixture(t)
	for _, query := range []string{
		"SELECT last_seen FROM browser_associations WHERE user_id=1 AND browser_digest='x'",
		"SELECT rowid FROM browser_associations WHERE expires_at<=1 ORDER BY expires_at LIMIT 100",
		"SELECT user_id,first_seen,last_seen FROM browser_associations WHERE browser_digest='x' AND expires_at>1",
		"SELECT browser_digest FROM browser_associations WHERE user_id=1 ORDER BY last_seen DESC,browser_digest LIMIT -1 OFFSET 32",
	} {
		rows, err := f.store.ReadDB().Query("EXPLAIN QUERY PLAN " + query)
		if err != nil {
			t.Fatal(err)
		}
		var details []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err = rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			details = append(details, detail)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
		plan := strings.Join(details, "; ")
		t.Log(plan)
		if !strings.Contains(plan, "SEARCH") || strings.Contains(plan, "SCAN browser_associations") {
			t.Fatal("unbounded hot/retention query", plan)
		}
	}
}

func seedBrowserMembers(t *testing.T, f *auditFixture, count int) {
	t.Helper()
	f.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
INSERT INTO users(username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
SELECT 'browser-scale',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),?,? FROM n`, count, f.now, f.now)
}

func TestSharedBrowserMembersPaginationAndCurrentMembership(t *testing.T) {
	f := newAuditFixture(t)
	seedBrowserMembers(t, f, 103)
	digest := strings.Repeat("d", 64)
	f.exec(`INSERT INTO browser_associations SELECT id,?,?,?, ?,? FROM users WHERE username='browser-scale'`, digest, f.now-100, f.now-90, f.now-1, f.now-100+2592000)
	actor := Actor{Admin: true, UserID: f.admin}
	list, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 10, BrowserGroupFilter{})
	if err != nil || len(list.Items) != 1 || list.Items[0].Users != 103 || len(list.Items[0].Preview) != browserPreviewSize {
		t.Fatal("group summary", list, err)
	}
	first, err := f.repository.SharedBrowserMembers(t.Context(), actor, digest, 1, 100)
	if err != nil || len(first.Associations) != 100 || first.TotalItems != "103" || first.TotalPages != "2" {
		t.Fatal("member page", first, err)
	}
	last, err := f.repository.SharedBrowserMembers(t.Context(), actor, digest, 99, 100)
	if err != nil || last.Page != "2" || len(last.Associations) != 3 || first.Associations[99].UserID >= last.Associations[0].UserID {
		t.Fatal("members after 100 missing or unordered", last, err)
	}
	// The matched user is beyond both the initial member page and the bounded preview.
	hiddenID := last.Associations[len(last.Associations)-1].UserID
	matched, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 10, BrowserGroupFilter{Search: fmt.Sprint(hiddenID)})
	if err != nil || len(matched.Items) != 1 || matched.Items[0].Users != 103 || matched.Items[0].Preview[0].UserID != first.Associations[0].UserID {
		t.Fatal("search truncated to preview", matched, err)
	}

	if matched.Items[0].MemberPosition != 0 {
		t.Fatal("a name search must not claim to identify the member")
	}
	exact, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 10, BrowserGroupFilter{UserID: hiddenID})
	if err != nil || len(exact.Items) != 1 || exact.Items[0].MemberPosition != 103 {
		t.Fatal("member outside preview and first page", exact, err)
	}
	pageNumber := int64((exact.Items[0].MemberPosition-1)/20 + 1)
	placed, err := f.repository.SharedBrowserMembers(t.Context(), actor, digest, pageNumber, 20)
	if err != nil || placed.Page != "6" || len(placed.Associations) != 3 || placed.Associations[2].UserID != hiddenID {
		t.Fatal("did not land on the selected member", placed, err)
	}
	for i := 1; i < len(last.Associations); i++ {
		if last.Associations[i-1].UserID >= last.Associations[i].UserID {
			t.Fatal("unstable member ordering")
		}
	}
	ordinary := first.Associations[0].UserID
	if _, err = f.repository.SharedBrowserMembers(t.Context(), Actor{UserID: ordinary}, digest, 1, 10); !errors.Is(err, ErrForbidden) {
		t.Fatal("ordinary user opened known digest", err)
	}
	f.exec("DELETE FROM browser_associations WHERE user_id<>?", ordinary)
	if _, err = f.repository.SharedBrowserMembers(t.Context(), actor, digest, 1, 10); !errors.Is(err, ErrNotFound) {
		t.Fatal("singleton remains accessible", err)
	}
	if _, err = f.repository.SharedBrowserMembers(t.Context(), actor, strings.Repeat("e", 64), 1, 10); !errors.Is(err, ErrNotFound) {
		t.Fatal("unknown browser accepted", err)
	}
}

func TestSharedBrowsersScaleAndActualQueryPlans(t *testing.T) {
	f := newAuditFixture(t)
	actor := Actor{Admin: true, UserID: f.admin}
	large := strings.Repeat("f", 64)
	previous := 0
	for _, size := range []int{1000, 10000} {
		seedBrowserMembers(t, f, size-previous)
		f.exec(`INSERT INTO browser_associations SELECT id,printf('%064x',id/2),?,?,?,? FROM users u WHERE username='browser-scale' AND NOT EXISTS(SELECT 1 FROM browser_associations b WHERE b.user_id=u.id)`, f.now-100, f.now-100, f.now-1, f.now-100+2592000)
		started := time.Now()
		list, err := f.repository.SharedBrowsers(t.Context(), actor, 2, 20, BrowserGroupFilter{})
		elapsed := time.Since(started)
		if err != nil || list.TotalItems != fmt.Sprint(size/2) || len(list.Items) != 20 {
			t.Fatal("scale grouping", size, list.TotalItems, err)
		}
		t.Logf("associations=%d groups=%d authorized count+page+fully consumed summaries=%s", size, size/2, elapsed)
		f.exec(`INSERT INTO browser_associations SELECT id,?,?,?,?,? FROM users WHERE username='browser-scale'`, large, f.now-100, f.now-100, f.now-1, f.now-100+2592000)
		started = time.Now()
		members, err := f.repository.SharedBrowserMembers(t.Context(), actor, large, 2, 100)
		elapsed = time.Since(started)
		if err != nil || members.Users != size || len(members.Associations) != 100 {
			t.Fatal("large group", size, members.Users, err)
		}
		t.Logf("large_group_members=%d authorized count+member page fully consumed=%s", size, elapsed)
		f.exec("DELETE FROM browser_associations WHERE browser_digest=?", large)
		previous = size
	}
	groups, groupArgs := (BrowserGroupFilter{}).groups(f.now, true)
	groupsPage, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 100, BrowserGroupFilter{})
	if err != nil || len(groupsPage.Items) != 100 {
		t.Fatal("maximum preview page", err)
	}
	for _, group := range groupsPage.Items {
		if len(group.Preview) != 2 || group.Preview[0].UserID >= group.Preview[1].UserID {
			t.Fatal("mixed or unordered preview", group)
		}
	}
	preview, previewArgs := browserPreviewQuery(groupsPage.Items[:2], true, f.now)

	for _, probe := range []struct {
		query string
		args  []any
	}{
		{preview, previewArgs},
		{`SELECT COUNT(*) FROM (SELECT b.browser_digest` + groups + `)`, groupArgs},
		{`SELECT b.browser_digest,COUNT(*),MIN(b.first_seen),MAX(b.last_seen)` + groups + ` ORDER BY MAX(b.first_seen) DESC,b.browser_digest LIMIT ? OFFSET ?`, append(groupArgs, 20, 20)},
		{`SELECT COUNT(*),COALESCE(MIN(b.first_seen),0),COALESCE(MAX(b.last_seen),0)` + browserMembersSQL, []any{f.now, f.now, large}},
		{`SELECT b.user_id,b.first_seen,b.last_seen` + browserMembersSQL + ` ORDER BY b.user_id LIMIT ? OFFSET ?`, []any{f.now, f.now, large, 100, 100}},
	} {
		rows, err := f.store.ReadDB().Query("EXPLAIN QUERY PLAN "+probe.query, probe.args...)
		if err != nil {
			t.Fatal(err)
		}
		var plan []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err = rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			plan = append(plan, detail)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
		joined := strings.Join(plan, "; ")
		t.Log(joined)
		if probe.query == preview && (strings.Contains(joined, "SCAN b ") || strings.Count(joined, "SEARCH b USING COVERING INDEX idx_browser_associations_group (browser_digest=? AND expires_at>?)") != 2) {
			t.Fatal("preview read beyond page groups", joined)
		}
	}
}

func TestSharedBrowsersSortFilterAndProfileVisibility(t *testing.T) {
	f := newAuditFixture(t)
	a, b := strings.Repeat("a", 64), strings.Repeat("b", 64)
	a1, a2, b1, b2, b3 := f.user(1), f.user(1), f.user(1), f.user(1), f.user(1)
	f.exec("UPDATE users SET username=?,discord_id=? WHERE id=?", "Shared-prefix-One", "8877665501", a1)
	f.exec("UPDATE users SET username=?,discord_id=? WHERE id=?", "Shared-prefix-Two", "8877665502", b1)
	day := int64(86400)
	f.browser(a1, a, f.now-10*day, f.now)
	f.browser(a2, a, f.now-8*day, f.now-day)
	f.browser(b1, b, f.now-9*day, f.now-day)
	f.browser(b2, b, f.now-3*day, f.now-day)
	f.browser(b3, b, f.now-50, f.now-10)
	// Members of each actual group share a cookie issue time, independent of their join times.
	f.exec("UPDATE browser_associations SET issued_at=?,expires_at=?", f.now-15*day, f.now+15*day)

	admin := Actor{Admin: true, UserID: f.admin}
	get := func(actor Actor, filter BrowserGroupFilter) SharedBrowserPage {
		t.Helper()
		page, err := f.repository.SharedBrowsers(t.Context(), actor, 1, 10, filter)
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	for _, tc := range []struct {
		filter BrowserGroupFilter
		first  string
		total  string
	}{
		{BrowserGroupFilter{}, b, "2"},
		{BrowserGroupFilter{Sort: "active"}, a, "2"},
		{BrowserGroupFilter{Sort: "users"}, b, "2"},
		{BrowserGroupFilter{LookbackHours: 24}, b, "1"},
		{BrowserGroupFilter{LookbackHours: 168}, b, "1"},
		{BrowserGroupFilter{MinUsers: 3}, b, "1"},
		{BrowserGroupFilter{Search: "shared-prefix-"}, b, "2"},
		{BrowserGroupFilter{Search: "Shared-prefix-Two"}, b, "1"},
		{BrowserGroupFilter{Search: "8877665501"}, a, "1"},
		{BrowserGroupFilter{Search: fmt.Sprint(a1)}, a, "1"},
	} {
		page := get(admin, tc.filter)
		if !page.CanReadUsers || page.TotalItems != tc.total || len(page.Items) == 0 || page.Items[0].BrowserID != tc.first {
			t.Fatalf("filter %+v: %+v", tc.filter, page)
		}
		group := page.Items[0]
		if len(group.Preview) != group.Users || group.LastAdded != group.Preview[0].FirstSeen {
			t.Fatal(group)
		}
		if tc.first == b && (group.Preview[0].UserID != b3 || group.Preview[2].UserID != b1 || group.Preview[2].Username != "Shared-prefix-Two" || group.Preview[2].DiscordID != "8877665502") {
			t.Fatal(group)
		}
	}
	if get(admin, BrowserGroupFilter{Search: "88776655"}).TotalItems != "0" {
		t.Fatal("partial Discord ID matched")
	}
	steward := Actor{UserID: f.user(5)}
	policy := authz.DefaultStewardPermissions(5)
	policy.Permissions["risk.read"] = true
	policy.Permissions["users.read"] = false
	grants, _ := json.Marshal(policy.Permissions)
	limits, _ := json.Marshal(policy.Limits)
	f.exec("INSERT INTO steward_permissions(user_id,revision,permissions,limits,created_at,updated_at) VALUES(?,1,?,?,?,?)", steward.UserID, string(grants), string(limits), f.now, f.now)
	for _, q := range []string{"Shared-prefix-", "8877665501"} {
		if page := get(steward, BrowserGroupFilter{Search: q}); page.CanReadUsers || page.TotalItems != "0" {
			t.Fatal("private identity searchable", page)
		}
	}
	page := get(steward, BrowserGroupFilter{Search: fmt.Sprint(b1)})
	detail, err := f.repository.SharedBrowserMembers(t.Context(), steward, b, 1, 10)
	if err != nil || page.TotalItems != "1" || page.CanReadUsers || detail.CanReadUsers || detail.Users != 3 || page.Items[0].Users != 3 {
		t.Fatal(page, detail, err)
	}
	for _, member := range append(page.Items[0].Preview, detail.Associations...) {
		if member.Username != "" || member.DiscordID != "" {
			t.Fatal("private profile projected", member)
		}
	}
	policy.Permissions["users.read"] = true
	grants, _ = json.Marshal(policy.Permissions)
	f.exec("UPDATE steward_permissions SET permissions=?,revision=revision+1 WHERE user_id=?", string(grants), steward.UserID)
	if page := get(steward, BrowserGroupFilter{Search: "8877665502"}); !page.CanReadUsers || page.TotalItems != "1" || page.Items[0].Users != 3 {
		t.Fatal(page)
	}

	// Push both target groups off the unfiltered first page, then search by exact account ID.
	x, y := f.user(1), f.user(1)
	for n := range 12 {
		for _, user := range []int64{x, y} {
			f.browser(user, fmt.Sprintf("%064x", n), f.now-1, f.now)
		}
	}
	unfiltered := get(admin, BrowserGroupFilter{})
	if unfiltered.Items[0].BrowserID != fmt.Sprintf("%064x", 0) || unfiltered.Items[9].BrowserID != fmt.Sprintf("%064x", 9) {
		t.Fatal("stable ties", unfiltered)
	}
	if page := get(admin, BrowserGroupFilter{Search: fmt.Sprint(b1)}); page.TotalItems != "1" || page.Items[0].BrowserID != b || len(page.Items[0].Preview) != 3 {
		t.Fatal("search applied after pagination", page)
	}
}

func TestSharedBrowserAccountLinkDoesNotMatchDigitsInOtherNames(t *testing.T) {
	f := newAuditFixture(t)
	chosen, neighbor, other, another := f.user(1), f.user(1), f.user(1), f.user(1)
	id := fmt.Sprint(chosen)
	const label = "unrelated"
	f.exec("UPDATE users SET username=? WHERE id=?", label+id, other)
	f.exec("UPDATE users SET username=? WHERE id=?", "Harbor-neighbor", neighbor)
	a, b := strings.Repeat("a", 64), strings.Repeat("b", 64)
	f.browser(chosen, a, f.now-100, f.now-20)
	f.browser(neighbor, a, f.now-100, f.now-10)
	f.browser(f.user(1), a, f.now-100, f.now-8)
	f.browser(other, b, f.now-100, f.now-10)
	f.browser(another, b, f.now-100, f.now)
	query := func(filter string) SharedBrowserPage {
		t.Helper()
		rec := httptest.NewRecorder()
		serveSharedBrowsers(f.repository, Actor{Admin: true, UserID: f.admin}, rec, httptest.NewRequest("GET", "/shared-browsers?"+filter, nil))
		var page SharedBrowserPage
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &page) != nil {
			t.Fatal(filter, rec.Code, rec.Body.String())
		}
		return page
	}
	// A manual name search and a link from account details are different questions.
	if all := query("q=" + id); all.TotalItems != "2" {
		t.Fatalf("manual search %+v", all)
	}
	for _, filter := range []string{"user_id=" + id, "user_id=" + id + "&q=Harbor", "user_id=" + id + "&sort=active&lookback_hours=24&min_users=2"} {
		page := query(filter)
		if page.TotalItems != "1" || len(page.Items) != 1 || page.Items[0].BrowserID != a || len(page.Items[0].Preview) != 3 || page.Items[0].MemberPosition != 1 {
			t.Fatal(filter, page)
		}
	}
	if got := query("user_id=" + id + "&q=" + label); got.TotalItems != "0" {
		t.Fatal("unrelated group matched", got)
	}
	f.exec("DELETE FROM browser_associations WHERE user_id=?", chosen)
	if got := query("user_id=" + id); got.TotalItems != "0" {
		t.Fatal("removed account matched", got)
	}
}
