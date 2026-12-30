package auth

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/host"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

func TestDenialGrantPaginatedCurrentReasonsAndCredentialIsolation(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	ctx := context.Background()
	discord := "123456789012345678"
	f.store.DB().Exec(`INSERT INTO discord_blacklist(discord_id,reason,created_at) VALUES(?,'Original manual reason 192.0.2.1',?)`, discord, authTestNow)
	for i := range 43 {
		if _, err := f.store.DB().Exec(`INSERT INTO discord_blacklist_events(discord_id,operation_key,actor_kind,reason_codes_json,safe_note,created_at) VALUES(?,?,'automatic','["deletion_penalty_evasion"]',?,?)`, discord, fmt.Sprintf("synthetic-operation-%d", i), fmt.Sprintf("Note %d\n完整理由", i), authTestNow+int64(i)); err != nil {
			t.Fatal(err)
		}
	}
	token, err := f.runtime.issueDenial(ctx, discord)
	if err != nil {
		t.Fatal(err)
	}
	grant := sessionCookie(DenialCookieName, token, denialCookiePath, true, 300, time.Unix(authTestNow+300, 0))
	var stored []byte
	if err = f.store.DB().QueryRow(`SELECT token_hash FROM auth_denial_grants`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256([]byte(token))
	if string(stored) != string(hash[:]) || strings.Contains(string(stored), token) {
		t.Fatal("unsafe lookup material")
	}
	next := ""
	total := 0
	for pageNo := range 3 {
		path := "https://user.example/api/auth/access-denied-reasons"
		if next != "" {
			path += "?cursor=" + next
		}
		response := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, path, "", []*http.Cookie{grant}, nil)
		var page DenialPage
		if err = json.Unmarshal(response.Body.Bytes(), &page); err != nil || response.Code != 200 || !page.Restricted || len(page.Items) > 20 || len(response.Body.Bytes()) > 128*1024 {
			t.Fatal(response.Code, response.Body.String(), err)
		}
		if response.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("cacheable denial")
		}
		if pageNo == 0 && page.Items[0].Reason != "Original manual reason [redacted]" {
			t.Fatal(page)
		}
		for _, item := range page.Items {
			if strings.Contains(item.Reason, "Note 0") {
				t.Fatal("first event duplicated")
			}
		}
		total += len(page.Items)
		next = page.NextCursor
	}
	if total != 43 || next != "" {
		t.Fatal(total, next)
	}
	anonymous := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons?discord_id="+discord, "", nil, nil)
	if anonymous.Code != 400 {
		t.Fatal(anonymous.Code)
	}
	session := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/session", "", []*http.Cookie{{Name: UserSessionCookieName, Value: token}}, nil)
	if session.Code != 401 {
		t.Fatal("grant gained session authority", session.Code)
	}
	var originalReason string
	if err = f.store.DB().QueryRow(`SELECT reason FROM discord_blacklist WHERE discord_id=?`, discord).Scan(&originalReason); err != nil || originalReason != "Original manual reason 192.0.2.1" {
		t.Fatal("stored blacklist reason changed", originalReason, err)
	}
	f.store.DB().Exec(`DELETE FROM discord_blacklist WHERE discord_id=?`, discord)
	current := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons", "", []*http.Cookie{grant}, nil)
	var page DenialPage
	if err = json.Unmarshal(current.Body.Bytes(), &page); err != nil || page.Restricted || len(page.Items) != 0 {
		t.Fatal(current.Code, current.Body.String(), err)
	}
	expired := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons", "", []*http.Cookie{grant}, nil)
	if expired.Code != 401 {
		t.Fatal("released grant remained usable", expired.Code)
	}
}

func TestDenialReadsLeaveNewerBrowserVerificationAlone(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	const discord = "111111111111111111"
	raw, err := f.runtime.issueDenial(context.Background(), discord)
	if err != nil {
		t.Fatal(err)
	}
	grant := []*http.Cookie{{Name: DenialCookieName, Value: raw}}
	read := func(want int, cookies []*http.Cookie) {
		t.Helper()
		r := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons", "", cookies, nil)
		if r.Code != want {
			t.Fatalf("read status %d, want %d", r.Code, want)
		}
		// A later verification can finish in another tab before these headers arrive.
		for _, c := range r.Result().Cookies() {
			if c.Name == DenialCookieName {
				t.Error("a read could replace a newer verification")
			}
		}
	}
	read(http.StatusUnauthorized, nil)
	read(http.StatusUnauthorized, []*http.Cookie{{Name: DenialCookieName, Value: "invalid"}})
	// A failed revocation must not report that the grant was retired.
	if _, err := f.store.DB().Exec(`CREATE TRIGGER refuse_denial_removal BEFORE DELETE ON auth_denial_grants BEGIN SELECT RAISE(ABORT, 'test failure'); END`); err != nil {
		t.Fatal(err)
	}
	read(http.StatusInternalServerError, grant)
	if _, err := f.store.DB().Exec(`DROP TRIGGER refuse_denial_removal`); err != nil {
		t.Fatal(err)
	}
	read(http.StatusOK, grant)
	read(http.StatusUnauthorized, grant)
}

