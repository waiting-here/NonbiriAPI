package imageactivity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/limitedactivities"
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
 SELECT model_id,revision,1,'legacy',printf('%-262144s',char(10)||'{"parameters":[]}'),
 printf('%-262144s',json_object('parameters',json(parameters_json),'combinations',json(combinations_json),'mapping',json(mapping_json))),
 printf('%-262144s',json_object('parameters',json(parameters_json),'combinations',json(combinations_json),'mapping',json(mapping_json))),NULL,created_at FROM image_model_revisions WHERE model_id=?;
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
	f.limited, err = limitedactivities.New(limitedactivities.Config{Database: f.database, Users: cfg.Users, Admins: cfg.Admins, Gate: admission{}, Keys: f.vault, Registry: limitedactivities.NewRegistry(f.service), Now: cfg.Now})
	if err != nil {
		t.Fatal(err)
	}
	if after := pictureBookHistory(t, f.database, task.ID); after != original {
		t.Fatalf("converted history changed (%d bytes)", len(after))
	}
	if _, err := f.database.Exec(`INSERT INTO image_model_capability_revisions
 SELECT model_id,78,1,readiness,inherited_json,source_json,manual_json,effective_json,candidate_hash,created_at
 FROM image_model_capability_revisions WHERE revision=1`); err == nil {
		t.Fatal("target accepted format 1")
	}

	if _, err := f.database.Exec(`INSERT INTO image_model_capability_revisions
 SELECT model_id,78,2,'legacy',inherited_json,source_json,manual_json,effective_json,candidate_hash,created_at
 FROM image_model_capability_revisions WHERE revision=1`); err == nil {
		t.Fatal("target accepted retired readiness")
	}
	pending, err := f.service.GetAdminModel(f.ctx(f.admin), f.admin, modernID)
	if err != nil || pending.CapabilityReadiness != "pending" {
		t.Fatalf("unrecognized model: %+v, %v", pending, err)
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
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &model) != nil || model.Revision != revision || model.Price != price || model.Enabled != enabled || model.CapabilityReadiness != "ready" || model.CatalogType != "image" {
			t.Fatalf("inherited model: %d %s", response.Code, response.Body.String())
		}
		for _, key := range []ParameterKey{Prompt, N} {
			field := acceptedParameterCapability(t, model, key)
			if field.Source != "inherited" || field.Overridden {
				t.Fatalf("inherited field: %+v", field)
			}
		}
	}
	read("1", Price{"2", "1"}, true)
	if models, err := f.service.UserModels(f.ctx(f.user), f.user, 10, ""); err != nil || len(models.Data) != 1 || models.Data[0].ID != f.model {
		t.Fatalf("available models: %+v %v", models, err)
	}

	checkTask(f.database, "queued", "reserved", 2)
	// Previously saved metadata may already be recognizable. Pricing and
	// enablement alone cannot accept a different capability or adapter.
	if _, err = f.database.Exec("UPDATE image_activity_models SET metadata_json=? WHERE id=?", string(fixedMetadata(`{}`, `{}`)), f.model); err != nil {
		t.Fatal(err)
	}
	change := ModelSettingsInput{ExpectedRevision: "1", Enabled: true, Price: Price{"7", "4"}}
	single := fixedAdminRequest(t, f, routes, http.MethodPut, "/models/"+f.model, change)
	var receipt ModelReceipt
	if single.Code != http.StatusOK || json.Unmarshal(single.Body.Bytes(), &receipt) != nil || receipt != (ModelReceipt{ID: f.model, Revision: "2", CapabilityRevision: "1", PricingRevision: "2"}) {
		t.Fatalf("price edit receipt: %d %s", single.Code, single.Body.String())
	}
	read("2", change.Price, true)
	checkTask(f.database, "queued", "reserved", 2)
	change.ExpectedRevision, change.Enabled = "2", false
	batch := fixedAdminRequest(t, f, routes, http.MethodPost, "/models/batch", ModelSettingsBatch{Models: []ModelSettingsItem{{ID: f.model, Input: change}}})
	var result BatchModelResult
	if batch.Code != http.StatusOK || json.Unmarshal(batch.Body.Bytes(), &result) != nil || !result.Applied || len(result.Receipts) != 1 || result.Receipts[0] != (ModelReceipt{ID: f.model, Revision: "3", CapabilityRevision: "1", PricingRevision: "2"}) {
		t.Fatalf("batch availability receipt: %d %s", batch.Code, batch.Body.String())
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
	if err := f.database.QueryRow("SELECT count(*),count(*) FILTER (WHERE schema_version=2) FROM image_model_capability_revisions").Scan(&total, &current); err != nil || total != 2 || current != total {
		t.Fatalf("current formats: %d of %d %v", current, total, err)
	}
	if after := pictureBookHistory(t, f.database, task.ID); after != original {
		t.Fatalf("model edits changed accepted history (%d bytes)", len(after))
	}
	checkInheritedPictureEdits(t, f, task.ID)
	f.checkLedger(t)
}

