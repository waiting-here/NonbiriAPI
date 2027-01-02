package riskaudit

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

func assertNoScanIdentityCheckpoint(t *testing.T, f *auditFixture, id string) {
	t.Helper()
	var raw string
	if err := f.store.DB().QueryRow(`SELECT checkpoint_json FROM risk_client_scans WHERE id=?`, id).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal([]byte(raw), &fields); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pending_user", "after_user", "pending_ip", "after_ip", "source_at", "source_id", "ip_summary"} {
		if _, present := fields[name]; present {
			t.Fatalf("identity field %s retained in scan %s checkpoint", name, id)
		}
	}
	if _, present := fields["config"]; !present {
		t.Fatalf("scan %s lost its frozen configuration", id)
	}
}

func finishAggregateScan(t *testing.T, r *Repository) {
	t.Helper()
	for range 1000 {
		progressed, err := r.ProcessScanBatch(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if !progressed {
			return
		}
	}
	t.Fatal("aggregate scan did not finish")
}

func TestAggregateScansFilterAfterCandidatesAndResumeAcrossLargeIPGroup(t *testing.T) {
	f := newAuditFixture(t)
	ctx := context.Background()
	actor := Actor{Admin: true, UserID: f.admin}
	users := make([]int64, 0, 121)
	for index := range 121 {
		userID := f.user(1)
		users = append(users, userID)
		f.source(userID, "self", "192.0.2.44", "direct_peer", "Example/1", "model", "success", 0)
		if index == 120 {
			for minute := range 5 {
				at := (f.now-600)/60*60 + int64(minute)*60
				if err := f.repository.SaveMinutes(ctx, []Minute{{Epoch: "epoch", UserID: userID, Minute: at, Kind: "total", RPMCommitted: 9, RPMLimit: 10, ConcurrencyLimit: 10, ConfigRevision: 1, UpdatedAt: at + 60}}, nil); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	usersScan, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: "users_complete_scan_01", LookbackHours: 24, ScanKind: "users", Signal: "rpm"})
	if err != nil || usersScan.ScanKind != "users" {
		t.Fatal(usersScan, err)
	}
	finishAggregateScan(t, f.repository)
	result, err := f.repository.TaskResults(ctx, actor, usersScan.ID, 9, 20)
	if err != nil || result.TotalItems != "1" || result.Page != "1" || result.Scan.State != "completed" {
		t.Fatal(result, err)
	}
	rows := result.Items.([]UserSummary)
	if len(rows) != 1 || rows[0].UserID != users[120] || !rows[0].RPMRisk {
		t.Fatal(rows)
	}
	assertNoScanIdentityCheckpoint(t, f, usersScan.ID)
	// A second task shares the worker and must not publish a partial IP group.
	ipScan, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: "shared_ip_group_scan", LookbackHours: 24, ScanKind: "shared_ips"})
	if err != nil {
		t.Fatal(err)
	}
	for range 520 {
		f.source(users[0], "self", "192.0.2.44", "direct_peer", "Example/1", "model", "success", 0)
	}
	// The fixed source watermark excludes the later 520 calls.
	finishAggregateScan(t, f.repository)
	ipResult, err := f.repository.TaskResults(ctx, actor, ipScan.ID, 1, 20)
	if err != nil || ipResult.TotalItems != "1" {
		t.Fatal(ipResult, err)
	}
	ips := ipResult.Items.([]SharedIP)
	if len(ips) != 1 || ips[0].Users != 121 || ips[0].Requests != 121 {
		t.Fatal(ips)
	}
	assertNoScanIdentityCheckpoint(t, f, ipScan.ID)
	large, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: "shared_ip_large_group", LookbackHours: 24, ScanKind: "shared_ips"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.repository.ProcessScanBatch(ctx); err != nil {
		t.Fatal(err)
	}
	partial, err := f.repository.TaskResults(ctx, actor, large.ID, 1, 20)
	if err != nil || partial.TotalItems != "0" || partial.Scan.Scanned != ScanBatchSize {
		t.Fatal(partial, err)
	}
	var private, linked int
	if err = f.store.DB().QueryRow(`SELECT count(*) FROM risk_scan_results WHERE scan_id=? AND published=0`, large.ID).Scan(&private); err != nil || private != 1 {
		t.Fatal(private, err)
	}
	if err = f.store.DB().QueryRow(`SELECT count(*) FROM risk_scan_result_sources WHERE scan_id=?`, large.ID).Scan(&linked); err != nil || linked != ScanBatchSize {
		t.Fatal(linked, err)
	}
	finishAggregateScan(t, f.repository)
	complete, err := f.repository.TaskResults(ctx, actor, large.ID, 1, 20)
	if err != nil || complete.TotalItems != "1" || complete.Scan.State != "completed" || complete.Items.([]SharedIP)[0].Requests != 641 {
		t.Fatal(complete, err)
	}
	assertNoScanIdentityCheckpoint(t, f, large.ID)
}

