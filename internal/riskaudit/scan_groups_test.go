package riskaudit

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"testing"
)

// Put a few complete groups on both sides of a group larger than the probe.
// The first two eligible sources tie on time, but arrive in reverse log order.
func TestScanGroupLookupsPreserveCoverageAndOrder(t *testing.T) {
	f := newAuditFixture(t)
	first, large, last := f.user(1), f.user(1), f.user(1)
	seedRiskEdgesSources(t, f, scanGroupProbeSize+5, large)
	source := func(user int64, kind, ip, quality string) int64 {
		return f.source(user, kind, ip, quality, "Example/1", "sample", "success", 0)
	}
	const head, middle, tail = "192.0.2.0", "192.0.2.1", "192.0.2.9"
	anonymous := source(f.admin, "self", "192.0.1.1", "direct_peer")
	source(first, "self", head, "peer_fallback")
	source(first, "discovery", head, "direct_peer")
	outside := source(first, "self", head, "direct_peer")
	f.exec("UPDATE request_source_facts SET occurred_at=? WHERE request_log_id=?", f.now, outside)
	low := source(first, "self", head, "trusted_forwarded")
	high := source(first, "self", head, "direct_peer")
	end := source(last, "self", tail, "direct_peer")
	f.exec("UPDATE request_source_facts SET source_id=(SELECT max(source_id)+1 FROM request_source_facts) WHERE request_log_id=?", low)
	var upper, firstLarge int64
	if err := f.store.DB().QueryRow("SELECT max(source_id) FROM request_source_facts").Scan(&upper); err != nil {
		t.Fatal(err)
	}
	if err := f.store.DB().QueryRow("SELECT min(id) FROM request_logs WHERE user_id=?", large).Scan(&firstLarge); err != nil {
		t.Fatal(err)
	}
	discord := func(id int64) string { return fmt.Sprint(100000000000000000 + id) }
	for _, analyze := range []bool{false, true} {
		if analyze {
			f.exec("ANALYZE")
		}
		tx, err := f.store.DB().BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, kind := range []string{"shared_ips", "user_ips"} {
			a, b, c := head, middle, tail
			if kind == "user_ips" {
				a, b, c = discord(first), discord(large), discord(last)
			}
			s := ClientScan{ScanKind: kind, From: f.now - 86400, To: f.now, Kind: "total", upperSource: upper}
			check := func(after, want string, id int64) {
				t.Helper()
				key, root, err := s.nextSourceGroup(t.Context(), tx, after, s.From)
				if want == "" && errors.Is(err, sql.ErrNoRows) {
					return
				}
				if err != nil || key != want || root != id || want == "" {
					t.Fatalf("analyze=%t kind=%s after=%q candidates=%d want %q/%d, got %q/%d, %v", analyze, kind, after, s.Candidates, want, id, key, root, err)
				}
			}
			for _, hint := range []int64{scanGroupProbeSize - 1, scanGroupProbeSize, upper} {
				s.Candidates = hint
				check("", a, low)
				check(a, b, firstLarge)
				check(b, c, end)
				check(c, "", 0)
				s.upperSource--
				check("", a, high)
				s.upperSource++
				s.Kind = "charity"
				check("", b, firstLarge+2) // Empty prefix must fall back.
				s.Kind = "total"
				s.From = f.now - 300
				check(a, c, end)
				s.From = f.now - 299
				check("", "", 0)
				s.From = f.now - 86400
			}
			if kind == "user_ips" {
				s.UserID = f.admin
				check("", "192.0.1.1", anonymous)
				check("192.0.1.1", "", 0)
				s.UserID = 0
			}
			canceled, cancel := context.WithCancel(t.Context())
			cancel()
			if _, _, err := s.nextSourceGroup(canceled, tx, "", s.From); !errors.Is(err, context.Canceled) {
				t.Fatalf("canceled %s lookup: %v", kind, err)
			}
		}
		if err := tx.Rollback(); err != nil {
			t.Fatal(err)
		}
	}
}
