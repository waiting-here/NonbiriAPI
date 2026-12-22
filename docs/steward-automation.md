# Steward automation

Use these endpoints to automate a specific steward task. They have no user-site
menu entry. Use the configured **user host** and the steward’s own **site API
key** (`CallerKey`). Browser cookies cannot authenticate these calls.

```http
Authorization: Bearer nbk_REPLACE_WITH_YOUR_CALLER_KEY
Content-Type: application/json
```

1. [Check current grants and resource range](#current-grants-and-resource-range).
   Level 6 has every steward action. Level 5 needs `automation` plus the specific
   actions for each step, within the configured scope.
2. [Create and approve one donation](#create-and-approve-one-donation), then
   [discover or add a model and bind keys](#discover-or-add-a-model-then-bind-keys).
3. Check [price details](#model-price-reads) and
   [temporary waits](#temporary-upstream-cooldowns) when diagnosing a source.

The site checks current permissions, bans, key changes and account status before
replaying or writing, and again when protected background work finishes.
Access never extends to another donor's private services, keys or model lists.
See [steward permissions](steward-permissions.md) for the complete action list,
six limits and four donation scopes. Price templates, donation processing and
history, compact management binding receipts and the management assistant use
browser sessions. Confirm the site's build before relying on a new route.

Account MFA applies to browser sessions. These CallerKey routes retain their
existing credentials and do not require authenticator codes. Browser controls
that reveal or rotate a CallerKey do require MFA when the account is enrolled or
its level policy requires enrollment. Resetting MFA revokes browser sessions but
does not rotate a CallerKey; revoke that credential separately if it is exposed.

Creation and model binding accept only POST without query parameters. Failure-policy reads use GET with the two specified IDs; edits use PATCH without query parameters. Other methods, suffixes and path variants are rejected. JSON rejects unknown and duplicate fields. Each request is limited to 256 KiB, 100 keys, 16 recurring rules per key and 16,384 total object fields; responses are limited to 64 KiB. All controls share a maximum of four concurrent requests, with one per user and no queue, across personal reads/writes, charity reads and existing charity writes. A busy control returns HTTP 429. Maintenance admission and the existing resource, credential, discovery and outbound protections still apply. These management operations do not consume model-call credits or charity usage quotas.

Endpoint protocols include `google-gemini`, `openai-responses` and `openai-decisions` alongside the existing types. Gemini and Responses bindings serve Chat only; Decisions bindings serve `/v1/decisions` with model type `decisions`. Same-URL endpoints can use distinct protocols. Discovery availability does not prove model-operation support. See [content protocols](content-protocols.md) for native base URLs, supported subsets, continuation fields and usage. Existing control authentication, revision, idempotency and request/response budgets remain unchanged.

## Current grants and resource range

Every charity route needs `automation` plus its operation grants:

| Operation | Additional grants |
| --- | --- |
| Donation list/detail/key/catalog reads | At least one of `donations.review`, `donations.manage_keys`, `donations.handle`, `donations.discover` or `donations.recurring`, within the current donation range |
| Charity model, binding and candidate reads | At least one of `charity.read`, `charity.request_adaptation` or `charity.affinity`, within the current model/source scope |
| Create and approve a donation | `donations.manage_keys` and `donations.review` |
| Manual model binding | `charity.manage` |
| Discover and bind | `charity.manage` and `donations.discover` |
| Read or edit failure policy | `donations.manage_keys` |

Level-5 donation scope defaults to `standard`: at least one unended, unexpired
key, with every such key having a mainstream-channel source, an effective
`mainstream` endpoint tag, or a current binding
to a mainstream charity model. Pending, paused and failed keys participate in
this whole-donation check. Review and maintenance use the same qualification;
an optional target model cannot expand it. `none` denies donation operations even when
their booleans are true. `enhanced` adds entire donations with any tagged canonical
endpoint, and `full` has the level-6 resource range. Current tags and policy are
checked before reads, replay, writes and protected discovery completion.
`charity.non_mainstream` only changes eligible charity models;
`donations.read_all` does not widen the range. Automation responses retain their
documented safe projection even with full identity permission.

These endpoints do not edit steward permissions, endpoint tags or backoff policies.
Those use browser-session routes. The optional per-target `native_services`
field on [key-to-model batch binding](charity-bindings.md) does not change the
older `/automation/model-bindings` request below.

## Create and approve one donation

`POST /api/steward/automation/donations`

Provide a fresh, unpredictable `Idempotency-Key` containing 22–128 ASCII letters, digits, `_` or `-`. Keep the key and the exact request for retries. Within 24 hours, the same caller, key and canonical JSON request return the original result; different input with that key returns 409. A retry still requires current steward authority. The returned IDs describe the original creation, not a fresh view of later resource changes.

```json
{
  "endpoint": {
    "connector_type": "openai-compatible",
    "base_url": "https://upstream.example.com/v1",
    "note": "Optional private endpoint note"
  },
  "description": "Donation description",
  "discord_public_thanks": false,
  "review_note": "Optional approval note",
  "keys": [
    {
      "secret": "REPLACE_WITH_UPSTREAM_KEY",
      "note": "Optional private key note",
      "safe_note": "Optional donation management note",
      "max_concurrency": 2,
      "max_rpm": 30,
      "recurring_limits": [
        {
          "mode": "reset",
          "interval": "1h",
          "alignment": "first_success",
          "time_zone": "Asia/Shanghai",
          "week_starts_on": null,
          "metric": "tokens",
          "limit": "100000"
        }
      ]
    }
  ]
}
```

Required fields are `endpoint.connector_type`, `endpoint.base_url`, a nonblank `description`, the explicit boolean `discord_public_thanks`, and one or more `keys` with a nonempty `secret`. The thanks choice records consent for manual Discord public thanks, has no default, and cannot change after submission. Connector type must explicitly match a registered type, including `ai-sdk-gateway-v3` or `ai-sdk-gateway-v4` for the corresponding native Gateway protocol. The base URL is the complete native mount; the protocol is not inferred from its path. See the [Gateway contract](api-contract.md#24-native-ai-sdk-gateway-v3v4-compatibility) for the four service mappings and supported fields. All sources use the custom-URL form; channel IDs and the browser forms' ownership-confirmation fields are not accepted. Submitting the operation creates and donates resources owned by the caller.

The endpoint optionally accepts `note` and `enabled`. Each key accepts:

| Field | Default and meaning |
| --- | --- |
| `note` | Empty private owner note; at most 1,024 Unicode code points, as for endpoint notes. |
| `enabled` | `true`; physical-key switch. Endpoint `enabled` also defaults to `true`. |
| `force_store_false` | `false`; allowed only for OpenAI-compatible keys. Applies to chat requests as documented in the API contract. |
| `max_concurrency`, `max_rpm` | `0`; whole numbers through 2147483647. Zero adds no per-key limit. |
| `authorized_expires_at` | `null`, meaning permanent authorization; otherwise a future Unix second. |
| `expires_at` | Omission inherits authorized expiry. A supplied value may shorten it. Explicit `null` requires permanent authorization. |
| `price_limit`, `calls_limit`, `tokens_limit` | `null`, meaning no cumulative limit. Credits use canonical decimal strings with up to three fractional digits; calls and Tokens use canonical nonnegative integer strings. Zero is a real limit. |
| `input_tokens_limit`, `output_tokens_limit` | `null`, meaning unlimited in that dimension; canonical nonnegative integer strings through `9223372036854775807`. All configured total/input/output limits apply together. |
| `input_token_reserve`, `output_token_reserve` | Both nullable when no split limit is enabled. A split lifetime or recurring limit requires both canonical nonnegative integer strings; their sum must be 1–`9223372036854775807`. The sum supplies the total reservation. |
| `token_reserve` | `0`; unknown-usage Token reserve, as a whole number through 2147483647. |
| `charity_enabled` | `true`; the donation-key switch, separate from physical-key `enabled`. |
| `failure_disable_threshold` | `"10"`; canonical unsigned 128-bit decimal string. `"0"` never disables this key for errors; failures are still counted. The maximum is `"340282366920938463463374607431768211455"`. |
| `safe_note` | Empty management note, at most 256 Unicode code points. It is separate from the private owner note. |
| `recurring_limits` | `[]`; zero to sixteen rules with the existing [recurring-limit semantics](api-contract.md#75-recurring-donation-key-limits). New rule `id` is omitted or `null`. Nullable alignment and week-start fields may be omitted when their mode does not need them. |

Descriptions and approval notes are limited to 1,024 Unicode code points. Keys are limited to 64 KiB each, within the total request budget. Secrets must be valid UTF-8 without control characters. Optional scalar fields cannot be `null` unless the table explicitly permits it; boolean and numeric fields do not accept strings. Exact existing domain limits still apply.

Recurring `metric` also supports `input_tokens` and `output_tokens`. Input includes uncached input, cache writes and cache reads once each. When a validated usage result exists, settlement replaces reservations with actual normalized usage; otherwise split reservations supply the conservative amounts. A legacy total-only key may retain `token_reserve` without inventing input/output usage. These cumulative/recurring budgets are not a TPM limiter. Physical `max_rpm` and `max_concurrency` continue to cover personal and charity use of the same key.

The server creates one new endpoint and all its keys, submits **one donation**, approves it as the caller, and saves all settings in a single transaction. The donation owner and recorded reviewer are that steward, using the actor's actual level. Creation/approval requires `automation`, `donations.manage_keys` and `donations.review`. All resources, encrypted secrets, review records, recurring rules and the replay receipt either commit together or roll back together. Duplicate secrets in one request are rejected. Independent new requests create new resources, even for an existing URL, subject to current resource limits and credential-review protections.

Success is HTTP 201:

```json
{
  "endpoint_id": "12",
  "donation_id": "34",
  "keys": [
    {"endpoint_key_id": "56", "donation_key_id": "78"}
  ]
}
```

IDs in `keys` follow the request order. The response contains no secret or display fragments. Failures use the normal error envelope with a safe reason and, when relevant, a field or operation such as `keys[1]` or `approval`. The operation has a 30-second limit. If a response is lost, retry with the same idempotency key and body.

## Discover or add a model, then bind keys

`POST /api/steward/automation/model-bindings`

```json
{
  "charity_model_id": "9",
  "donation_key_ids": ["78", "79"],
  "upstream_model_id": "exact-upstream-model-id",
  "manual": false
}
```

All fields except `manual` are required. The charity model must already exist. Resource IDs are positive decimal strings; the key list contains 1–100 unique donation-key IDs. The exact upstream model ID contains 1–512 Unicode code points with no surrounding whitespace or controls. `manual` defaults to `false`.

- **Automatic:** each key must successfully fetch its model list during this request, and that fresh list must contain the exact model ID. A cached list, manual entry or existing binding cannot stand in for discovery. A concurrent refresh that replaces the result makes that item's evidence stale.
- **Manual:** add the exact model ID to the caller's manual catalog if absent, then verify it before binding. There is no `provider` parameter: new entries get an empty note, and existing entries keep their note. The manual catalog's stored `provider` field is display metadata and never becomes part of the upstream model ID.

Every key must still be owned by the steward and belong to an approved, active donation. Foreign and nonexistent keys both return `not_found`. An identical binding counts as success and retains its order; new bindings append in input order. Existing successes remain if another key fails. Other managers' concurrent changes are preserved.

The call waits synchronously for at most 60 seconds. Each discovery, including waiting for shared worker capacity, has a 15-second limit. Cancellation stops pending outbound work. Unfinished items return `incomplete`; retry the desired items. No background batch or status-query endpoint is created. Bounded discovery-evidence cleanup may finish after cancellation, but it cannot create a late binding.

Unlike creation, this endpoint has no whole-request replay receipt and does not require `Idempotency-Key`. Repeating it performs fresh discovery or checks again, while reusing identical bindings. Do not assume a repeated request returns an identical result after upstream or resource changes.

```json
{
  "charity_model_id": "9",
  "results": [
    {"donation_key_id": "78", "status": "success"},
    {
      "donation_key_id": "79",
      "status": "failed",
      "code": "model_not_found",
      "message": "the current upstream model list does not contain the requested model"
    }
  ]
}
```

The result order always matches the input. At least one success gives HTTP 200. If none succeeds, the response is 504 when any item is incomplete, otherwise 422. Invalid whole requests return 400; a missing target model returns 404; entry authorization failures return 401 or 403. Per-item `discovery_failed` includes a safe authentication, rate-limit, timeout, protocol, transport or interruption reason; raw upstream diagnostics are never exposed by this response. Restricted browser-session diagnostics follow the separate 30-day/1-MiB policy in the [API contract](api-contract.md#11-restricted-diagnostics-and-manual-risk-auditing). If authority is lost during processing, subsequent items fail without further upstream requests.

## Read or edit one donation key's failure policy

`GET /api/steward/automation/donation-key-failure-policy?donation_id=34&donation_key_id=78` accepts exactly these two positive decimal-string IDs and no body. A current steward needs `automation`, `donations.manage_keys` and current donation scope for a visible donation; this does not grant access to its owner's private resources or model catalog.

This fixed route has no `charity_model_id` selector and uses the same
whole-donation qualification as other maintenance routes. Standard scope can
access a qualifying donation without a model selector. Enhanced scope also
permits currently tagged donations, and full scope permits the full resource
range. Granting `charity.non_mainstream` alone does not change source scope.

Apply a new threshold only to a live member of a pending or approved donation.
A visible key may have expired since GET even when its revision is unchanged.
On HTTP 409, read the current key state before deciding whether to edit again.
Keep the original idempotency key when checking a prior save.

GET and a successful PATCH return HTTP 200 with the same safe shape:

```json
{
  "donation_id": "34",
  "donation_key_id": "78",
  "failure_disable_threshold": "10",
  "failure_streak": "12",
  "failure_disabled": true,
  "smart_backoff": null,
  "revision": "3"
}
```

`revision` belongs to the donation. Fetch it before an edit, then send:

```http
PATCH /api/steward/automation/donation-key-failure-policy
Idempotency-Key: REPLACE_WITH_A_UNIQUE_RANDOM_KEY
```

```json
{
  "donation_id": "34",
  "donation_key_id": "78",
  "expected_revision": "3",
  "failure_disable_threshold": "0"
}
```

All four body fields are required strings. The threshold has the same U128 range as creation; no signs, leading zeros, fractions, exponents or `null`. IDs and revisions fit positive signed 64-bit integers. Never convert these strings through JavaScript `Number`.

Smart backoff automatically recognizes supported recoverable quota errors for
charity calls. Creation and PATCH reject the removed `smart_backoff_profile` and
`smart_backoff_rules` fields. Remove them from requests; no replacement is needed.
The response retains nullable `smart_backoff:{state,reason,source,retry_at}`.
New classifications use `builtin`; an existing episode can retain its historical
`custom_rule` source. Recognized quota errors leave the
current failure streak unchanged; valid retry headers take precedence.
The next eligible real charity request performs a single trial when the wait
ends. A trial's initial HTTP 200 clears smart backoff immediately.

Threshold edits and failure-streak resets preserve the smart episode and header
cooldown. Upgrading also preserves existing recovery facts while discarding
obsolete configuration. Unknown errors still follow the failure threshold.
See the [API contract](api-contract.md#413-smart-donated-key-backoff) for the
15/30/60-minute, weekly and monthly recovery schedules.

Saving keeps the count and generation, immediately sets error-disablement when a positive threshold is reached, and clears that flag otherwise. Zero keeps counting errors but never disables for them. Initial upstream HTTP 200 or validated protocol success clears the count, regardless of later errors. Without either, a non-200 response with a valid retry hint, an error recognized by its smart-backoff policy, or a recognized caller-parameter or input-length error leaves it unchanged without clearing it; other confirmed upstream response/protocol/DNS/connect/timeout failure increases it; caller or downstream cancellation, Debug stop, platform rejection/internal failure and unknown recovery neither increase nor clear it. An already confirmed upstream failure is not erased by a later cancellation. This is separate from billing or quota settlement. Manual disabling, expiry, withdrawal, bans and quotas are unchanged. An in-flight result uses the threshold saved when its result is folded; results from an older generation remain isolated. No second confirmation is required; browser pages display a persistent warning for zero.

PATCH uses the same 24-hour idempotency rules as creation, with a 30-second operation limit. Repeating the original key and body returns the original policy snapshot without another revision, audit or alert. Current permission and visibility are checked before replay. A stale revision or a reused key with a different request returns 409; re-read after a definite revision conflict and use a new key for the newly intended edit. An unknown result must first be resolved by retrying the original request. Invalid input returns 400, missing or no-longer-visible records 404, oversized input 413, and authentication or authority failures 401/403. Capacity and maintenance failures follow the shared controls.

Creation, discovery and policy edits use existing account, donation, catalog, quota, review and replay records. Safe exports include the threshold and current safe backoff state; retired configuration is omitted. Policy audits contain no key secrets; alerts occur once per transition into error-disablement. Existing account export, deletion and anonymization rules apply. Discovery failures may also enter the restricted original-error store, which can contain content echoed by an upstream and is not part of an automation response or personal export.

Discovery failures distinguish authentication, quota, timeout, protocol, transport,
interruption, unsupported server region and temporary upstream unavailability.
Google's explicit unsupported-location response refers to the server's outbound
connection. Unknown HTTP 400 responses remain protocol failures. These fixed
messages do not expose the upstream response body; `discovery_failed` and the
existing retry and idempotency rules remain unchanged.

## Additional authorized reads

The following GET suffixes use `/api/steward/automation`: `/donations`, `/donations/{id}`, `/donations/{id}/keys`, `/donations/{id}/keys/{keyId}`, `/donations/{id}/keys/{keyId}/catalog`, `/charity-models`, `/charity-models/{id}`, `/charity-models/{id}/bindings`, and `/charity-models/{id}/binding-candidates`. GET donations shares the existing POST path by method. The original query-based failure-policy GET stays unchanged.

The per-key catalog is a read of the sources submitted for review or already approved. `sources` describes each source ID, revision, scope, refresh state and optional last successful count. Rows use `source=automatic|manual|donor_manual|both` and four origin flags. Only discovered entries set `verified`. A failed refresh can leave an earlier successful list visible. Keep the source ID and revision when comparing identical model names across versions. See the [management API](api-contract.md) for response fields.

GETs have no body or idempotency key. Single objects have no query; lists accept only `q,page,page_size`, with search at most 200 code points, defaults 1/20 and sizes 10/20/50/100. Lists return `{data,pagination}`; each read is limited to five seconds/256 KiB and fails instead of truncating. Responses are no-store. Use exact donation/member/model IDs from these authorized reads.

Current steward CallerKeys require `automation` and the relevant read action for every query, within their current source/model scope. Necessary sources, addresses, safe notes, limits/failure state, catalog source/verification, model `role_policy` and `auto_ignore_unsupported_parameters`, and connections are included; private donor profiles/notes, non-donated resources, secrets, fingerprints/review hashes, fixed auth headers and raw diagnostics are excluded. Revoking any required grant or removing the last tag needed for enhanced scope stops the affected reads, writes and replay. Automated discovery also requires `donations.discover`; binding requires `charity.manage` and current model/key authority. Missing action grants return `403 steward_permission_denied`; resources outside scope retain the route's not-found behavior. IDs, revisions, limits and retry precision remain as specified above.

Ordinary users, L5 and L6 can separately query/import/append **their own** resources through [personal automation](api-contract.md#34-personal-callerkey-automation). Its fixed 24-hour per-item recovery differs from the older charity model-bindings operation above. It neither creates nor approves a donation. All these controls use one shared four-global/one-per-user admission budget.

Donation projections use `first_approval_origin: "none"` for pending requests
without approved uses and requests directly rejected before approval. `unknown`
means that approval exists but its initial origin was not recorded, including
per-service approvals without a legacy parent approval record. Use `use_summary`
for the current service-review status. This display field does not grant review
or forced-rejection permission.

## Model price reads

Existing authorized model reads include `recurring_discount`, `effective_discount`
and `server_now`. List entries share one decision time. These fields add no
CallerKey price-write or template permissions. Use the current-price fields in
capability and catalog responses for the payable price; the older `discounted_*`
fields retain their fixed-percentage meaning. See [charity discounts](charity-discounts.md).

## Temporary upstream cooldowns

A valid `Retry-After` or `X-Retry-After` hint on any upstream HTTP status can
put the donated key into temporary cooldown across its charity bindings.
The latest valid deadline wins and cannot shorten an existing cooldown.
Initial HTTP 200 resets consecutive failures even if later transport/stream
validation fails; those later failures still return/log normally and retain the
ordinary protocol-completion and billing rules. A non-200 response with a valid
hint does not increment consecutive failures, including zero or past deadlines.
Without a valid hint, a verified Google Gemini high-demand/overloaded HTTP 503
error gets a 60-second temporary cooldown and leaves the existing streak
unchanged. This requires a complete structured Google error from the native
connector or official host; arbitrary 503 and authentication/billing failures do
not qualify. A valid header, including zero or a past deadline, takes priority.
The upstream error remains visible and this does not start the quota-trial schedule.
For a Google 429 with a verified per-model request or input-token quota, a valid
retry header or a positive `google.rpc.RetryInfo` duration sets the earliest
retry for that upstream model on the affected service and credential. Binding
service statuses expose `model_quota_reason` and `retry_after_until`. Check the
quota window and time here before adjusting a key's failure policy. Other models
on the same key can continue to serve requests.
Other failures, except the recognized caller-parameter and input-length cases below, keep their ordinary counter behavior. This does not change automation authentication,
creation limits, response budgets or failure-policy fields.

## Managed model headers and pressure observations

Existing authorized charity-model reads include `session_headers`, containing saved `name,idle_seconds,format` configuration, never generated values. The formats are `uuid_v4`, `hex_32`, `opencode_session`, `opencode_message` and `opencode_part`. Zero idle lifetime creates a new value for each logical request and reuses it for internal retries; no format promises absolute uniqueness. Omission defaults to 300 seconds and UUID v4. See [managed headers](charity-session-headers.md).

This adds no CallerKey model-setting or request-adaptation write permission. Administrator or appropriately granted steward browser model forms save managed headers with the model; request adaptation saves separately and requires `charity.request_adaptation` for steward writes. Personal model settings remain owner-scoped. The boolean on a model read identifies a preference. For actual calls, inspect the [recorded omissions](api-contract.md#optional-parameter-diagnostics) with an authorized browser session. A steward can set this preference on creation with `charity.create` or update an existing model with `charity.model_settings`. It defaults to false.

Global pressure is a separate browser-session read: `GET /api/steward/logs/pressure` for current stewards with `pressure.read`, or `GET /admin/api/logs/pressure` for administrators. It is outside this CallerKey allowlist. The response exposes anonymous current concurrency/RPM, approximate 24-hour peaks and persistent all-time observed maxima, without user/request identifiers. Sampling is five seconds and foreground refresh is 15 seconds. Failed refreshes keep prior values marked stale; HTTP 401/403 hides the panel and stops interval polling. See [pressure fields, persistence and limits](api-contract.md#global-pressure).

## Verified caller-parameter errors

A bounded, complete standard JSON parameter error can leave a donated key's consecutive-failure count unchanged, without clearing it. Explicit length errors for `messages`, `input` and `prompt` are recognized on supported OpenAI-compatible JSON paths, including adapted or converted requests. Other recognized parameter errors require the native connector to prove that the reported parameter reached the upstream unchanged from the caller. HTTP 400/422, an `invalid_request_error` type or message text alone is insufficient. Uncertain, authorization, billing, platform, network and model-configuration errors retain their ordinary treatment. See [the exact codes, parameters and exclusions](api-contract.md#414-reported-caller-input-errors).

The request remains a failure with normal diagnostics and accounting. This classification neither changes automation permissions/failure-policy fields nor adds a probe or billing exemption. Its minimal internal receipt follows the claim lifecycle and is excluded from account exports.
