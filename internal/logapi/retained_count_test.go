package logapi

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func TestManagementLogRetentionCountBoundaries(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	f.addAdminReader(t)
	db := f.store.DB()
	discord := "18446744073709551615"
	owner := seedLifecycleLogUser(t, db, discord, false)
	other := seedLifecycleLogUser(t, db, "18446744073709551614", false)
	const cutoff = int64(1_800_000_200)
	f.repo.now = func() time.Time { return time.Unix(cutoff+requestLogRetentionSeconds, 0) }
	last := &pagination.Request{Page: 99, Size: 10}
	ctx := t.Context()
	empty, err := f.repo.ListAdmin(ctx, ListFilter{Page: last})
	if err != nil {
		t.Fatal(err)
	}
	requireLogPagination(t, empty.Pagination, 1, 10, 0)

	// The seed completes by cutoff-97. Exercise both sides of the
	// bounded expiry probe without advancing the clock.
	seedOperationScale(t, db, 1, 1023, owner, false)
	insertLifecycleRequestLog(t, db, logOpaqueID("req_", 7001), owner, nil, nil, nil, cutoff-80, nil, 0, 0)
	insertLifecycleRequestLog(t, db, logOpaqueID("req_", 7002), owner, "success", 200, nil, cutoff-50, cutoff+1, 51, 0, RouteCharityChat)
	insertLifecycleRequestLog(t, db, logOpaqueID("req_", 7003), other, "success", 200, nil, cutoff, cutoff+1, 1, 0, RouteOpenAIEmbeddings)
	insertLifecycleRequestLog(t, db, logOpaqueID("req_", 7004), owner, "cancelled", nil, nil, cutoff-1, cutoff+1, 2, 0, RouteCharityEmbeddings)
	for i := range 10 {
		if i%2 == 0 {
			insertLifecycleRequestLog(t, db, logOpaqueID("req_", uint64(7010+i)), other, "failed", 502, "upstream", cutoff+1, cutoff+2, 1, 0, RouteCharityChat)
			continue
		}
		insertLifecycleRequestLog(t, db, logOpaqueID("req_", uint64(7010+i)), other, "success", 200, nil, cutoff+1, cutoff+2, 1, 0)
	}
	from := cutoff + 1
	for _, expired := range []int{1023, 1024} {
		if expired == 1024 {
			insertLifecycleRequestLog(t, db, logOpaqueID("req_", 7020), owner, "failed", 502, "upstream", cutoff, cutoff, 0, 0)
		}
		for _, tc := range []struct {
			filter      ListFilter
			total, self int64
		}{
			{ListFilter{}, 14, 3},
			{ListFilter{UserID: &owner}, 3, 0},
			{ListFilter{DiscordID: &discord}, 3, 0},
			{ListFilter{UserID: &other}, 11, 0},
			{ListFilter{DiscordID: ptrLogText("18446744073709551614")}, 11, 0},
			{ListFilter{UserID: &owner, From: &from}, 0, 0},
			{ListFilter{DiscordID: &discord, Outcome: "success"}, 1, 0},
			{ListFilter{DiscordID: &discord, UserID: &other}, 0, 0},
			{ListFilter{UserID: ptrLogInt64(9007199254740993)}, 0, 0},
			{ListFilter{DiscordID: ptrLogText("18446744073709551613")}, 0, 0},
			{ListFilter{Operation: "chat_completions"}, 12, 2},
			{ListFilter{Operation: "embeddings"}, 2, 1},
			{ListFilter{Operation: "responses"}, 0, 0},
			{ListFilter{Operation: "chat_completions", From: &from}, 10, 0},
			{ListFilter{Operation: "chat_completions", Outcome: "success"}, 6, 1},
			{ListFilter{Operation: "chat_completions", Outcome: "failed"}, 5, 0},
			{ListFilter{Operation: "chat_completions", Outcome: "success", From: &from}, 5, 0},
			{ListFilter{Operation: "embeddings", Outcome: "success"}, 1, 0},
			{ListFilter{Operation: "embeddings", Outcome: "failed"}, 0, 0},
			{ListFilter{Operation: "embeddings", Outcome: "cancelled"}, 1, 1},
			{ListFilter{Operation: "embeddings", Outcome: "cancelled", From: &from}, 0, 0},
			{ListFilter{Operation: "chat_completions", Outcome: "cancelled"}, 0, 0},
		} {
			filter := tc.filter
			filter.Page = last
			admin, err := f.repo.ListAdmin(ctx, filter)
			if err != nil {
				t.Fatal(err)
			}
			steward, err := f.repo.ListSteward(ctx, owner, filter, allowLogStewardRead{})
			if err != nil {
				t.Fatal(err)
			}
			page := max(1, (tc.total+9)/10)
			requireLogPagination(t, admin.Pagination, page, 10, tc.total)
			requireLogPagination(t, steward.Pagination, page, 10, tc.total)
			requireManagementLogEqual(t, admin, steward)
			if int64(len(admin.Data)) != tc.total-10*(page-1) {
				t.Fatalf("expired=%d filter=%+v length=%d", expired, filter, len(admin.Data))
			}
			user, err := f.repo.ListUser(ctx, owner, filter)
			if filter.UserID != nil || filter.DiscordID != nil {
				if !errors.Is(err, ErrInvalid) {
					t.Fatalf("personal logs accepted origin filter %+v: %v", filter, err)
				}
				continue
			}
			if err != nil {
				t.Fatal(err)
			}
			requireLogPagination(t, user.Pagination, 1, 10, tc.self)
			if int64(len(user.Data)) != tc.self {
				t.Fatalf("expired=%d filter=%+v personal length=%d", expired, filter, len(user.Data))
			}
		}
	}
}