func TestAggregateLinksRollbackAndStopAtTheCandidateLimit(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	a, b, c := f.user(1), f.user(1), f.user(1)
	actor := Actor{Admin: true, UserID: f.admin}
	ids := []int64{}
	for _, uid := range []int64{a, b, a, c, a, b, a} {
		ids = append(ids, f.source(uid, "self", "192.0.2.144", "direct_peer", "Example/1", "model", "success", 0))
	}
	create := func(token string) string {
		t.Helper()
		task, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: token, LookbackHours: 24, ScanKind: "shared_ips"})
		if err != nil {
			t.Fatal(err)
		}
		return task.ID
	}
	checkLinks := func(id string, sources, users int) {
		t.Helper()
		var n, u int
		err := f.store.DB().QueryRow(`SELECT
       (SELECT count(*) FROM risk_scan_result_sources WHERE scan_id=?1),
       (SELECT count(*) FROM risk_scan_result_users WHERE scan_id=?1)`, id).Scan(&n, &u)
		if err != nil || n != sources || u != users {
			t.Fatalf("links %d/%d, want %d/%d: %v", n, u, sources, users, err)
		}
	}
	id := create("retry_links_after_abort")
	f.exec(fmt.Sprintf(`CREATE TEMP TRIGGER stop_links BEFORE INSERT ON risk_scan_result_users
     WHEN NEW.user_id=%d BEGIN SELECT RAISE(ABORT,'stop links'); END`, c))
	if _, err := f.repository.ProcessScanBatch(ctx); err == nil || !strings.Contains(err.Error(), "stop links") {
		t.Fatal(err)
	}
	checkLinks(id, 0, 0)
	f.exec("DROP TRIGGER stop_links")
	finishAggregateScan(t, f.repository)
	checkLinks(id, len(ids), 3)
	result, err := f.repository.TaskResults(ctx, actor, id, 1, 20)
	if err != nil || result.TotalItems != "1" {
		t.Fatal(result.TotalItems, err)
	}
	ip := result.Items.([]SharedIP)[0]
	if ip.Users != 3 || ip.Requests != int64(len(ids)) {
		t.Fatal(ip)
	}
	// Items after the budget are present in the read batch only.
	id = create("limit_mid_link_group")
	f.exec("UPDATE risk_client_scans SET scanned=? WHERE id=?", MaxScanCandidates-5, id)
	f.exec(fmt.Sprintf(`CREATE TEMP TRIGGER past_limit BEFORE INSERT ON risk_scan_result_sources
     WHEN NEW.request_log_id>=%d BEGIN SELECT RAISE(ABORT,'past limit'); END`, ids[5]))
	finishAggregateScan(t, f.repository)
	checkLinks(id, 0, 0)
	result, err = f.repository.TaskResults(ctx, actor, id, 1, 20)
	if err != nil || result.Scan.State != "limited" || result.Scan.TruncatedReason != "candidate_limit" || result.Scan.Scanned != MaxScanCandidates || result.TotalItems != "0" {
		t.Fatal(result.Scan, err)
	}
}

