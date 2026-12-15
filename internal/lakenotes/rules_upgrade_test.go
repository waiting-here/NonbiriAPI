package lakenotes

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.0/migration"
)

func TestRulesUpgradeReplaysOriginalPlayerReceiptsAfterRestart(t *testing.T) {
	f := collectionFixture(t)
	now := time.Now().Unix()
	f.now.Store(now * int64(time.Second))
	ctx := f.ctx(f.user)
	completeCollection(t, f, "lake")
	f.tx(t, func(tx *sql.Tx) {
		p, err := profileTx(ctx, tx, f.user, true, now)
		if err != nil {
			t.Fatal(err)
		}
		p.profile.OwnedGear = append(p.profile.OwnedGear, "fiberglassRod")
		p.profile.Equipped.Rod = "fiberglassRod"
		p.profile.BaitStock["basic"] = 2
		p.profile.SelectedBait = "basic"
		if err = saveProfileTx(ctx, tx, f.user, &p, now); err != nil {
			t.Fatal(err)
		}
	})
	claim := CollectionInput{Location: "lake"}
	collection, err := f.service.ClaimCollection(ctx, f.user, testKey(6700), claim)
	if err != nil {
		t.Fatal(err)
	}
	action := ActionInput{ExpectedProfileRevision: collection.Value.Revision, Action: rules.Action{Name: "rest"}}
	acted, err := f.service.Action(ctx, f.user, testKey(6701), action)
	if err != nil {
		t.Fatal(err)
	}
	f.fund(t, f.user, ledger.General, 100000)
	exchange := ExchangeInput{QuoteInput: QuoteInput{GeneralToCoins, "2"}, ExpectedSettingsRevision: acted.Value.Profile.Settings.Revision, ExpectedProfileRevision: acted.Value.Profile.Revision}
	exchanged, err := f.service.Exchange(ctx, f.user, testKey(6702), exchange)
	if err != nil {
		t.Fatal(err)
	}
	start := StartInput{exchanged.Value.Profile.Revision}
	begun, err := f.service.Start(ctx, f.user, testKey(6703), start)
	if err != nil {
		t.Fatal(err)
	}
	id := begun.Value.Cast.ID
	input := checkpoint(begun.Value.Cast, 120)
	input.Edges = []Edge{{Tick: 12, Held: true}, {Tick: 76, Held: false}}
	saved, err := f.service.Checkpoint(ctx, f.user, id, testKey(6704), input)
	if err != nil {
		t.Fatal(err)
	}
	pause := control(saved.Value.Cast)
	paused, err := f.service.Pause(ctx, f.user, id, testKey(6705), pause)
	if err != nil {
		t.Fatal(err)
	}
	resume := control(paused.Value.Cast)
	resumed, err := f.service.Resume(ctx, f.user, id, testKey(6706), resume)
	if err != nil {
		t.Fatal(err)
	}
	f.now.Add(int64(time.Second))
	lastInput := checkpoint(resumed.Value.Cast, 1)
	last, err := f.service.Checkpoint(ctx, f.user, id, testKey(6707), lastInput)
	if err != nil {
		t.Fatal(err)
	}
	// With an unequipped rod these snapshots are identical to the released wire
	// shape apart from the ID. Retain the real request digests and operation keys.
	const old = "lake-notes-b01b7204c3eec33dfe679523a2855ede5f782cc7ab967c3809fd06319bfe7601"
	oldState := releaseCheckpoint(t, f, id)
	if _, err = f.database.Exec("UPDATE lake_notes_casts SET storage_version=2, snapshot=? WHERE id=?", oldState, id); err != nil {
		t.Fatal(err)
	}
	// The released store kept the full, uncompressed reply for every key.
	for key, body := range map[int][]byte{
		6700: collection.freshJSON, 6701: acted.freshJSON, 6702: exchanged.freshJSON,
		6703: begun.freshJSON, 6704: saved.freshJSON, 6705: paused.freshJSON, 6706: resumed.freshJSON, 6707: last.freshJSON,
	} {
		body = bytes.TrimSuffix(body, []byte{'\n'})
		h, err := idempotency.KeyHash(testKey(key))
		if err != nil {
			t.Fatal(err)
		}
		if _, err = f.database.Exec(`INSERT OR REPLACE INTO idempotency_records(rowid,scope,actor_scope_hash,key_hash,request_hash,lookup_fingerprint,state,http_status,response_body,created_at,expires_at)
    SELECT rowid,scope,actor_scope_hash,key_hash,request_hash,lookup_fingerprint,state,http_status,?,created_at,expires_at FROM idempotency_records WHERE scope='lake_notes' AND key_hash=?`, body, h[:]); err != nil {
			t.Fatal(err)
		}
	}
	for _, q := range []struct{ sql, from, to string }{
		{"UPDATE lake_notes_profiles SET rules_id=? WHERE rules_id=?", old, rules.RulesID},
		{"UPDATE lake_notes_casts SET snapshot=CAST(replace(CAST(snapshot AS TEXT),?,?) AS BLOB)", rules.RulesID, old},
		{"UPDATE lake_notes_casts SET rules_id=? WHERE rules_id=?", old, rules.RulesID},
		{`INSERT OR REPLACE INTO idempotency_records(rowid,scope,actor_scope_hash,key_hash,request_hash,lookup_fingerprint,state,http_status,response_body,created_at,expires_at)
 SELECT rowid,scope,actor_scope_hash,key_hash,request_hash,lookup_fingerprint,state,http_status,CAST(replace(CAST(response_body AS TEXT),?,?) AS BLOB),created_at,expires_at FROM idempotency_records WHERE scope='lake_notes' AND state='completed'`, rules.RulesID, old},
	} {
		if _, err = f.database.Exec(q.sql, q.from, q.to); err != nil {
			t.Fatal(err)
		}
	}

	facts := func() string {
		var v string
		err := f.database.QueryRow(`SELECT group_concat(facts,';') FROM (SELECT rowid||':'||hex(actor_scope_hash)||hex(key_hash)||hex(request_hash)||created_at||':'||expires_at||':'||http_status AS facts FROM idempotency_records WHERE scope='lake_notes' ORDER BY actor_scope_hash,key_hash)`).Scan(&v)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	var guardBefore, guardAfter string
	guardSQL := "SELECT sql FROM sqlite_schema WHERE name='idempotency_identity_update_guard'"
	if err = f.database.QueryRow(guardSQL).Scan(&guardBefore); err != nil {
		t.Fatal(err)
	}
	before := facts()
	draws := f.random.draws.Load()
	migrateFixtureLake(t, f)
	if err = f.database.QueryRow(guardSQL).Scan(&guardAfter); err != nil || guardAfter != guardBefore {
		t.Fatal("receipt trigger definition changed", err)
	}
	if _, err = f.database.Exec("UPDATE idempotency_records SET response_body=X'7b7d' WHERE scope='lake_notes' AND state='completed'"); err == nil {
		t.Fatal("completed receipt became mutable")
	}
	if facts() != before {
		t.Fatal("changed operation identity, status or lifetime")
	}
	work, err := f.service.RecoverBeforeListener(ctx, now+4, 100, time.Second)
	if err != nil || work.Processed != 1 {
		t.Fatal(work, err)
	}
	again, err := f.service.RecoverBeforeListener(ctx, now+5, 100, time.Second)
	if err != nil || again.Processed != 0 {
		t.Fatal(again, err)
	}
	archived, err := f.service.Cast(ctx, f.user, id)
	if err != nil || archived.Cast.Phase != "cancelled" || archived.Cast.AckTick != 121 || archived.Cast.State.Motion != last.Value.Cast.State.Motion {
		t.Fatal("cancelled checkpoint", err)
	}
	a, err := f.service.Action(ctx, f.user, testKey(6701), action)
	if err != nil || !a.Replayed || !reflect.DeepEqual(a.Value, acted.Value) {
		t.Fatal("action replay", err)
	}
	e, err := f.service.Exchange(ctx, f.user, testKey(6702), exchange)
	if err != nil || !e.Replayed || !reflect.DeepEqual(e.Value, exchanged.Value) {
		t.Fatal("exchange replay", err)
	}
	c, err := f.service.ClaimCollection(ctx, f.user, testKey(6700), claim)
	if err != nil || !c.Replayed || !reflect.DeepEqual(c.Value, collection.Value) || donationValue(t, f) != "50000" {
		t.Fatal("reward replay", err)
	}
	if _, err := f.service.Checkpoint(ctx, f.user, id, testKey(6704), input); !errors.Is(err, ErrConflict) {
		t.Fatal("superseded controller reused old receipt", err)
	}
	check, err := f.service.Checkpoint(ctx, f.user, id, testKey(6707), lastInput)
	if err != nil || !check.Replayed || check.Value.Cast.RulesID != rules.RulesID || check.Value.Cast.State.RulesID != rules.RulesID || check.Value.Cast.AckTick != 121 || !check.Value.Cast.Paused || !check.Value.Cast.Readonly || check.Value.Cast.State.Motion != last.Value.Cast.State.Motion {
		t.Fatal("checkpoint replay", err)
	}
	s, err := f.service.Start(ctx, f.user, testKey(6703), start)
	if err != nil || !s.Replayed || s.Value.Cast.Phase != "cancelled" {
		t.Fatal("start replay", err)
	}
	p, err := f.service.Pause(ctx, f.user, id, testKey(6705), pause)
	if err != nil || !p.Replayed || !p.Value.Cast.Readonly {
		t.Fatal("pause replay", err)
	}
	r, err := f.service.Resume(ctx, f.user, id, testKey(6706), resume)
	if err != nil || !r.Replayed || !r.Value.Cast.Readonly {
		t.Fatal("resume replay", err)
	}
	final := f.profile(t)
	if final.Profile.BaitStock["basic"] != 2 || begun.Value.Profile.Profile.BaitStock["basic"] != 1 || final.Cast != nil || final.Wallet != saved.Value.Profile.Wallet || f.random.draws.Load() != draws || facts() != before {
		t.Fatal("replay changed saved inventory, currency or requests")
	}
}

func TestRulesUpgradeRollsBackChangedReceiptPageAndRestoresGuard(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	previous := f.profile(t)
	previous.RulesID = "lake-notes-b01b7204c3eec33dfe679523a2855ede5f782cc7ab967c3809fd06319bfe7601"
	original, err := json.Marshal(previous)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	first := make([]byte, 32)
	const insert = `INSERT INTO idempotency_records(scope,actor_scope_hash,key_hash,request_hash,state,http_status,response_body,created_at,expires_at) VALUES('lake_notes',zeroblob(32),?,zeroblob(32),'completed',200,?,?,?)`
	f.tx(t, func(tx *sql.Tx) {
		for i := 0; i < 66; i++ {
			key := make([]byte, 32)
			key[31] = byte(i)
			body := original
			if i == 65 {
				body = append(append([]byte(nil), original...), []byte(" {}")...)
			}
			if _, err := tx.Exec(insert, key, body, now, now+86400); err != nil {
				t.Fatal(err)
			}
		}
	})
	tx, err := f.database.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = migration.MigrateLakeStorage(t.Context(), tx); err == nil {
		t.Fatal("trailing content accepted")
	}
	row := "SELECT response_body FROM idempotency_records WHERE scope='lake_notes' AND actor_scope_hash=zeroblob(32) AND key_hash=?"
	var beforeRollback, after []byte
	if err = tx.QueryRow(row, first).Scan(&beforeRollback); err != nil || bytes.Equal(beforeRollback, original) {
		t.Fatal("first page was not exercised", err)
	}
	if _, err = tx.Exec("UPDATE idempotency_records SET response_body=X'7b7d' WHERE scope='lake_notes' AND key_hash=?", first); err == nil {
		t.Fatal("identity guard missing after error")
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if err = f.database.QueryRow(row, first).Scan(&after); err != nil || !bytes.Equal(after, original) {
		t.Fatal("rollback changed source receipt", err)
	}
	// A damaged unsupported storage version cannot be reclassified as a current archive.
	if _, err = migration.DecodeSourceLakeCast(3, "lake-notes-v150-binary", "cancelled", 12, []byte{3, 1}); err == nil {
		t.Fatal("unreleased archive accepted")
	}
}