func TestDenialPaginationRechecksCurrentDecisions(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	loginUser(t, f, "initial", "")
	const discord = "123456789012345678"
	const path = "https://user.example/api/auth/access-denied-reasons"
	write := func(q string, args ...any) {
		t.Helper()
		if _, err := f.store.DB().Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	write("UPDATE users SET discord_id=?,is_banned=1,banned_reason='Initial ban' WHERE discord_id='discord-1'", discord)
	write("INSERT INTO discord_blacklist(discord_id,reason,created_at) VALUES(?,'Initial decision',?)", discord, authTestNow)
	addNote := func(i int) {
		write("INSERT INTO discord_blacklist_events(discord_id,operation_key,actor_kind,reason_codes_json,safe_note,created_at) VALUES(?,?,'automatic','[]',?,?)", discord, fmt.Sprint(i), fmt.Sprint("Note ", i), authTestNow+int64(i))
	}
	for i := range 21 {
		addNote(i)
	}
	raw, err := f.runtime.issueDenial(context.Background(), discord)
	if err != nil {
		t.Fatal(err)
	}
	read := func(cursor string, want int) DenialPage {
		t.Helper()
		target := path
		if cursor != "" {
			target += "?cursor=" + cursor
		}
		r := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, target, "", []*http.Cookie{{Name: DenialCookieName, Value: raw}}, nil)
		if r.Code != want {
			t.Fatalf("read status %d, want %d", r.Code, want)
		}
		if want == http.StatusConflict && (!strings.Contains(r.Body.String(), "refresh_required") || strings.Contains(r.Body.String(), "Note ")) {
			t.Fatal("changed decision should request a refresh without disclosing any page")
		}
		var page DenialPage
		if err := json.Unmarshal(r.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		return page
	}

	first := read("", http.StatusOK)
	if first.NextCursor == "" || len(first.Items) != 20 || first.Items[19].Reason != "Note 18" {
		t.Fatal("missing initial page")
	}
	addNote(21)
	if next := read(first.NextCursor, http.StatusOK); len(next.Items) != 3 || next.Items[0].Reason != "Note 19" || next.Items[2].Reason != "Note 21" {
		t.Fatal("an appended note disrupted pagination")
	}
	write("UPDATE users SET banned_reason='Current ban' WHERE discord_id=?", discord)
	read(first.NextCursor, http.StatusConflict)
	current := read("", http.StatusOK)
	if current.NextCursor == "" || len(current.Items) == 0 || current.Items[0].Reason != "Current ban" {
		t.Fatal("first page did not reflect the change")
	}
	write("DELETE FROM discord_blacklist WHERE discord_id=?", discord)
	read(current.NextCursor, http.StatusConflict)
	if remaining := read("", http.StatusOK); len(remaining.Items) != 1 || remaining.Items[0].Kind != "ban" || remaining.NextCursor != "" {
		t.Fatal("withdrawn blacklist details were still present")
	}
	// A new entry can reuse the same visible text and creation second.
	write("INSERT INTO discord_blacklist(discord_id,reason,created_at) VALUES(?,'Initial decision',?)", discord, authTestNow)
	addNote(22)
	read(current.NextCursor, http.StatusConflict)
	write("DELETE FROM discord_blacklist WHERE discord_id=?", discord)
	write("UPDATE users SET is_banned=0,banned_reason='' WHERE discord_id=?", discord)
	if lifted := read(current.NextCursor, http.StatusOK); lifted.Restricted || len(lifted.Items) != 0 {
		t.Fatal("lifted restrictions were still present")
	}
	read("", http.StatusUnauthorized)
}

func TestDenialLongestRuleFactsFitBudgetWithoutLosingManualHistory(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	loginUser(t, f, "initial", "")
	discord := "123456789012345678"
	if _, err := f.store.DB().Exec(`UPDATE users SET discord_id=?,lang='en',is_banned=1 WHERE discord_id='discord-1'`, discord); err != nil {
		t.Fatal(err)
	}
	var user int64
	if err := f.store.DB().QueryRow(`SELECT id FROM users WHERE discord_id=?`, discord).Scan(&user); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	tx, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	reason := observability.AutomaticReason{Kind: "client_rules", SchemaVersion: 1, Params: json.RawMessage(`{}`), ManualText: "Peer 192.0.2.1 " + strings.Repeat("<", 4080) + "X"}
	for i := range 100 {
		reason.Rules = append(reason.Rules, observability.ReasonRuleLabel{RuleID: strings.Repeat("x", 26), Revision: int64(i + 1), Name: "Rule 203.0.113.9 " + strings.Repeat("<", 103)})
	}
	if err = observability.PutAutomaticReasonTx(ctx, tx, "user_ban", strconv.FormatInt(user, 10), reason); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	raw, err := f.runtime.issueDenial(ctx, discord)
	if err != nil {
		t.Fatal(err)
	}
	response := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons", "", []*http.Cookie{{Name: DenialCookieName, Value: raw}}, nil)
	var page DenialPage
	if err = json.Unmarshal(response.Body.Bytes(), &page); err != nil || response.Code != 200 || len(response.Body.Bytes()) > 128*1024 || len(page.Items) != 1 {
		t.Fatal(response.Code, len(response.Body.Bytes()), err)
	}
	item := page.Items[0]
	if item.Metadata == nil || len(item.Metadata.Rules) != 100 || item.Metadata.ManualText != "Peer [redacted] "+strings.Repeat("<", 4080)+"X" || item.Reason != "Client usage rules were matched." {
		t.Fatal("lost rule labels, English projection, or manual history")
	}
	if item.Metadata.Rules[0].Name != "Rule [redacted] "+strings.Repeat("<", 103) || strings.Contains(response.Body.String(), "203.0.113.9") {
		t.Fatal("rule label was not redacted")
	}
	storedTx, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer storedTx.Rollback()
	storedReason, err := observability.ReadAutomaticReasonTx(ctx, storedTx, "user_ban", strconv.FormatInt(user, 10))
	if err != nil || storedReason == nil || storedReason.ManualText != reason.ManualText || storedReason.Rules[0].Name != reason.Rules[0].Name {
		t.Fatal("stored rule evidence changed", err)
	}
	if strings.Contains(response.Body.String(), `"rule_id"`) || strings.Contains(response.Body.String(), `"revision"`) {
		t.Fatal("denial exposed management rule identifiers")
	}
}

func TestDenialCursorBoundToGrantExpiryAndLongReasonsBudget(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	discord := "123456789012345678"
	ctx := context.Background()
	if _, err := f.store.DB().Exec(`INSERT INTO discord_blacklist(discord_id,reason,created_at) VALUES(?,?,?)`, discord, strings.Repeat("<", 1999)+"X", authTestNow); err != nil {
		t.Fatal(err)
	}
	for i := range 25 {
		if _, err := f.store.DB().Exec(`INSERT INTO discord_blacklist_events(discord_id,operation_key,actor_kind,reason_codes_json,safe_note,created_at) VALUES(?,?,'automatic','["deletion_debt_evasion"]',?,?)`, discord, fmt.Sprint(i), strings.Repeat("<", 1999)+"X", authTestNow+int64(i)); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := f.runtime.issueDenial(ctx, discord)
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: DenialCookieName, Value: raw}
	response := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons", "", []*http.Cookie{cookie}, nil)
	var page DenialPage
	if err = json.Unmarshal(response.Body.Bytes(), &page); err != nil || response.Code != 200 || len(response.Body.Bytes()) > 128*1024 || page.NextCursor == "" || len(page.Items) >= 20 {
		t.Fatal(response.Code, len(response.Body.Bytes()), err)
	}
	// A valid grant can outlive a software update. An offset alone cannot
	// establish that the current reasons match an older page.
	var domain []byte
	if err := f.store.DB().QueryRow("SELECT cursor_domain FROM auth_denial_grants WHERE discord_id=?", discord).Scan(&domain); err != nil {
		t.Fatal(err)
	}
	old := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons?cursor="+denialCursor(domain, nil, 20), "", []*http.Cookie{cookie}, nil)
	if old.Code != http.StatusConflict || !strings.Contains(old.Body.String(), "refresh_required") {
		t.Fatal("expected a refresh for an earlier cursor format", old.Code)
	}
	other, err := f.runtime.issueDenial(ctx, discord)
	if err != nil {
		t.Fatal(err)
	}
	wrong := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons?cursor="+page.NextCursor, "", []*http.Cookie{{Name: DenialCookieName, Value: other}}, nil)
	if wrong.Code != 400 {
		t.Fatal("cursor escaped grant domain", wrong.Code)
	}
	f.clock.Add(5 * time.Minute)
	ended := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/auth/access-denied-reasons", "", []*http.Cookie{cookie}, nil)
	if ended.Code != 401 {
		t.Fatal(ended.Code)
	}
	if result, err := f.runtime.RetainSessionsAt(ctx, f.clock.Now().Unix(), 10, time.Now().Add(time.Second)); err != nil || result.Processed != 2 || result.More {
		t.Fatal(result, err)
	}
}