func TestAggregatePendingContributorDeletionNeverPublishesStaleIP(t *testing.T) {
	f := newAuditFixture(t)
	ctx := context.Background()
	actor := Actor{Admin: true, UserID: f.admin}
	users := []int64{f.user(1), f.user(1), f.user(1)}
	for index := range 501 {
		f.source(users[index%len(users)], "self", "192.0.2.88", "direct_peer", "Example/1", "model", "failed", 0)
	}
	scan, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: "pending_source_delete", LookbackHours: 24, ScanKind: "shared_ips"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.repository.ProcessScanBatch(ctx); err != nil {
		t.Fatal(err)
	}
	var sourceID int64
	if err = f.store.DB().QueryRow(`SELECT request_log_id FROM risk_scan_result_sources WHERE scan_id=? LIMIT 1`, scan.ID).Scan(&sourceID); err != nil {
		t.Fatal(err)
	}
	f.exec(`DELETE FROM request_source_facts WHERE request_log_id=?`, sourceID)
	if _, err = f.repository.ProcessScanBatch(ctx); err != nil {
		t.Fatal(err)
	}
	result, err := f.repository.TaskResults(ctx, actor, scan.ID, 1, 20)
	if err != nil || result.TotalItems != "0" || !result.Scan.Changed || result.Scan.State != "failed" {
		t.Fatal(result, err)
	}
	assertNoScanIdentityCheckpoint(t, f, scan.ID)
}

func TestUnpublishedAggregateCursorIsClearedAfterSourceOrUserRetirement(t *testing.T) {
	for _, kind := range []string{"users", "shared_ips", "removed_source", "minute_only_user"} {
		t.Run(kind, func(t *testing.T) {
			f := newAuditFixture(t)
			ctx := context.Background()
			actor := Actor{Admin: true, UserID: f.admin}
			user := f.user(1)
			var sourceID int64
			input := ScanInput{RequestToken: "unpublished_cursor_" + kind, LookbackHours: 24, ScanKind: kind}
			if kind == "shared_ips" {
				sourceID = f.source(user, "self", "192.0.2.92", "direct_peer", "Example/1", "model", "success", 0)
			} else if kind == "users" || kind == "removed_source" {
				sourceID = f.source(user, "self", "192.0.2.93", "direct_peer", "Example/1", "model", "success", 0)
				input.ScanKind = "users"
				input.Signal = "rpm" // No published result for a healthy user.
			} else {
				input.ScanKind, input.Signal = "users", "rpm"
				minute := (f.now - 120) / 60 * 60
				if err := f.repository.SaveMinutes(ctx, []Minute{{Epoch: "epoch", UserID: user, Minute: minute, Kind: "total", RPMCommitted: 1, RPMLimit: 10, ConcurrencyLimit: 10, ConfigRevision: 1, UpdatedAt: minute + 60}}, nil); err != nil {
					t.Fatal(err)
				}
			}
			scan, err := f.repository.CreateScan(ctx, actor, input)
			if err != nil {
				t.Fatal(err)
			}
			if progress, err := f.repository.ProcessScanBatch(ctx); err != nil || !progress {
				t.Fatal(progress, err)
			}
			var before string
			if err := f.store.DB().QueryRow(`SELECT checkpoint_json FROM risk_client_scans WHERE id=?`, scan.ID).Scan(&before); err != nil || before == "" {
				t.Fatal(err)
			}
			var checkpoint map[string]any
			if err := json.Unmarshal([]byte(before), &checkpoint); err != nil {
				t.Fatal(err)
			}
			if kind == "shared_ips" && checkpoint["after_ip"] != "192.0.2.92" ||
				kind != "shared_ips" && checkpoint["after_user"] != float64(user) {
				t.Fatalf("expected no-result resume cursor for %s: %s", kind, before)
			}
			var published int
			if err := f.store.DB().QueryRow(`SELECT count(*) FROM risk_scan_results WHERE scan_id=?`, scan.ID).Scan(&published); err != nil || published != 0 {
				t.Fatalf("expected no linked result for %s: %d %v", kind, published, err)
			}
			if kind == "minute_only_user" {
				f.exec(`DELETE FROM users WHERE id=?`, user)
			} else if kind == "removed_source" {
				f.exec(`DELETE FROM request_source_facts WHERE request_log_id=?`, sourceID)
			} else {
				f.exec(`UPDATE request_source_facts SET user_id=NULL WHERE request_log_id=?`, sourceID)
			}
			var state, reason string
			var changed bool
			if kind == "users" || kind == "shared_ips" {
				if err := f.store.DB().QueryRow(`SELECT state,changed FROM risk_client_scans WHERE id=?`, scan.ID).Scan(&state, &changed); err != nil || state != "running" || changed {
					t.Fatalf("active projection clear retired facts: %s %t %v", state, changed, err)
				}
				return
			}
			if err := f.store.DB().QueryRow(`SELECT state,reason,changed FROM risk_client_scans WHERE id=?`, scan.ID).Scan(&state, &reason, &changed); err != nil || state != "failed" || reason != "source_changed" || !changed {
				t.Fatalf("retired unpublished group state=%s reason=%s changed=%t err=%v", state, reason, changed, err)
			}
			assertNoScanIdentityCheckpoint(t, f, scan.ID)
		})
	}
}

