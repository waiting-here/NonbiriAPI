package migration

import (
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.1/ddl"
)

func TestSchema63PostedRewardSurvivesDonorDeletion(t *testing.T) {
	path, vault := bootstrapTestPath(t, "posted.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	source := store.DB()
	dbtest.RestoreSchema63Fixture(t, source)
	assertRetainedManifest(t, source, legacyddl.Schema63ManifestHash)
	for _, name := range []string{"caller", "donor"} {
		mustExec(t, source, `INSERT INTO users(discord_id,username,donation_credit_mag,total_requests,
 total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,
 total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(?,?,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`, name, name)
	}
	mustExec(t, source, `INSERT INTO logical_requests(id,user_id,route_kind,state,attempt_limit,
 caller_result_class,caller_status,accounting_state,settlement_destination,ledger_rows_remaining,created_at,terminal_at)
 SELECT 'req_AAAAAAAAAAAAAAAAAAAAAA',id,'charity_chat_completions','terminal',2,'success',200,
 'committed','user',zeroblob(16),1,3 FROM users WHERE username='caller'`)
	mustExec(t, source, `INSERT INTO charity_reservations(logical_request_id,user_id,state,pricing_mode,discount_percent,
 request_user_price_milli,request_donor_reward_milli,uncached_user_price_milli,cache_write_user_price_milli,cache_read_user_price_milli,output_user_price_milli,
 uncached_donor_reward_milli,cache_write_donor_reward_milli,cache_read_donor_reward_milli,output_donor_reward_milli,
 token_reserve_milli,user_reserved_milli,original_charge_milli,user_charge_milli,donor_reward_total_mag,created_at,updated_at,finalized_at)
 SELECT id,user_id,'committed','per_request',0,2400,1250,0,0,0,0,0,0,0,0,0,2400,2400,2400,x'000000000000000000000000000004e2',1,3,3 FROM logical_requests`)
	const insert = `INSERT INTO dispatch_claims(id,logical_request_id,attempt_seq,purpose,
 receiver_user_id,claim_now,state,dispatched_at,terminal_at,donor_reward_state,
 donor_reward_actual_milli,streak_disposition,failure_origin)
 VALUES(?,'req_AAAAAAAAAAAAAAAAAAAAAA',?,'charity',(SELECT id FROM users WHERE username=?),1,
 'committed',2,3,?,1250,'success','none')`
	const paid, skipped = "clm_AAAAAAAAAAAAAAAAAAAAAA", "clm_BBBBBBBBBBBBBBBBBBBBBQ"
	mustExec(t, source, insert, paid, 1, "donor", "posted")
	const remove = "DELETE FROM users WHERE username='donor'"
	if _, err := source.Exec(remove); err == nil || !strings.Contains(err.Error(), "receiver_user_id IS NOT NULL") {
		t.Fatalf("expected the released receiver check to reject deletion: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := Run(t.Context(), path, vault, Options{Apply: true}); err != nil {
		t.Fatal(err)
	}
	upgraded, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	current := upgraded.DB()
	if _, err := current.Exec("UPDATE dispatch_claims SET receiver_user_id=NULL WHERE id=?", paid); err == nil {
		t.Fatal("detached a posted reward while the donor still existed")
	}
	mustExec(t, current, remove)
	var amount int64
	if err := current.QueryRow(`SELECT donor_reward_actual_milli FROM dispatch_claims
 WHERE id=? AND donor_reward_state='posted' AND receiver_user_id IS NULL`, paid).Scan(&amount); err != nil || amount != 1250 {
		t.Fatalf("missing or changed historical payment: %d, %v", amount, err)
	}
	if _, err := current.Exec(insert, skipped, 2, "donor", "posted"); err == nil {
		t.Fatal("created a posted reward without a recipient")
	}
	mustExec(t, current, insert, skipped, 2, "donor", "receiver_deleted")
	if _, err := current.Exec("UPDATE dispatch_claims SET donor_reward_state='posted' WHERE id=?", skipped); err == nil {
		t.Fatal("claimed payment after the recipient was deleted")
	}
	if _, err := current.Exec(`UPDATE dispatch_claims SET donor_reward_state='posted',
 receiver_user_id=(SELECT id FROM users WHERE username='caller') WHERE id=?`, skipped); err == nil {
		t.Fatal("invented a payment to a different recipient")
	}
	if _, err := current.Exec("UPDATE dispatch_claims SET receiver_user_id=(SELECT id FROM users WHERE username='caller') WHERE id=?", paid); err == nil {
		t.Fatal("reassigned an earlier payment")
	}
	if _, err := current.Exec("UPDATE dispatch_claims SET donor_reward_state='receiver_deleted' WHERE id=?", paid); err == nil {
		t.Fatal("reclassified an earlier payment as skipped")
	}
	if _, err := current.Exec("UPDATE dispatch_claims SET donor_reward_actual_milli=1 WHERE id=?", paid); err == nil {
		t.Fatal("changed the historical payment amount")
	}

	// Use the original timestamps, including for already deidentified retries.
	var sweep claim.TerminalRetention
	for i, want := range []int{0, 1} {
		got, err := sweep.Retain(t.Context(), current, int64(2+i)+30*86400, 5)
		if err != nil || got.Deleted != want {
			t.Fatal(i, got, err)
		}
	}
	var keep int
	if err := current.QueryRow(`SELECT count(*) FROM charity_reservations WHERE user_charge_milli=2400
 AND finalized_at=3 AND NOT EXISTS(SELECT 1 FROM dispatch_claims)`).Scan(&keep); err != nil || keep != 1 {
		t.Fatal(keep, err)
	}
	if _, err := current.Exec("UPDATE charity_reservations SET state='reserved',finalized_at=NULL"); err == nil {
		t.Fatal("reopened a detached receipt")
	}
}
