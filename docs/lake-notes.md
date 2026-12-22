# Lake Notes

Lake Notes is a permanent, free fishing game with four locations, 96 fish, equipment, skills, bait, collections and contracts. The server stores progress across devices. Old activity saves, balances and payment receipts remain available; no new activity entry fee is charged. Browser-local prototype saves are not imported.

Administrators configure `lakenotes` through `PATCH /admin/api/games/config`, using the shared `expected_revision`. Its fields are `enabled` and `exchanges`. Fresh installations start closed. An upgrade preserves availability for a visible, unpaused legacy activity. All four exchange directions start disabled after migration.

## Exact exchanges

`coins_to_general`, `general_to_coins`, `coins_to_game` and `game_to_coins` each have `enabled,source_amount,target_amount,daily_source_limit`. Amounts are decimal strings: whole coins on the coin side, millicredits on the credit side (1 credit = 1,000 millicredits). They define one whole lot. The positive integer `quantity` selects the number of lots; no rounding or partial debit occurs.

The optional `daily_source_limit` is a nonnegative integer string in the
source currency's units. Omission or an empty string means unlimited; zero
blocks new exchanges. Each account and direction has its own allowance,
resetting at midnight in the site time zone. Actual source amounts in successful
receipts count toward the allowance; rate changes do not rewrite past spending.
Concurrent exchanges check the allowance in the same transaction as the debit,
and replaying a successful operation does not count it again. Enabling a limit
also counts that day's earlier exchanges.

Quote before confirming. The quote contains settings and profile revisions and nullable `daily_source_remaining` in source units. When a daily limit is configured, `daily_reset_at` gives its next reset as a Unix second. Changed rates or balances require a fresh quote. Closing the game or enabling maintenance pauses casts and stops exchanges while preserving progress. Coins and credits have no cash redemption or user-to-user transfer.

An automatic save advances the profile revision. If an exchange preview expires while you fish, pause and save, then preview again. If the receipt arrives but your balance fails to refresh, retry the balance read. If confirmation is missing, retry the original exchange with the same key and amounts.

## Barbed hook

The barbed hook's slight tracking of the fish applies only to common fish.
Its separate movement-slowing effect is unchanged. Existing active casts retain
their captured rule behavior when resumed; newly started casts use the updated
rules.

## Collection rewards

Complete a location’s fish collection, then claim 50 cumulative donation credits and 100,000 game credits from its collection tab. Each location can be claimed once per account, including collections completed before this feature became available. The reward does not grant general credits, fishing coins or XP. Catches remain recorded after fish are sold. The server commits the reward, automatic membership progression and permanent claim together.

## Session API

Routes use the cookie session at `/api/games/lake-notes`. Mutations require the existing Origin/CSRF boundary and an `Idempotency-Key`.

| Method and suffix | Body or result |
| --- | --- |
| `GET /profile` | `readonly,revision,rules_id,profile,wallet,settings,cast` |
| `GET /rules` | Rule identity and compiled catalog |
| `POST /collection-claims` | `{location:"lake"|"river"|"coast"|"jungle"}`; returns the updated profile view; incomplete or already-claimed locations return 409 |
| `POST /actions` | Typed `action`, action fields and `expected_profile_revision`; `buy_bait` accepts optional integer `quantity` (default 1, maximum 999), purchasing the affordable available amount |
| `POST /exchange/quote` | `direction,quantity`; returns exact lots, totals, `settings_revision,profile_revision,daily_source_remaining,daily_reset_at` |
| `POST /exchange` | Quote inputs plus `expected_settings_revision,expected_profile_revision` |
| `POST /casts` | `expected_profile_revision` starts one cast or returns the current one |
| `GET /casts/{id}` | Confirmed cast and profile |
| `POST /casts/{id}/checkpoint` | `generation,expected_revision,from_tick,to_tick,initial_held,edges:[{tick,held}]` |
| `POST /casts/{id}/pause` or `/resume` | `generation,expected_revision` |

The browser animates each move immediately. The server verifies inputs and commits rewards. Cast leases stop offline progress. Read-only state and pause remain available during maintenance.

When two tabs start from the same empty profile, only the first starts a cast. The other receives the existing cast with `cast.readonly` set to `true`, even if it is still running. Replaying a start, pause or resume also returns a read-only view. To take control, explicitly resume the current cast using its latest generation and revision. A replay can refer to a finished cast while `profile.cast` identifies a newer one.

Use **Pause and save** before switching devices. It submits pending moves and asks the server to pause. A paused cast can still be missing your last moves. If the site says the last part was not saved, resume from the last confirmed checkpoint. If confirmation is missing, **Retry the same action** reuses the original request. **Check latest progress** reads saved state without taking control. Continuing on this device stops other pages from controlling the cast and keeps the same encounter.

Space works on the fishing track and reel. On a focused button, Space activates that button. Leaving a page while starting or resuming a cast cancels the intention to play here. A late confirmation can update the saved state without resuming control. Resume explicitly when you return. If the next cast cannot start because the latest state is unavailable, retry the read from the result view.

Each checkpoint advances at most 120 ticks at 60 Hz, with a six-second lease.
The server reuses values within that checkpoint's transaction when building its
response. Profile revision, cast revision, lease, active-action fact and replay
receipt are still persisted atomically on every accepted checkpoint. It does not
defer saves, cache authorization or change the four-per-user/256-global requests
per second budget. See [performance validation](performance-validation.md) for
the opt-in temporary-database experiment.

A client that explicitly accepts HTTP `deflate` can receive a smaller checkpoint
response. A fresh save can reuse the zlib stream already produced for its
receipt. Decoding it yields the same JSON line as an uncompressed response.
A retry still rechecks the current controller and can return plain JSON.

Past periods are read-only at `GET /admin/api/games/lake-notes/periods?page=1&page_size=20`. Existing casts and exchange receipts may reference a source period. New exchanges reference a settings revision.

## Recovery and data

After a lost response, retry the original request with the same key within
24 hours. The server checks authorization again. Start, pause and resume
return the current view of the original cast, even if another action has
advanced it. A checkpoint retry preserves the progress confirmed by that
save. While the same controller remains, an unfinished cast can also
reflect a later pause or loss of write access. A retry after another
controller has taken over returns a conflict.
Large receipts can be compressed without changing their contents or
extending their lifetime. Reload state after a conflict.

A server restart cancels each unfinished cast, including paused casts, and returns the bait consumed on that cast. A full stack converts the returned unit to its shop value in coins. The saved profile, collections and other inventory persist. Terminal summaries last 30 days; minimal identities needed by live replay receipts remain until those expire.

Permanent `profile.collectionClaims` maps claimed location IDs to Unix timestamps. It survives temporary receipt expiry, is included in account export and is removed with the account. Adding fish later does not reset a claimed reward.

Account export includes the safe profile, casts and entry/exchange receipts. Private encounter/reward randomness and internal checkpoints are excluded. Deletion removes personal game data and links; settled anonymous ledger facts follow the site's financial retention policy.

When a release changes the fishing rules, reload an already-open game page once. Check your saved journal, bait and rewards before repeating an action whose response was lost. Reloading reads the progress confirmed by the server. Unsent controls from the old tab are discarded. The usual server restart refunds unfinished casts and keeps completed catches and prizes.
