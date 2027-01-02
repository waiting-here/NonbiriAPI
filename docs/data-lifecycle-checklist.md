# Data Lifecycle Checklist (Generation 2 export / delete / retention / privacy)

> Status: **current source contract** — this checklist describes the
> version's export, deletion, retention, and privacy boundary. Source publication does
> not itself upgrade an instance; deployment status is specific to each operator.
>
> Canonical DDL: `internal/db/generation_two.sql`, embedded by `internal/db/schema.go`, plus registered extension schemas; manifest: `internal/db/schema_manifest.go`;
> target fingerprint: the build’s canonical `GenerationTwoSchemaHash` and complete manifest.

The table cells below describe the version contract for each exact Generation 2 table
family. The registered routes, export builder, deletion coordinator, retention workers,
and bilingual privacy text are covered by their implementation and contract tests.
Schema presence alone never creates a route or expands a response.

Personal-model `cloudflare_proxy_enabled` belongs to the owner's model, is
included in the account export, and is deleted with that model or account.
Charity-model preferences are shared platform configuration and excluded from
personal exports. The read-only deployment mode is not persisted per account.
Worker and legacy gateway tokens remain private deployment configuration and
never enter account exports. Routing preferences do not extend log retention.

Account export format 44 adds the owner's model preference for automatic omission of unsupported sampling fields. Removing a model removes this setting. Retained logs and attempt records carry only the model policy and corresponding fixed field names, encoded as flags, and follow the same access, export, hold, deletion and expiry rules as the parent record. Historical entries remain unknown.

The current export also includes safe `gacha` balances, owned cards, guarantees, claims, activity journals, draw details within 180 days and the saved appearance artwork key. Whale Haven includes both personal currencies, the adopted home and sourced movements. Deletion settles outstanding guest wages before removing the account records. Its filename is `nonbiriapi-account-export-v44.json`. SQLite `user_version` remains 2 and the current storage schema is 66. The v4 connector value follows existing endpoint, credential, discovery, binding, donation and history ownership/deletion rules; it adds no personal fields or retention period. Blue Whale exports retained sessions, seed, funding split, challenge (A0 through A20), elapsed time, seal and resume timestamps, standard and dive receipts, ranked results, first achievements, badges and their claim status. The server discards controls after verification and excludes internal snapshots from downloads. Terminal sessions expire after 30 days. The four save slots survive until resumed, abandoned or deleted. Rolling rank candidates expire after use and all-time bests follow the account. Account closure cancels active and sealed voyages and removes sessions and rankings. First-clear qualifications, permanent badges and their one-time donation credit claims follow game onboarding identity continuity. The financial record loses its account reference on deletion. All rows below describe current retained fields. This does not assert that a particular instance has been upgraded.

Optional rerank paths belong to endpoints and submitted donation-use revisions;
nullable management overrides belong to the donated use. The account export
includes these owner-scoped settings. Endpoint and donation deletion remove them
with their existing rows, and account deletion follows the same authorization and
retention rules. Dispatch-target path snapshots remain internal, are excluded
from account export and follow the existing claim cleanup/anonymization rules.
These fields contain no separate credentials and do not extend retention.

## Structured request failure observations

Administrator and authorized steward request details read the per-attempt
consecutive-failure outcome from `request_attempts` and any retained wait from
`request_attempt_backoffs`. Both share the request log's retention and deletion
lifecycle, including legal holds. The wait contains a classified reason, scope,
original retry deadline and optional quota period. It can be recorded before
the attempt finishes. Ordinary caller views and personal exports omit these
management facts. Offline conversion preserves historical observations and
only assigns outcomes supported by retained evidence.

`request_attempt_diagnostics` and `request_delivery_facts` store bounded safe
observations under the existing request/attempt roots. Each payload is at most
16 KiB and contains confirmed categories, phases, safe causes, timing, delivery
and protocol/usage flags, counters and allowlisted correlation identifiers.
Request details apply existing owner/charity and administrator/steward privacy
projections. They contain no new request/response body store, authentication
material or raw error/stack text. Personal account export keeps its
safe request summaries and excludes these snapshots.

The delivery record can include bounded routing observations. They capture
binding references, service types and selection reasons at request time.
Only administrators and authorized stewards can read them in request details.
Log list exports omit them.

Management readers can see a closed provider reason on a failed attempt and
the count transition on the attempt that disabled a donated service or key.
The request-wide failure counts are computed from that request's retained
attempts. Ordinary user views and account exports omit the management fields.
The alert keeps its event-time counters, request ID and attempt sequence under
alert retention. Its link is checked against the exact retained attempt.

These rows cascade with their request/attempt, follow the same 30-day terminal
retention and legal holds, and remain under the existing deidentified management
access after account deletion. Late writes require a surviving parent and cannot
recreate a removed request. `request_error_diagnostics` follows its restricted
error-body parent, including independent image/discovery records, without a new
retention period or read permission. Assistant diagnostics follow the separate
administrator-request lifecycle below. Missing historical evidence stays absent.

## Steward permission data

| Table | Access/export | Deletion and retention |
| --- | --- | --- |
| `steward_permissions` | The administrator or a steward whose actual level is 6 can manage one policy per level-5 account, including donation scope. The account export includes the saved and effective permissions. | The policy survives level changes and applies only at level 5. Deleting the account removes its policy. |
| `steward_permission_audits` | Previous/next complete policy including donation scope, revisions, timestamp and editor reference. Own export includes retained previous/next policy and time, excluding editor identity. | Bounded cleanup deletes at 90 days; target deletion cascades, editor deletion sets its reference null. |

The 55 live action grants and six numeric limits are independent of actual
account level. Schema 37 adds the three assistant grants as false to existing
custom policies without rewriting their revisions or historical audits. Schema 51
adds three charity configuration grants and the independent audit threshold grant
as false, retaining all existing policy metadata and historical audit bytes. Reads,
writes, replay and protected background completion recheck current authority. Full grants do not permit delegation by L5 or mutations of an equal
or higher-level account. See [steward permissions](steward-permissions.md).
Schema 36 preserves existing risk-rule, automatic-ban and blacklist audit rows
while widening actor labels to record actual L5 actions; it does not relabel history.

## Management assistant assets

The experimental assistant is an administrator-managed content store separate
from ordinary request logs. Dedicated model/search keys are encrypted and never
returned in settings or supplied as tool arguments. Model input, replies, search
results and proposed plans remain untrusted text. The live actor and each domain
permission are rechecked before reads, dispatch and final writes; saved role
labels and model output cannot grant authority.

| Tables / family | Access and export | Deletion, late work and retention |
| --- | --- | --- |
| `agent_request_settings`; `ai_agent_settings` | Administrator-only configuration; saved keys expose presence only. Excluded from account export. | Shared configuration is independent of operator accounts. Chat defaults off; disabling it stops new chat work and invalidates pending plans without deleting history. Automatic-review mode is separate. |
| `agent_requests`; `agent_request_response_chunks` | Administrator-only queued input, actual serialized model request, received response/error bytes, status, operator snapshots and usage. No Authorization headers or raw dedicated key. Excluded from account export. | No automatic expiry or account cascade. Manual cleanup selects exact IDs or a fixed cutoff and filters, in bounded batches. Only terminal records durably handed to workflow storage are eligible; pending/running or still-needed records are skipped. Chunks follow their request. Incomplete response facts remain explicitly marked. |
| `agent_request_usage`; `agent_request_usage_totals`; `agent_request_usage_hours` | Administrator-only usage grouped by source, request kind and actor, including role/label snapshots and unknown reporting. Excluded from account export. | Independent records have no request/account deletion cascade and no automatic expiry. Request cleanup does not reduce historical totals. Rolling 24-hour summaries use exact event times. |
| `ai_agent_memories`; `ai_agent_memory_history` | Two shared memories, readable in the authorized assistant workspace and editable only by administrators. Model-proposed edits require human approval of the exact diff. History is an administrator asset, excluded from account export. | No automatic expiry or operator-account cascade. Compare-and-swap preserves newer edits. Request cleanup, conversation clear and disabling chat do not delete memory or its change history. |
| `ai_agent_personal_memories`; `ai_agent_personal_memory_history` | Separate memory per interlocutor, editable by that authorized interlocutor or an administrator. Proposed edits use the same diff approval. Excluded from personal account export. | Administrator assets retained after account deletion or loss of management access. Only administrators maintain an absent interlocutor's memory. No automatic expiry or account cascade; revisions prevent overwriting concurrent edits. |
| `agent_driver_profiles`; `agent_driver_bindings`; `agent_chatgpt_session` | Administrator-only model sources and inherited assignments. API keys, subscription credentials and transfer private keys are encrypted; responses expose connection status and safe account metadata only. Excluded from account export. | Shared configuration is independent of account deletion. Disconnect clears the subscription credentials and attempts upstream revocation. Per-person assignments do not grant management access. |
| `agent_codex_session` | One administrator-owned connection with encrypted credentials, revision and safe account metadata. Administrator-only connection management; individual steward assignments permit model use, never credential access. Excluded from the account export. | Independent of operator-account deletion. Pending device-code login exists only in bounded memory and expires or is canceled. Disconnect clears active credentials and invalidates active/queued work; version checks prevent late login/refresh from restoring a retired connection. Normal renewal keeps connection identity. Protected complete backups retain the stored connection with its encryption root. |
| `agent_request_diagnostics` | Safe bounded failure facts in administrator assistant request detail; no authentication material. Excluded from personal export. | Cascades with the associated assistant request and follows its manual cleanup, without a separate expiry. Conversation originals, memory and usage totals remain independent. |
| `agent_operation_diagnostics` | Administrator-only sanitized connection, credential, catalogue, quota and local-usage failure details; safe source name, operation, status and correlation ID. No raw OAuth response, device code or token; no synthetic inference request. Excluded from personal export. | Independent store bounded to the newest 1,000 records and 30 days, with bounded cleanup after writes and hourly maintenance. Details are at most 16 KiB. Failed persistence preserves the original error and local ID with `saved:false`. Request cleanup and disconnect do not directly delete these records. |
| `agent_request_drivers` | Safe source, model and configuration snapshot for each model request, excluding credentials. Administrator-only, excluded from account export. | Follows the associated request's bounded manual cleanup. |
| `management_operations`; `management_operation_items`; `management_operation_rollups`; `management_operation_cleanup_jobs`; `management_operation_terms` | Administrator-only management action history, safe target changes, executor/authorizer snapshots, summaries and cleanup receipts. Excluded from personal account export. Ordinary reads do not create actions. | Complete history is retained until administrator cleanup; no account/resource cascade or automatic expiry. Cleanup fixes its cutoff, deletes operation/item batches in resumable transactions and updates summaries. Accepted operations awaiting real task completion are skipped and counted in `skipped_active`; they do not block the remaining cleanup. A later cleanup may remove them after completion. Unknown submission outcomes are not treated as active tasks. New records and the current cleanup receipt are outside that cleanup's cutoff. It does not remove conversation, memory, ledger or business history. |
| `ai_agent_conversations`; `ai_agent_messages`; chat/compact rows in `ai_agent_jobs`, `ai_agent_plans` and `ai_agent_model_results` | One current conversation per operator; current authorized access plus administrator archives. Original messages, summaries, tool results, decisions and execution receipts are excluded from account export. | No automatic expiry or operator-account cascade. Edit/clear archives the affected context and supersedes pending work without undoing executed operations. Actor snapshots remain; account deletion or revocation blocks subsequent protected work. Request cleanup does not remove these records. |
| Automatic-review rows in `ai_agent_jobs`, `ai_agent_plans` and `ai_agent_model_results`; `ai_agent_review_events` | Review evidence needs the review grant and existing resource projections; no credential access is added. Excluded from account export. | Evidence follows its associated donation/approval lifecycle: deleting the donation cascades the job and its results/plans. Intake events are consumed when queued, cleared when automatic review is disabled, or removed with the donation. Request cleanup does not delete review evidence. |

