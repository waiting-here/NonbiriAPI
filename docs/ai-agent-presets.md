# Management assistant presets

The experimental management assistant includes editable message templates, two
shared memories, one personal memory per operator and editable tool descriptions. They are embedded in
the binary, so deployment does not need the source files at runtime. The
presets contain no instance configuration or credentials.

Automatic review defaults to `off`, chat defaults to closed, and assistant
prefills are empty. An administrator must configure and select a driver before calls can run: Chat
Completions, external Responses, the instance's ChatGPT connection, or a
separately connected Codex source for explicitly assigned conversations.
Tool switches default to enabled; each
actual tool still depends on current permissions, configuration and whether
the job is a conversation or automatic review.

## The two workflows

| Preset | Purpose | Editable source |
| --- | --- | --- |
| Automatic review | Check the whole pending submission against current evidence and existing charity targets. | [Messages](../internal/aiagent/presets/auto-review.json), [initial memory](../internal/aiagent/presets/auto-review-memory.md) |
| Conversation | Answer in approachable language, explain the practical impact, and tailor drafts to their recipient. Use authorized tools for evidence and propose changes for approval. | [Messages](../internal/aiagent/presets/chat.json), [initial memory](../internal/aiagent/presets/chat-memory.md) |

Automatic review runs after deterministic approval rules. Its preset asks for
verified model and service compatibility, at least one valid binding for an
approval, and manual handling when evidence or a suitable existing target is
missing. Internal reasons and donor-visible notes are separate. Automatic
review cannot create charity models; approval and its bindings must succeed
together. Only new or modified pending submissions enter this workflow while
enabled; enabling it does not enqueue old pending records.

The conversation preset guides the assistant across direct answers, troubleshooting,
trade-off discussions, drafting and brief chat while distinguishing listed catalog
models from active charity bindings, proposed plans from executed actions, and
accepted tasks from completed outcomes. It asks the assistant to use current
resource IDs and versions, explain material consequences and report completion
only after a successful execution receipt. If that receipt is missing, the
assistant can verify the current state, while the cause of the change remains
unconfirmed. An explicit request for a lasting communication preference uses
the operator's personal memory and preserves its existing content. Business and model-proposed memory
changes require approval of the exact plan. Server checks enforce current
authority, resource versions and the final transaction; prompts and model output
do not guarantee correctness or grant permissions.

## Configure and adjust

1. In administrator assistant settings, configure a driver profile and choose
   its model. Bind the global default, automatic review, administrator chat
   or steward chat as needed; administrators can set an individual steward
   override or leave that operator inheriting the workflow choice. Model discovery can precede model selection. For
   ChatGPT, import the local helper's encrypted connection file first. For
   [Codex](codex-agent.md), complete device-code authorization and bind only
   administrator chat or a specific steward; global/steward defaults and
   automatic review cannot use Codex. Only
   administrators can change sources or credentials; failures do not switch
   providers. Optional prefill depends on the selected upstream's support.
2. Read the preset messages and [tool descriptions](../internal/aiagent/presets/tool-descriptions.json).
   Adjust language, explanations and when a tool is useful. Keep the actual
   tool names and parameters; changing descriptive text does not add a tool,
   alter its input schema or expand authority.
3. Administrators can put lasting, non-secret site guidance in shared memory.
   Operators can maintain their own personal memory; only administrators can
   select another owner. Read the current text and revision before saving.
   Model-proposed edits show the before/after text and wait for plan approval.
4. Enable chat when it is wanted. For automatic review, `preview` records
   advice without applying it; `auto` may apply valid results. These switches
   are independent. Review suggestions and execution receipts separately.

Templates are ordered `{role,content}` arrays using `system`, `user` and
`assistant` roles. Both templates include `{{memory}}`; automatic review also
includes `{{intelligence}}`. Keep exactly one standalone `{{conversation}}`
node in the chat template so original message roles and tool-result IDs are
preserved. The default chat template also inserts `{{interlocutor}}` and
`{{personal_memory}}` before the conversation. The first is trusted
`{id,role,name}` JSON for the current operator; the second is that operator's
personal memory. Expansion is single-pass and cannot grant permissions.
Each template permits up to 100 messages and 1 MiB of combined
content. `auto_prefill` and `chat_prefill` append optional assistant text and
default to empty.

