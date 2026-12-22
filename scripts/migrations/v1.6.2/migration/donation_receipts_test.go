package migration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/donation"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

const retiredPolicy = `{"donation_id":"1","donation_key_id":"2","failure_disable_threshold":"3","failure_streak":"4","failure_disabled":true,"revision":"5","smart_backoff":null,"smart_backoff_profile":"day","smart_backoff_rules":[]}`

func TestDonationReceiptShapes(t *testing.T) {
	const max = "340282366920938463463374607431768211455"
	const review = `{"id":"1","status":"rejected","review_result":{"decision":"reject"},"handling":{"state":"pending","revision":"2","closed_at":null},"owner":null,"keys":[{"id":"22","binding_count":"4","idle":false,"usage":{"tokens_used":"` + max + `","tokens_inflight":"9","price_used":"9007199254740993.125"}},{"id":"23","usage":{"tokens_used":"5","input_tokens_used":"3","output_tokens_used":"2"}}]}`
	body, err := projectDonationReceipt(idempotency.ScopeControlMutation, []byte(`{"donation_review_receipt":1,"standard_keys":{"22":true},"response":`+review+`}`))
	var got donation.AdminDonation
	if err != nil || json.Unmarshal(body, &got) != nil || len(got.Keys) != 2 || bytes.Contains(body, []byte("standard_keys")) {
		t.Fatal("invalid converted review", err)
	}
	h, first, second := got.Handling, got.Keys[0], got.Keys[1]
	if h.State != "closed" || h.ClosedReason == nil || *h.ClosedReason != "rejected" || h.ClosedAt != nil || h.Revision != "2" ||
		first.ID != "22" || first.BindingCount != "4" || first.Idle || second.ID != "23" || got.Owner != nil {
		t.Fatal("recorded decision, identity or key ordering changed")
	}
	if first.Usage.TokensUsed != max || first.Usage.UnattributedTotalTokens != max || first.Usage.PriceUsed != "9007199254740993.125" ||
		first.Usage.TokensInflight != "9" || first.Usage.InputTokensUsed != "0" || first.Usage.OutputTokensUsed != "0" ||
		second.Usage.InputTokensUsed != "3" || second.Usage.OutputTokensUsed != "2" {
		t.Fatal("invented a token split or changed a recorded amount")
	}
	if again, err := projectDonationReceipt(idempotency.ScopeControlMutation, body); err != nil || again != nil {
		t.Fatal("current review would be rewritten", err)
	}
	early := []byte(`{"id":"4","status":"approved","review_result":null,"owner":{"user_id":"8"},"keys":[{"id":"1","usage":{"tokens_used":"42"}}]}`)
	old, err := projectDonationReceipt(idempotency.ScopeControlMutation, early)
	if err != nil || !bytes.Contains(old, []byte(`"state":"legacy"`)) || bytes.Contains(old, []byte("binding_count")) || bytes.Contains(old, []byte("discord_id")) {
		t.Fatal("inferred historical binding or owner details", err)
	}
	owner, err := projectDonationReceipt(idempotency.ScopeDonation, []byte(`{"id":"4","status":"approved","review_result":null,"keys":[{"id":"1","usage":{"tokens_used":"42"}}]}`))
	if err != nil || bytes.Contains(owner, []byte("handling")) || !bytes.Contains(owner, []byte(`"unattributed_total_tokens":"42"`)) {
		t.Fatal("owner projection contains management details or lost the total", err)
	}
	for _, raw := range []string{
		`{"id":"1","status":"approved","review_result":null,"keys":[{"id":"2","smart_backoff_profile":"day","smart_backoff_rules":[],"smart_backoff":null,"service_statuses":[]}]}`,
		`{"donation_id":"1","key_id":"2","donation_revision":"4","key":{"id":"2","smart_backoff_profile":"day","smart_backoff_rules":[],"smart_backoff":null,"visible_models":[]}}`,
		retiredPolicy,
	} {
		got, err := projectDonationReceipt(idempotency.ScopeControlMutation, []byte(raw))
		if err != nil || !bytes.Contains(got, []byte(`"smart_backoff":null`)) || bytes.Contains(got, []byte("smart_backoff_")) {
			t.Fatalf("unexpected backoff projection %s %v", got, err)
		}
	}
}

