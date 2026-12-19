package adminusers

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func TestDirectoryExactFiltersUseIdentityIndexes(t *testing.T) {
	f := newAdminUsersFixture(t)
	tx, err := f.service.beginListRead(context.Background(), f.adminID)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, q := range []UserListQuery{{UserID: 42}, {DiscordID: "123456789012341234"}} {
		active, a := activeManagedAccountFilter(q, projectionConfig{}, adminUsersTestNow)
		deleted, d := deletedManagedAccountFilter(q)
		plan := endpointQueryPlan(t, tx, active+" UNION ALL "+deleted, append(a, d...))
		if !strings.Contains(plan, "SEARCH users ") || !strings.Contains(plan, "SEARCH admin_account_deletions ") {
			t.Errorf("missing exact identity lookup: %s", plan)
		}
	}
	for _, role := range []managementRole{roleAdmin, roleSteward} {
		selection, args := blacklistSelection(role, BlacklistQuery{DiscordID: "123456789012341234", Q: "reason"}, 0, "")
		count := endpointQueryPlan(t, tx, "SELECT COUNT(*) FROM ("+selection+")", args)
		query := blacklistPage(selection+blacklistOrder+" LIMIT 20", role)
		page := endpointQueryPlan(t, tx, query, args)
		if strings.Contains(count, "SCAN b") || strings.Contains(count, "blacklist_events") || strings.Contains(page, "SCAN b") || strings.Contains(page, "SCAN e") || !strings.Contains(page, "MATERIALIZE query_page") {
			t.Errorf("expected exact lookup before loading notes: count %s, page %s", count, page)
		}
		if (role == roleAdmin) != strings.Contains(page, "idx_blacklist_events_identity") {
			t.Errorf("unexpected event lookup: %s", page)
		}
	}
}

func TestDirectoryExactFiltersStayIntersections(t *testing.T) {
	f := newAdminUsersFixture(t)
	id := f.seedUser("same-name", false)
	const discord = "123456789012349876"
	if _, err := f.store.DB().Exec("UPDATE users SET discord_id=? WHERE id=?", discord, id); err != nil {
		t.Fatal(err)
	}
	seedDeletedAccount(t, f.store.DB(), 99999, discord, 1, 0, `{"user_id":"99999","discord_id":"`+discord+`","general_balance":"0"}`)
	second := f.seedUser("same-name-2", false)
	active, err := f.service.ListUsers(context.Background(), f.adminID, UserListQuery{DiscordID: discord, Limit: 1})
	if err != nil || len(active.Data) != 1 || active.Data[0].ID != strconv.FormatInt(id, 10) || active.NextCursor != nil {
		t.Fatalf("active lookup, second id %d: %v", second, err)
	}
	cursor, err := f.service.ListUsers(context.Background(), f.adminID, UserListQuery{Limit: 1})
	if err != nil || cursor.NextCursor == nil {
		t.Fatal("expected a cursor", err)
	}
	if _, err = f.service.ListUsers(context.Background(), f.adminID, UserListQuery{DiscordID: discord, Limit: 1, Cursor: *cursor.NextCursor}); err == nil {
		t.Fatal("accepted cursor for a different directory query")
	}
	no := false
	for _, tc := range []struct {
		id         int64
		discord, q string
		count      int
	}{
		{0, discord, "", 2},
		{id, discord, "same-name", 1},
		{99999, discord, "same-name", 0},
		{99999, discord, "9876", 1},
		{id, "123456789012349877", "same-name", 0},
		{99999, "123456789012349877", "", 0},
	} {
		query := UserListQuery{Q: tc.q, DiscordID: tc.discord, UserID: tc.id, IsBanned: &no, Level: 1, Page: &pagination.Request{Page: 1, Size: 20}}
		rows, err := f.service.listManagedAccounts(context.Background(), f.adminID, roleAdmin, query)
		if err != nil || len(rows.Data) != tc.count || rows.Pagination.TotalItems != strconv.Itoa(tc.count) {
			t.Fatalf("intersection %+v: %d entries, %v", tc, len(rows.Data), err)
		}
	}
}