// Follow the authenticated public selection and submission through a subsequent
// model edit. The worker and the user's export use the accepted price.
func checkInheritedPictureEdits(t *testing.T, f *fixture, previousTask string) {
	t.Helper()
	f.tx(t, func(tx *sql.Tx) {
		var capabilityRows, pricingRows, documentBytes int
		var references string
		err := tx.QueryRow(`SELECT count(*),sum(length(CAST(source_json AS BLOB))+length(CAST(manual_json AS BLOB))+length(CAST(effective_json AS BLOB))),
            (SELECT count(*) FROM image_model_pricing_revisions WHERE model_id=?),
            (SELECT group_concat(capability_revision||'/'||pricing_revision,',' ORDER BY model_revision) FROM image_model_revision_policies WHERE model_id=?)
            FROM image_model_capability_revisions WHERE model_id=?`, f.model, f.model, f.model).Scan(&capabilityRows, &documentBytes, &pricingRows, &references)
		if err != nil || capabilityRows != 1 || documentBytes != 3*262144 || pricingRows != 2 || references != "1/1,1/2,1/2,1/2" {
			t.Fatalf("capability rows=%d bytes=%d prices=%d links=%s err=%v", capabilityRows, documentBytes, pricingRows, references, err)
		}
		t.Logf("after price/disable/enable: capability rows=%d bytes=%d prices=%d links=%s", capabilityRows, documentBytes, pricingRows, references)
	})
	old, err := f.service.GetAdminModel(f.ctx(f.admin), f.admin, f.model)
	if err != nil {
		t.Fatal(err)
	}
	profile := CapabilityProfile{Version: 1, Fields: []ProfileField{
		{Rule: old.Parameters[0], SupportPointer: "/undocumented_prompt"}, {Rule: old.Parameters[1]},
	}}
	if _, err := f.service.PutProfile(f.ctx(f.admin), f.admin, f.key(), ProfileInput{ExpectedRevision: "0", Profile: profile}); err != nil {
		t.Fatal(err)
	}
	refresh, err := f.service.RefreshModels(f.ctx(f.admin), f.admin, f.key())
	if err != nil {
		t.Fatal(err)
	}
	f.wait(t, func() bool {
		r, e := f.service.GetRefresh(f.ctx(f.admin), f.admin, refresh.Value.Operation.ID)
		return e == nil && r.State == "succeeded"
	})
	review, err := f.service.ReviewCapabilities(f.ctx(f.admin), f.admin, f.model)
	if err != nil || review.Source.Readiness != "pending" {
		t.Fatalf("partial candidate: %+v %v", review, err)
	}
	if _, err = f.service.ApplyCapabilities(f.ctx(f.admin), f.admin, f.key(), f.model, CapabilityApplyInput{SnapshotID: review.SnapshotID, ExpectedRevision: old.Revision, Confirm: true}); err != nil {
		t.Fatal(err)
	}
	partial, err := f.service.GetAdminModel(f.ctx(f.admin), f.admin, f.model)
	if err != nil || partial.CapabilityReadiness != "ready" || partial.CatalogType != "image" || acceptedParameterCapability(t, partial, Prompt).Source != "inherited" || acceptedParameterCapability(t, partial, N).Source != "profile" {
		t.Fatalf("partial recognition: %+v %v", partial, err)
	}
	input := SubmitInput{ModelID: f.model, ExpectedModelRevision: partial.Revision, ExpectedPricingRevision: partial.PricingRevision, Prompt: "a paper crane", N: ptr(1)}
	quote, err := f.service.Quote(f.ctx(f.user), f.user, input)
	if err != nil || quote.Total != (Price{"7", "4"}) || quote.ModelRevision != "5" || quote.PricingRevision != "2" {
		t.Fatalf("quote: %+v %v", quote, err)
	}
	accepted, err := f.service.Submit(f.ctx(f.user), f.user, f.key(), input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.GetTask(f.ctx(f.other), f.other, accepted.Value.Task.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("task ownership: %v", err)
	}
	rules := append([]ParameterRule(nil), old.Parameters...)
	for i := range rules {
		if rules[i].Key == Prompt {
			rules[i].MaxLength = ptr(128)
		}
	}
	_, err = f.service.PutModel(f.ctx(f.admin), f.admin, f.model, f.key(), ModelInput{ExpectedRevision: partial.Revision, Enabled: true, Price: Price{"8", "2"}, DisplayName: old.DisplayName, Description: old.Description, Parameters: rules, Combinations: old.Combinations, Mapping: old.Mapping, CatalogType: old.CatalogType})
	if err != nil {
		t.Fatal(err)
	}
	edited, err := f.service.GetAdminModel(f.ctx(f.admin), f.admin, f.model)
	if err != nil || acceptedParameterCapability(t, edited, Prompt).Source != "manual" || acceptedParameterCapability(t, edited, N).Source != "profile" {
		t.Fatalf("per-field edit: %+v %v", edited, err)
	}
	if row, err := f.service.readTask(t.Context(), accepted.Value.Task.ID); err != nil || row.modelRevision != 5 || row.upstreamRevision != 2 || row.state != "queued" {
		t.Fatalf("accepted snapshots before dispatch: %+v %v", row, err)
	}
	f.wait(t, func() bool {
		result, e := f.service.GetTask(f.ctx(f.user), f.user, accepted.Value.Task.ID)
		return e == nil && result.Status == "succeeded"
	})
	f.tx(t, func(tx *sql.Tx) {
		record, err := modelTx(t.Context(), tx, f.model, 4)
		if err != nil || !reflect.DeepEqual(record.parameterCapabilities, old.ParameterCapabilities) {
			t.Fatalf("immutable lineage: %+v %v", record.parameterCapabilities, err)
		}
		var oldBasis, paidBasis string
		var priceRevision, modelRevision int
		if err := tx.QueryRow("SELECT basis FROM image_task_price_receipts WHERE task_id=?", previousTask).Scan(&oldBasis); err != nil || oldBasis != "legacy" {
			t.Fatalf("historical price basis %q: %v", oldBasis, err)
		}
		if err := tx.QueryRow("SELECT basis,pricing_revision,model_revision FROM image_task_price_receipts WHERE task_id=?", accepted.Value.Task.ID).Scan(&paidBasis, &priceRevision, &modelRevision); err != nil || paidBasis != quote.Basis || priceRevision != 2 || modelRevision != 5 {
			t.Fatalf("accepted price basis: %s %d/%d %v", paidBasis, priceRevision, modelRevision, err)
		}
		out, err := f.service.ExportUserTx(t.Context(), tx, f.user, f.now.Load(), 100)
		if err != nil || len(out.Tasks) != 2 {
			t.Fatalf("export %+v %v", out, err)
		}
		for _, task := range out.Tasks {
			if task.ID == previousTask && (task.BillingState != "refunded" || task.Refund != (Price{"4", "2"})) || task.ID == accepted.Value.Task.ID && (task.BillingState != "charged" || task.Charge != (Price{"7", "4"})) {
				t.Fatalf("export used current prices: %+v", task)
			}
		}
	})
	// The actual refresh can now accept the available metadata.
	f.tx(t, func(tx *sql.Tx) {
		if _, err := tx.Exec("UPDATE image_activity_models SET metadata_json=? WHERE id=?", string(fixedMetadata(`{}`, `{}`)), f.model); err != nil {
			t.Fatal(err)
		}
		if err := refreshAutomaticModelTx(t.Context(), tx, f.model, f.now.Load()); err != nil {
			t.Fatal(err)
		}
		current, err := modelTx(t.Context(), tx, f.model, 0)
		if err != nil || current.revision != 7 || current.capabilityRevision != 7 || current.pricingRevision != 6 || current.readiness != "ready" || current.input.Price != edited.Price || len(current.inherited.Parameters) != 0 {
			t.Fatalf("catalog refresh: %+v %v", current, err)
		}
		for _, field := range current.parameterCapabilities {
			if field.Source != "discovered" {
				t.Fatalf("recognized field %+v", field)
			}
		}
		if err = refreshAutomaticModelTx(t.Context(), tx, f.model, f.now.Load()); err != nil {
			t.Fatal(err)
		}
		var last int
		if err = tx.QueryRow("SELECT current_revision FROM image_activity_models WHERE id=?", f.model).Scan(&last); err != nil || last != 7 {
			t.Fatalf("identical refresh: %d %v", last, err)
		}
	})
}

func pictureBookHistory(t *testing.T, data *sql.DB, task string) string {
	t.Helper()
	var snapshot string
	if err := data.QueryRow(`SELECT json_array(t.model_id,t.model_revision,t.n,t.reserve_operation_id,
 hex(t.paper_charge_mag),hex(t.brush_charge_mag),r.user_id,r.model_revision,r.pricing_revision,r.n,hex(r.unit_paper_mag),hex(r.unit_brush_mag),
 hex(r.total_paper_mag),hex(r.total_brush_mag),r.basis,r.price_key,r.created_at,p.capability_revision,p.pricing_revision,
 hex(q.default_paper_mag),hex(q.default_brush_mag),q.fallback,q.tiers_json,q.sizes_json,m.enabled,m.parameters_json,m.combinations_json,m.mapping_json,
 (SELECT json_group_array(json_array(model_id,revision,source_json,manual_json,effective_json,candidate_hash IS NULL,hex(candidate_hash),created_at) ORDER BY model_id)
  FROM image_model_capability_revisions WHERE revision=1))
 FROM image_activity_tasks t JOIN image_task_price_receipts r ON r.task_id=t.id
 JOIN image_model_revisions m ON m.model_id=t.model_id AND m.revision=t.model_revision
 JOIN image_model_revision_policies p ON p.model_id=t.model_id AND p.model_revision=t.model_revision
 JOIN image_model_pricing_revisions q ON q.model_id=p.model_id AND q.revision=p.pricing_revision WHERE t.id=?`, task).Scan(&snapshot); err != nil {
		t.Fatal(err)
	}
	return snapshot
}