func TestDonationReceiptMigration(t *testing.T) {
	vault := bootstrapTestVault(t)
	store, err := db.Open(bootstrapTestPath(t, "layouts.sqlite"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	// Reconstruct the oldest layout once. Copy each intermediate source we
	// need before adding receipts so no case can affect the next conversion.
	dbtest.WalkReleasedSchemas(t, store.DB(), func(version int) {
		if version != 54 && version != 59 && version != 63 {
			return
		}
		t.Run(strconv.Itoa(version), func(t *testing.T) {
			ctx := t.Context()
			path := dbtest.SnapshotForOfflineUpgrade(t, store.DB())
			source, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer source.Close()
			source.SetMaxOpenConns(1)
			mustExec(t, source, "PRAGMA foreign_keys=ON")
			now := time.Now().Unix()
			const insert = `INSERT INTO idempotency_records(scope,actor_scope_hash,key_hash,request_hash,state,http_status,response_body,created_at,expires_at)
				VALUES(?,zeroblob(32),?,zeroblob(32),'completed',200,?,?,?)`
			opaque := []byte{0xff, 1, 0, 127}
			fixtures := []struct {
				scope   string
				body    []byte
				created int64
			}{
				{"donation", []byte(retiredPolicy), now - 100},
				{"control_mutation", []byte(retiredPolicy), now - 100},
				{"donation", []byte(retiredPolicy), now - 86400},
				{"control_mutation", opaque, now - 100},
				{"control_mutation", []byte(`{"settings":{"smart_backoff_rules":[]},"seq":9007199254740993}`), now - 100},
			}
			for i, rec := range fixtures {
				mustExec(t, source, insert, rec.scope, bytes.Repeat([]byte{byte(i + 1)}, 32), rec.body, rec.created, rec.created+86400)
			}
			if err = source.Close(); err != nil {
				t.Fatal(err)
			}
			for _, apply := range []bool{false, true} {
				status, err := Run(ctx, path, vault, Options{Apply: apply})
				if err != nil || status.SourceSchemaVersion != version {
					t.Fatal(status, err)
				}
				err = db.InspectContext(ctx, path, vault, func(ctx context.Context, read *sql.DB) error {
					for i, rec := range fixtures {
						var body []byte
						err := read.QueryRowContext(ctx, `SELECT response_body FROM idempotency_records
							WHERE scope=? AND key_hash=? AND actor_scope_hash=zeroblob(32) AND request_hash=zeroblob(32)
							AND state='completed' AND http_status=200 AND created_at=? AND expires_at=?`,
							rec.scope, bytes.Repeat([]byte{byte(i + 1)}, 32), rec.created, rec.created+86400).Scan(&body)
						if err != nil {
							return err
						}
						if apply && i < 2 {
							got, err := donation.ReplayFailurePolicy(idempotency.Decision{ResponseBody: body, HTTPStatus: 200})
							if err != nil || !got.Replayed || got.Value.FailureStreak != "4" || !bytes.Contains(body, []byte(`"smart_backoff":null`)) {
								t.Fatal("cannot replay converted policy", err)
							}
						} else if !bytes.Equal(body, rec.body) {
							t.Fatalf("unexpected change to receipt %d during apply=%t", i, apply)
						}
					}
					return nil
				})
				if err != nil {
					t.Fatal(err)
				}
			}
		})
	})
}

func TestDonationReceiptSizeGuard(t *testing.T) {
	path, vault := bootstrapTestPath(t, "oversized.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	dbtest.RestoreSchema63Fixture(t, store.DB())
	now := time.Now().Unix()
	const receipt = `{"id":"3","status":"approved","review_result":null,"keys":[{"usage":{"tokens_used":"42"}}],"padding":""}`
	raw := []byte(strings.Replace(receipt, `"padding":""`, `"padding":"`+strings.Repeat("x", idempotency.MaxResponseBytes-len(receipt))+`"`, 1))
	mustExec(t, store.DB(), `INSERT INTO idempotency_records(scope,actor_scope_hash,key_hash,request_hash,state,http_status,response_body,created_at,expires_at)
		VALUES('donation',zeroblob(32),zeroblob(32),zeroblob(32),'completed',200,?,?,?)`, raw, now, now+86400)
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, apply := range []bool{false, true} {
		if _, err := Run(t.Context(), path, vault, Options{Apply: apply}); err == nil || !strings.Contains(err.Error(), strconv.FormatInt(now+86400, 10)) {
			t.Fatalf("missing original expiry or size check: %v", err)
		}
	}
	if err := db.InspectContext(t.Context(), path, vault, func(ctx context.Context, read *sql.DB) error {
		var original []byte
		err := read.QueryRowContext(ctx, `SELECT response_body FROM idempotency_records WHERE scope='donation' AND key_hash=zeroblob(32)`).Scan(&original)
		if !bytes.Equal(original, raw) {
			t.Fatal("oversize reply changed")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
