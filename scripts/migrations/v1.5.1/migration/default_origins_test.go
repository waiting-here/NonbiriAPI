package migration

import (
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/ddl"
)

func TestReleasedDefaultOriginCheckAndRollback(t *testing.T) {
	store, err := db.Open(bootstrapTestPath(t, "origins.sqlite"), bootstrapTestVault(t))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	d := store.DB()
	dbtest.RestoreSchema62Fixture(t, d)
	ctx := t.Context()
	conn, err := d.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, err = conn.ExecContext(ctx, `INSERT INTO users(id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(987,'origin fixture',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),100,100);
 INSERT INTO endpoints(user_id,connector_type,base_url,created_at,updated_at,native_service_mask,capability_origin) VALUES
 (987,'openai-compatible','https://first.example',1,1,49,'legacy'),(987,'openai-compatible','https://second.example',1,1,1,'user');`)
	if err != nil {
		t.Fatal(err)
	}
	// Retain the same physical connection to check its settings after a failure.
	for _, c := range []struct{ name, setup, wantError string }{
		{"unexpected released definition", "ALTER TABLE charity_binding_targets ADD COLUMN unexpected TEXT", "unexpected released definition"},
		{"failed data conversion", "CREATE TEMP TRIGGER fail_origin BEFORE UPDATE OF capability_origin ON endpoints BEGIN SELECT RAISE(ABORT,'fixture failure'); END", "fixture failure"},
		{"outer transaction rollback", "", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			tx, err := conn.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			if c.setup != "" {
				if _, err := tx.ExecContext(ctx, c.setup); err != nil {
					t.Fatal(err)
				}
			}
			err = migrateDefaultOrigins(ctx, tx)
			if c.wantError == "" {
				if err != nil {
					t.Fatal(err)
				}
				var origins string
				if err := tx.QueryRowContext(ctx, "SELECT group_concat(capability_origin,',' ORDER BY id) FROM endpoints").Scan(&origins); err != nil || origins != "default,user" {
					t.Fatal(origins, err)
				}
				if _, err := tx.ExecContext(ctx, "UPDATE endpoints SET capability_origin='legacy'"); err == nil {
					t.Fatal("current setting accepted retired origin")
				}
			} else if err == nil || !strings.Contains(err.Error(), c.wantError) {
				t.Fatalf("expected %s, got %v", c.wantError, err)
			}
			var writable int
			if err := tx.QueryRowContext(ctx, "PRAGMA writable_schema").Scan(&writable); err != nil || writable != 0 {
				t.Fatal("schema editing still enabled", writable, err)
			}
			if err := tx.Rollback(); err != nil {
				t.Fatal(err)
			}
			manifest, err := db.SchemaManifestHash(ctx, conn)
			if err != nil || manifest != ddl.Schema62ManifestHash {
				t.Fatal("released manifest after rollback", manifest, err)
			}
			var origins string
			if err := conn.QueryRowContext(ctx, "SELECT group_concat(capability_origin,',' ORDER BY id) FROM endpoints").Scan(&origins); err != nil || origins != "legacy,user" {
				t.Fatal(origins, err)
			}
		})
	}
}
