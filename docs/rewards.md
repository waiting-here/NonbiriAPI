# Rewards and redemption codes

## Claim or check a reward

Open **Redeem** on the user site. Enter a code once and select **Claim rewards**.
The page shows what arrived, including any items converted or skipped. A site-wide
gift arrives automatically.

| What happened | What to do |
| --- | --- |
| You want to check an earlier claim | Select **Refresh** in **My reward history**. Entering the code again can count toward a temporary ban, even if the site shows the original receipt. |
| The result is unknown | Keep the code unchanged and select **Retry** on this page. It checks the same submission. If you left the page, check your history first. |
| A code is unavailable | Check the spelling, dates and availability with whoever shared the code. |
| An item would exceed its limit | Make room before trying again. None of this bundle has been claimed. |

## Choose how to send a reward

In **Rewards and redemption codes** on the admin site, choose a delivery method
before setting up the bundle.

| If you want to… | Choose | Who receives it |
| --- | --- | --- |
| Give everyone who qualifies now a gift | [Site-wide reward](#site-wide-delivery) | The accounts that qualify when you confirm. The preview is an estimate. |
| Let people claim a gift over time | [Redemption code](#codes) | Each account that qualifies at redemption, while the code is active and places remain. |

To exclude banned accounts, add a **Ban status** condition and choose **Not banned**.
With no conditions, a site-wide reward includes them.

## Bundles and eligibility

A bundle can combine general credits, game credits, sketch paper, paintbrushes, standard/limited gacha tickets, rarity shards, cards, Lake Notes coins, experience, equipment, bait and debris, and Whale Haven coins and conch shards. Direct donation-credit rewards are excluded. Game results, captures and temporary round resources are not reward items.

Credits support three decimal places; other assets use whole units and their existing capacity limits. Duplicate cards become matching-rarity shards (SP becomes SSR). Duplicate equipment with no conversion rule is skipped; other items still arrive. Bait overflow follows the existing coin conversion. Receipts list grants, conversions and skipped quantities. Capacity failures roll back the entire account's bundle.

Eligibility supports nested **all**, **AND**, **OR** and **NOT** groups. Comparisons support equality, inequality and ordered thresholds for effective account level, cumulative donation credit, registration time, completed days since registration, ban status, credit balances and item quantities. Checking eligibility does not spend assets. Account login restrictions still apply to code redemption.

## Site-wide delivery

Preview the bundle and eligible count, then confirm. Confirmation freezes the actual eligible accounts at that moment. Delivery proceeds directly, with persistent progress and an atomic bundle per account. New registrations and later eligibility changes do not expand the list. Deleted accounts are skipped. Failed accounts appear in the campaign's delivery details and can be retried; successful recipients are never credited twice.

## Codes

Enter a code or leave it blank to generate one. Codes contain 4–64 ASCII letters, digits, hyphens or underscores, ignore case and trim surrounding whitespace. Each account can successfully claim each code once. An optional quota limits the total successful recipients. An optional start is inclusive; an optional end is exclusive. Empty limits are unlimited.

A code's rewards and eligibility are fixed at creation. Administrators can rename it, enable/disable it or change quota and dates. Copy its configuration to create a different bundle. Lowering the quota below the amount already claimed blocks new claims without reclaiming rewards.

A failed claim consumes no quota. Retry an uncertain response with the same
`Idempotency-Key` and body to recover its original outcome without a second grant
or abuse count. A deliberate new submission uses a new key. Normal account
restrictions and maintenance checks still apply. Code attempts are additionally
limited to twelve per account per minute.

## Redemption abuse rules

The default rule bans an account for 24 hours after five counted failures within
a rolling 24 hours. Invalid/malformed and already-claimed codes count immediately.
For an existing code that is disabled, not yet open, expired, exhausted or fails
eligibility, the first business refusal for that account/code in the window does
not count; later new submissions count. Capacity failures do not count. Success
does not reset prior failures. The three administrator settings are documented in
[configuration](configuration.md); threshold zero disables this rule.

Windows and the initial grace fact survive restart and retain unexpired identity
continuity after account deletion. Penalties reuse existing session/key revocation,
game cancellation, history and end/retention rules. Evidence contains the rule,
count and time range, never the submitted code. Same-key retries do not count;
a different body with a retained key conflicts.

## Records and account lifecycle

Successful receipts and claim eligibility remain for the account lifetime, independently of ordinary credit-detail retention. Account export includes personal receipts under `rewards`, without code text, eligibility configuration, other recipients or internal retry hashes. Deletion removes personal reward records; aggregate campaign counts and consumed quota remain. A newly registered account is a different account for code eligibility.

## Session HTTP API

Use the appropriate site session and same-origin protections. CallerKeys and steward automation cannot call these routes. Campaigns, claims and control-mutation receipts participate in the shared lifecycle. `internal/rewards` handles eligibility, delivery and receipts. `internal/antiabuse` tracks attempts and penalties.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/rewards/assets` | Asset names; card metadata is limited to owned cards |
| GET | `/api/rewards/history?cursor=…` | Own successful receipts, 50 per page |
| POST | `/api/rewards/redeem` | Submit `{"code":"EXAMPLE"}` with a stable retry key |
| GET | `/admin/api/rewards?kind=code&cursor=…` | Campaigns and delivery counts, up to 50 matching rows per page. Optional `kind` accepts `code` or `broadcast`. Omit it for both types. |
| GET | `/admin/api/rewards/assets` | Full configurable asset catalog |
| POST | `/admin/api/rewards/preview` | Preview current eligibility |
| POST | `/admin/api/rewards/create` | Create a code or confirm a broadcast |
| POST | `/admin/api/rewards/update` | Change code metadata and limits using the current revision |
| POST | `/admin/api/rewards/retry` | Retry a broadcast's failed accounts using `{"id":"…"}` |
| GET | `/admin/api/rewards/failures?campaign_id=…&cursor=…` | Administrator-only failure details, 50 per page |

The campaign list filters by type across the full result set before paging. Pass the same type with the returned cursor for the next page. Start at the first page when changing type. A code's `enabled` flag controls redemption. Broadcast progress is reported through the campaign's matched, claimed, skipped, pending and failed counts. Retrying a broadcast targets its failed recipients and preserves receipts for completed grants.

Creation and redemption require `Idempotency-Key`. Preserve the key and complete body when retrying an uncertain result. Bodies are limited to 32 KiB; unknown fields and duplicate JSON keys are rejected. Bundles accept up to 32 distinct asset entries. Condition trees accept 64 nodes, a maximum depth of eight below the root, and up to sixteen children per group; NOT takes one child. Amounts are decimal strings.

This example creates a code for up to 100 unbanned accounts at level 2 or higher.

```json
{
  "kind": "code",
  "title": "Community gift",
  "code": "COMMUNITY-GIFT",
  "enabled": true,
  "quota": 100,
  "rewards": [
    {"asset": "general", "quantity": "100.125"},
    {"asset": "gacha:limited", "quantity": "1"}
  ],
  "conditions": {
    "op": "and",
    "children": [
      {"op": "compare", "field": "level", "compare": "gte", "value": "2"},
      {"op": "not", "children": [
        {"op": "compare", "field": "banned", "compare": "eq", "value": "true"}
      ]}
    ]
  }
}
```

Fields are `level,donation,registered_at,registered_days,banned,asset`; asset comparisons also supply the catalog `asset` identifier. Numeric operators are `eq,ne,gt,gte,lt,lte`; booleans support only `eq,ne`. Registration timestamps and schedule boundaries are Unix seconds. No-condition eligibility is `{"op":"all"}`.

Successful redemption responses include the receipt and `already_claimed`: `false` for a new grant, `true` when returning an earlier claim. The user interface identifies an earlier claim and shows its original time and rewards. This response flag is not stored in receipt history or account exports. A new already-claimed submission also counts toward the abuse window; use history reads to review previous rewards without submitting the code.

Business refusals use HTTP 200 with `{"rejection":"unavailable"}`, `conditions` or `capacity`; unavailable combines unknown, disabled, out-of-window and exhausted codes. A submission that triggers a ban returns `{"rejection":"banned","banned_until":1800086400}` with its actual Unix deadline; the revoked session cannot make subsequent authenticated requests. Other errors use the standard error envelope.

Whale Haven exposes two whole-unit assets, `whale:pearls` (whale coins) and `whale:conch_shards` (conch shards). They can be issued by code, site-wide campaign or a configurable attendance tier. Balances belong to the account and carry into the sanctuary on adoption. These grants do not consume its daily social earnings allowance.
