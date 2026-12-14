package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/receipt"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

func TestLakeReceiptKeepsExactNumbersAtSizeLimitAndRejectsTrailingData(t *testing.T) {
	released, err := os.ReadFile("testdata/lake-v150-common.json")
	if err != nil {
		t.Fatal(err)
	}
	var expected rules.Cast
	if err = json.Unmarshal(released, &expected); err != nil {
		t.Fatal(err)
	}
	view := map[string]any{"rules_id": lake150Rules, "state": json.RawMessage(released)}
	original := map[string]any{"profile": map[string]any{"rules_id": lake150Rules, "cast": view}, "cast": view, "number": json.RawMessage("9007199254740993"), "padding": ""}
	raw, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	original["padding"] = string(bytes.Repeat([]byte("s"), 65536-len(raw)))
	raw, err = json.Marshal(original)
	if err != nil || len(raw) != 65536 {
		t.Fatal(err, len(raw))
	}
	converted, err := projectLakeReceipt(raw)
	if err != nil || len(converted) > 65536 || !bytes.Contains(converted, []byte("9007199254740993")) {
		t.Fatal("oversized or imprecise reply", len(converted), err)
	}
	var saved struct {
		Cast    struct{ State rules.Cast }
		Profile struct{ Cast struct{ State rules.Cast } }
	}
	if err = json.Unmarshal(converted, &saved); err != nil {
		t.Fatal(err)
	}
	expected.RulesID = rules.RulesID
	expected.Snapshot.FollowHooks = 2
	if !reflect.DeepEqual(saved.Cast.State, expected) || !reflect.DeepEqual(saved.Profile.Cast.State, expected) {
		t.Fatal("different replay at the body-size boundary")
	}
	admin := []byte(`{"revision":"7","enabled":false}`)
	if b, err := projectLakeReceipt(admin); err != nil || b != nil {
		t.Fatal("unrelated admin receipt changed", err)
	}
	if _, err = projectLakeReceipt(append(admin, []byte(" {}")...)); err == nil {
		t.Fatal("accepted trailing data")
	}
	if _, err = projectLakeReceipt(bytes.ReplaceAll(raw, []byte(lake150Rules), []byte("unreleased"))); err == nil {
		t.Fatal("unknown rules accepted")
	}
}

func TestCompactLiveLakeReceiptsFromSchema63(t *testing.T) {
	path, vault := bootstrapTestPath(t, "lake-replies.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	d := store.DB()
	dbtest.RestoreSchema63Fixture(t, d)
	now := time.Now().Unix()
	large := []byte(`{"rules_id":"` + rules.RulesID + `", "exact":9007199254740993, "items":[` + string(bytes.Repeat([]byte("41,"), 800)) + `42]}`)
	// Include an expired reply, a small reply and a different operation with
	// the same actor and key. None of these should be rewritten.
	type fixture struct {
		scope string
		key   byte
		at    int64
		body  []byte
		pack  bool
	}
	fixtures := []fixture{
		{"lake_notes", 1, now - 100, large, true},
		{"lake_notes", 2, now - 86400, large, false},
		{"lake_notes", 3, now - 100, []byte(`{"revision":"1"}`), false},
		{"control_mutation", 1, now - 100, large, false},
	}
	// Two full pages of live lake replies, including both possible rowid
	// limits. Finish on MaxInt64 to exercise cursor termination without wrap.
	for key := 4; key <= 129; key++ {
		fixtures = append(fixtures, fixture{"lake_notes", byte(key), now - 100, large, true})
	}
	for i, f := range fixtures {
		id := int64(i)
		if i == 0 {
			id = math.MinInt64
		} else if i == len(fixtures)-1 {
			id = math.MaxInt64
		}
		mustExec(t, d, `INSERT INTO idempotency_records(rowid,scope,actor_scope_hash,key_hash,request_hash,state,http_status,response_body,created_at,expires_at)
 VALUES(?,?,zeroblob(32),?,zeroblob(32),'completed',200,?,?,?)`, id, f.scope, bytes.Repeat([]byte{f.key}, 32), f.body, f.at, f.at+86400)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, apply := range []bool{false, true} {
		if _, err := Run(t.Context(), path, vault, Options{Apply: apply}); err != nil {
			t.Fatal(err)
		}
		err := db.InspectContext(t.Context(), path, vault, func(_ context.Context, read *sql.DB) error {
			for i, f := range fixtures {
				var stored []byte
				err := read.QueryRow(`SELECT response_body FROM idempotency_records
 WHERE scope=? AND actor_scope_hash=zeroblob(32) AND key_hash=? AND request_hash=zeroblob(32)
 AND state='completed' AND http_status=200 AND created_at=? AND expires_at=?`,
					f.scope, bytes.Repeat([]byte{f.key}, 32), f.at, f.at+86400).Scan(&stored)
				if err != nil {
					return err
				}
				if f.pack && apply {
					if len(stored) >= len(f.body) {
						t.Fatal("live checkpoint was not packed")
					}
					stored, err = receipt.Unpack(stored)
					if err != nil {
						return err
					}
				}
				if !bytes.Equal(stored, f.body) {
					t.Fatalf("different response %d, apply=%v", i, apply)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}