func TestCancelledAggregateScanClearsPrivateCheckpoint(t *testing.T) {
	f := newAuditFixture(t)
	ctx := context.Background()
	actor := Actor{Admin: true, UserID: f.admin}
	user := f.user(1)
	for range ScanBatchSize + 1 {
		f.source(user, "self", "192.0.2.94", "direct_peer", "Example/1", "model", "success", 0)
	}
	scan, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: "cancel_private_ip_group", LookbackHours: 24, ScanKind: "shared_ips"})
	if err != nil {
		t.Fatal(err)
	}
	if progress, err := f.repository.ProcessScanBatch(ctx); err != nil || !progress {
		t.Fatal(progress, err)
	}
	var before string
	if err = f.store.DB().QueryRow(`SELECT checkpoint_json FROM risk_client_scans WHERE id=?`, scan.ID).Scan(&before); err != nil || !json.Valid([]byte(before)) {
		t.Fatal(err)
	}
	var private map[string]any
	if err = json.Unmarshal([]byte(before), &private); err != nil || private["pending_ip"] != "192.0.2.94" {
		t.Fatalf("expected resumable pending group: %s %v", before, err)
	}
	cancelled, err := f.repository.CancelScan(ctx, actor, scan.ID)
	if err != nil || cancelled.State != "cancelled" {
		t.Fatal(cancelled, err)
	}
	assertNoScanIdentityCheckpoint(t, f, scan.ID)
}

func TestAggregatePendingRetentionAccountsForLinkedSources(t *testing.T) {
	f := newAuditFixture(t)
	ctx := context.Background()
	actor := Actor{Admin: true, UserID: f.admin}
	user := f.user(1)
	for range 501 {
		f.source(user, "self", "192.0.2.89", "direct_peer", "Example/1", "model", "failed", 0)
	}
	scan, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: "pending_retention_01", LookbackHours: 24, ScanKind: "shared_ips"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.repository.ProcessScanBatch(ctx); err != nil {
		t.Fatal(err)
	}
	f.now += int64(ScanLifetime / time.Second)
	processed := 0
	for batch := range 10 {
		result, err := f.repository.CleanupScans(ctx)
		if err != nil || result.Processed > 100 || result.Processed < 1 {
			t.Fatalf("batch %d: %+v %v", batch, result, err)
		}
		processed += result.Processed
		if !result.More {
			break
		}
	}
	var scans, sources int
	if err = f.store.DB().QueryRow(`SELECT count(*) FROM risk_client_scans WHERE id=?`, scan.ID).Scan(&scans); err != nil {
		t.Fatal(err)
	}
	if err = f.store.DB().QueryRow(`SELECT count(*) FROM risk_scan_result_sources WHERE scan_id=?`, scan.ID).Scan(&sources); err != nil || scans != 0 || sources != 0 || processed != 503 {
		t.Fatalf("retention scans=%d sources=%d processed=%d err=%v", scans, sources, processed, err)
	}
}

