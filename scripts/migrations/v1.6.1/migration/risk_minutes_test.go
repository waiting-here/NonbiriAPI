package migration

import (
	"bytes"
	"math"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/riskaudit/minutestore"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.1/ddl"
)

func TestRiskMinuteCapacityFromSchema63(t *testing.T) {
	path, vault := bootstrapTestPath(t, "risk.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	mustExec(t, store.DB(), `INSERT INTO users(id,discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(91,'risk-test','risk-test',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
	// This process captured a category first. Do not invent a total in the
	// upgrade, or merge different processes that saw the same user minute.
	seed, err := (minutestore.Values{RPMCommitted: 7, ConfigRevision: 3}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, store.DB(), "INSERT INTO risk_audit_minutes(epoch,user_id,minute,self,self_updated_at) VALUES('other',91,60,?,91)", seed)
	dbtest.RestoreSchema63Fixture(t, store.DB())
	assertRetainedManifest(t, store.DB(), legacyddl.Schema63ManifestHash)
	// Historical tables allowed measured saturation even on a category.
	mustExec(t, store.DB(), `INSERT INTO risk_audit_minutes(epoch,user_id,minute,call_kind,
 rpm_committed,rpm_released,rpm_pending,rpm_denied,concurrency_denied,occupancy_millis,peak,
 rpm_limit,concurrency_limit,coverage,config_revision,updated_at,saturation_micros_millis)
 VALUES('old',91,60,'total',1,2,3,4,5,6,7,8,9,10,11,120,0),
 ('old',91,60,'self',9223372036854775807,0,0,0,0,0,0,NULL,256,0,2,121,NULL),
 ('old',91,60,'charity',3,0,0,0,0,0,0,10,NULL,0,3,122,60000000000),
 ('old',91,60,'unclassified',4,0,0,0,0,0,0,NULL,NULL,0,4,123,NULL)`)
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = Run(t.Context(), path, vault, Options{Apply: true}); err != nil {
		t.Fatal(err)
	}
	upgraded, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var used, observations int
	var other []byte
	err = upgraded.DB().QueryRow(`SELECT rows_used,(SELECT count(total)+count(self)+count(charity)+count(unclassified) FROM risk_audit_minutes),
 (SELECT self FROM risk_audit_minutes WHERE epoch='other' AND total IS NULL AND self_updated_at=91)
 FROM risk_minute_capacity WHERE id=1`).Scan(&used, &observations, &other)
	if err != nil || used != 2 || observations != 5 || !bytes.Equal(seed, other) {
		t.Fatal("retained groups", used, observations, other, err)
	}
	zero, full := int64(0), int64(60_000_000_000)
	for i, tc := range []struct {
		kind string
		want minutestore.Values
	}{
		{"total", minutestore.Values{RPMCommitted: 1, RPMReleased: 2, RPMPending: 3, RPMDenied: 4, ConcurrencyDenied: 5, OccupancyMillis: 6, Peak: 7, RPMLimit: 8, ConcurrencyLimit: 9, Coverage: 10, ConfigRevision: 11, SaturationMicrosMillis: &zero}},
		{"self", minutestore.Values{RPMCommitted: math.MaxInt64, ConcurrencyLimit: 256, ConfigRevision: 2}},
		{"charity", minutestore.Values{RPMCommitted: 3, RPMLimit: 10, ConfigRevision: 3, SaturationMicrosMillis: &full}},
		{"unclassified", minutestore.Values{RPMCommitted: 4, ConfigRevision: 4}},
	} {
		var buf []byte
		var updated int
		if err := upgraded.DB().QueryRow("SELECT "+tc.kind+","+tc.kind+"_updated_at FROM risk_audit_minutes WHERE epoch='old' AND user_id=91 AND minute=60").Scan(&buf, &updated); err != nil {
			t.Fatal(err)
		}
		got, err := minutestore.Decode(buf)
		if err != nil || updated != 120+i || !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("%s, got %+v at %d, expected %+v, err %v", tc.kind, got, updated, tc.want, err)
		}
	}
}