The Codex connection's official quota cache is held only in memory for 30 seconds,
scoped to the connection revision and invalidated on disconnect/replacement.
Late responses cannot restore an old connection's data. The separate retained
Codex 24-hour summary reads usage events joined to retained request/provider
snapshots across this instance's historical Codex connections. Request cleanup
can reduce that summary while independent assistant usage events/totals remain
retained. Neither counter is an account-wide official allowance; see
[quota and usage scope](api-contract.md#codex-quota-and-retained-local-usage).

Management actions begin with schema 41 operation recording; existing domain
history is not backfilled. Web management, CallerKey automation, deterministic
mainstream approval, automatically authorized AI review and human-approved AI
execution retain distinct server-established sources. Success commits with the
business mutation; failed/rejected attempts are recorded after rollback when
storage remains available, and
authorized idempotent replay does not add another business count. Human refusal
is not stored as AI authorization. Names/roles/subject identifiers are retained
snapshots, without an account or resource deletion cascade. No secrets, full DTOs,
chat bodies or raw model diagnostics are copied into these action records.

Schema 42 management details add operation-time names and previous names,
allowlisted actual before/after values, bounded related-object samples and
accurate row-write impact counts. Search terms contain only those permitted
names, identifiers and field names and are removed during operation cleanup. Old
records keep their saved facts; absent names/values are not reconstructed.
Large text and secret changes retain permitted change/length facts, never the
text or secret. Existing administrator-only access and explicit cleanup apply.

Schema 43 adds managed donation service-health snapshots under the same bounded
capture and cleanup rules. They retain readable source/donation/key/service
names, actual failure streak/pause and reset-generation changes, reset outcomes
and retained waits. An already-clear reset advances its generation and is not
mistaken for an unchanged write or a recovery from failure. Ineligible service
skips can retain their bounded reason. Ordinary inference health writes outside
a management operation are excluded; historical service changes are not backfilled.

Management-history cleanup and model-request cleanup are separate operations.
The former updates incremental rollups and may split a single large operation's
items across transactions; it resumes persisted progress after restart. The
latter also removes request-driver snapshots, so ChatGPT status's rolling
`local_usage` covers only retained completed ChatGPT requests and can decrease
after cleanup. Independent assistant usage totals remain intact. Local
disconnect clears the encrypted ChatGPT credentials even when remote revocation
cannot be confirmed; returned status distinguishes that outcome.

Chat and automatic-review results are copied to their independent workflow
records before the transport request is acknowledged for cleanup. Cleanup may
partially complete before an interrupted response; retry the original IDs or
cutoff and filters. Never use a fresh maximum ID to expand an approved selection.

Atomic approved plans commit all business mutations, memory changes, audit and
the execution receipt together. Existing user-deletion barriers and post-commit
session/key invalidation remain authoritative. Network calls and human waiting
do not hold the write transaction. Restart recovery records interrupted calls
without blindly repeating them; late results cannot restore revoked authority
or repeat a committed plan.

Full model request/response capture is bounded by transport limits and preserves
received partial content with explicit completeness/redaction status. Transport
authentication headers and the dedicated model key are excluded, but conversations
may contain sensitive
operator-entered material. Instance privacy text must disclose this intentional
retention and the configured external model/search processors. The
[assistant API contract](api-contract.md#78-experimental-ai-assistant) describes
role gates, edit/replay rules, cleanup selection and queue behavior.

## Connections and versioned authorization

The account export includes owned services, safe credential/version
metadata, current endpoint grants, model targets, independent discovery sources
and donation-use approval snapshots. Credential ciphertext, secret references,
fingerprints, review HMACs and internal authorization rows are excluded. Export
joins retain owner and service boundaries. A key belongs to one service; the
upgrade separates old cross-service references without widening authorization.
Internal numeric identities are not substitutes for
public credential versions or grant revisions.

`discovery_source_keys` scopes each model-list source to its endpoint/key pair;
the safe source export includes that key's ID. `discovery_run_changes` records
added/removed model counts for completed fetches and is exported with retained
discovery evidence. Both follow their source/run deletion cascades and existing
discovery retention. They contain neither secrets nor new request content.
Fetched and manual catalogs remain independent for each pair. Failed fetches
retain the last successful catalog; successful empty results replace only its
fetched entries. Existing manual entries and model bindings remain intact.

Current grants, approved/pending uses, explicitly shared source revisions and
active claims keep the exact material they need. Deleting an entry does not
implicitly delete an independent credential. Credential/group/account deletion
revokes the corresponding authorization through the existing deletion transaction.
Late discovery completion cannot restore removed grants or deleted accounts.
Claim completion releases its active authorization after settlement and safe
attempt facts have been recorded. Unreferenced versions and encrypted material
use the common retirement and retention path.

Per-service health follows the owned donation use and credential version. Safe
current approved health is exported with that use; dispatch sequence markers,
backoff receipts and request-attempt service facts remain internal and follow
existing claim/request retention. Existing budgets, review history, legal holds
and deidentified late-settlement obligations retain their original boundaries.
Mainstream entries, directory suggestions and model mappings are shared operator
configuration and are excluded from personal exports. New or edited service and
donation submissions explicitly authorize the protocol's complete service set.
Migration does not widen old grants or approved snapshots; a donor's next edit
creates the new authorization and pending versions. Model bindings keep their
explicit service selections, with at least one compatible target service.

## Direct inference usage and admission

Every registered model operation uses the existing request, claim, reservation,
export and deletion lifecycle. Multipart files and binary/media responses are
bounded request-time data, not persistent file or conversation resources.
The public model API adds no WebSocket/Realtime store, background job or batch resource.

Safe `rejection_detail:{field,reason,suggestion?,parameter_source?}` contains server-authored
validation or resource-availability facts and fixed corrective guidance, never
submitted values, prompts or secrets. It is available in the caller's own request logs and authorized
management list/detail/JSON/CSV views. It follows the request root's existing
retention, deletion and display-privacy rules, without creating another history
table or exposing raw upstream diagnostics. Known protocol fields use fixed safe
names; custom names use a bounded one-based `request.fields[N]` position after
request overrides. No custom name or value is retained. Missing historical causes remain
absent; they are not inferred or backfilled from the route or error code.

The optional JSON source identifies only `client`, `personal_setting` or
`charity_setting`. A model-change hint can appear for certain refusals before
dispatch. CSV includes the safe reason and suggestion. Request and attempt
facts about automatic omission are a bounded set of six sampling names.
The logical request reports the distinct names across confirmed attempts.
Preview names exist only in the in-memory dry trace. The configuration-time
cache preview is derived on an authorized read and keeps no history.
[Diagnostic fields and representations](api-contract.md#optional-parameter-diagnostics)
use the parent record's permissions. The request-log export and account
export remain separate.

`request_attempts`, `request_logs` and `charity_reservations` add bounded
`usage_details` JSON (at most 4,096 bytes). It contains standard modality and
search-unit facts plus, where settled, the caller pricing decision. Separate
`donation_usage_reservations.pricing_details` JSON (at most 2,048 bytes) records
the reward decision for replay. Empty historical metadata remains readable and
does not imply a zero report. Counts, valid/unknown status and closed reasons
are normalized before persistence; no request body or arbitrary provider field
is retained. These columns follow their parent rows' existing cascade,
deidentification, late-settlement and retention rules.

Authorized request-log projections and JSON/CSV exports may show exact
`search_units`, modality counts and caller pricing/fallback fields. They do not
reveal donor reward decisions to ordinary users. Account export adds only a
safe `charity.usage_details` aggregate with available search units and modality
counts/reasons. Aggregation requires complete compatible reports on each side;
missing classification or units cannot become known zero. Per-model pricing,
donor decisions, request identities and physical source identifiers are absent.

The account's five nullable inference overrides and effective values are part
of its user export. New light/global overrides cascade with the user; they do
not restore after deletion or re-registration. Shared site defaults remain
operator configuration. Light/heavy pools retain the existing account-retirement
and late-release boundary. Durable RPM windows preserve their expiry rather
than resetting when a configuration value changes.

Risk-minute records add nullable `saturation_micros_millis`, a bounded integral
of the larger light/heavy pool utilization. Existing null records use the old
occupancy/limit calculation; a new zero means observed idle. Actual occupancy
and peak fields still count requests. This adds no risk category, export access
or retention period; risk records retain their existing deletion/privacy rules.

`channel_charity_binding_presets` and `channel_charity_binding_mappings` contain
shared channel configuration without donor or operator identity. They are excluded
from personal exports and retained with the channel. Removing a charity target
leaves its preset reference visible to authorized managers for repair; applying
the preset skips that missing target. Mutations and batch results use existing
role-scoped control receipts and retention. No additional personal audit history
is created.

Optional deployment routes send selected upstream requests, provider credentials
and responses through a Cloudflare Worker or a legacy AI Gateway. Proxy tokens are deployment
configuration, excluded from database records, exports and diagnostics. Routed
responses are checked for known credential reflections before header and error
capture; direct responses retain the existing diagnostic contract. Proxy logging,
cache and extra retries are disabled; legacy gateway billing fallback is also disabled. Operators
must disclose the intermediary and maintain its settings; these controls do not
guarantee end-to-end zero retention.

Since v1.6.3, signing in sets the user or administrator login cookie once,
through the session's absolute deadline. Idle renewal only updates server
state. A browser may keep sending an unusable value after idle expiry.
Logout still revokes the session and clears the login cookie. The separate
browser audit cookie survives logout and follows its own expiry. Only the
authenticated identity can contribute a browser association. An account
named by a page cannot create one. Check site-specific privacy text when
upgrading. See [authentication](api-contract.md#11-stations-and-authentication).

`account_mfa_credentials` holds purpose-encrypted authenticator seeds and the
last consumed time step. `account_mfa_pending` holds a ten-minute enrollment
bound to a browser session; bounded session retention removes expired setup.
`account_mfa_attempts` keeps one failed-code budget per account across session
replacement and process restarts. `account_mfa_proofs` grants at most seven days
for a specific session and credential generation. All four are excluded from
account exports and cascade on account deletion. Session removal cascades pending
setup and proofs; removing enrollment removes its proofs. Administrator reset
also removes all target browser sessions, retaining CallerKey credentials and
the failed-code budget. Seeds, codes and QR payloads never enter logs or audit
messages; offline credential verification checks the encrypted MFA material.

Donated keys include the current U128 failure-disable threshold in owner, management and safe export projections. It follows the parent key/donation lifecycle and adds no retention window. Policy edits add no-secret donation review facts, retained under the existing donation-review policy; account deletion removes actor links. A zero threshold preserves error counting but never disables a key for errors. Expiry, withdrawal, bans, manual switches and quota limits remain effective.

Gateway v3/v4 share a default-off site setting for text, image generation, embedding and rerank cost attribution. The optional pseudonym is computed per user and final gateway origin from the deployment key and is never stored as a new identity table, exported, or shown in diagnostics. Debug records only whether it was sent. The receiving gateway can link requests in that scope; ordinary request content and provider retention retain their existing boundaries. Gateway model controls are administrator-managed database configuration. Updates preserve existing credentials, counters, generations, error-disablement and configured legal overrides. Explicit store control rejects by default; a verified OpenAI profile forwards it, while administrator-enabled `omit_false` deliberately omits the control. Neither policy guarantees zero retention across upstream intermediaries.

Credit history, ledger exports and administrator transaction detail expose only the
last 30 days of operations. Six-hour maintenance compacts older entries into per-account
opening balances and the existing non-personal hour/day audit totals. It deletes expired
entries and unreferenced operations. Pending settlement and legal holds retain the full
required evidence until resolved; existing domain references retain only minimal
idempotency receipts without ledger amounts, actors or reasons. These receipts are not
exposed as history. Opening balances cascade with account deletion. SQLite reuses freed
pages; maintenance does not make another database copy or run a full VACUUM. Request
links follow their own owner-scoped 30-day window and never expose another caller.
The internal `credit_retention_work` queue records the sequence of an operation
whose references changed. While a legal hold protects it, the queue can record
the hold and the request log, claim or donation key that establishes the link.
A change to that relationship clears the saved links and schedules a new check.
Deleting the ledger operation removes its queue entry. The queue is excluded
from account exports.
Older audit ranges use complete site-hour boundaries, reported in response metadata.

Authenticated pre-handler rejections and short charity rejections use the same 30-day owner-scoped request-log policy. Pre-handler rows identify the phase and safe rejection stage/reason, with no attempts, usage or call fee; an independently authorized penalty has its own ledger entry. Durable violation windows contain bounded event times, kinds and request references, survive restart without repeating an already executed measure, and are pruned by logical window expiry. They contain no request bodies and are excluded from export. Account deletion clears account-owned windows and caches while preserving unexpired same-identity continuity facts until their original deadline.

Every user-associated table or column MUST be checked in the same task that introduces
it. This includes direct `users(id)` links, transitive foreign keys, and no-FK user
references used for late-callback suppression.

`users.discord_gate_policy` stores the administrator's choice for registered users at sign-in and during optional follow-up checks (`inherit`, `require` or `exempt`). Account exports include the choice. Deletion removes it with the user. A new account starts with `inherit`. Changes use the control-mutation receipts and retention period. Login checks live policy and account state in the session transaction.

`discord_access_checks` holds one current decision per checked account, the relevant membership and matching role IDs, and timing and verification metadata. The service discards the OAuth token. The owner's `user.discord_access` export contains `status`, `checked_at` and `guilds` with `guild_id`, `present`, `roles` and `observed_at_unix_ns`. Internal scope, unverified role markers, scheduling and retry data stay private. The management counts exclude exempt accounts. A stored decision in observation mode does not suspend service.

Saving revised rules removes obsolete evidence and recalculates affected decisions in the same transaction, including for idle and exempt accounts. It keeps the original observation times. Returning every referenced server to sign-in only or clearing the rule removes all checks. Account deletion cascades to the row. Late updates verify the current rule, account, Discord identity and deletion state before writing. See [changing a rule](discord-access.md#change-or-retire-a-rule).

`dispatch_response_starts` records a claim's consumption checkpoint. For an actual upstream HTTP 200 stream this begins at response acceptance, including empty or subsequently failed streams; it does not assert protocol completion. It stores no content, credentials or independent user identity and is excluded from account export. Existing usage and credit records contain the safe economic result. The checkpoint follows the parent claim's retention and cascades on claim deletion. Deidentified settlement handoff prevents late completion from recreating deleted user data.

`endpoint_key_limits` stores the shared physical key concurrency and RPM values, each limit's reject/queue behavior, and optional queue caps selected by its owner or an authorized donation manager. Management edits compare both donation and physical-key revisions and audit safe old/new values. The owner resource export includes all six settings; the endpoint-key foreign key cascades their deletion with the key/account. They have the same lifetime as the resource. Administrator/steward views disclose and edit only the resources already authorized for those views; L5 remains within its existing model/source scope. These shared limits also affect personal use. Deleted donation source keys show no current configuration. Admission reuses existing dispatch metadata and adds no persistent counters, request content or retention period. Waiting tickets remain in process memory, leave on cancellation, timeout or shutdown, and are not replayed after a restart. Recovery and request/account deletion continue through the existing claim state machine; in-flight donor keys and their secret retention rules are unchanged.

General, game, draft-paper and brush accounts are conserved independently. General/game balances may be signed; activity currencies are whole units and never become game-payment funds. `credit_entries.asset_type` survives account-reference removal. The export includes the requester's safe balances, payment splits, activity exchanges and original-asset history. Deletion releases pending capacity and clears all four user wallets atomically against their own asset's external account. General-only charity fees may exceed the admitted reserve when actual usage is known; settled historical charges are never repriced. Administrator user adjustments remain restricted to the existing general/game or cumulative-donation targets.

`game_checkins` stores the independent daily game award and follows the account's lifetime, export and cascade deletion. `game_onboarding_completions` stores game/task key, award, operation and completion time; each of 22 tasks is unique per account, survives 30-day game cleanup and is exported/deleted with that account. `game_onboarding_holds` reserves reward capacity until the parent game's terminal transaction releases it; it cannot silently cascade and lose capacity. The export includes only each hold's ID, game/task key and creation time, excluding internal amounts and parent references.

Saved game rows include rules version and original payment sources. Fishing adds frozen cut rates and gross/net values; LinkLink adds hint/refresh counters and reads six leaderboards from retained successful version-2 summaries. RPS exports only the viewer's source balances and nullable recorded original buy-in/cash-out fields. Old unrecorded values remain null. These additions inherit their parent retention and synchronous deletion rules. The private stable LinkLink tie key follows account lifetime and is never exported or sent to browsers.

Steward user and announcement operations recheck current actor and target permissions in the final transaction. They do not expand owner exports. Failure-streak resets reuse the existing no-secret donation-review audit and its retention; read-only batch selection cursors store no job, selection or new user-associated table. Browser selections and privileged views are cleared on authority/session changes.

Gemini, Responses and Decisions reuse existing endpoint, credential, request and accounting records, including their owner export, deletion and retention. Translated Chat continuations carry Google thought signatures or OpenAI encrypted reasoning through the client; they are not stored as server sessions. Successful response content remains transient. Responses explicitly sends `store:false`; provider retention still follows its own policy.

## The four checks

`legal_hold_steward_reads` records each steward's first/last authorized read and read count for a held donation or request log. The same transaction rechecks the actual L5/L6 identity and corresponding live read grant, reads the object and updates the audit. It grants no legal-hold administration or access to other held domains. Account deletion sets the actor to NULL; account exports exclude these management audits. Each rollup follows its parent hold and cascades when the hold metadata expires, 400 days after the hold ends. Administrator read audits retain their existing administrator-only identity rules. Held donation reads also require current donation scope (including a live tag for enhanced-only access). Private donor projection still requires `donations.read_all`; authorized charity-caller identity, safe source and routed key identifiers retain their existing boundaries; ordinary user and consumer projections remain owner-scoped and never reveal credentials.

`donation_handling` retains shared management state with its donation; processing actors are SET NULL on deletion and their identity is not copied. It is excluded from ordinary owner export. `charity_model_access` stores the current level mask and public plain-text description, cascades with its model and does not add caller records or export privileges.

`donation_model_quotas` keeps one cumulative row per donated key and exact
upstream model, including limits and used/reserved values for calls, credits and
total/input/output tokens. The row retains the capture start, unattributed
token usage, and whether migrated call and credit history is partial. It follows key/account deletion and
the existing terminal-key retention. The account export includes these safe own records
and each model's current recurring rules; consumers receive no donor/model
quota internals. New reservation rows capture the model identity for exact-once
settlement, while legacy rows retain their empty scope. The model record is
created at configuration or first reservation, including unlimited models;
there is no separate per-request model history. Existing Lake Notes exchange
receipts supply daily allowance totals without another personal record set.

`donation_quota_rules` and `donation_quota_epochs` hold current recurring settings and the minimum retired settings needed by accepted work. The export includes only each owned key's current `recurring_limits` RuleView from the same snapshot as the rest of the export. Steward access never expands that export scope. `donation_quota_receipts`, `donation_quota_periods`, `donation_quota_buckets` and `donation_quota_capacity` are internal and excluded. Buckets carry no caller, content or credential identity. A model-scoped rule links to its exact upstream model; bucket rows remain internal.

The recurring marker, receipt and terminal accounting transitions share the original claim transaction. Caller deletion releases unsent work and deidentifies dispatched work; donor deletion revokes new admission while existing sends settle the original key and rule generation. Neither path rewrites actual usage or transfers it to a new donation instance. Retired rules cannot be removed while their receipts or aggregates remain. Terminal donation retention first retires rules, then bounded quota cleanup releases aggregates and capacity, and only then removes the parent.

Completed sliding aggregates remain for at most 35 actual days; reset retains its current period and older periods still needed by unfinished receipts. A receipt's minimum completion evidence outlives those age limits until settlement. Each quota cleanup batch removes at most 1,000 rows; retirement shares a bounded mutation budget. Startup verifies receipt, aggregate, cache and capacity consistency before recovery and admission. Missing or inconsistent state fails closed and is not silently reset. These counters do not extend request-log or content retention.

For every table/column, answer all four. A missing answer is an acceptance gap.

1. **Export** — Include the owner's safe slice in the version 28 account export, or record
   an explicit policy exclusion. Never export secrets/ciphertext, CallerKey plaintext
   or verifier, report/device fingerprints, dispatch/idempotency/worker material,
   Debug bodies, device tokens, raw IP, raw upstream data, or another participant's
   identity/private result. Public game facts and terminal randomness proofs follow
   their explicit projections below; unrevealed seeds are always excluded.
   Amounts are canonical decimal strings; bounds fail closed rather than truncating.
2. **Delete** — Use the canonical cascade where it is sufficient. Where a reference
   must survive for settlement or audit, perform the prescribed final transaction and
   de-identify it. Any no-FK late write uses an atomic `INSERT ... SELECT ... WHERE
   EXISTS users` (or an equivalent conditional write), never read-then-write.
3. **Retention** — Apply the exact frozen deadline/cap below. All timestamps are
   server UTC seconds and `now >= deadline` is the boundary. Cleanup failure remains
   retryable and must not be reported as already deleted.
4. **Privacy** — The release zh/en text and every sink (JSON, CSV, HTML, log, error,
   header, and Debug projection) must match the safe projection. Bound and sanitize
   untrusted text for its sink. Configured secret fields are excluded from ordinary
   projections. Restricted original upstream failures are an explicit exception:
   echoed input or credentials may be retained under the policy below.

Runtime-only state is part of the same lifecycle boundary even when it has no table:
the shared per-account SSE ring is capped at 256 events, 512 KiB, and five minutes
(first limit wins), disconnect does not extend it, and an expired replay produces only
`gap` plus an authoritative snapshot. A Debug session is capped at ten idle minutes,
one absolute hour, 4 MiB / 32 traces / 128 events per account, and 64 sessions /
128 MiB globally; the Debug v2 ring additionally caps each session at 128 events,
each event at 512 KiB, and each session at two subscribers. Authorized steward admin-safe client
state is cleared immediately on 401/403, demotion, ban, logout, or session replacement.

## New diagnostic, governance and activity families

Ordinary model-request logs do not actively persist request bodies or successful response bodies. The separate management-assistant store intentionally retains its full model input and received output. The restricted original-error store can nevertheless contain upstream-echoed input, prompts or credentials. It captures HTTP-decoded entity/error-event bytes, with a 1 MiB event limit and explicit truncation, unavailable and capacity states. Ordinary retention is 30 days. The default 1 GiB payload budget is configurable from 1 MiB to 64 GiB, includes held bodies, and omits new bodies instead of evicting unexpired ones. It does not include SQLite or backup overhead. JSON/text/base64 views remain untrusted text/bytes and require current administrator or L5/L6 session authority in the read transaction. Administrator and steward log views with `logs.unredacted` preserve complete authorized saved text and bytes, including IP addresses; without that grant, L5 upstream error payloads and error-text projections replace IPv4 with `[redacted]`, including decoded binary payloads before base64 encoding, copying and downloading. Diagnostic text and error bodies additionally redact non-mainstream endpoint DNS identifiers; ordinary user request-log fields use the same endpoint-based projection across list/detail/export. A complete endpoint address and connector match in the current active, enabled mainstream channel registry exempts the DNS projection, including historical requests. Disabling or retiring the channel removes that exemption. Separately displayed level-5 source IPs and endpoint addresses, IPv6 and stored originals remain unchanged; capture byte counts still describe the original. Ordinary user display protection remains. This does not expand collection, retention or the fields a role may access. Editable endpoint/IP-rule values and normal model output retain their values.

| Canonical family | Export | Deletion and late work | Retention and privacy |
| --- | --- | --- | --- |
| `request_source_facts`; `request_error_bodies`; `observability_state`; `charity_request_outcomes` | Source fields, raw errors and diagnostic capacity state are excluded. Public success rates expose only model aggregates and coverage. | Request completion/retention retires source/error projections; self/admin/inactivity deletion preserves still-valid request-linked facts until the original deadline or hold. Late observations cannot restore current owner access or identity. Image-source cleanup shares its task deletion transaction. Capacity counters follow actual body deletion. Existing legal holds preserve only their approved object graph. | Sources and failures ordinarily last 30 days. Raw payload bounds apply even under holds. Effective IP/provenance and allowlisted client headers are administrator/L5/L6-only through log routes; normalized source facts remain separate from the full-header capture described below. Success rates count actually dispatched logical outcomes over 24 hours, excluding cancellations from the denominator. |
| `audit_access_events`; `anonymous_access_minutes` | Excluded from personal export. | Authenticated queued writes revalidate the user and key generation. Revocation/rotation/deletion clears key attribution; deletion removes user-associated facts. Anonymous buckets carry no account/IP/header identity to reconnect. | 30 days; queue 4,096 and at most one million retained authenticated events. Overflow drops new observations and exposes coverage loss. Selected paths only, without query/body/cookie/Authorization content. |
| `user_foreground_languages` | The owner’s `user.foreground_language` and `user.foreground_language_at_ms`, null until observed. | Cascades with the account. Each foreground write reauthorizes the active session in its transaction. | One latest observation per account. | Displayed Chinese or English and the time of observation in Unix milliseconds. |
| `browser_associations` | The account export includes only the owner's `first_seen,last_seen,expires_at`, at most 32 entries. Cookie tokens, digests and other accounts are excluded. | Deleting the account removes its rows. The writer rechecks the original session before saving a delayed observation. | Only sign-in and session checks on the user site record associations. Admin requests and CallerKeys are excluded. Each pair updates at most once an hour. Signed first-party cookies and associations expire 30 days after issue. Use does not extend that period. Expired rows disappear from reads immediately and are removed in batches. Authorized reviewers can inspect associations. No penalty is automatic. |
| `risk_audit_minutes`; `risk_minute_capacity`; `risk_audit_gaps`; `risk_audit_config`; `risk_client_rules` | Internal review projections and rules are excluded. | User-linked observations follow account deletion; actor links are de-identified. Late samples cannot recreate a user. Rule edits do not change already-authoritative admission facts. | Minute observations ordinarily last 30 days. Up to five million (account, minute, process) groups accept new data. At capacity, existing groups remain writable, coverage shows gaps and the administrator receives one open alert. The capacity counter contains no account data. Rules/configuration remain current administrative state. Administrator or granted steward human review only; no automatic punishment from a new finding, no fingerprint claimed as proof. |
| `audience_clock`, `audience_members`, `audience_days` | Export 44 includes the owner's site dates and categories under `inactivity.participation`. No slot number, other members or daily bit masks leave the database. | A qualifying action and its daily flag share a transaction. Deletion removes the account-to-slot link. Slots are never reused. Past counts survive deletion, including inactivity deletion, without identifying a returning user as the old account. | Only today and the preceding 399 site days are queryable. The bounded expiry worker removes older rows even with inactivity cleanup disabled. Account links last until deletion. The first observed action fixes the site offset for this history. | Administrator reports expose counts only. No member list, prompts, IPs, model names, individual action times or per-request event stream. Other usage aggregates retain their separate deletion rules. See [examples](activity-and-credits.md). |
| `inactivity_policy`; `user_activity_state`; `inactivity_runs`; `inactivity_audits` | Safe own activity times and execution outcomes are included; policy audits and other users are excluded. | Activity, role, policy and ledger checks share the winning transaction. Protective ban/release and deletion preserve ledger conservation; late actions cannot re-create wallets. Actor references are removed when required. | Current activity state follows account lifetime. Execution/audit facts last 400 days, with user/actor and ledger-operation links removed after 90 days; ledger entries retain their independent accounting policy. No passive reward or replay refreshes activity. Default policy is off, admins/levels 5/6 are exempt, and donors are not. Only positive available general/game balances may decay. |
| `limited_activity_configs`; `limited_activity_revisions`; `activity_exchange_state`; `activity_exchange_receipts` | Own safe wallet and exchange receipts are included. Shared configuration/supply internals are excluded. | Exchange checks current authority and configuration and commits both assets plus receipt once. Deletion removes private receipt links while conserving each asset. | Financial facts follow ledger retention. Reopening never resets balances or the cumulative brush-exchange counter. Hidden configuration changes directory visibility only. |
| `image_upstream_control`; `image_upstream_revisions`; `image_activity_state`; `image_activity_models`; `image_model_revisions`; `image_activity_tasks`; `image_model_refreshes`; `image_upstream_resume_audits`; `image_task_sources` | Only safe own task status, counts, times and charging/refund facts are exported. No prompt, complete parameters, image, adapter, secret, real model ID, internal upstream ID, raw diagnostics or source facts. | Deletion cancels/refunds queued work, clears private task data and arranges anonymous in-flight cleanup atomically. Post-commit RAM cleanup supplements the database boundary. Ban, model removal, maintenance and cancellation race against dispatch in the same authoritative state machine. Late images cannot restore a deleted user/result. | Safe task history and linked source/diagnostic facts ordinarily last 30 days; accounting persists under ledger rules. Non-terminal execution records survive until bounded recovery finishes. Configured keys are encrypted. Prompts/full execution payloads stay only in RAM; images have a ten-minute RAM pickup window, never a disk/database cache. The general raw-error exception above still applies to upstream-echoed content. |

Image results already loaded in a browser may remain in that page's memory after server expiry. Page/account teardown revokes local object URLs; there is no browser persistence. A restart refunds lost queued payloads, resumes queries for known upstream task IDs and never repeats an uncertain generation submission. Cached images can be lost without refunding a successful task. The task record cap is one million; new task admission fails without debit when capacity is unavailable. Resource and recovery details are in [the activity guide](image-activity.md).

Image capability profiles, candidate snapshots, accepted capability and pricing revisions, and private catalog metadata belong to administrator configuration, not a user's export. A candidate expires without changing an accepted model; applying a reviewed candidate creates a new revision while accepted tasks continue under their saved revisions and price. Unreferenced old candidates are bounded by the discovery cleanup policy. User quotes are read-only and do not create generation or billing records. Private per-parameter source and manual-override status do not appear in user model DTOs.

Economy reports read the immutable ledger separately for each asset. They distinguish issuance/retirement from income/expense/transfers and positive available balances from frozen/pool/platform stock and negative balances. Coverage start, unclassified historical facts and gaps remain visible. This read-only projection adds no new per-user transaction copy or cash value.

## Generation 2 canonical table-family coverage

| Canonical tables (base schema and registered extensions) | Export contract | Delete / late-write contract | Retention | Privacy and adapter owner |
|---|---|---|---|---|
| `users`; `user_deletion_markers`; `sessions`; `policy_audits`; `admin_alerts` | Export only account-safe `users` fields and language/preferences. Markers, session material, policy audits, and admin alerts are excluded from ordinary account export. | `users` is the deletion root. The marker exists only during the coordinated delete trigger; sessions cascade. Actor references in audits are de-identified/SET NULL as required. `admin_alerts.subject_user_id` needs explicit delete cleanup and atomic late-write suppression. | Users remain for account lifetime. Markers are transaction-scoped. Sessions use idle/absolute TTL cleanup. Level/config policy-audit actors are de-identified after 90 days and their minimum facts retain 365 days. Resolved-alert cleanup must follow its bounded owner policy. | No credentials or raw tokens; bounded alert/audit text and eventual actor de-identification. Components: authentication/role authority, alert projection, and lifecycle coordinator. |
| `user_activity_daily`; `site_activity_daily`; `site_usage_totals`; `config_revisions`; `site_config` | Export only the user's own daily activity. Site aggregates, usage totals, revisions, and operator configuration are not account-export data. | Deleting an account removes its `user_activity_daily` rows. Site-day counters contain no user IDs and keep the historical totals. `site_usage_totals`, `config_revisions`, and `site_config` survive account deletion and reset only at the destructive fresh boundary. | User and site daily counters cover the current site day and the preceding 399 days. They expire even when low-activity account deletion is off. Totals, revisions, and the bounded config catalog live for the current database generation. | Aggregates contain no model names, request content, or identity drill-down. `site_config` is an explicit public allowlist and forbids credentials by policy. Components: activity aggregation, configuration, and lifecycle coordinator. |
| `caller_keys`; `checkins`; `mainstream_channels`; `endpoints`; `endpoint_key_secrets`; `endpoint_keys`; `endpoint_key_suspensions`; `model_discovery_evidence`; `model_catalog_entries`; `model_pair_catalog`; `models`; `model_bindings` | Export language/check-in history and endpoint/model/binding safe metadata, including the endpoint's safe custom/mainstream origin. Never export CallerKey plaintext/verifier, secret ciphertext, fingerprint, internal channel category/revision, or raw discovery diagnostics. | Account-owned resources cascade where possible. Endpoint-key deletion must first account for an already-claimed attempt; terminal claims clear secret references. Mainstream channel retirement never rewrites endpoint provenance. Report suspensions follow the case; discovery evidence/catalog is atomically replaced, not appended as an unbounded history. | Account-owned resources last for account lifetime. Retired mainstream channel facts remain for the current generation while referenced. Orphaned secret ciphertext is physically cleaned no later than one hour after the last non-terminal reference disappears. Discovery keeps only current evidence/catalog; in-flight work is bounded by its operation. | Canonical URLs, safe channel names, and provider/model identifiers are bounded metadata; ordinary resource projections exclude secrets and raw upstream bytes; restricted failure originals use the separate diagnostic store. Components: resource catalog, dispatch claims, report suspension, and lifecycle coordinator. |
| `game_checkins`; `game_onboarding_completions`; `game_onboarding_holds` | Export the user's game check-ins and once-only completion markers; include safe reward-hold IDs, game/task keys and creation times, but exclude internal capacity facts. | All rows cascade on account deletion after in-flight economic settlement. Completion and reward are one transaction; late callbacks cannot restore a marker or wallet. | Check-ins and completion markers remain for account lifetime. Holds exist only for accepted pending games and are consumed or released on settlement/cancellation, never age-purged independently. | No board, hidden funding or cross-user identity. Components: check-in, game onboarding, ledger capacity and lifecycle coordinator. |
| `charity_models`; `charity_model_routing`; `charity_model_bindings`; `charity_model_stats`; `charity_model_outcomes`; `charity_model_token_reserves` | Management-plane configuration, the fixed outcome ring, and the sparse model-level Token reserve override are excluded from ordinary account export. | `created_by_user_id` is de-identified/SET NULL; model deletion cascades routing settings, bindings, stats, outcomes, and its sparse Token reserve override. A missing reserve row inherits the global setting. No donor identity is reconstructed from the public configuration. | Current-generation configuration; each model's stats/outcomes are a fixed 100-slot ring and do not become an event history. | Server-set model/pricing/reserve values only; no request content, secret, or donor identity. Components: charity configuration, resource catalog, and lifecycle coordinator. |
| `idempotency_records`; `logical_requests`; `dispatch_claims`; `request_logs`; `request_attempts`; `worker_checkpoints`; `accepted_operations` | Only the user's safe request-log slice is exportable. Idempotency keys/hashes, claims, attempts, worker/checkpoint data, and operation headers are internal and excluded. | Deletion blocks new claims and converges in-flight work in the same authority. Shared accepted work either receives the approved de-identified handoff or deletion fails atomically. Late callbacks are conditional no-ops. Terminal claims clear `secret_ref_id`; request/attempt rows retain only safe snapshots. | Replay lasts 24 hours. Completed model discovery headers can expire independently of saved discovery results. Ordinary logs and attempts last 30 days. After 30 days the worker can retire the internal request, its attempts and unused ledger references once all logs, retries, pending charges, donor rewards, service checks and holds have cleared. This includes eligible records left by older releases. Administrator-managed assistant history keeps its own rules. Claim ciphertext references are cleared at terminal and orphaned ciphertext is removed within one hour. Worker/checkpoint technical rows clear after terminal; non-terminal work is bounded by protocol/ledger deadlines. | This family stores safe metadata, original caller mode, actually applied automatic-action categories and bounded diagnostic codes, not request/response bodies or configured secrets; original upstream failures use the separately restricted store above. Components: operation/worker primitives, claim/attempt service, safe log projection, and lifecycle coordinator. |
| `global_pressure_state`; `global_pressure_samples` | Anonymous site-wide observation counters; excluded from personal exports. Administrators and steward browser sessions with `pressure.read` may read the aggregate. | No account or request links; account deletion does not change these aggregates. | At most 1,441 minute samples approximate 24 hours; observation start and all-time maxima persist without a fixed expiry. Restart restores saved state; unflushed observations can be lost. | Integers only, without identities, request bodies or per-request history. A five-second sampler and periodic batch persistence add no request-level writes or request-log scans. |
| `dispatch_caller_parameter_errors` | Internal completion proof, excluded from account exports and public diagnostics. | Cascades with its parent claim. Account deletion deidentifies the claim through the existing handoff; the proof cannot restore account links. | Follows the parent claim with no independent age-based expiry; request-log or diagnostic cleanup does not set its deadline. | Only claim reference, HTTP 400/422 and a recognized upstream code or type (NULL for code-less validation lists); no parameter name/value, message, request body or user identity. Created atomically with a verified neutral completion. |
| `credit_accounts`; `credit_capacity`; `credit_operations`; `credit_entries`; `credit_compaction`; `credit_opening_balances`; `credit_retention_work`; `shared_pools`; `welfare_claims`; `thursday_periods`; `thursday_participants` | Export the user's own wallet/operation/claim and Thursday contribution/result slice only. Capacity, complete pool balances, and other users' ledger entries are excluded. | Account deletion first settles all four user wallets to their matching asset's `external`, removes user-facing accounts, and SET NULLs surviving ledger references without rewriting economic facts. Welfare/Thursday settlement and participant de-identification use the same writer/CAS boundary; late callbacks cannot resurrect an account. | Ledger detail lasts 30 days, with the pending/held exceptions and minimal domain receipts described above. Account baselines and non-personal audit totals preserve conservation. Pool, period and domain settlement facts keep their existing lifecycle; welfare claims follow account lifetime and Thursday facts run through the period/generation close. | Decimal-safe projections only; no cross-user identity, full pool distribution, or free-form secret/reason leakage. Components: ledger/capacity, activities/pools, and lifecycle coordinator. |
| `announcements`; `announcement_audits` | Not part of ordinary account export. Admin views receive only the role-allowed projection; audit rows never restore deleted content. | Permanent announcement deletion removes content immediately. Audit actor references are de-identified/SET NULL while action facts remain under their policy. Announcement epoch is never reused within a generation and changes on destructive fresh. | Content follows announcement state until withdrawal/expiry or permanent delete. Minimum action facts retain 365 days; identifiable actor data is removed after 90 days. A valid legal hold can extend only the exact approved aggregate and its end+400-day metadata window. | Rendered Markdown/text is bounded and sink-sanitized; audit reason is bounded and contains no secret. Components: announcement lifecycle, admin projection, retention, and legal-hold coordinator. |
| `donations`; `donation_keys`; `donation_key_memberships`; `donation_reviews`; `charity_reservations`; `donation_usage_reservations` | Donor export contains safe donation/key metadata, review history, limits, authorized/effective expiry, safe custom/mainstream source, and reward summaries. A consumer export contains its own reservation summary but no donation-key id/base URL; claims, source key IDs, report fingerprints, and ciphertext are never exported. | Donor deletion removes claims first and atomically transitions pending/approved work to the existing deleted path, clearing private identity/content while preserving approved safe facts. Each key expires independently; only the last live key ends the donation root. In-flight reservations converge before account cascade; terminal donor/key/model references are NULLed/de-identified as required. | Terminal donation safety records, charity consumption receipts and per-attempt donation receipts are retained for 400 days from their original end or settlement. Ordinary request cleanup leaves these intact. A terminal donation key keeps its irreversible report fingerprint only until `ended_at + 90d`; this clock is not extended by legal hold. Non-terminal reservations are settled rather than age-removed. Claim-level usage follows the exact-once terminal lifecycle and cannot keep a deleted secret routable. | No donor identity in consumer projections, no note/secret/ciphertext/raw upstream, and only bounded model/price/source snapshots. Components: donation/charity, claims, ledger, and lifecycle coordinator. |
| `report_cases`; `report_materials`; `report_targets`; `report_decisions`; `report_rate_buckets`; `user_issues`; `user_issue_projection_state`; `maintenance_state`; `maintenance_events`; `legal_holds`; `legal_hold_audits`; `legal_hold_read_audits` | Reports, IP envelopes, cases, donation lineage, legal-hold data, maintenance audit, and admin projections are excluded from ordinary account export. A user may export only the user's own safe issue window. | Case/target/material deletion and suspension are coordinated with the resumable approval worker. A target may safely retain a case-local reference and bounded donation lineage after the physical key disappears. User issues and projection state cascade. Maintenance/legal-hold references are handled only by the environment-owned singleton administrator. A hold never blocks account revocation/deletion or business settlement. Late issue/alert writes are conditional. | Report material/case lifetime is fixed at `created_at + 90d`; accepting a public report has its own 24-hour idempotency window. A terminal donation key can match a new case for at most 90 days; an already-created target follows the case lifetime. Rate buckets expire at `window_start+20m` (IP/account/fingerprint) or `+2m` (global). Active issues cap at 4,096/account; closed issues are at most 1,000/account and 90 days from `resolved_at`. Maintenance actor data is 90 days after resolve, then minimum facts 400 days. Legal hold is closed to `maintenance_event|report_case|announcement_audit|donation|request_log`; creation irreversibly consumes the root marker, each hold is at most 365 days, and the same root cannot be reopened. Hold metadata/audits/read rollups retain 400 days after end. At `now >= retain_until` reads are semantic 404 and must not write a read rollup, regardless of delayed physical cleanup. | Treat case notes and source IP as high-sensitivity, bounded data; do not promise automatic secret redaction. Admin-only projections exclude secrets, fingerprints, descriptions, management notes, and unrelated identity. Components: reports, maintenance/role authority, safe projection, and lifecycle/legal coordinator. |
| `legal_hold_steward_reads` | Excluded from ordinary account export. | Deleting the steward sets `user_id` to NULL without retaining a name or Discord copy; deleting the hold cascades its read audit. | First/last read time and count are one bounded rollup per hold and steward, kept with hold metadata for 400 days after hold end. Reads require an active hold and current steward identity plus the corresponding live read grant in the same transaction. | Covers only known-ID reads of held donations and request logs. No secret, request content, or donor identity is copied into this audit. Components: lifecycle, donation, log API and role authority. |
| `game_user_preferences`; `game_fishing_batches`; `game_fishing_outcomes`; `game_fishing_best`; `game_fishing_rank_facts`; `game_fishing_rank_aggregates`; `game_fishing_outcome_lengths`; `game_fishing_best_lengths`; `game_fishing_length_facts` | Export tutorial/profile preference and the user's safe pending/terminal/best/rank slice, preserving original fish species and economic size alongside optional blue-fish/milk-crab display lengths and the requester's rolling best. Export 20 adds `milk_crab_length_cm` to applicable result/best projections; exact decimal strings retain all 128 supported digits. The immutable batch stores both accepted probabilities and length rows store the presentation kind. Internal request hashes, retry material, and other users' rankings are excluded. | User-owned rows cascade. Reserved fishing batches settle/release before delete; rank facts/aggregates are removed from public eligibility immediately, with no late ACK/recovery resurrection. | Pending batches are not age-removed and recover within their bounded retry policy. Terminal batches/outcomes and their display lengths are retained 30 days; recent-length facts follow the rolling rank facts independently of ACK. Personal best and its display length remain for account lifetime; rolling aggregates follow their active facts. | Outcomes are server-generated typed values; no client text, secret, device, or raw IP. Components: Fishing and lifecycle coordinator. |
| `game_fishing_recent_order` | Internal ordered projection of retained settled length facts; excluded from account export. No additional identity fields. | Cascades with the original length fact or account. | Follows rolling-fact expiry; upgrade derives only surviving eligible facts. | Exact decimal ordering avoids repeated per-player history sorts. |
| `game_fishing_pond_outcomes`; `game_fishing_pond_queue`; `game_fishing_pond_queue_state`; `game_fishing_pond_queue_heads` | Export the owner's return/release state, received gift kind and own queued signatures. Received-gift exports omit other donors' names, avatars and identifiers. Shared queue contents and its singleton count are not public lists; derived donor heads are not exported. | Deletion removes the donor's queue entries and head and clears their identity from other players' retained gifts atomically. Later anonymity changes do not erase an already published gift signature. | Outcome details follow 30-day batch retention. Queued gifts retain return-time Discord nickname/avatar until caught or the donor account is deleted. The count and donor heads change atomically with queue mutations. | New eligible zero-credit catches can be returned once by a currently public player. Received gifts cannot be returned; small-fry releases create no queue entry. |
| `game_fishing_pond_counts`; `game_fishing_pond_daily`; `game_fishing_pond_totals` | Export only the owner's cleanup/gifting totals and exact seven-/30-day counts. Leaderboard identities follow current eligibility and game anonymity. | Account statistics cascade; late settlement or return cannot recreate them. | Fine-grained facts cover 30 days; daily buckets expire once wholly outside that window. Lifetime totals last until deletion. | Boundary-day facts plus complete-day aggregates preserve exact windows without rescanning every catch. Old catches are not backfilled. |
| `game_linklink_sessions`; `game_linklink_summaries`; `game_online_leases` | Export only the user's safe in-flight/30-day LinkLink summary. Leases, full boards/paths and unrevealed randomness are excluded. `game_online_leases` is shared by LinkLink and RPS. | Active sessions converge at the absolute deadline; terminal handling removes board/path/lease material. Account deletion removes sessions and leases; no shared tombstone or late action can recreate a game. | In-flight sessions are deadline-bound and not age-purged before convergence. Terminal summaries are retained 30 days. Leases are process/game control only: client renewal is 5 seconds and server TTL is 15 seconds, and a lease never extends business retention. | No unrevealed board entropy, device/IP, or cross-user identity in export/logs. Components: LinkLink, shared game leases, and lifecycle coordinator. |
| `game_rps_queue`; `game_rps_sessions`; `game_rps_seats`; `game_rps_user_slots`; `game_rps_pending_results`; `game_rps_summaries`; `game_rps_summary_seats`; `game_rps_fun_stats`; `game_rps_rank_facts`; `game_rps_rank_aggregates` | Export private pending results, the user's 30-day summary slice, and account-lifetime fun aggregate. Do not export queue/slot/session internals, hidden gestures, other seats, or complete rank data. | Queue reservations release atomically. During deletion a seat becomes the prescribed de-identified state; terminal processing first writes all economic/shared/private projections in one transaction and then removes in-flight session/seat/slot rows. ACK, matcher, and late actions are CAS no-ops. | Queue is bounded by the 30–120 second mode deadline. Pending results remain until a real ACK or account deletion. Shared summaries and rank facts are retained 30 days; fun aggregates remain for account lifetime. Summary seats lose identity on account deletion; aggregate/rank rows are removed from public eligibility. | Hidden gesture envelopes and device/IP comparison values never leave the game service; public ranks are per mode with no cross-mode aggregate. Components: RPS, ledger, shared lease/SSE primitives, and lifecycle coordinator. |
| `game_duel_queue`; `game_duel_user_slots`; `game_duel_sessions`; `game_duel_seats`; `game_duel_rounds`; `game_duel_anonymous`; `game_duel_anonymous_rounds`; `game_duel_catalogs` | Personal export includes only the user's safe current and retained results/rounds, with at most 10,000 combined rows per game. No opposing profile, unrevealed loadout or device/IP hash. Ordinary game fields omit unused Bidding deck order, but terminal randomness proofs allow its reconstruction. Administrator exports distinguish recent and anonymous records. | Cancel/refund queue or active session in the same transaction as ban/deletion; remove or de-identify user-linked terminal material. No late action recreates wallets. Anonymous archives have random references and no original identifiers, absolute times, payment source or cross-match identity mapping. | Queues expire at 120 seconds. Active matches follow their server deadlines, including event-paced Likes presentation, and are never age-purged. Terminal participant access ends exactly at 30 days. Complete de-identified traces are retained long term after atomic migration; deletion and migration cannot create duplicate archives. | Explicit typed projections strip nested identity and timing material. Fixed signed cursors, limited pages and bounded transactions protect reads/exports. Components: duel service, sealed ledger plans and lifecycle coordinator. |
| `game_blackjack_clock`; `game_blackjack_sessions`; `game_blackjack_entries`; `game_blackjack_payments`; `game_blackjack_events`; `game_blackjack_anonymous` | The export includes the owner's safe waiting entry, original payment composition, current table and 30-day history; no other account identities, funding sources or active hidden cards. Ordinary game fields omit the full shoe, but terminal randomness proofs allow reconstruction of its undealt cards too. Per-game combined rows remain capped at 10,000 and the entire export at 16 MiB. | Release waiters and undealt seats before deletion; de-identify and auto-stand dealt hands while other seats finish. Normal returns are General Credits; cancellations refund original assets. Late payments go to the corresponding external asset accounts without recreating users. Restart cancels the unsettled table and releases waiting entries. Maintenance lets dealt tables finish. | FIFO waiters keep their reservations across rounds without a time limit. Leaving, restart, maintenance, game closure, ban or deletion releases them. Personal terminal access ends at 30 days; anonymous long-term facts remove original IDs, absolute times, funding and emotes. | Public seats use table-local labels. Spectators see only the current public table and never gain participant history. Pending actions, hand versions, stake holds and terminal accounting are transactional. Components: Blackjack, game finance/host and lifecycle coordinator. |
| `activity_loans` | Export owner-only closed receipts, financial coefficients, operation links and before/after balances; exclude quote tokens, nonces, hashes and internal sequences. | Account retirement and loan execution share the write transaction; loans cascade on account deletion, while existing de-identified financial facts follow ledger rules. | Account lifetime; not removed by 30-day game cleanup. | No cash/debt collection identity or additional credentials. Components: activities, ledger, lifecycle. |
| `game_rank_events`; `game_rank_totals`; `game_rank_expiry_work`; `game_statistics_epoch`; `game_rank_counters` | Owner-safe totals, retained contribution components and statistics start. Exclude source IDs, tie sequences, expiry scratch and global counters. | User facts and scratch cascade; late game settlement cannot restore a retired account. Statistics epoch is global and immutable. | Loss contribution expires at 7 days; Bidding/Blackjack profit facts at 30 days, with logical 7/30-day totals. Historical profit totals follow account lifetime. Expiry work commits bounded batches before a current public result is returned. | The existing boards and three new seven-day net-profit boards apply current independent game/charity preferences; banned accounts remain ranked anonymously. No opponent identity in owner export. Components: ranking, game finance, lifecycle. |
| `abuse_windows`; `abuse_window_events`; `abuse_cases`; `abuse_actions`; `abuse_evidence` | Export only owner-safe case/action history, times and eligible owner links. Exclude windows, thresholds, rules, statistics, actors and evidence members. | User deletion cascades cases/windows and synchronously clears caches; actor references are nulled. Mutation authority and automated actions use the same durable transaction. | Windows follow bounded configured logical expiry; active cases have no age expiry, ended cases/deductions last 90 days. Ordinary request links expire at 30 days. | Management evidence is separately authorized; no bodies, secrets or automatic expansion of owner access. Components: antiabuse, adminusers, lifecycle. |
| `game_random_proofs` | Owner export includes public commitment metadata while active and disclosed seed/transcript only after terminal commit. No spectator-only histories or unrevealed secrets. | Seven explicit cascading foreign keys follow Fishing, live/summary LinkLink, live/summary RPS, Duel or Blackjack parents. LinkLink/RPS transfers are one-way; original proof material is removed before anonymous archival. | Bounded by the parent record and at most 30 days of terminal participant access. Anonymous long-term archives contain no seed, commitment or proof fingerprint. No retroactive proofs for older games. | Independent cryptographic seeds, immutable commitments and versioned domain-separated sampling. Proofs are limited to 2 MiB, 65,664 draws and 1,024 streams. Current Blackjack spectators can read its current public proof; all other history remains owner-scoped. See the randomness protocol for disclosure phases and verification limits. |

The table is the version coverage statement. New fields remain excluded from every
wire/export until they are deliberately added to the relevant whitelist and tests.

### Adaptation, identity continuity and activity families

| Canonical family | Export | Deletion and late work | Retention and privacy |
| --- | --- | --- | --- |
| `charity_routing_settings`; `charity_routing_capacity`; `charity_key_affinities`; `personal_key_affinities`; `charity_dispatch_buckets`; `charity_dispatch_receipts` | Internal routing/association/counting state is excluded. | User/model/key deletion removes the corresponding personal association. Caller deletion unlinks receipt ownership and personal-model identity; model deletion unlinks its receipt identity. Pre-transport rollback restores only a still-valid association. Late completion cannot recreate it. Dispatched attempts retain physical counts and settle through the original claim; no second billing or attempt counter is created. | Personal affinity lasts 300 seconds; public-model affinity is 1–86,400 seconds, default 300. Shared physical-key counts across both scopes expire after 300 seconds under bounded cleanup. Pending receipts survive until their original attempt resolves. Capacity is bounded, and no key secret or request content is stored. |
| `request_adaptations`; `request_adaptation_audits` | For the owner's endpoints and personal models, export only `endpoint_id` or `model_id`, revision, partition modes, excluded parameter names and safe header/path presence; each mapping entry is `{path,has_value}`. Charity-model/binding configurations and all review audits are excluded. | Endpoint/model/binding deletion removes their configuration; a deleted actor becomes null in retained audits. Late writes require current authority and resource identity. | Configuration follows its resource and encrypts sensitive values under its scope. No ciphertext or actual header/body value enters export. Audits retain only changed partition names and expire after 90 days for every scope; personal-model deletion removes its associated audit rows; account deletion removes both owner scopes before deleting their resources. |
| `user_continuity_identities`; `identity_continuity_facts`; `identity_window_events` | Export only the current account's unexpired `kind,scope,window,state,expires_at` eligibility, with state `completed`. Exclude old account IDs, identity keys, abuse-state facts and every window event. | The user's identity link cascades. The minimum same-Discord once-only eligibility and unexpired enforcement windows may survive deletion, without restoring the prior account, progress, manual role or private source data. | Finite facts/windows expire at their stored logical deadlines under bounded cleanup; permanent game-onboarding qualification lasts as required to prevent duplicate rewards. Identity material is derived, not an exported Discord or raw secret. |
| `client_rule_auto_bans`; `client_rule_ban_receipts` | Rule bindings and full request/rule-revision receipts are management-only and excluded from personal exports. Account-ban reasons use bounded configured rule names, without copying raw client headers. | Authorized rule deletion explicitly removes the binding in the same transaction; direct deletion while bound is restricted. Receipts cascade with the account. Rule rechecks, user ban, credential revocation and game cancellation/refunds share the authorized effects transaction. Later rule edits do not rewrite prior reasons or receipts. | At most 100 bound rules, including disabled bindings; receipts last 90 days and retain all matching IDs/revisions independently of the shortened readable reason. Administrators and stewards with `risk.manage` and applicable ban authority manage bindings; receipt reads remain administrator-only; ordinary historical scans never issue penalties. |
| `risk_client_scans`; `risk_client_scan_matches`; `risk_scan_results`; `risk_scan_result_users`; `risk_scan_result_sources` | Management-only scan metadata, result copies and source/user links are excluded. | Actor permission loss invalidates access; source-log retirement removes related rows, scrubs checkpoint identity and marks result coverage changed. Subject-account deletion alone preserves references to still-valid retained logs. Unpublished aggregates cannot become visible stale copies. | Tasks/results expire in 24 hours, with at most 200 unexpired tasks, 20 running globally and two running per actor; each task is capped at one million candidates and 100,000 published results. Two workers process at most 500 candidates or two seconds per batch. Source facts keep their own shorter/independent retention; scans never extend them. |
| `admin_alerts` context extension | Existing alert identity and bounded context remain administrator-only and excluded. Level 6 sees only the separately authorized safe deleted-account projection, without general alert access. | Target availability is resolved at read time; deletion or loss of authority never turns an old reference into an arbitrary URL. | Twelve closed kinds; at most eight target references and 16 KiB of stored event context. Occurrence facts are immutable snapshots; current state and actual resolution time are separate. Existing alert-retention policy applies. |
| `fatfish_levels`; `fatfish_level_versions`; `fatfish_periods`; `fatfish_nodes`; `fatfish_node_revisions`; `fatfish_capacity`; `fatfish_playtests` | Administrator editor, immutable content/version and playtest records are excluded. | A period/node revision never mutates a past accepted challenge snapshot; account deletion does not erase shared published content. | Current-generation editor/content state is bounded by 128 nodes per period. Inert draft JSON and versioned content stay private to the administrator. Playtests do not charge, reward or rank. |
| `fatfish_challenges`; `fatfish_progress`; `fatfish_period_progress`; `fatfish_reward_claims`; `fatfish_financial_receipts` | `fat_fish.summaries` exports only the owner's 30-day terminal safe results; `fat_fish.progress` exports the owner's period/node unlock and best result. The two arrays share one 10,000-row bound. No seed, full input, playtest, per-tick state or other player identity appears. | Self-deletion abandons an unsettled started challenge without a ticket refund; administrator/system deletion and ban refund the original unsettled ticket. All remove personal progress and public rank. Existing accepted settlement/deletion must linearize; minimum same-identity reward claims and de-identified ledger facts prevent duplicate payout or value loss without recreating an account. | Terminal summaries and seed commitments expire after 30 days; in-flight work survives until bounded recovery/settlement. After the schema 65 reset, new per-period progress persists for the account lifetime. Refund and reward receipts remain as long as needed for idempotent accounting. Full inputs live only in bounded server process memory and the original browser tab's bounded IndexedDB record; they are never saved in a server database, log or export. |
| `game_likes_loadouts` | Optional `likes.loadouts` contains only the owner's saved items with `{slot,name?,revision,mode,loadout:{role,harness,skills},updated_at}`. The current private name is included when set. Empty slots are omitted. The collection has at most ten items and adds no top-level export field. | Rows cascade with the account. Only the signed-in owner can read or update their slots; management and automation have no cross-account read path. | Saved presets remain with the account, including after 30-day match-history cleanup, and are removed on account deletion. They are separate from match history and never expose an opponent's loadout. |

Each collection is limited to 10,000 entries and the entire JSON to 16 MiB. The two Fat Fish collections share one 10,000-entry limit. Exceeding a limit cancels the whole export. All fields are finalized with balances in one authorized transaction. The charity summary includes active requests and receipts finalized within the last 400 days, even when more than 10,000 receipts contribute. The service folds settled receipts on a separate authorized reader, verifies the prefix under the final authorization, and reads any changes there. This summary adds no stored copies. `request_adaptations`, `continuity` and `fat_fish` are top-level fields. The game section contains `likes.loadouts`. Arbitrary storage JSON and private management DTOs are never serialized as personal data.

## Current historical, review, game and automation families

| Family | Export / authority | Deletion, late work and retention |
| --- | --- | --- |
| Request origin identity, source facts and diagnostic bodies | Original known account/Discord IDs and deleted/unknown flags are administrator/L5/L6 log management data, excluded from owner export. Without `logs.unredacted`, L5 error-body IPv4 and non-mainstream DNS projections also apply to retained deleted-user logs; expired held-log reads require administrator authority or the corresponding current steward read grant and audit. | Self/admin/inactivity deletion deidentifies current ownership but keeps logs and necessary source facts to their original completion-plus-30-day deadline or hold. True source retirement invalidates scan references/coverage. A re-registered identity gains no old-log access. Unknown historical identity is not inferred. |
| Temporary denied-sign-in grants | Verified identity can read only current restriction reasons, with no operator identity or login authority. | Irreversible cookie material lasts five minutes; lifted restrictions vanish on read. No private export or account resurrection. |
| Stable renewed-review material / requirements | Matching hashes, actor history and secret material are management/internal only, never returned or exported. | Minimal secret-text requirement and revision records survive account/application deletion without automatic expiry. Approval clears only explicitly enabled members at the current review revision. Restores preserve the stable encrypted instance key. |
| Donation-member manual candidates | Safe owned-donation export and authorized managed catalog only; not the donor's personal catalog. | Member unlink/end/account retirement removes personal association through the donation lifecycle. Discovery never replaces managed manual entries; metadata cannot restore dispatch eligibility. |
| Model `role_policy` | Personal model settings belong in the owner resource export. Charity settings are shared authorized management configuration. | Same model ownership/revision/delete lifecycle; bounded 8 KiB/32 rules. It stores no message bodies or additional request content. |
| `personal_automation` batches / steps | Only retained batch ID/type/target/count/times and ordered safe results; no secrets, input notes, digests, original replay keys or private discovery snapshot. | Batch/result export shares a 10,000-entry bound. Fixed 24 hours, at most 1,000 batches/user and 10,000 globally; no early eviction. Delete clears personal batches, steps and their exact receipts atomically. Startup/retention cleanup is bounded; late work cannot restore deleted resources. |
| Lake profile / current cast / entitlements / exchanges | Safe `lake_notes` profile, public cast state and own exact receipts; no private reward/encounter plan, unrevealed RNG or internal checkpoints. | Profile/current or paused cast/entitlements follow the account. Terminal cast summaries last 30 days. Cleanup respects active replay windows. Start, pause and resume can read the saved cast again. Checkpoint retries return their original accepted result for 24 hours. Settled anonymous site ledger facts retain financial policy. Delete removes personal profile, casts and links; late work cannot recreate coins/account. |
| Named battle presets | Owner-only preset API includes an optional name of at most 20 code points; maximum ten slots. The account export currently omits this name. | Account lifetime, separate from match history; deletion cascades. Names are not exposed to opponents or managers. |
| Fat Fish upgrade | Export designs before stopping the old site. Player exports exclude the editor and playtests. | The offline [Fat Fish reset](database-upgrades.md#fat-fish-data-loss-in-schema-65) deletes designs, play history and progress, clears scheduling and closes the activity. It refunds unsettled paid challenges and keeps accounting history. Ordinary restarts do not repeat the reset. |
| Multi-address scan references and typed automatic reasons | Scan evidence is creator-private administrator/authorized-steward data; manual/historical reason text is preserved. | Scans expire in 24 hours and source expiry changes coverage. Account retirement alone does not retire still-valid logs. Automatic reason metadata follows its ban/blacklist/history lifecycle and never creates extra read permission. |

Donation attempt classification follows claims and ordered streak generations. Receipt of upstream HTTP 200 clears consecutive failures and prevents retry, even if later protocol handling fails. Errors retain their existing log and sanitized caller projections. An actual 200 stream consumes quota; unavailable usage settles against the frozen reservation. No request bodies or retention period are added.

### Permanent game additions

| Data family | Owner export | Deletion and retention |
| --- | --- | --- |
| `game_catch_sessions`, `game_catch_inputs` | `steadycatch` includes safe session state, own payment and first-clear result, deterministic seed and accepted input batches. | Active sessions have a 30-minute lifetime. Completed personal sessions and inputs last 30 days. Deletion removes them and settles live liabilities atomically. First-clear eligibility uses the existing continuity family. |
| Gwent sessions and histories | `gwent` uses the shared owner-safe duel export; no opponent identity, hidden hand or unrevealed random seed. | Shared duel deletion and 30-day history retention apply; expired traces become anonymous without dates, identity, payment sources or ratings. |
| Gwent custom decks | Browser-only, account-scoped deck slots have JSON import/export in the original deck editor; server account exports do not include them. | Decks remain until removed in the editor, browser storage is cleared, or account deletion clears that account's namespace in the current browser. |
| `game_duel_results`, `game_duel_ratings` | Own per-match result and rating change, plus current rating, played count and update time. | Results follow 30-day match retention. Current rating remains for the account's lifetime. Deletion removes the owner's rows; late settlement cannot restore them. Public boards expose wins and win rate, never Elo. |
| Permanent Lake Notes | Existing `lake_notes` projection preserves profile, casts, old entry payments and exchange receipts. Permanent per-location `collectionClaims` belongs to the profile, appears in owner exports and is deleted with the account; temporary receipt cleanup does not reset the 50-donation-credit reward. New exchanges record their accepted configuration revision; new casts have no activity period. | Moving to the game host does not shorten old receipt or profile retention. Save and cast formats have independent versions; startup cancels unfinished casts while retaining permanent progression. All four exchanges begin disabled after migration. |

## Linearization and lifecycle acceptance

Risk scan tasks use the shared 200-task/two-worker bounds above and remain private to their currently authorized creator. Source retirement, creator-account deletion and role loss clear published/pending associations and identity-bearing checkpoints in the authoritative transaction; coverage records that the frozen input changed. Original request-source retention remains authoritative; no prompt or request body is collected.

Image model discovery stores a bounded dispatch sidecar (`image_discovery_dispatches`) owned by the refresh operation: actual GET method/URL, empty request body/content type and dispatch time. It is written with the dispatch transition, survives later configuration edits, cascades with the refresh root and appears only through existing live diagnostic projections. It is excluded from personal exports and retains no Authorization headers or generation payload. Historical missing snapshots remain explicitly unavailable.

Account deletion and late callback/ACK/settlement writes must be linearized by one
single-writer transaction. If the late write wins, deletion cascades or explicitly
cleans it; if deletion wins, the conditional late write inserts zero rows. Neither
order may resurrect an account, wallet, identity, public rank, secret, or query
projection. Each owner must test both orders, replay, DB busy, crash/restart, and the
deadline boundary (`-1`, exact, `+1` second). The cross-domain lifecycle pass must also test 401/403, logout,
account-switch cache clearing, and export exclusion across every domain.

## Embedding request lifecycle

Embedding execution input is processed in bounded request memory and may appear in the owner's explicitly opened, bounded Debug memory trace. An upstream-echoed input can also occur in the restricted original-error store described above. Returned vectors are validated in bounded memory and are never persisted in the database, ordinary logs, alerts, exports, backups or Debug. Each upstream call receives a pseudonymous `user` scoped to the same user, deployment and canonical upstream origin; it is not persisted or added to diagnostics. Existing log retention, legal holds, anonymization, format-22 export and account-retirement rules also cover `openai_embeddings` and `charity_embeddings`. No new content store or background job is added. Registered game modules participate in the existing transactional export, deletion, retention and recovery sequence; the export retains their earlier safe payment, asset and game-rule fields, Blackjack records and randomness proofs, loan receipts, reward holds, ranking facts and penalty history.


## Image-generation model lifecycle

Personal and charity `model_types` contain only enabled operation names. Personal settings are included in the owner's model export; shared charity settings use the existing management lifecycle. They cascade with their model and do not introduce an independent content store.

Public image-generation prompts remain in bounded request memory and may appear in the owner's explicitly opened, bounded Debug memory trace. Generated base64 images, URLs and revised prompts are returned to the caller without server-side download or persistent storage and are excluded from request logs, alerts, account exports and Debug outcomes. Invalid HTTP 200 image bodies are not retained as raw diagnostics; explicit upstream errors remain subject to the restricted original-error exception. The image request kinds use existing request retention, account deletion, anonymization and terminal accounting rules.

Account deletion validates settled request/claim history in shared scans and detaches the account links in a batch. Naturally expired request logs do not block this step. In-progress requests retain their existing settlement handoff; accounting, safe retained log snapshots and the all-or-nothing deletion transaction are preserved.

The ledger uses two derived lookups. The owner's export reads the underlying entries. Neither lookup has a separate export.

- `credit_operation_assets` indexes each retained operation by ledger sequence and asset, with the operation time and kind. It contains no user ID or amount. Account deletion keeps the index for surviving anonymized entries. Removing the last entry for that asset or deleting the operation removes the corresponding index row.
- `credit_wallet_history` indexes nonzero entries linked to user wallets by account, ledger sequence and line number. It stores the time, kind and direction. Removing the entry during compaction or deleting the wallet removes the corresponding rows.

Two tables track [platform funds](activity-and-credits.md). Neither stores personal award history or appears in a personal export.

- `credit_fund` holds site-wide settings, pending settlement totals, accumulated amounts and a reference to the fund wallet in `credit_accounts`. Account deletion leaves these totals intact.
- `credit_fund_allocations` tracks the remaining general credits reserved for each funded campaign. The campaign keeps its funding choice even at zero. A disabled or exhausted code releases unused funds. Expired reservations stop counting at expiry and are cleared in batches. Failed broadcast deliveries retain their share for retry. Skipping a recipient or deleting an account with a pending or failed delivery releases the unused share. Deletion never refunds a completed award. Personal receipts follow the reward and ledger rules.

## Operator snapshot and destructive-fresh boundary

Complete operator snapshots are outside the account-export contract. They may contain
all private data, encrypted credentials, configuration, game state, and correlation
indexes, and must stay paired with the exact release, environment, master key, unit,
manifest, and checksums. Snapshot retention/deletion is operator-controlled and must
be disclosed by the instance policy; the service does not promise per-user erasure inside
historical snapshots.

Endpoint tag rules are global management configuration, not account-owned
records. They preserve original manual tags. Their derived domain index contains
only addresses already retained by endpoints, donation keys or manual tags, and
is removed when its final source address is removed. Neither rules nor the index
add credentials or change account export format or donation-history retention.

The v1.6.3 service initializes absent storage or opens exact schema 66 with
the `v1.6.2` marker. An exact v1.6.2 database needs no conversion.
After preserving the matching recovery set, run the v1.6.2 offline tool to
convert a released database from v1.3.10 through v1.6.1. Upgrades require
explicit operator action. Atomic conversion preserves the relevant indexes,
authorization, steward policy/audit/tag data and assistant storage. Pending
catalog reads do not grant inference access. Current export format is 44.
Upgrades are one-way. An upgraded database cannot be opened by the old server.
Fresh creation requires the main database and sidecars to be absent. Conversion
preserves accounts, credentials, compatible saves, configuration and instance
legal text. Only upgrades from schema 64 or earlier include the [Fat Fish reset](database-upgrades.md#fat-fish-data-loss-in-schema-65).
Only [sources earlier than schema 64](database-upgrades.md#sources-earlier-than-schema-64)
also settle active and sealed Blue Whale voyages during conversion. Full historical audits use offline
`maintenance verify`.
The [database upgrade guide](database-upgrades.md) identifies exact sources and
matching-snapshot recovery requirements.

Starting fresh from an unsupported version uses a separate empty path and resets active application state. A complete old recovery set remains sensitive until its retention purpose ends. Never pair an old binary with a newer database. Check the [recovery boundary](database-upgrades.md#recovery-after-an-interruption) before restoring any snapshot. Preserve the target after the cutover is committed or reopening is recorded or attempted.

Reactivating an old snapshot requires disclosure of its data cutoff and repeating any needed revocation or configuration changes. Account deletion does not erase historical operator snapshots.

## Change discipline

Any new table, column, route, or retention value requires an explicit export
whitelist/exclusion, synchronous deletion and late-write behavior, an exact retention
sweep or cap, bilingual privacy review, and fixed-clock/cascade tests before release.

### Returned outbound request alerts

The server overwrites the reserved Nonbiri-Request-Origin request header after
adaptation and removes it from response headers and trailers. Its authenticated
encrypted value expires after 30 minutes and contains only issuance time, an
origin digest and optional source request/resource references. It carries no
request body or readable account identifier. An upstream that copies arbitrary
request data into its response body is still subject to the existing bounded
response and restricted-error rules; successful response bodies are not scanned.

A valid marker on an authenticated incoming request may enqueue an administrator
alert. Its subject is the returning account; context contains bounded source and
returned request/resource references and issuance time. The marker itself is not
stored. Ordinary requests make no extra database query. A queue of 32 events,
256 deduplication entries, a 30-minute suppression window, at most one write
every five seconds and a 200-millisecond write budget bound the overhead.
Queue saturation, shutdown and write failure may drop alerts. No request is
rejected and no account, donation or reward is changed.

These records use the existing forward_error alert kind with return_detected
context, retain the existing administrator-only access/retention policy, and are
excluded from ordinary account exports. Account deletion clears the subject in
its transaction; late inserts require the account still to exist. Existing
reference availability rules apply to retained source links.

### Account deletion alerts and Discord blacklist

When a user deletes their account, a separate read-only security projection retains only known former site and Discord IDs, registration/deletion times, effective level, restriction and charity-pause state, source, pre-zero four-wallet amounts, donation credit and blacklist result. Older missing values remain null or `unknown`; they are never derived from another account using the same Discord ID. Administrators and stewards with `users.read` can read authorized projections, but only administrators see deletion-alert references and minimal self-deletion duel-abort events. The latter are removed after 90 days; the deleted-account projection has no automatic expiry. Neither is in a personal export. The existing administrator-only economic deletion alert remains a separate record: negative general or game credit keeps it unresolved unless automatic blacklisting succeeds, which resolves it in the same transaction; other deletion alerts start resolved. Resolution does not erase its retained audit facts.

The snapshot and account retirement share one transaction after required domain handoffs and before wallet zeroing. Same-Discord minimum already-used reward/once-only qualifications and unexpired violation or frequency windows can remain enforceable across re-registration; they do not restore progress, resources, manual role or old private records. Self-deletion under an effective ban, charity pause or negative general/game balance adds a blacklist reason event. The first reason, actor and creation time remain immutable; later reasons append, and the entry lasts until an administrator removes it. Administrators and stewards with `blacklist.add` may add entries within their actual actor hierarchy; banning an existing account also requires ban/permanent-ban grants, and replacing its active ban requires unban authority; only administrators remove them. Registration and ban mutations recheck the identity in their transaction. Removing a blacklist entry does not unban an account or restore its credentials.

## Companion games

| Family | Account export | Retention and deletion |
| --- | --- | --- |
| `companion_preferences` | Personal memory mode and consent to contribute to official history | Account lifetime. Choices apply to new matches. Personalization and contribution are separate and default off. |
| `companion_matches` | Own retained match, seat view, actions, sealed choice, constraints and preferences locked at start | An active match survives leaving the page. Startup cancels it. All terminal matches expire after 30 days. Account deletion removes the match and its history links. |
| `companion_history_snapshot` | Internal references to the authorized records for one current game | Removed at termination or on deletion of a referenced record. Official programs can receive global records only from opted-in, normally completed official games. Aggregates are available to official companions. |
| `companion_programs`, `companion_program_versions` | Reserved program storage. Uploads are disabled globally and for each game in v1.4.3. | Any retained owner records follow the existing account export, expiry and deletion paths. |

The host selects up to 100 personal and 1,000 compatible global records from the last 30 days. Deduplicated, uncompressed records share one 128 MiB allowance for the match. Completed private games can supply eligible personal history. Active games, abandonment, system cancellation, program errors and technical substitution never contribute to global history. [Game companions](ai-players.md)

### AI challenge data

The retired paid challenges keep these historical records under their existing permissions. Their features do not enter companion memory or the global pool.

| Family | Account export | Retention and deletion |
| --- | --- | --- |
| `game_ai_preferences`, `game_ai_memories` | Own legacy preferences and eligible manual-bid features with version and window | The preference follows the account. Old samples expire under their original 1–30 day and 1–100 match limits. Parent cleanup and account deletion cascade. |
| `game_ai_sessions`, `game_duel_history` | Own match summary, memory setting, policy version, action sources and first-clear result | The snapshot and ordering row follow the 30-day match. Anonymous traces omit memory, original IDs, exact times and account links. |
| `game_ai_clears` and existing continuity eligibility | Own historical completion, reward and safe receipt | The clear receipt follows the account. Minimal keyed eligibility remains independently after deletion or match expiry to prevent a second reward for the same Discord identity. |
| Legacy queues and administrative policy tables | Previously accepted terms under the owner's retained game history | Startup clears waiting entries. Existing administrative definitions keep historical references. |

## Card collection activity

`gacha_profiles`, `gacha_owned`, `gacha_pity` and `gacha_claims` store six integer activity balances, welcome/check-in state, monthly ticket redemption counts, first acquisition times, pool-group guarantees and once-only claims. These account-owned records persist for the account lifetime and are included in safe export. Deletion removes them atomically with account closure.

`gacha_draws` stores results, rule and roster snapshots, catalog version and pool name for 180 days. History uses owner-scoped cursor pages; expiry also applies to export and retry receipts before physical cleanup. Removing details does not reset collections or permit another charge or reward.

`gacha_pool_statistics` and `gacha_card_statistics` retain permanent aggregate
draw, participant and first-acquisition counts with pool metadata and rosters.
They contain no account IDs and are available only to administrators, including
aggregate downloads. `gacha_pool_participants` and `gacha_card_participants` keep
the minimal account associations needed to avoid recounting a participant after
draw-history expiry. They last while the account exists and are removed atomically
on deletion, without subtracting from aggregates. A new registration is a new
participant; no deleted account identifier or hash is retained for these counts.
Neither aggregate nor deduplication tables enter personal account exports.

`gacha_shop_statistics` and `gacha_shop_card_statistics` separately retain lifetime
card redemption and participant counts, without account identities. Only actual
card grants enter these counters. `gacha_shop_participants` records the minimal
active-account membership needed for the shop's distinct participant count and
cascades on account deletion. Existing unique card claims already prevent repeat
card redemption per account. Deletion does not reduce accumulated shop totals;
none of these three tables enters personal exports.

`gacha_operations` retains the activity balance journal and durable idempotency receipt independently of draw details. Exports omit request/key hashes. Account deletion clears user links and retry hashes while preserving de-identified balance facts and credit-operation links. Credit entries follow their existing 30-day compaction policy; referenced compacted operations keep only minimal headers.

`gacha_settings`, `gacha_pools` and `gacha_presets` are administrator configuration. `gacha_config_events` preserves revisions and clears deleted actor links. Public state omits drafts. Configuration history also determines whether limited-card themes have ever opened; the entry display switch is stored in the existing settings JSON. The activity collects no device identifiers, IP addresses, prompts, upstream keys or private image uploads.

`user_appearance` stores the selected site cosmetic, remembered Heartfelt moments artwork key and update time. Available cosmetics and artwork derive from card ownership, theme completion and pool opening history; no duplicate unlock ledger is needed. Export includes the selection, remembered artwork and unlocked designs; the derived artwork eligibility list is omitted. Account deletion removes the row in the same transaction as collection data. Reading appearance grants no activity rewards. The browser retains light/dark/system, appearance intensity and sound/motion/vibration preferences; the server remains authoritative for cosmetic access. Appearance intensity has three choices (`vivid`, `balanced`, `focus`). Without a saved intensity it follows the system reduced-transparency preference; a manual choice takes priority, including for the current session when browser storage is unavailable. These browser preferences are excluded from the server account export.

## Managed upstream session headers

`personal_header_sessions`, `personal_header_uses`, `charity_header_sessions` and `charity_header_uses` hold temporary upstream correlation values in separate personal/charity scopes. Values are excluded from account-content exports, public configuration, logs and raw error diagnostics. Personal models' saved `session_headers` configuration (`name,idle_seconds,format`) appears in the owner's export and is deleted with the model or account. The export omits shared charity-model configuration and retains the existing aggregate for personal charity use. Deleting a user or model removes its cache and usage records. A late completion can only update matching values that still exist.

Active logical requests retain their value for internal retries. Zero idle lifetime creates a new value for each logical request without a uniqueness guarantee or cross-request reuse. With a positive lifetime, sent completion extends the configured idle period, default 300 seconds; expired inactive values use bounded cleanup. Startup recovery releases unfinished uses. These values are never authentication credentials. Owners configure personal models; administrators and stewards with the applicable `charity.create`/`charity.model_settings` grant configure charity models within their source scope. See [managed headers](charity-session-headers.md).

### Selected-account IP audits

Selected-account IP audits reuse the existing risk-scan query, result and source-reference storage. The frozen target is an original site-account ID; it does not create a new source event or include website sign-ins. The existing privileged access, 24-hour task expiry, source retirement, deletion and export exclusions remain applicable.

## Rewards and redemption protection

Attendance uses five schema-49 tables. `attendance_periods` and
`attendance_tiers` hold shared configuration; deleting the creating administrator
clears only the creator link. `attendance_progress`, `attendance_sign_ins` and
`attendance_awards` are private per-account facts retained for the account
lifetime. The account export includes participated periods, progress, dates and reward
receipts, with collection and byte limits checked before completing the export.
Deleting the account removes its progress and cascading daily/award facts and
its activity retry records in one transaction. No other participants or internal
retry hashes are exported. Sign-in and all milestone grants commit together;
date/milestone uniqueness and current authorization prevent late retries from
duplicating awards or recreating a deleted account. Ended periods retain earned
facts without a new retention worker. See [attendance](attendance.md).

Redemption protection reuses `abuse_windows/events`, cases, actions and safe penalty history with kind `redemption_code`. Unknown/malformed and already-claimed submissions count directly. A first business refusal for an existing code stores only a bounded grace fact keyed by identity and campaign; it contains no submitted code. Grace and violation windows expire under their configured rolling-window policy and survive restart and same-identity re-registration without restoring deleted account data.

The `reward_redemption` idempotency scope retains a safe outcome and keyed request digest for at least 24 hours and the initial effective violation window. It follows existing account deletion and bounded receipt cleanup, is excluded from export, and prevents retries from increasing the count. Automatic-ban evidence records the rule snapshot, counts and times without code text; ended cases follow the existing 90-day policy.

Reward receipts are included in current account exports under `rewards`. They contain the account’s successful site-wide and code rewards, quantities, duplicate conversions and skipped items, without code text, eligibility configuration, other recipients or retry hashes. Receipts remain for the account lifetime and are removed on deletion; campaign totals and used quota remain. See [rewards](rewards.md).

## Shared pricing, owner history and header facts

Smart backoff runs automatically for charity calls. Current safe state is included
in the account export and authorized key projections. Runtime state contains a
limited reason, source and retry time; it does not copy raw upstream errors.
The current episode follows the donated key; internal trial and classification
facts follow the claim.
Account deletion and retained-record cleanup remove their associations through
the existing lifecycle, without an additional retention period. Late callbacks
cannot recreate deleted resources or overwrite a newer episode. Historical
idempotency receipts keep their original stored bytes and expiry. Retired profile
and rule fields are removed from replay responses without repeating the mutation.

| Family | Access and export | Deletion, retention and late work |
| --- | --- | --- |
| `donation_key_backoffs` | Owner and authorized management may read safe current state, also included in the account export. Internal generation, episode and trial identifiers are excluded. There is no per-key recognition configuration. | Current state cascades with the key. Schema 26 discards old profiles and supplemental-rule text while preserving active recovery facts. Account deletion removes the state. |
| `endpoint_backoff_policies` | Platform configuration readable and writable by administrators and stewards with `charity.backoff`; exact connector/base identity, revision and at most eight rules. No personal export or account identifier. | Retained with platform configuration and complete deployment backups. Clearing rules keeps the revision; account deletion does not delete shared endpoint policy. |
| `dispatch_smart_backoff_facts` | Internal per-claim recovery identity, trial ownership, HTTP acceptance, finite quota classification and bounded endpoint rule snapshot/revision/matched index; no raw error and no personal export. | Claim deletion cascades; key deletion clears its key reference. Existing request retention and holds apply. Generation and episode checks prevent late results from changing a newer episode. Historical supplemental-rule classifications remain valid recovery facts after configuration removal. |
| `charity_price_templates` and `charity_price_template_audits` | Shared price/reward/reserve/context/fixed and recurring discount settings; administrators and steward sessions with `charity.price_templates.manage` may maintain and read all templates. That grant or `charity.price_templates.read` permits enabled-template reads. No CallerKey access or personal export. Applying copies values, never links a model to future changes. | Templates persist until deleted; safe audits expire after 90 days and actor deletion sets identity null. No credentials or caller content. |
| `donation_owner_preferences` | Nullable `owner_hidden_at` is included for every owned donation in account exports, including hidden history. Authorized target-user donation-history reads also receive it through a safe summary; other management donation projections omit it. | Cascades with user/donation deletion. Hide/restore does not delete records, change the donation revision or reset its 400-day terminal clock. Resumable batches use fixed time and ID boundaries and expire after one hour. |
| `donation_key_cooldowns` and `dispatch_retry_after_observations` | Safe owner/authorized key projections expose `rate_limited_until`; raw observations are internal. Receipts retain a real header deadline, the fixed short Google overload wait, or the retry duration supplied for a verified Google model quota. Upstream content stays out of these receipts. | Cooldown follows the donation key; observations follow the claim. Atomic writes preserve the latest valid deadline. Replay does not extend a recorded wait. Neither can recreate a retired key, claim or account. Elapsed deadlines stop limiting immediately. |
| `donation_service_model_cooldowns` | Authorized binding reads and the donor's own health export show the affected upstream model, a bounded Google quota reason and its retry deadline. A pending header in `dispatch_retry_after_observations` is internal. | Each wait belongs to one approved service, credential version and upstream model. A verified body narrows only its own pending header. Removal of the last applicable binding target or parent health record clears the wait. Expired deadlines stop blocking and drop out of the owner export. |
| `request_header_facts` | Separate explicit administrator/L5/L6 log GETs only; no ordinary log list/export or owner export. Recognized credential values are redacted before storage. L5 without `logs.unredacted` additionally redacts IPv4 in names and values, including bytes represented as base64; the separately authorized source IP remains unchanged. | Request-root cascade, completion-plus-30-day expiry and existing legal holds apply, including deidentified retained logs after account deletion. Insert-from-live-root prevents late capture resurrection. Each physical capture is at most 1 MiB, a collection at most 20 responses/8 MiB. Encoded payloads have a separate default 1024 MiB budget including held rows; omissions are explicit and unexpired rows are not evicted. |

The default L5 handling action lists approved logically live donations from all
sources, safe handling state/role/time and counts only. Marking processed affects
the whole donation and does not grant donor identity, review material, full
donation reads, model creation or pricing access. Handling remains excluded from
owner exports and follows the parent donation.

Full headers can include complete Origin/Referer paths and other upstream metadata;
the origin-only rule for normalized source facts does not apply to this separate
restricted capture. Go parsing and repeated values are preserved within the capture
bounds; it is not a wire packet recording. Name-based credential redaction does
not guarantee that arbitrary header text is secret-free.

### v1.3.10 additional resource management

Additional inventory remains in its existing credit-account, gacha and Lake Notes
records and follows their existing personal-export and deletion paths. Direct
adjustments add no new inventory table or retention period. Management history
records the actual actor, target, reason, before/after quantities and dependent
selection changes under the existing management-log access and retention rules.
Drawing changes also use ordinary balanced ledger operations. Core credit grants,
loan history, claims, statistics and game progress keep their existing meaning.
The new saved permission follows the existing steward-policy export/deletion and
90-day policy-history rules; historical policy JSON is not rewritten by upgrade.
