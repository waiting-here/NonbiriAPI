package imageactivity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/ddl"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/migration"
)

// Rebuild the released inherited policy and price receipt around a real
// accepted task, then edit the upgraded model through the public admin routes.
func TestInheritedPictureBookPolicyUpgradeAndEdits(t *testing.T) {
	f := newFixture(t)
	f.configure(t)
	task := f.submit(t, f.user, 2)
	modernID, err := db.GenerateOpaqueID("imdl_")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.database.Exec(`INSERT INTO image_activity_models(id,control_id,upstream_model_id,metadata_json,discovered_at)
 SELECT ?,control_id,'second-model','{}',discovered_at FROM image_activity_models WHERE id=?`, modernID, f.model); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.PutModelSettings(f.ctx(f.admin), f.admin, modernID, f.key(), ModelSettingsInput{ExpectedRevision: "0", Price: Price{"5", "0"}}); err != nil {
		t.Fatal(err)
	}
	if err := f.service.Close(); err != nil {
		t.Fatal(err)
	}

	var path string
	if err := f.database.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		t.Fatal(err)
	}
	if _, err := f.database.Exec(`CREATE TABLE fixture_modern_policy AS SELECT * FROM image_model_capability_revisions WHERE model_id=?;
DELETE FROM image_model_revision_policies;
DELETE FROM image_model_capability_revisions;
DELETE FROM image_task_price_receipts`, modernID); err != nil {
		t.Fatal(err)
	}
	dbtest.RestoreSchema62Fixture(t, f.database)
	if _, err := f.database.Exec(`INSERT INTO image_model_capability_revisions
 SELECT model_id,revision,1,'legacy','{}',
 json_object('parameters',json(parameters_json),'combinations',json(combinations_json),'mapping',json(mapping_json)),
 json_object('parameters',json(parameters_json),'combinations',json(combinations_json),'mapping',json(mapping_json)),NULL,created_at FROM image_model_revisions WHERE model_id=?;
 INSERT INTO image_task_price_receipts
 SELECT t.id,t.user_id,t.model_revision,t.model_revision,t.n,m.paper_price_mag,m.brush_price_mag,t.paper_charge_mag,t.brush_charge_mag,'legacy','',t.created_at
 FROM image_activity_tasks t JOIN image_model_revisions m ON m.model_id=t.model_id AND m.revision=t.model_revision;
 INSERT INTO image_model_capability_revisions
 SELECT model_id,revision,schema_version,readiness,char(10)||source_json,manual_json,effective_json||' ',candidate_hash,created_at FROM fixture_modern_policy;
 DROP TABLE fixture_modern_policy;
 INSERT INTO image_model_revision_policies SELECT model_id,revision,revision,revision FROM image_model_revisions`, f.model); err != nil {
		t.Fatal(err)
	}

	checkTask := func(data *sql.DB, state, finance string, upstream any) {
		t.Helper()
		var matches bool
		err := data.QueryRow("SELECT state=? AND finance_state=? AND upstream_revision IS ? FROM image_activity_tasks WHERE id=?", state, finance, upstream, task.ID).Scan(&matches)
		if err != nil || !matches {
			t.Fatalf("task lifecycle: want %s/%s upstream %v: %v", state, finance, upstream, err)
		}
	}
	checkTask(f.database, "queued", "reserved", 2)
	original := pictureBookHistory(t, f.database, task.ID)
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	_, err = migration.Run(ctx, path, f.vault, migration.Options{Apply: true, Progress: func(p migration.Progress) {
		if p.Phase == "commit" && p.State == "started" {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("upgrade cancellation: %v", err)
	}
	if err := db.InspectContext(t.Context(), path, f.vault, func(ctx context.Context, source *sql.DB) error {
		checkTask(source, "queued", "reserved", 2)
		digest, err := db.SchemaManifestHash(ctx, source)
		if err != nil || digest != ddl.Schema62ManifestHash || pictureBookHistory(t, source, task.ID) != original {
			t.Fatalf("late cancellation changed source: %s %v", digest, err)
		}
		var version int
		if err := source.QueryRow("SELECT schema_version FROM image_model_capability_revisions WHERE readiness='legacy'").Scan(&version); err != nil || version != 1 {
			t.Fatalf("rolled-back inherited format: %d %v", version, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if result, err := migration.Run(t.Context(), path, f.vault, migration.Options{Apply: true}); err != nil || result.Status != "converted" {
		t.Fatal(result, err)
	}
	target, err := db.Open(path, f.vault)
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	f.database = target.DB()
	cfg := f.service.config
	cfg.Database, cfg.ReadDatabase = target.DB(), target.ReadDB()
	repo, err := observability.NewRepository(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Diagnostics, f.source.Repository = repo, repo
	f.service, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if after := pictureBookHistory(t, f.database, task.ID); after != original {
		t.Fatalf("converted history changed: %s", after)
	}
	if _, err := f.database.Exec(`INSERT INTO image_model_capability_revisions
 SELECT model_id,78,1,readiness,source_json,manual_json,effective_json,candidate_hash,created_at
 FROM image_model_capability_revisions WHERE revision=1`); err == nil {
		t.Fatal("target accepted format 1")
	}

	routes := muxRoutes{mux: http.NewServeMux(), user: f.user, admin: f.admin}
	if err := RegisterRoutes(routes, routes, f.service); err != nil {
		t.Fatal(err)
	}
	read := func(revision string, price Price, enabled bool) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, adminPrefix+"/models/"+f.model, nil).WithContext(f.ctx(f.admin))
		response := httptest.NewRecorder()
		routes.mux.ServeHTTP(response, req)
		var model AdminModel
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &model) != nil || model.Revision != revision || model.Price != price || model.Enabled != enabled || model.CapabilityReadiness != "legacy" {
			t.Fatalf("inherited model: %d %s", response.Code, response.Body.String())
		}
		for _, key := range []ParameterKey{Prompt, N} {
			field := acceptedParameterCapability(t, model, key)
			if field.Source != "legacy" || field.Overridden {
				t.Fatalf("inherited field: %+v", field)
			}
		}
	}
	read("1", Price{"2", "1"}, true)
	checkTask(f.database, "queued", "reserved", 2)
	change := ModelSettingsInput{ExpectedRevision: "1", Enabled: true, Price: Price{"7", "4"}}
	if r := fixedAdminRequest(t, f, routes, http.MethodPut, "/models/"+f.model, change); r.Code != http.StatusOK {
		t.Fatalf("single price edit: %d %s", r.Code, r.Body.String())
	}
	read("2", change.Price, true)
	checkTask(f.database, "queued", "reserved", 2)
	change.ExpectedRevision, change.Enabled = "2", false
	if r := fixedAdminRequest(t, f, routes, http.MethodPost, "/models/batch", ModelSettingsBatch{Models: []ModelSettingsItem{{ID: f.model, Input: change}}}); r.Code != http.StatusOK {
		t.Fatalf("batch disable: %d %s", r.Code, r.Body.String())
	}
	read("3", change.Price, false)
	checkTask(f.database, "cancelled", "refunded", nil)
	change.ExpectedRevision, change.Enabled = "3", true
	if r := fixedAdminRequest(t, f, routes, http.MethodPut, "/models/"+f.model, change); r.Code != http.StatusOK {
		t.Fatalf("enable without new metadata: %d %s", r.Code, r.Body.String())
	}
	read("4", change.Price, true)
	checkTask(f.database, "cancelled", "refunded", nil)
	var total, current int
	if err := f.database.QueryRow("SELECT count(*),count(*) FILTER (WHERE schema_version=2) FROM image_model_capability_revisions").Scan(&total, &current); err != nil || total != 5 || current != total {
		t.Fatalf("current formats: %d of %d %v", current, total, err)
	}
	if after := pictureBookHistory(t, f.database, task.ID); after != original {
		t.Fatalf("model edits changed accepted history: %s", after)
	}
	f.checkLedger(t)
}

func pictureBookHistory(t *testing.T, data *sql.DB, task string) string {
	t.Helper()
	var snapshot string
	if err := data.QueryRow(`SELECT json_array(t.model_id,t.model_revision,t.n,t.reserve_operation_id,
 hex(t.paper_charge_mag),hex(t.brush_charge_mag),r.user_id,r.model_revision,r.pricing_revision,r.n,hex(r.unit_paper_mag),hex(r.unit_brush_mag),
 hex(r.total_paper_mag),hex(r.total_brush_mag),r.basis,r.price_key,r.created_at,p.capability_revision,p.pricing_revision,
 hex(q.default_paper_mag),hex(q.default_brush_mag),q.fallback,q.tiers_json,q.sizes_json,m.enabled,m.parameters_json,m.combinations_json,m.mapping_json,
 (SELECT json_group_array(json_array(model_id,revision,readiness,source_json,manual_json,effective_json,candidate_hash IS NULL,hex(candidate_hash),created_at) ORDER BY model_id)
  FROM image_model_capability_revisions WHERE revision=1))
 FROM image_activity_tasks t JOIN image_task_price_receipts r ON r.task_id=t.id
 JOIN image_model_revisions m ON m.model_id=t.model_id AND m.revision=t.model_revision
 JOIN image_model_revision_policies p ON p.model_id=t.model_id AND p.model_revision=t.model_revision
 JOIN image_model_pricing_revisions q ON q.model_id=p.model_id AND q.revision=p.pricing_revision WHERE t.id=?`, task).Scan(&snapshot); err != nil {
		t.Fatal(err)
	}
	return snapshot
}