func TestUserSignalsInLiveAndBackgroundResults(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	reader := Actor{UserID: f.user(5)}
	policy := authz.DefaultStewardPermissions(0)
	policy.Permissions["risk.read"] = true
	policy.Permissions["users.read"] = false
	grants, _ := json.Marshal(policy.Permissions)
	limits, _ := json.Marshal(policy.Limits)
	f.exec(`INSERT INTO steward_permissions(user_id,revision,permissions,limits,created_at,updated_at) VALUES(?,1,?,?,?,?)`, reader.UserID, string(grants), string(limits), f.now, f.now)

	addUser := func(rpm, concurrency bool) int64 {
		t.Helper()
		id := f.user(1)
		var minutes []Minute
		for i := range 6 {
			at := (f.now-600)/60*60 + int64(i)*60
			m := Minute{Epoch: "epoch", UserID: id, Minute: at, Kind: "total", RPMLimit: 10, ConcurrencyLimit: 10, ConfigRevision: 1, UpdatedAt: at + 60}
			if rpm {
				m.RPMCommitted = 9
			}
			if concurrency && i > 0 {
				m.OccupancyMillis, m.Peak = 540000, 9
			}
			minutes = append(minutes, m)
		}
		if err := f.repository.SaveMinutes(ctx, minutes, nil); err != nil {
			t.Fatal(err)
		}
		return id
	}
	quiet := addUser(false, false)
	rpm := addUser(true, false)
	concurrency := addUser(false, true)
	both := addUser(true, true)
	f.exec("UPDATE users SET username='Hana' WHERE id=?", both)

	live := func(query string) Page[UserSummary] {
		t.Helper()
		out := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(authz.WithStewardPermission(ctx, "risk.read"), "GET", "/users?"+query, nil)
		serve(f.repository, "users", reader, out, req)
		var page Page[UserSummary]
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &page) != nil {
			t.Fatal(query, out.Code, out.Body.String())
		}
		return page
	}
	first := live("signal=any&limit=1")
	if first.Items == nil || len(first.Items) != 0 || !first.HasMore || first.Next != quiet || first.Scanned != 1 || first.Coverage != "candidate_page" {
		t.Fatalf("filtered page lost its candidate cursor: %+v", first)
	}
	matches := live(fmt.Sprintf("signal=any&after=%d", first.Next))
	if matches.Scanned != 3 || len(matches.Items) != 3 || matches.Items[0].UserID != rpm || matches.Items[1].UserID != concurrency || matches.Items[2].UserID != both {
		t.Fatalf("expected each matching account once: %+v", matches)
	}
	if last := matches.Items[2]; !last.RPMRisk || !last.ConcurrencyRisk || last.HighRPMMinutes != 6 || last.HighConcurrencyMinutes != 5 {
		t.Fatalf("missing independent signals: %+v", last)
	}
	if len(live("").Items) != 4 || !slices.Equal(live("signal=rpm").Items, []UserSummary{matches.Items[0], matches.Items[2]}) ||
		!slices.Equal(live("signal=concurrency").Items, matches.Items[1:]) {
		t.Fatal("unfiltered or single-signal results changed")
	}

	if matches.Items[2].Username != "" {
		t.Fatal("risk-only reader received a profile")
	}
	checkProfile := func(allowed bool, want string) []UserSummary {
		t.Helper()
		policy.Permissions["users.read"] = allowed
		grants, _ := json.Marshal(policy.Permissions)
		f.exec("UPDATE steward_permissions SET permissions=?, revision=revision+1 WHERE user_id=?", string(grants), reader.UserID)
		page := live("signal=any")
		view, err := f.repository.User(authz.WithStewardPermission(ctx, "risk.read"), reader, both, Window{})
		if err != nil || len(page.Items) != 3 || page.Items[2].Username != want || view.Summary.Username != want {
			t.Fatal(page, view.Summary, err)
		}
		return page.Items
	}
	visible := checkProfile(true, "Hana")
	admin := Actor{Admin: true, UserID: f.admin}
	out := httptest.NewRecorder()
	body := `{"request_token":"users_any_signal_scan","kind":"users","signal":"any","lookback_hours":24}`
	serveScans(f.repository, "scan_create_v2", admin, out, httptest.NewRequest("POST", "/scans", strings.NewReader(body)))
	var task ClientScan
	if out.Code != 202 || json.Unmarshal(out.Body.Bytes(), &task) != nil || task.Kind != "users" || task.Signal != "any" {
		t.Fatal(out.Code, out.Body.String())
	}
	finishAggregateScan(t, f.repository)
	result, err := f.repository.TaskResults(ctx, admin, task.ID, 1, 20)
	if err != nil || result.Scan.State != "completed" || result.Scan.Signal != "any" || result.Scan.Matched != 3 || !slices.Equal(result.Items.([]UserSummary), visible) {
		t.Fatal(result, err)
	}
	var stored int
	if err = f.store.DB().QueryRow("SELECT count(*) FROM risk_scan_results WHERE scan_id=? AND json_type(result_json, '$.username') IS NOT NULL", task.ID).Scan(&stored); err != nil || stored != 0 {
		t.Fatal("stored profile in scan", stored, err)
	}
	f.exec("UPDATE users SET username='Renamed' WHERE id=?", both)
	checkProfile(false, "")
	result, err = f.repository.TaskResults(ctx, admin, task.ID, 1, 20)
	if err != nil || result.Items.([]UserSummary)[2].Username != "Renamed" {
		t.Fatal("stale name in retained results", result, err)
	}
}