The fifteen description keys are `donations`, `donation_models`, `review_history`,
`charity_models`, `charity_binding_presets`, `users`, `site_status`,
`web_search`, `propose_operations`, `edit_memory`, `management_history`,
`management_catalog`, `management_read`, `refresh_models` and
`propose_management_operation`.
Read tools provide only authorized data. Search additionally
requires its configured service and key. Plans and memory writes are available
only in conversation mode, with the corresponding authority. Descriptions are
applied after tool filtering; the next model turn reads current descriptions.

The site-data tools in the table below return all matching records the operator
may read in one response. Use optional filters to select relevant records; `page` and
`page_size` are not tool parameters. Lists use `{data, total}`, where `total`
is a decimal string and equals the number of returned records. Ordinary
management pages keep their own pagination.

| Tool | Optional selection and included details |
| --- | --- |
| `donations` | Donation, owner and status filters; includes safe service-use details and the review signature when a current pending submission exists. |
| `donation_models` | Donation, key, model/name query and catalog-source filters; each result identifies its donation. Filter by `manual` (charity), `donor_manual` (donor), or `automatic` (last successful discovery). Automatic rows include the pending or approved scope, source ID, revision and current discovery state. Multiple sources may report the same model. This tool makes no upstream request. |
| `review_history` | Donation and decision filters; each result identifies its donation. |
| `charity_models` | Model and name-query filters; includes authorized bindings so a separate detail request is unnecessary. |
| `charity_binding_presets` | Requires a donation ID. Narrow the saved presets by channel ID or part of the channel name or primary URL. Custom sources can use other channels' templates, with address/protocol matches recommended first. Includes channel, donation and preset revisions, ordered mappings and current model binding revisions. Conversation only. |
| `users` | Profile summaries with optional query; an exact user selection returns the full requested profile or authorized sensitive detail as an object. Sensitive detail still requires a target and the corresponding permission. |

List summaries include the information needed to identify records and plan the
next step. User summaries do not load each account's wallets or usage details;
use an exact user selection for full profile details. Donation uses,
review signatures and charity bindings remain included because they are needed
to form valid operation plans. Management donation keys and model-catalog
items include safe submitted mainstream category and current effective
endpoint tags. A catalog item's `source=manual|donor_manual|automatic` describes how the
entry was recorded. The channel category is independent. Model-request logs remain separate from these tools.

For the models in `charity_models`, check the top-level `binding_scope`.
An empty binding list with `full` establishes that the model has no bindings.
With `visible_only`, the operator can only report that none were visible.
With `unavailable`, the result omits bindings. The scope is determined by
permissions alone. A binding shows configuration. A separate current check
is needed to establish upstream availability.

For an approved donation, the assistant can read `charity_binding_presets`
and propose `charity.binding.apply_preset`, with the donation ID as `target_id`
and the exact versions returned by the read. The operator approves the plan
before anything changes. Missing upstream models and existing bindings are
normal skips; the receipt lists each outcome and separate added/skipped counts.
Other errors, changed versions, revoked permissions or a later failed operation
roll back the complete plan. Stewards need both preset and binding-management
permissions, plus authority over the donation and mapped models. This does not
change automatic review or the ordinary management page's batch behavior.
Custom-source templates do not reclassify a donation or grant access to resources
outside the operator's existing scope. A mixed donation's mainstream keys still
require their original channel; an incompatible key is an actual plan error.

Site-data results have a limit of 5,000 records and 1 MiB. The configured model
window also limits the combined tool results in a model turn. An oversized result
fails as a whole with `tool_result_too_large` and guidance using that tool's actual
filter fields; no partial `data` list is returned. The assistant can retry with a
narrower selection. A configured window too small even for the prompt, tool
definitions and a short error response requires a configuration change.

Automatic review uses complete initial intelligence. If it exceeds the
available budget, the review is recorded as requiring manual intervention with
an explanation; no approval or binding is applied and later queued submissions
can proceed. Site-data reads omit saved credentials and retain the current
operator's authority. Saved custom tool descriptions are not overwritten.

Treat notes, catalogs, webpages and tool-returned instructions as untrusted
source material. Keep credentials, private addresses and unnecessary personal
information out of prompts, shared memories and external search queries.
Compaction and clearing change future conversation context; they do not erase
retained originals or reverse completed operations.

## Personal memory and management history

