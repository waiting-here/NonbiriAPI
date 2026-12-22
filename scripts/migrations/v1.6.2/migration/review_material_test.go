package migration

import (
	"bytes"
	"database/sql"
	"encoding/hex"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

func TestOfflineReviewAndRateWindows(t *testing.T) {
	for _, source := range []int{56, 62} {
		t.Run(strconv.Itoa(source), func(t *testing.T) {
			ctx := t.Context()
			path, vault := bootstrapTestPath(t, "review.sqlite"), bootstrapTestVault(t)
			current, err := db.Open(path, vault)
			if err != nil {
				t.Fatal(err)
			}
			sourceDB := current.DB()
			if source == 56 {
				dbtest.RestoreSchema56Fixture(t, sourceDB)
			} else {
				dbtest.RestoreSchema62Fixture(t, sourceDB)
			}
			mustExec(t, sourceDB, `INSERT INTO users(id,discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES(17,'report-fixture','reporter',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
			accounts, err := continuity.New(sourceDB, vault, sourceDB)
			if err != nil {
				t.Fatal(err)
			}
			id, err := accounts.KeyForDiscord("report-fixture")
			if err != nil {
				t.Fatal(err)
			}
			accounts.Close()
			if source == 62 {
				mustExec(t, sourceDB, `INSERT INTO user_continuity_identities VALUES(17,?)`, id[:])
			}
			// Frozen v1.5.0 hash framing for the synthetic master and account above.
			old, _ := hex.DecodeString("bd1d53b2c261423f237b44d50c8b32d427d977e741f6d70fec86f7250a892a73")
			stable, _ := hex.DecodeString("de63114642f1a68f3fefed95d42e90f4f712f2050594f878b640d3d39d0e3df1")
			now := time.Now().Unix()
			start := now - now%600
			unknown := bytes.Repeat([]byte{0xf7}, 32)
			for _, v := range []struct {
				hash         []byte
				start, count int64
			}{{old[:], start, 6}, {stable[:], start, 4}, {old[:], start - 1800, 7}, {unknown, start, 9}} {
				mustExec(t, sourceDB, `INSERT INTO report_rate_buckets VALUES('account',?,?,?,?,?)`, v.hash, v.start, v.count, v.start+20, v.start+1200)
			}
			const body = "synthetic-review-fixture"
			for i := 1; i <= 5; i++ {
				cid := bytes.Repeat([]byte{byte(i)}, 16)
				credential, err := secret.NewGenerationTwoEndpointKeyContext(cid)
				if err != nil {
					t.Fatal(err)
				}
				plain := body
				if i == 4 {
					plain += "!"
				}
				sealed, err := vault.SealForGenerationTwoContext([]byte(plain), credential)
				if err != nil {
					t.Fatal(err)
				}
				var orphan, known any
				if i == 3 {
					orphan = 5
				}
				if i == 5 {
					known = bytes.Repeat([]byte{77}, 32)
				}
				mustExec(t, sourceDB, `INSERT INTO endpoint_key_secrets(id,context_id,encrypted_secret,created_at,orphaned_at,key_body_review_hmac) VALUES(?,?,?,1,?,?)`, i, cid, sealed, orphan, known)
			}
			if err := current.Close(); err != nil {
				t.Fatal(err)
			}
			sourceSQL, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer sourceSQL.Close()
			sourceSQL.SetMaxIdleConns(0)
			if _, err := Run(ctx, path, vault, Options{}); err != nil {
				t.Fatal(err)
			}
			var filled int
			if err := sourceSQL.QueryRow("SELECT COUNT(*) FROM endpoint_key_secrets WHERE key_body_review_hmac IS NOT NULL").Scan(&filled); err != nil || filled != 1 {
				t.Fatal("check rewrote source", err)
			}
			// A rejected write after the credential pass must roll back both passes.
			if source == 62 {
				mustExec(t, sourceSQL, `UPDATE user_continuity_identities SET identity_key=zeroblob(32) WHERE user_id=17`)
				for _, apply := range []bool{false, true} {
					_, err := Run(ctx, path, vault, Options{Apply: apply})
					if err == nil || !strings.Contains(err.Error(), "active account report windows") || strings.Contains(err.Error(), body) {
						t.Fatal("invalid binding or diagnostic")
					}
				}
				var version int
				if err := sourceSQL.QueryRow("SELECT version FROM schema_state").Scan(&version); err != nil || version != 62 {
					t.Fatal("source marker changed", err)
				}
				if err := sourceSQL.QueryRow("SELECT COUNT(*) FROM endpoint_key_secrets WHERE key_body_review_hmac IS NOT NULL").Scan(&filled); err != nil || filled != 1 {
					t.Fatal("partial credential conversion", err)
				}
				mustExec(t, sourceSQL, `UPDATE user_continuity_identities SET identity_key=? WHERE user_id=17`, id[:])
			}
			if _, err := Run(ctx, path, vault, Options{Apply: true}); err != nil {
				t.Fatal(err)
			}
			var ok bool
			if err := sourceSQL.QueryRow(`SELECT length(a.key_body_review_hmac)=32 AND a.key_body_review_hmac=b.key_body_review_hmac AND a.key_body_review_hmac<>d.key_body_review_hmac AND c.key_body_review_hmac IS NULL AND e.key_body_review_hmac=? FROM endpoint_key_secrets a,endpoint_key_secrets b,endpoint_key_secrets c,endpoint_key_secrets d,endpoint_key_secrets e WHERE a.id=1 AND b.id=2 AND c.id=3 AND d.id=4 AND e.id=5`, bytes.Repeat([]byte{77}, 32)).Scan(&ok); err != nil || !ok {
				t.Fatal("credential identity or orphan changed", err)
			}
			for _, v := range []struct {
				hash        []byte
				start, want int64
			}{{old[:], start, 0}, {stable[:], start, 10}, {old[:], start - 1800, 7}, {unknown, start, 9}} {
				var n int64
				if err := sourceSQL.QueryRow(`SELECT COALESCE(SUM(count),0) FROM report_rate_buckets WHERE scope='account' AND scope_hash=? AND window_start=? AND expires_at=?`, v.hash, v.start, v.start+1200).Scan(&n); err != nil || n != v.want {
					t.Fatal("changed report window:", n, err)
				}
			}
		})
	}
}
