package useractivity_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

const historyNow int64 = 2_000_000_000

// Start with an upgraded site's counters, before anyone has used the new stats.
func dailyHistory(t *testing.T, first int64, expired int) *db.Store {
	t.Helper()
	vault, err := secret.New(make([]byte, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = vault.Close() })
	path := filepath.Join(t.TempDir(), "daily.sqlite")
	dbfixture.Materialize(t, path, vault)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	tx, err := store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO users(discord_id,donation_credit_mag,total_requests,total_uncached_input_tokens,
 total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES('daily',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<?)
 INSERT INTO user_activity_daily(day,user_id,updated_at)
 SELECT ?-i*86400,(SELECT id FROM users WHERE discord_id='daily'),? FROM n`, expired, first, historyNow); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`INSERT INTO site_activity_daily(day,api_requests,uncached_input_tokens,cache_write_input_tokens,
 cache_read_input_tokens,output_tokens,checkins,console_writes,game_rounds,distinct_product_users,updated_at)
 SELECT day,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),updated_at FROM user_activity_daily`); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return store
}

func TestExpireLegacyDaysAtSiteMidnight(t *testing.T) {
	today := db.SiteDayKey(historyNow, 330)
	store := dailyHistory(t, today-399*86400, 1)
	expire := func(ctx context.Context, now, want int64) {
		t.Helper()
		n, err := useractivity.Expire(ctx, store.ReadDB(), store.DB(), now)
		if err != nil || n != want {
			t.Fatalf("at %d removed %d, want %d, err %v", now, n, want, err)
		}
	}
	dbtest.WithoutWriter(t, store.DB(), store.ReadDB(), func(ctx context.Context) {
		expire(ctx, historyNow, 0) // No configured offset. Never assume UTC.
	})
	if _, err := store.DB().Exec(`INSERT INTO site_config(key,value,updated_at) VALUES('site_timezone_offset_minutes','330',?)`, historyNow); err != nil {
		t.Fatal(err)
	}
	expire(t.Context(), historyNow, 2)
	dbtest.WithoutWriter(t, store.DB(), store.ReadDB(), func(ctx context.Context) {
		expire(ctx, today+86400-1, 0)
	})
	expire(t.Context(), today+86400, 2)
	if err := store.SetSiteTimezoneOffsetMinutes(0); !errors.Is(err, db.ErrConflict) {
		t.Fatalf("removing the last counter unlocked the time zone: %v", err)
	}
}

func TestExpireSharesDailyBatchAcrossBacklogs(t *testing.T) {
	const overdue = 1025
	first := db.SiteDayKey(historyNow, 0) - 399*86400
	store := dailyHistory(t, first, overdue)
	for _, query := range []string{
		`INSERT INTO site_config(key,value,updated_at) VALUES('site_timezone_offset_minutes','0',1)`,
		`INSERT INTO audience_clock(id,started_at,offset_minutes) VALUES(1,1,0)`,
		`INSERT INTO audience_days(day_key,band,source,members) SELECT day,0,1,1 FROM user_activity_daily`,
	} {
		if _, err := store.DB().Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	left := 3 * overdue
	for pass := 0; pass < 8 && left > 0; pass++ {
		n, err := useractivity.Expire(t.Context(), store.ReadDB(), store.DB(), historyNow)
		if err != nil || n <= 0 || n > 1024 {
			t.Fatalf("pass %d removed %d rows: %v", pass, n, err)
		}
		left -= int(n)
		for table, key := range map[string]string{"user_activity_daily": "day", "site_activity_daily": "day", "audience_days": "day_key"} {
			var count int
			var newest int64
			if err := store.DB().QueryRow("SELECT count(*),max("+key+") FROM "+table).Scan(&count, &newest); err != nil || count > overdue || newest != first {
				t.Fatalf("%s count %d newest %d: %v", table, count, newest, err)
			}
		}
	}
	if left != 0 {
		t.Fatalf("remaining expired rows: %d", left)
	}
}