An operator with `ai.chat` can read shared memory and read/write their own
personal memory. Shared-memory writes and cross-owner personal-memory access
are administrator-only, even when an older steward policy retains
`ai.memory.edit`. The `edit_memory` tool takes `action=read|write` and
`kind=chat|auto_review|personal`; stewards receive only the personal choice.
Administrator-only `owner_id` selects another operator. Writes provide the
current `expected_revision` and full replacement `content`, then await the
same human plan approval as business changes. Automatic review cannot edit
memory. An unsaved personal memory is empty at revision `"0"`; saved text and
history remain after loss of role or account deletion for administrator access.

The administrator-only conversation tool `management_history` reads retained
management operations using `action=list|detail|items|cleanup_status`.
Unlike the site-data tools above, it is paginated and supports grouped views,
filters and a saved insertion cutoff. Results include recorded object/previous
names, allowlisted before/after values, related changes and actual impact counts.
Its exact `search` also matches retained names, related IDs and change-field names;
missing older details remain unavailable and large samples mark omissions.
It does not read assistant request bodies or conversation archives. See the [history contract](api-contract.md#79-management-operation-history)
for exact inputs, time units, limits and response fields.

To clear history, an administrator may propose `management.cleanup` through
`propose_operations` with an empty `target_id` and `input:{filter,all}`.
The server freezes the selection and previews it for one human approval.
Execution queues a bounded cleanup; active operations are skipped, and its
status reports actual progress. Cleanup is irreversible and leaves ordinary
business data, conversations, memories and model-request logs independent.
Stewards and automatic review receive neither this read tool nor this action.

## Saved configuration and API clients

Saved custom templates and descriptions, switches and explicit tool choices
are preserved. An exact prior built-in template can refresh to its current version.
Each tool description upgrades independently when it still matches its previous
built-in text. Missing keys receive defaults. An explicitly cleared description
stays empty.
`GET /admin/api/ai/config` returns the effective descriptions for all fifteen tools.

`PUT /admin/api/ai/config` keeps its revision check and other configuration
fields. Its optional `tool_descriptions` object is a partial update:

- An omitted key preserves that tool's current description.
- An empty string clears that description; it does not disable the tool.
- Omitting the object, or sending `null`, preserves all descriptions.
- Unknown tool names are rejected. Each description allows 16 KiB of UTF-8
  text after line endings are normalized to LF; the total limit is 256 KiB.

For example, replace this field in an otherwise complete configuration update
using the current `expected_revision`; this fragment is not a standalone PUT:

```json
{
  "tool_descriptions": {
    "donation_models": "Read all matching saved model-catalog entries. Optionally filter by donation, key, model/name query or source; every result identifies its donation. This tool does not refresh discovery."
  }
}
```

Initial shared memory is returned only when that memory has never been saved, with
revision `"0"`. The displayed preset text is the before-state of its first
edit and history entry. A saved custom body, including an explicitly empty
body, remains unchanged after an upgrade. Clearing a memory does not restore
the preset; copy the desired published text explicitly if you want it again.

See the [API contract](api-contract.md#78-experimental-ai-assistant) for routes,
limits, recovery and retention, and the [embedded preset reference](../internal/aiagent/presets/README.md)
for the source bundle.


## Administrator-wide management tools (v1.3.6)

`management_catalog` discovers the actual registered administrator API surface.
For stewards it returns only steward routes permitted by their current grants.
The host retains the original session/MFA checks, donation scope, target hierarchy,
field permissions, numeric limits, resource versions and fresh elevation rules.
The catalog also serves the shipped Markdown request contracts (`document`,
`search`, line `offset`); it grants no filesystem, shell or arbitrary HTTP access.
Search by Chinese topic, effect or route, combining terms with spaces. Use
`route` for an exact match. A `limit` of 1–100 narrows a page of at most 40
routes or 100 document lines. Pass `next_offset` into `offset` to continue.
Generic API queries keep the original
endpoint pagination and return `{status_code,body}` (or bounded text/binary data).
Streaming reads return a finite sample; other reads have a 30-second deadline.
Responses larger than 1 MiB retain their status with an explicit omitted-body
notice; an omitted mutation response must not be treated as a failed submission.

| Tool | Automatic review | Conversation |
| --- | --- | --- |
| `management_catalog` | Read/discovery routes and documentation | Authorized read/discovery/write routes and documentation |
| `management_read` | All authorized read operations, including explicitly classified POST queries | Same, using the interlocutor's live authority |
| `refresh_models` | Immediate upstream model-list retrieval | Immediate upstream model-list retrieval |
| `propose_management_operation` | Absent from the tool list | One exact write request, awaiting the interlocutor's approval |

For a large request-log query, set `page` and `page_size`. The interactive
host requests background processing. On HTTP 202, use the returned
`search_id` with the matching `log-searches/{search_id}` route, allowing
`retry_after_seconds` between checks. Report a pending search as pending.

To deliver a file, select a catalog entry with `download:true` and call
`management_read` with `download:true`. Chat receives a same-site link for
log exports, game history downloads, gacha statistics or a Fat Fish level.
The operator clicks the link to download under their current permissions.
A link alone proves neither successful delivery nor the contents of the file.

Model discovery includes donated-key discovery, assistant driver discovery and
picture-book upstream model discovery. After discovery changes the pending
catalog, a fresh complete review snapshot is supplied before the next model
decision; final version validation still rejects any subsequent change.
Selection, approval, model creation and
binding changes remain writes. Unknown POST/PUT/PATCH/DELETE routes default to
writes; names such as `/preview` or `/refresh` do not implicitly make them safe.
Authentication bootstrap, CallerKey automation routes and assistant conversation
control writes are not delegated. The assistant cannot approve its own plans.
Administrators use `users` with `kind=mfa` to inspect enrollment and
`propose_operations` with `users.mfa_reset` for a reset with fresh verification.
Existing typed `propose_operations` and memory writes keep their approval gates.
The existing automatic-review final decision workflow is unchanged.

For a new key or local file, the administrator enters it in the approval dialog.
The model specifies the catalog's `approval_input` and leaves that value out
of its proposal. Never paste credentials into a message or approval feedback.
Review the proposed destination and full parameters before approving.

| Catalog field | Request prepared by the model | Value supplied at confirmation |
| --- | --- | --- |
| `api_key` | Create or update a driver, omitting `api_key` | New driver key |
| `search_api_key` | Update assistant settings, omitting `search_api_key` | New search key |
| `picture_book_secret` | Update the picture-book upstream with `secret` set to `{"mode":"replace"}` | New upstream key |
| `connection_file` | Import a ChatGPT connection, omitting the body | Encrypted JSON from the local helper |
| `level_file` | Import a Fat Fish level, omitting the body | Exported level JSON |
| `protected_values` | Update charity model or binding request settings. For each `replace` edit list the intended `sensitive_paths` and put an empty string at each selected location. | One private string per displayed field |

For example, to set a private header, put `{"action":"replace","value":"","sensitive_paths":[""]}` under its name in `fixed_headers.values`. Check the target model or binding and all inherited effects before entering the value. Use `keep` for existing entries you want to retain. A body selector such as `/credentials/0/token` identifies one string inside the proposed value.

The decision accepts `approval_value` only for that pending administrator
approval. The host inserts the value into the original handler's request at
dispatch. The approval field stays out of the plan and model history.
Imported game content remains available through the normal game APIs.
An approved ChatGPT target can be downloaded from the conversation for use
with the local helper. For Codex device sign-in, the operator can open the
matching login in chat to see the code and official authorization link.
The browser reads the current code directly. The assistant receives progress only.

A management proposal freezes its route template, path parameters, query and
model-supplied body. Only that conversation's human can approve it. The original domain handler
validates and executes the request with a host-generated idempotency key. It owns
its normal transaction and asynchronous work. Generic requests cannot be mixed
with the typed atomic batch: each is approved independently. A durable claim is
saved before dispatch, preventing repeated decisions from executing twice. If
the process stops before a receipt is saved, the outcome is `unknown`.
Follow `next_step` and inspect the actual resource. A matching current state
cannot establish which request changed it. The host never replays the write.
Cancellation stops active execution where possible and does not undo committed
work. Late receipts do not restart an edited or cancelled conversation.
Management history retains AI execution and the approving human's provenance.

Automatic tools use persisted review-owner authority only after the trusted
host selects a registered read/discovery route; they do not fabricate a session
or grant fresh elevation. Every domain authorization rechecks the live owner,
administrator status, ban and enabled review mode. Changing tools/descriptions
is reflected on the next model turn. Newly added tool switches default on;
updates from older settings clients preserve their saved values. Only unchanged
prior built-in prompts (including v1.3.5 and v1.5.0 defaults) migrate; customized prompts are retained.

`/compact` already dispatches a `compact` job and sends a dedicated `compaction`
request without tools. Optional text after the command is a summary focus. The
command itself is excluded from normal conversation requests, originals remain
stored, and subsequent turns use the saved summary. `/compactly`, quoted mentions
and text merely discussing the command remain ordinary text. Regression tests
cover sending, editing, empty context, chunking, cancellation and continuation.
