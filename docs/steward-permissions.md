# Steward permissions

Administrators and level-6 stewards can configure each level-5 steward separately.
Until someone saves a policy, the account uses the defaults below. Even with
every grant, the highest limits and full donation scope, a level-5 steward
can only act on users at levels 1–4. They cannot promote a user to level 5,
change another steward’s permissions or use administrator-only tools.

## Change one person's permissions

1. Open **User management** and find the level-5 steward. Use the permissions
   shortcut on that row or open the permissions tab in the account details.
2. Search for an action by label or identifier. The enabled filter shows what
   is already granted. For a limited action, check its grant and limit together.
   Changing a limit never grants the action.
3. Use the changes filter to review everything you touched, including other
   categories. A preset replaces multiple draft settings and can be undone.
   Review the old and new values and restore individual entries before saving.
4. Confirm the target and the change list. If someone saved a different policy
   first, refresh to compare the current policy with your draft. Unrelated edits
   carry over. For a conflicting field, choose which value to keep and review
   the resulting changes again.

## Why a steward may be unable to act

1. **Check the action.** Reviewing a donation and connecting it to a model
   are [separate grants](#actions-and-defaults). Applying a saved preset
   requires [both permissions](#combined-actions-and-source-scope).
2. **Check the target.** A user must be below the acting steward’s actual
   level. For a donation, check [all eligible keys together](#donation-scope-and-endpoint-access).
3. **Check the amount or duration** against the [limits](#limits). For a script,
   check the extra [automation grant](steward-automation.md) as well.

For example, a level-5 reviewer can have `donations.review` and still miss
a submission. With standard scope, one unexpired, unended custom key that
meets none of the mainstream conditions puts the whole submission outside
their range. Granting the ability to read donor identities alone will not
change that result.

## Live authority and account hierarchy

Reads and mutations check the current policy in the same transaction as the
protected operation. Accepted background scans and discovery work also recheck
authority before completing protected work. Revocation applies to existing
browser sessions and CallerKeys; signing in again is unnecessary.

User mutations and managed CallerKey reads/revocation require a target whose
effective level is strictly below the actor's actual level. A level-5 steward
therefore acts on levels 1–4 and cannot assign level 5 or 6. Level 6 acts on levels
1–5 and cannot assign level 6. User-list and detail read visibility retain their
existing broader scope. Level 5 can never edit another steward's permissions.

Administrator-only operations remain exclusive: donation-credit changes,
Discord login policy, blacklist removal, disabling maintenance and general site administration. Stewards gain no account
export/deletion or legal-hold management route.

Level 6 has all charity-model configuration operations, including request
adaptation, affinity duration and price-template maintenance. Level 5 requires
the corresponding grants below; its existing resource scopes still apply.

## Read and replace a policy

Browser sessions use either prefix:

- `GET|PUT /admin/api/users/{id}/steward-permissions`
- `GET|PUT /api/steward/users/{id}/steward-permissions`

Only an administrator or actual level-6 steward can target a current level-5
account. GET accepts no query or body and returns
`{revision,donation_scope,permissions,limits}`. PUT accepts no query, requires the usual
`Idempotency-Key`, and replaces the complete policy with
`{expected_revision,donation_scope,permissions,limits}`. It returns the updated policy.
The scope, every boolean and every limit listed below are required. Unknown or
missing keys, null values and noncanonical or out-of-range limits are rejected. Revision is
a canonical decimal string; `"0"` means no stored policy. A stale revision or
conflicting idempotency request returns 409.

If the PUT response is lost, send its exact body and `Idempotency-Key` to
`POST /admin/api/users/{id}/steward-permissions/status` or
`POST /api/steward/users/{id}/steward-permissions/status` on the original site.
This read returns `{status,policy}` under current delegation rules. The policy
and receipt come from the same snapshot. The check never changes permissions,
adds a grant audit, reserves a key or extends the 24-hour receipt window.

- `applied` confirms the original update at `expected_revision + 1`. A newer
  policy takes precedence even if someone has since undone the exact change.
- `not_recorded` means no unexpired receipt was found. The PUT could still be in
  progress. If the revision changed, reconcile drafts against the returned policy.
  Only retry a deliberately confirmed original request with the same key and
  unchanged revision within the original window. A failed check proves nothing
  about the write.

`GET /api/me` includes `user.steward_permissions` with this complete shape.
Level 6 receives all actions, maximum limits and full donation scope; levels 1–4
receive false actions, zero limits and no donation scope. Stored settings survive
a level change but apply only while the account is level 5. Permission changes do not replace browser sessions.

Missing grants and configured numeric-bound violations return HTTP 403 with
`code=steward_permission_denied`. Clients should refresh the policy and keep
the signed-in session. Authentication expiry and loss of the steward role retain
their existing distinct errors.

## Actions and defaults

A complete policy contains 55 booleans. The editor offers 54 actions. When
replacing a policy through the API, copy the remaining field, `ai.memory.edit`,
from the current policy. It cannot grant shared-memory writes to a steward.

| Permission | Allows | Level-5 default |
|---|---|---|
| `users.read` | User list/detail, deleted account records and additional resource inventory | true |
| `users.profile` | Language and endpoint quota | false |
| `users.limits` | RPM and concurrency admission limits | true |
| `users.level` | Assign lower user levels | false |
| `users.balance` | General balance adjustment | false |
| `users.game_balance` | Game balance adjustment | false |
| `users.resources` | Adjust drawing supplies, gacha inventory, Lake Notes resources and Whale Haven currencies | false |
| `users.ban` | Ban lower-level users | true |
| `users.unban` | Unban or replace an active ban | false |
| `users.ban_permanent` | Permanent ban | true |
| `users.caller_keys.read` | Read nonsecret CallerKey status | true |
| `users.caller_keys.revoke` | Revoke CallerKey | true |
| `users.loans.read` | Read loans | true |
| `users.penalties.read` | Read penalties/evidence | true |
| `users.donations.read` | Read complete target donation history | true |
| `endpoints.read` | Read endpoint overview and related users | false |
| `endpoints.tags` | Update endpoint tags | false |
| `blacklist.read` | Read blacklist/events | false |
| `blacklist.add` | Add blacklist entry | false |
| `donations.review` | Review pending donations/uses | true |
| `donations.read_all` | Full donor/reviewer identity and physical-key projection | false |
| `donations.force_reject` | Force reject approved donation | false |
| `donations.handle` | Handling queue and processed marker | true |
| `donations.manage_keys` | Manage donated keys/failure/quotas | true |
| `donations.discover` | Discover donated key models | true |
| `donations.recurring` | Read/update recurring quotas | true |
| `charity.read` | Read charity models/bindings/candidates | true |
| `charity.manage` | Edit model role policy, bindings and manual key catalogs | true |
| `charity.create` | Create charity models including initial settings/pricing | false |
| `charity.delete` | Delete charity models | false |
| `charity.model_settings` | Edit non-price model settings; read request-adaptation configuration | false |
| `charity.request_adaptation` | Read and edit model/binding request adaptation | false |
| `charity.affinity` | Set model affinity duration | false |
| `charity.pricing` | Edit pricing, discounts, recurring discounts and token reserve | false |
| `charity.non_mainstream` | Use non-mainstream charity model targets | false |
| `charity.presets` | Read/update/apply channel binding presets | false |
| `charity.backoff` | Read/update endpoint backoff policy | false |
| `charity.price_templates.read` | Read enabled price templates | false |
| `charity.price_templates.manage` | Read, create, edit and delete all price templates | false |
| `logs.read` | Request log list/detail/export | true |
| `logs.unredacted` | Full upstream diagnostic text | false |
| `diagnostics.read` | Independent diagnostics and detailed request diagnostics | true |
| `pressure.read` | Runtime pressure | true |
| `access_events.read` | Access events and summary | false |
| `risk.read` | Abuse audit users/shared IP/config/scan results | false |
| `risk.manage` | Abuse scan creation/cancel and client rules | false |
| `risk.configure` | Read and change audit thresholds | false |
| `announcements.read` | Announcement management reads | false |
| `announcements.manage` | Draft/preview/edit/publish/withdraw/delete announcements | false |
| `maintenance.read` | Maintenance state | false |
| `maintenance.enable` | Enable maintenance | false |
| `automation` | Steward CallerKey automation ingress | false |
| `ai.chat` | Chat with the assistant, read shared memories and edit personal memory | true |
| `ai.review.read` | Read automatic-review history and details | false |
| `ai.memory.edit` | Retained field. Only administrators can edit shared memories | false |

The three charity configuration grants above are false for new level-5 defaults
and are added as false when upgrading existing saved policies. Existing grants,
scope, limits, revision and timestamps are preserved. Request-adaptation or
affinity permission also allows model and connection reads within the current
scope. Explicit affinity changes require their own grant, including during model
creation; omitting the field retains the default or existing value.

The separate audit threshold grant is also added as false to existing saved
level-5 policies. Level 6 can change thresholds by default. `risk.read` allows
reading the configuration without editing; `risk.configure` permits configuration
reads and writes without exposing audit identities, results or scan operations.

These assistant defaults apply to accounts without a saved custom policy.
Upgrading a custom policy adds all three assistant grants as false and preserves
its existing choices. Chat also requires the administrator's chat switch and a
configured driver. Assistant tools and approved plans retain every underlying
action grant, target hierarchy, donation scope and numeric limit. Complete
model-request logs, usage, archives and assistant configuration are
administrator-only; see the [assistant contract](api-contract.md#78-experimental-ai-assistant).

## Review an account

Start in **Abuse audit → Account review**. The default view looks for sustained
high request rates or concurrency. An account that meets both conditions has
one row. Check the dates and coverage above the results. A saved search
shows the period it covered. An empty batch can still have a next batch.
If you can read user profiles, the current username appears next to the
site ID. Use the ID to distinguish people with the same name. Saved searches
keep the usage figures and look up names when you open the results.

1. Choose **Inspect**. Compare the longest streak with the account limits and
   the requests in that period. The call type filters request counts. Both
   usage signals measure the account as a whole.
2. Expand **Minute observations**. **Used** means the minute counted toward
   the review, even if usage was low. **Earlier settings** means the minute
   cannot extend a streak under the current settings. Look for **High RPM**,
   **High concurrency** or **Both high**. When light and heavy requests have
   separate limits, the site measures the higher usage percentage at each
   instant and averages it over the minute. A brief peak may be too short
   to qualify. The table shows up to 100 records. Narrow the time range
   to inspect an earlier part of the day.
3. Open **Shared browsers** from the account. Expand a group to go straight
   to the page containing **Selected account**, even in a large group. Use
   the request logs and client matches to check what happened. A shared
   device or address can have an ordinary explanation.
4. Open **Profile and actions** if your grants allow it. Use **Back to audit
   results** to return to the same list. Reviewing an account leaves no
   shared review mark or comment.

With `risk.read`, you can inspect the available batches. A full search
requires `risk.manage` and keeps its results for up to 24 hours. Changes to
thresholds require `risk.configure`. Access events, request logs and account
actions have their own grants. For rule changes, search by name or exact
rule ID and check whether the rule has an automatic action. Existing bans
remain in place when a rule is removed.

## Limits

All six values are canonical nonnegative decimal integer strings. Level-5
defaults and level-6 maximums are equal. A false action still prevents its use.
Zero permits no positive amount. Resetting a user quota to null is permitted
only when the resolved site default fits the configured limit. An endpoint
quota of zero means unlimited and requires the maximum endpoint allowance.
Permanent bans use their separate boolean rather than a duration allowance.

| Limit | Unit | Default and maximum |
| --- | --- | --- |
| `users.endpoint_limit_max` | Endpoints | `"10000"` |
| `users.rpm_limit_max` | Requests/minute, all RPM fields | `"4096"` |
| `users.concurrency_limit_max` | Requests, both concurrency fields | `"100000"` |
| `users.balance_adjustment_max_milli` | 0.001 general point per adjustment | `"9000000000000000"` |
| `users.game_balance_adjustment_max_milli` | 0.001 game point per adjustment | `"9000000000000000"` |
| `users.ban_duration_max_seconds` | Seconds | `"316224000"` |

## Combined actions and source scope

Check all the grants a task uses before assigning it.

- Adding a Discord ID requires `blacklist.add`. If the ID belongs to an existing
  account, the steward must also have `users.ban` and `users.ban_permanent`.
  Replacing an active ban also needs `users.unban`.
- Rejecting a previously approved donation requires both `donations.review` and
  `donations.force_reject`. The donation must also fall within the steward's scope.
- Managing price templates already includes reading them. A steward who only
  needs to select enabled templates can use `charity.price_templates.read`.
- Ordinary binding options and key-to-model batch bindings require `charity.manage`.
  Applying a channel binding preset requires both `charity.presets` and
  `charity.manage`. Preset reads and edits require `charity.presets`.
- Creating and approving a donation through automation requires
  `automation`, `donations.manage_keys` and `donations.review`.
  Automated binding discovery also requires `donations.discover` and the
  binding action, within the current model/source scope.
- A model PATCH checks each supplied field. Changing `role_policy` requires
  `charity.manage`. Pricing, discounts and `token_reserve_credits` require
  `charity.pricing`. The `affinity_ttl_seconds` field requires `charity.affinity`.
  Other editable settings require `charity.model_settings`. Creation uses
  `charity.create` and also requires `charity.affinity` when that field is supplied.
- A steward can set `auto_ignore_unsupported_parameters` on creation with `charity.create` and change it on an existing model with `charity.model_settings`. Pricing or binding permission alone does not authorize that PATCH. The preference affects all callers of the shared model. It starts off and persists across omitted PATCH fields.
- Request-adaptation GET accepts `charity.model_settings` or
  `charity.request_adaptation`; PUT requires the latter. Model-level writes check
  all affected binding sources, and binding writes check that connection's source.
  Current permissions and scopes are checked before receipt replay. The optional cache preview reads only visible targets. A steward without `charity.read` receives no target details. A limited projection reveals no hidden target counts.

## Donation scope and endpoint access

`donation_scope` is required and accepts one of four values. The permission editor
shows each choice and its effect alongside the other three. Scope never grants an action by
itself.

| Value | Donation resources available with the relevant action |
| --- | --- |
| `none` | No steward donation browsing, handling or mutations. |
| `standard` | At least one unended, unexpired key, and every such key has a saved mainstream-channel source, an effective `mainstream` endpoint tag, or a current binding to a mainstream charity model. This is the level-5 default. |
| `enhanced` | Standard scope plus the entire donation when any of its endpoints has any management tag. Tagged donations need no model selector for direct maintenance. |
| `full` | The level-6 donation resource scope. This is the level-6 default. |

A paused, failed or pending key still participates in the standard all-key check;
ended and expired keys do not. Qualification applies to the whole donation for
review, handling, discovery and maintenance. There is no separate pending-review
exception or add-versus-maintain rule. An optional model selector checks the
target model; it cannot qualify an otherwise ineligible donation.

A tag matches the canonical endpoint URL saved on a donation key. One matching
endpoint includes every key in that donation. Removing the last matching tag
immediately removes the enhanced-only scope; final writes, retries and background
completion recheck current tags and policy. Predicates run before list counts and
pagination. Missing action grants return `steward_permission_denied`; resources
outside the current range retain their not-found behavior.

`donations.read_all` only controls identity and physical-key fields within an
already authorized resource. It does not widen donation scope. The independent
`users.donations.read` grant permits safe retained target-user history even when
scope is `none`, without key controls or credentials. `charity.non_mainstream`
only expands eligible charity model targets; binding still needs both an eligible
model and an eligible donated source. A current mainstream-model binding can
qualify a custom-source key. Removing its last qualifying binding can remove the
whole donation from standard scope if that key is still live.

Successful approve/reject receipts remain replayable for the same actor and input
after the final pending use is resolved, while current grants and resource scope
still permit access. For an already-completed review of a terminal donation,
standard scope checks every retained key against its original mainstream source,
current qualifying binding or current effective mainstream tag; enhanced scope
also allows any current effective tag. A binding removed by termination no longer
qualifies. This receipt-only exception does not authorize ordinary historical
reads. Identity fields use the current `read_all` grant.
Completed receipts report their original outcome; they do not execute again or
grant broader resource access. Final writes and protected background completion
recheck current scope, tags and resource revisions.

Level 6 can use the shared endpoint and endpoint-policy pages. Level 5 receives
neither endpoint action by default. `endpoints.read` allows
`GET /api/steward/overview/endpoints` and
`GET /api/steward/overview/endpoints/users`;
`endpoints.tags` allows `PATCH /api/steward/overview/endpoints/tags` and
`PUT`/`DELETE /api/steward/overview/endpoints/tag-rules`.
`GET /api/steward/overview/endpoints/tag-rules` requires `endpoints.read`.
The payloads, filters and pagination match the administrator routes.
`charity.backoff` controls endpoint-backoff options, policy reads and updates.
Only the administrator can inspect outbound routes. The old `egress.read`
grant no longer applies at either steward level. Reload the policy before
editing. New submissions must omit the retired field, even if it was false.

Endpoint tags support any combination of `abusive_third_party`,
`community_charity`, `noncommercial_gateway`, `user_gateway` (User-built gateway),
`steward_gateway` (Steward-built gateway), `invalid_entry` (Incorrect entry),
`mainstream` (Mainstream channels and derivatives), `mysterious` (Mysterious channel)
and `other_third_party` (Other third party).
Existing tags remain valid. Tags do not grant credential access or inference use.

Persistent `*.example.com` rules include `example.com` and every subdomain.
Rules run from broad to specific: add accumulates tags, while remove clears
earlier tags. A more specific add can add tags after a clear. Matched endpoints
cannot be tagged manually; the page identifies the matching rules. Original
manual tags are retained and participate again after the applicable clear rule
is removed. Tag and rule edits use the same existing permission, including when
they add mainstream qualification. Revocation affects current resource scope;
it does not rewrite previous approvals, bindings or donation provenance.

New submissions and explicit resubmissions whose whole resource set qualifies
as mainstream may be approved automatically, subject to existing forced-review
rules. Editing a tag never approves an existing pending submission by itself.

Without `logs.unredacted`, level-5 upstream diagnostic text retains IPv4 and
non-mainstream DNS redaction; separately authorized source IP and resource
fields retain their existing projection. This flag does not itself grant log or
diagnostic reads. Known-ID legally held reads require the corresponding current
read grant and record the actual steward identity; they do not grant hold
management or expand ordinary list/export retention.

## Storage, export and deletion

The policy tables introduced in schema 36 store one policy, including donation scope, per account and a separate
change audit. Scope shares the same revision, CAS and idempotency rules. Policies
persist until account deletion. Audits contain previous/next policies, revisions,
time and the editor reference; bounded retention cleanup removes entries at
90 days. Target-account deletion cascades to its policy and audit history;
deleting an editor clears that editor reference without deleting another
account's history. Audit labels retain the actual acting level.

The account export includes the owner's `steward_permissions` with
`effective`, nullable `stored` and retained `history`, including donation scope.
Only `effective` describes current permissions. An old route flag can remain
in saved data and history. The server stores the route flag as false on
explicit replacement. Reads leave the saved data untouched.
Each history entry
contains `previous,next,created_at`; editor identities are excluded. Existing
export size/collection limits apply. See [database upgrades](database-upgrades.md)
and [data lifecycle](data-lifecycle-checklist.md).

## Additional user resources

`GET|PATCH /admin/api/users/{id}/resources` and the equivalent `/api/steward`
route share the reward asset catalog, excluding general/game credits and donation
credit. Their existing grants are unchanged. GET uses `users.read`; PATCH uses
`users.resources` (off by default for level 5, always available to level 6),
current target hierarchy and the existing active-ban correction prerequisite.
Current authority, target level and deletion state are checked before replay.

GET returns `{resources}` with each asset's name, group, whole-number `quantity`,
`minimum`, holding `capacity` and per-adjustment `maximum`. PATCH requires an
`Idempotency-Key` and exactly `{asset,direction,quantity,expected_quantity,reason}`.
`direction` is `increase` or `decrease`; quantities are canonical decimal strings.
The positive adjustment must fit its maximum and the resulting inventory bounds.
The current quantity must match `expected_quantity` inside the write transaction;
stale inventory returns 409. A nonempty reason is limited to 512 Unicode characters
and cannot contain control characters. The response contains updated `resources`
and exact `changes` (`field`, `before`, `after`). Inventory, ledger postings,
management history and the idempotency receipt commit together.

After a lost adjustment response, send the original PATCH body and
`Idempotency-Key` to `POST /admin/api/users/{id}/resources/status` or
`POST /api/steward/users/{id}/resources/status` on the same site. This read
requires the adjustment permission and current target eligibility. It checks
the existing 24-hour receipt for this actor, role, user and exact adjustment.
It never performs the adjustment, reserves a key, returns past inventory,
extends retention or adds an adjustment to management history.

- `{"status":"applied"}` confirms the original change. Read the inventory
  separately for its current quantities.
- `{"status":"not_recorded"}` means no live receipt was visible at that instant.
  The original request could still be running or its receipt may have expired.
  Only a deliberate retry of the same PATCH with the same key within the original
  24 hours can repeat the attempt. After that, verify the management history.
- A mismatched live receipt or an unresolved in-progress record returns 409.
  A failed status check never establishes whether the change took effect.

Drawing material changes use the balanced ledger. Gacha adjustments preserve pity,
welcome/check-in status, purchase statistics and historical collection claims;
cards are owned or absent, without duplicate conversion. Lake Notes adjustments
refuse an unfinished cast, including a paused cast, and preserve catches, contracts
and claims. Removing experience clears ineligible skills; removing gear repairs
active/saved loadouts, and exhausting selected bait deselects it. An initialized
profile always retains its starter rod. A first adjustment initializes the profile
and its starter rod; the receipt records that additional change. All other game
rules and capacity constraints still apply.

## Permission editor and fixed benefits

The editor groups actions by accounts, resources, safety, donations, models,
audits, site operations and assistant access. Category navigation and search only
change presentation. Suitable read/manage pairs offer off/read-only/manage presets;
asymmetric stored grants appear as custom and remain editable individually.
Selecting a pair changes only its two grants. Existing policies, donation scope
and limits are not normalized by opening the editor or switching categories.

Actual levels 5 and 6 are always exempt from inactivity cleanup and from the
charity restriction on routing to their own donated key. These are account-level
benefits, independent of all configurable grants and donation scope. Key validity,
bans, model access, quotas, payment and donor rewards still use their existing
rules. Demotion removes the exemption at the next current-authority check,
including the check immediately before dispatch.

Schema 54 adds `users.resources=false` to every saved schema-53 policy and extends
management capture of that field. It preserves old grants, policy revisions,
limits, scopes, timestamps and historical policy audit JSON.

The user resources wallet also includes `whale:pearls` and `whale:conch_shards`. The same read and adjust grants, quantity comparisons and management audit cover these balances before and after adoption.
