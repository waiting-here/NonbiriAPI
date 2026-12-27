package logapi

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func TestPersonalOperationUsesOrderedIndexIntersection(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	db, reader := f.store.DB(), f.store.ReadDB()
	owner := seedLifecycleLogUser(t, db, "range-owner", false)
	other := seedLifecycleLogUser(t, db, "range-other", false)
	// 299 owned records, 1890 chats, 189 responses and no embeddings.
	seedOperationScale(t, db, 1, 99, owner, false)
	seedOperationScale(t, db, 100, 999, other, false)
	seedOperationScale(t, db, 1000, 2100, owner, false)

	const now = int64(1_800_000_230)
	ctx := t.Context()
	scope := logSearchScope{role: "user", actorID: owner}
	const users, operations = "idx_request_logs_user_started", "idx_request_logs_operation_started"
	for _, filter := range []ListFilter{{Operation: "chat_completions"}, {Operation: "responses"}, {Operation: "embeddings"}} {
		for _, outcome := range []string{"", "success", "failed", "cancelled"} {
			filter.Outcome = outcome
			where, args, err := listPredicates(ctx, reader, scope, now, filter, listCursor{})
			if err != nil {
				t.Fatal(err)
			}
			source, err := selectLogIDs(ctx, reader, where, args)
			if err != nil {
				t.Fatal(err)
			}
			first, second := users, operations
			if filter.Operation != "chat_completions" {
				first, second = second, first
			}
			for _, query := range []string{
				source.count,
				"SELECT l.id,l.started_at" + source.from + source.newest + " LIMIT 10 OFFSET 10",
				"SELECT l.id,l.completed_at" + source.from + source.newest,
				"SELECT l.id" + source.from + source.oldest + " LIMIT 10",
			} {
				plan := charityQueryPlan(t, reader, query, args)
				if strings.Index(plan, first) < 0 || strings.Index(plan, second) <= strings.Index(plan, first) || strings.Contains(plan, "SCAN ") {
					t.Fatalf("%+v: %s", filter, plan)
				}
				assertOperationQueryDoesNotReadTable(t, reader, query, args)
			}
		}
	}
	assertOperationQueryDoesNotReadTable(t, reader, logRangeProbe, []any{owner, "responses", 256})
}

func TestPersonalOperationKeepsMembershipAndOrder(t *testing.T) {
	f := newLifecycleLogDatabase(t)
	db := f.store.DB()
	owner := seedLifecycleLogUser(t, db, "member", false)
	other := seedLifecycleLogUser(t, db, "neighbor", false)
	const cutoff = int64(1_800_000_000)
	const now = cutoff + requestLogRetentionSeconds
	f.repo.now = func() time.Time { return time.Unix(now, 0) }
	request := func(n uint64) string { return logOpaqueID("req_", n) }
	pending := insertLifecycleRequestLog(t, db, request(1), owner, nil, nil, nil, cutoff-5, nil, 0, 0)
	insertLifecycleRequestLog(t, db, request(2), owner, "success", 200, nil, cutoff-1, cutoff, 1, 0)
	a := insertLifecycleRequestLog(t, db, request(3), owner, "success", 200, nil, cutoff, cutoff+1, 1, 0)
	b := insertLifecycleRequestLog(t, db, request(4), owner, "failed", 502, "upstream", cutoff, cutoff+1, 1, 0, RouteCharityChat)
	insertLifecycleRequestLog(t, db, request(5), owner, "cancelled", nil, nil, cutoff, cutoff+1, 1, 0, RouteCharityEmbeddings)
	for i := uint64(6); i < 12; i++ {
		insertLifecycleRequestLog(t, db, request(i), other, "success", 200, nil, cutoff, cutoff+1, 1, 0)
	}
	insertLifecycleRequestLog(t, db, request(12), other, "success", 200, nil, cutoff, cutoff+1, 1, 0, RouteOpenAIEmbeddings)
	ctx := t.Context()
	scope := logSearchScope{role: "user", actorID: owner}
	filter := ListFilter{Operation: "chat_completions"}
	var ids, expires []int64
	err := f.repo.collectSearchIDs(ctx, scope, filter, func(id, expiry int64) error {
		ids = append(ids, id)
		expires = append(expires, expiry)
		return nil
	})
	if err != nil || !slices.Equal(ids, []int64{b, a, pending}) || !slices.Equal(expires, []int64{now + 1, now + 1, 0}) {
		t.Fatal(ids, expires, err)
	}
	export, err := f.repo.ExportUser(ctx, owner, filter)
	if err != nil || len(export) != 3 || export[0].(UserSelfLogRow).ID != request(1) || export[1].(UserSelfLogRow).ID != request(3) || export[2].(UserCharityLogRow).ID != request(4) {
		t.Fatal("export order", len(export), err)
	}
	page := &pagination.Request{Page: 1, Size: 10}
	rows, err := f.repo.ListUser(ctx, owner, ListFilter{Operation: "embeddings", Outcome: "cancelled", Page: page})
	if err != nil || len(rows.Data) != 1 || rows.Data[0].(UserCharityLogRow).ID != request(5) {
		t.Fatal("cancelled request", len(rows.Data), err)
	}
	requireLogPagination(t, rows.Pagination, 1, 10, 1)
	tx, err := f.repo.beginSearchRead(ctx, scope)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	where, args, err := listPredicates(ctx, tx, scope, now, filter, listCursor{})
	if err != nil {
		t.Fatal(err)
	}
	query, vals, meta, err := logIDPageQuery(ctx, tx, where, args, page, 0)
	if err != nil {
		t.Fatal(err)
	}
	requireLogPagination(t, meta, 1, 10, 3)
	if _, err := db.Exec("DELETE FROM request_logs WHERE id=?", b); err != nil {
		t.Fatal(err)
	}
	got, _, _, err := listPageIDs(ctx, tx, query, vals, 10)
	if err != nil || !slices.Equal(got, ids) {
		t.Fatal(got, err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, _, _, err := logIDPageQuery(cancelled, f.store.ReadDB(), where, args, page, 0); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
