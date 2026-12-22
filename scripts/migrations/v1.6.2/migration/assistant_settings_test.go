package migration

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/aiagent/presets"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
)

func TestAssistantSettingsConversion(t *testing.T) {
	store, err := db.Open(bootstrapTestPath(t, "assistant.sqlite"), bootstrapTestVault(t))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	d := store.DB()
	dbtest.RestoreSchema63Fixture(t, d)
	ctx := t.Context()
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO agent_request_settings(id,revision,settings_json,encrypted_key,updated_at)
		VALUES(1,3,'{"max_output_tokens":713,"model":"custom","extra_parameters":{"x":1234567890123456789}}','stored',100)`); err != nil {
		t.Fatal(err)
	}
	if err := migrateDefaultDriver(ctx, tx); err != nil {
		t.Fatal(err)
	}
	var driverOK bool
	if err := tx.QueryRowContext(ctx, `SELECT settings_json->>'provider'='chat_completions'
		AND settings_json->>'output_reserve_tokens'=713 AND settings_json->>'model'='custom'
		AND settings_json->'$.extra_parameters.x'='1234567890123456789'
		AND revision=3 AND encrypted_key='stored' AND updated_at=100 FROM agent_request_settings WHERE id=1`).Scan(&driverOK); err != nil || !driverOK {
		t.Fatal("default driver settings or metadata changed", err)
	}
	if err := migrateAssistantSettings(ctx, tx); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM ai_agent_settings").Scan(&count); err != nil || count != 0 {
		t.Fatalf("created settings without an owner: %d, %v", count, err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO ai_agent_settings(id,revision,mode,config_json,search_secret,owner_id,owner_label,updated_at)
		VALUES(1,7,'preview','{}',x'0123',42,'owner',100)`); err != nil {
		t.Fatal(err)
	}
	convert := func(config map[string]any) map[string]any {
		t.Helper()
		raw, err := json.Marshal(config)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, "UPDATE ai_agent_settings SET config_json=?", string(raw)); err != nil {
			t.Fatal(err)
		}
		if err := migrateAssistantSettings(ctx, tx); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRowContext(ctx, `SELECT config_json FROM ai_agent_settings WHERE id=1 AND revision=7 AND mode='preview'
			AND search_secret=x'0123' AND owner_id=42 AND owner_label='owner' AND updated_at=100`).Scan(&raw); err != nil {
			t.Fatal("settings metadata changed", err)
		}
		var result map[string]any
		if err := json.Unmarshal(raw, &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	preset := func(previous bool, name string) any {
		t.Helper()
		files := presets.Files
		if previous {
			files, name = assistantHistory, "assistant_history/"+name
		}
		var value any
		if err := readAssistantPreset(files, name, &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	chat, auto := preset(false, "chat.json"), preset(false, "auto-review.json")
	descriptions := preset(false, "tool-descriptions.json").(map[string]any)
	for _, name := range []string{"previous-chat.json", "v135-chat.json", "v150-chat.json", "v151-preview-chat.json"} {
		old := preset(true, name)
		config := map[string]any{"chat_template": old, "auto_template": preset(true, "v135-auto-review.json")}
		updated := convert(config)
		if !reflect.DeepEqual(updated["chat_template"], chat) || !reflect.DeepEqual(updated["auto_template"], auto) ||
			!reflect.DeepEqual(updated["tool_descriptions"], descriptions) {
			t.Fatalf("did not carry forward the defaults from %s", name)
		}
		old.([]any)[0].(map[string]any)["content"] = "Custom instruction"
		if !reflect.DeepEqual(convert(config)["chat_template"], old) {
			t.Fatalf("replaced custom template derived from %s", name)
		}
	}
	custom := preset(true, "v135-auto-review.json").([]any)
	custom[0].(map[string]any)["extension"] = true
	old := preset(true, "previous-tool-descriptions.json").(map[string]any)
	old["review_history"] = "Review instructions"
	old["management_read"] = ""
	old["donation_models"] = previousDonationModels
	old["edit_memory"] = previousMemoryTool
	delete(old, "users")
	updated := convert(map[string]any{
		"auto_template": custom, "tools": map[string]bool{"refresh_models": false},
		"tool_descriptions": old, "chat_prefill": "Prefill", "extension": json.Number("1234567890123456789"),
	})
	descriptions["review_history"] = old["review_history"]
	descriptions["management_read"] = ""
	if !reflect.DeepEqual(updated["tool_descriptions"], descriptions) || !reflect.DeepEqual(updated["auto_template"], custom) || updated["chat_prefill"] != "Prefill" {
		t.Fatal("custom, empty, missing or default tool descriptions or custom template lost")
	}
	tools := updated["tools"].(map[string]any)
	for name := range descriptions {
		if tools[name] != (name != "refresh_models") {
			t.Errorf("incorrect switch for %s", name)
		}
	}
	var extension string
	if err := tx.QueryRowContext(ctx, "SELECT config_json -> 'extension' FROM ai_agent_settings").Scan(&extension); err != nil || extension != "1234567890123456789" {
		t.Fatal("lost precision in an unrelated field", err)
	}
}