func TestManagementLogCountUsesOrderedRanges(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	db := f.store.ReadDB()
	for _, tc := range []struct {
		filter ListFilter
		index  string
	}{
		{ListFilter{}, "idx_request_logs_retention"},
		{ListFilter{Operation: "chat_completions"}, "idx_request_logs_operation_started"},
	} {
		where, args, err := listPredicates(t.Context(), db, logSearchScope{role: "admin"}, 1800000000, tc.filter, listCursor{})
		if err != nil {
			t.Fatal(err)
		}
		query := logListCountSQL(where)
		plan := charityQueryPlan(t, db, query, args)
		if strings.Count(plan, "SEARCH") < 2 || strings.Count(plan, tc.index) < 2 || strings.Contains(plan, "TEMP B-TREE") {
			t.Fatal(plan)
		}
		assertOperationQueryDoesNotReadTable(t, db, query, args)
	}
}

func TestOriginLogCountUsesOrderedRanges(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	db := f.store.ReadDB()
	for _, tc := range []struct {
		filter ListFilter
		index  string
	}{
		{ListFilter{UserID: ptrLogInt64(7)}, "idx_request_logs_origin_user"},
		{ListFilter{DiscordID: ptrLogText("18446744073709551615")}, "idx_request_logs_origin_discord"},
	} {
		where, args, err := listPredicates(t.Context(), db, logSearchScope{role: "admin"}, 1800000000, tc.filter, listCursor{})
		if err != nil {
			t.Fatal(err)
		}
		plan := charityQueryPlan(t, db, logListCountSQL(where), args)
		if strings.Count(plan, tc.index) != 2 || !strings.Contains(plan, "COVERING INDEX "+tc.index) ||
			!strings.Contains(plan, "started_at>?") || !strings.Contains(plan, "started_at<?") ||
			strings.Contains(plan, "TEMP B-TREE") {
			t.Fatal(plan)
		}
	}
}

func TestOperationResultCountUsesBothCoveringIndexes(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	db := f.store.ReadDB()
	for _, outcome := range []string{"failed", "success", "cancelled"} {
		filter := ListFilter{Operation: "embeddings", Outcome: outcome}
		where, args, err := listPredicates(t.Context(), db, logSearchScope{role: "admin"}, 1800000000, filter, listCursor{})
		if err != nil {
			t.Fatal(err)
		}
		query := logListCountSQL(where)
		plan := charityQueryPlan(t, db, query, args)
		if !strings.Contains(plan, "idx_request_logs_operation_started") || !strings.Contains(plan, "idx_request_logs_started") ||
			strings.Contains(plan, "SCAN ") || strings.Contains(plan, "TEMP B-TREE") {
			t.Fatal(plan)
		}
		assertOperationQueryDoesNotReadTable(t, db, query, args)
	}
}

func TestManagementLogCountAndIDsShareSnapshot(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	f.addAdminReader(t)
	db := f.store.DB()
	discord := "18446744073709551615"
	owner := seedLifecycleLogUser(t, db, discord, false)
	const now = int64(1_800_000_000)
	ctx := t.Context()
	for i, filter := range []ListFilter{
		{}, {UserID: &owner}, {DiscordID: &discord},
		{Operation: "chat_completions"}, {Operation: "chat_completions", Outcome: "success"},
	} {
		id := insertLifecycleRequestLog(t, db, logOpaqueID("req_", uint64(8100+i)), owner, "success", 200, nil, now-2, now-1, 1, 0)
		scope := logSearchScope{role: "admin"}
		tx, err := f.repo.beginSearchRead(ctx, scope)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		where, args, err := listPredicates(ctx, tx, scope, now, filter, listCursor{})
		if err != nil {
			t.Fatal(err)
		}
		requested := &pagination.Request{Page: 1, Size: 10}
		query, values, meta, err := logIDPageQuery(ctx, tx, where, args, requested, 0)
		if err != nil {
			t.Fatal(err)
		}
		requireLogPagination(t, meta, 1, 10, 1)
		if _, err = db.Exec("DELETE FROM request_logs WHERE id=?", id); err != nil {
			t.Fatal(err)
		}
		newer := insertLifecycleRequestLog(t, db, logOpaqueID("req_", uint64(8200+i)), owner, "success", 200, nil, now-1, now, 1, 0)
		var got, started int64
		if err = tx.QueryRowContext(ctx, query, values...).Scan(&got, &started); err != nil || got != id || started != now-2 {
			t.Fatalf("count/ID snapshot changed: %d %d %v", got, started, err)
		}
		if err = tx.Rollback(); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec("DELETE FROM request_logs WHERE id=?", newer); err != nil {
			t.Fatal(err)
		}
		canceled, cancel := context.WithCancel(ctx)
		cancel()
		if _, _, _, err := logIDPageQuery(canceled, f.store.ReadDB(), where, args, requested, 0); !errors.Is(err, context.Canceled) {
			t.Fatalf("count cancellation = %v", err)
		}
	}
}
