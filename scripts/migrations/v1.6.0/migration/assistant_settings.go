package migration

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"reflect"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/aiagent/presets"
)

//go:embed assistant_history/*.json
var assistantHistory embed.FS

//go:embed assistant_history/previous-donation-models-description.txt
var previousDonationModels string

//go:embed assistant_history/previous-memory-description.txt
var previousMemoryTool string

// Before named drivers, the only source was Chat Completions. It always
// reserved its configured output limit. Named profiles already store both.
func migrateDefaultDriver(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `UPDATE agent_request_settings
SET settings_json=json_insert(settings_json, '$.provider','chat_completions',
    '$.output_reserve_tokens',json_extract(settings_json,'$.max_output_tokens'))
WHERE id=1 AND json_type(settings_json,'$.provider') IS NULL
    AND json_type(settings_json,'$.output_reserve_tokens') IS NULL
    AND json_type(settings_json,'$.max_output_tokens')='integer'
    AND json_extract(settings_json,'$.max_output_tokens')>0`)
	return err
}

func readAssistantPreset(files embed.FS, path string, out any) error {
	raw, err := files.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// Persist the defaults previously applied on every read. Only exact matches
// qualify, including the complete set of fields in each template message.
func migrateAssistantSettings(ctx context.Context, tx *sql.Tx) error {
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT config_json FROM ai_agent_settings WHERE id=1`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var value any
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return err
	}
	config, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	changed := false
	for _, template := range []struct {
		key, current string
		previous     []string
	}{
		{"chat_template", "chat.json", []string{"v151-preview-chat.json", "v150-chat.json", "previous-chat.json", "v135-chat.json"}},
		{"auto_template", "auto-review.json", []string{"v135-auto-review.json"}},
	} {
		for _, name := range template.previous {
			var prior, current any
			if err := readAssistantPreset(assistantHistory, "assistant_history/"+name, &prior); err != nil {
				return err
			}
			if !reflect.DeepEqual(config[template.key], prior) {
				continue
			}
			if err := readAssistantPreset(presets.Files, template.current, &current); err != nil {
				return err
			}
			config[template.key] = current
			changed = true
			break
		}
	}

	var current, previous map[string]string
	if err := readAssistantPreset(presets.Files, "tool-descriptions.json", &current); err != nil {
		return err
	}
	if err := readAssistantPreset(assistantHistory, "assistant_history/previous-tool-descriptions.json", &previous); err != nil {
		return err
	}
	for _, key := range []string{"tools", "tool_descriptions"} {
		if config[key] == nil {
			config[key] = make(map[string]any)
		}
	}
	tools, _ := config["tools"].(map[string]any)
	descriptions, _ := config["tool_descriptions"].(map[string]any)
	for name, description := range current {
		if _, exists := tools[name]; tools != nil && !exists {
			tools[name] = true
			changed = true
		}
		stored, exists := descriptions[name]
		text, _ := stored.(string)
		matches := text != "" && (text == previous[name] ||
			name == "donation_models" && text == previousDonationModels ||
			name == "edit_memory" && text == previousMemoryTool)
		if descriptions != nil && (!exists || matches && text != description) {
			descriptions[name] = description
			changed = true
		}
	}
	if !changed {
		return nil
	}
	next, err := json.Marshal(config)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE ai_agent_settings SET config_json=? WHERE id=1`, string(next))
	return err
}
