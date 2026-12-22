# Built-in assistant presets

These files are embedded in the binary. They contain no instance configuration, accounts, hosts or credentials.

- `auto-review.json` and `chat.json` contain the initial message arrays. `{{memory}}` inserts the corresponding shared memory; `{{intelligence}}` inserts the current donation snapshot; the standalone `{{conversation}}` node preserves original conversation and tool-message roles.
- `auto-review-memory.md` and `chat-memory.md` are shown only when that memory has never been saved. Their initial revision is `0`. A saved empty body stays empty. The displayed initial text is the before-state for the first edit, diff and history entry.
- `tool-descriptions.json` supplies editable descriptions for the fifteen available tools. Names, parameter schemas, available actions and authorization come from code. Descriptions are applied only after permission and enabled-tool filtering.

New installations start with these defaults. The [offline conversion from schemas earlier than 64](../../../scripts/migrations/v1.6.2/migration/assistant_settings.go) uses the same files to update exact matches for prior built-in templates and individual tool descriptions. It fills in missing descriptions and enables tools that had no saved choice. Custom templates, explicitly cleared descriptions and disabled tools stay as saved. Upgrades from schemas 64 and 65 skip this step. The running service reads saved settings directly.

Settings GET returns all fifteen descriptions. Settings PUT accepts a partial `tool_descriptions` object. Omitted names keep their current descriptions, an empty string clears one, and an omitted or null object preserves all. Unknown names are rejected. Each normalized description is limited to 16 KiB and the set to 256 KiB. Line endings are stored as LF. A live tool loop uses current descriptions on its next model request.

The presets do not enable calls: automatic review remains off, chat remains closed, assistant prefills remain empty, and a configured model driver is still required. Administrators can edit templates, memories and descriptions through the existing settings pages. These texts guide the model; current server checks, resource versions and the final transaction remain authoritative.

Typed site-data tools expose optional filters, not page controls. The donations, donation model catalog, review history, charity model and profile searches return every authorized match in `data` with a decimal-string `total`. Donation rows include safe uses and applicable pending signatures; charity model results specify `binding_scope` for the returned models and include only authorized bindings. Model catalog and review history filters may omit the donation ID. Targeted sensitive account reads retain their separate permissions and response objects. Complete results remain subject to the existing explicit context/request size failure; they are never silently shortened. Saved custom descriptions remain unchanged.