func TestClientScanRoutesKeepUserTasksSeparate(t *testing.T) {
	f := newAuditFixture(t)
	actor := Actor{Admin: true, UserID: f.admin}
	f.source(f.user(1), "self", "192.0.2.44", "direct_peer", "Example/1", "model", "success", 0)
	task, err := f.repository.CreateScan(t.Context(), actor, ScanInput{RequestToken: "aggregate_task_001", ScanKind: "users"})
	if err != nil || task.State != "queued" {
		t.Fatal(task, err)
	}
	for _, tc := range []struct{ action, method, body string }{
		{"scan_create", "POST", `{"request_token":"aggregate_task_002","scan_kind":"users"}`},
		{"scan_get", "GET", ""},
		{"scan_results", "GET", ""},
		{"scan_cancel", "POST", "{}"},
	} {
		req := httptest.NewRequest(tc.method, "/client-scans", strings.NewReader(tc.body))
		req.SetPathValue("id", task.ID)
		out := httptest.NewRecorder()
		serveScans(f.repository, tc.action, actor, out, req)
		if out.Code != 400 {
			t.Fatal(tc.action, out.Code, out.Body.String())
		}
	}
	tasks, err := f.repository.RecentTasks(t.Context(), actor)
	if err != nil || len(tasks) != 1 || tasks[0].ID != task.ID || tasks[0].State != "queued" {
		t.Fatal("client routes changed aggregate tasks", tasks, err)
	}
}

func TestTaskListIncludesAllRetainedTasksWhileLegacyListStaysBounded(t *testing.T) {
	f := newAuditFixture(t)
	ctx := context.Background()
	actor := Actor{Admin: true, UserID: f.admin}
	var clientIDs []string
	for _, kind := range []string{"client_hits", "users"} {
		for index := range 12 {
			f.now++
			scan, err := f.repository.CreateScan(ctx, actor, ScanInput{RequestToken: fmt.Sprintf("retained_%s_%02d", kind, index), LookbackHours: 24, ScanKind: kind})
			if err != nil {
				t.Fatal(err)
			}
			if kind == "client_hits" {
				clientIDs = append(clientIDs, scan.ID)
			}
		}
	}
	tasks, err := f.repository.RecentTasks(ctx, actor)
	if err != nil || len(tasks) != 24 {
		t.Fatalf("task list length=%d err=%v", len(tasks), err)
	}
	legacy, err := f.repository.RecentScans(ctx, actor)
	if err != nil || len(legacy) != 10 {
		t.Fatalf("legacy list length=%d err=%v", len(legacy), err)
	}
	for i, scan := range legacy {
		if scan.ScanKind != "client_hits" || scan.ID != clientIDs[len(clientIDs)-1-i] {
			t.Fatalf("wrong client scan at position %d: %+v", i, scan)
		}
	}
}
