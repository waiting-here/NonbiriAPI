# Limited-time activities

Open **Activities** to find a scheduled event. Each event has its own
`/activities/{activity_key}` page. [Attendance events](attendance.md) run on
the main page with their own check-in buttons and no tickets.

## Which control should I use?

| Goal | Administrator action | What players see |
| --- | --- | --- |
| Remove a directory card | Hide the activity | People with the link can still open it and participate if it is running. |
| Set the opening window | Set both start and end in UTC | The event opens at the start instant and closes at the end instant. |
| Stop new exchanges and tasks immediately | Pause the activity | In Picture Book, waiting tasks are cancelled and refunded. Already dispatched tasks finish settlement. |
| Let accepted Picture Book tasks finish normally | Let the schedule end | No new tasks or exchanges. Accepted tasks, including queued ones, can finish. |
| Run another period | Set new dates and unpause | Balances, receipts and cumulative exchange totals carry over. |

[Picture Book](image-activity.md) uses `picture-book`. It starts hidden with
no dates. Set an opening time strictly before the closing time and configure
its image service. API dates are Unix seconds. The administrator form shows UTC.

The player needs an active account, a running event and a ready service.
Site maintenance and activity pauses block new entries. Administrator
sessions cannot participate. For a level-based event, see the
[Fat Fish editor](fatfish-editor.md).

## Directory and configuration

| Method | Path | Authority |
| --- | --- | --- |
| GET | `/api/limited-activities` | User session |
| GET | `/api/limited-activities/{key}` | User session |
| GET | `/admin/api/limited-activities/{key}` | Administrator session |
| PUT | `/admin/api/limited-activities/{key}` | Administrator session, CSRF and Idempotency-Key |

The directory lists only visible events. A direct request can also return a hidden event like this one.

```json
{
  "key": "picture-book",
  "name": "喵帕斯的绘本",
  "visible": false,
  "starts_at": null,
  "ends_at": null,
  "paused": false,
  "revision": "1",
  "status": "unconfigured",
  "module_config": {
    "paper_price": "1000",
    "brush_price": "10000",
    "brush_cap": "10",
    "brush_exchanged": "0",
    "brush_remaining": "10"
  }
}
```

Status is one of `unconfigured`, `unavailable`, `scheduled`, `open`, `paused`, or `ended`. An open time range alone does not make an unconfigured execution engine available.

When saving, send all common fields, the expected revision and only editable module settings.

```json
{
  "expected_revision": "1",
  "visible": false,
  "starts_at": null,
  "ends_at": null,
  "paused": false,
  "module_config": {
    "paper_price": "1000",
    "brush_price": "10000",
    "brush_cap": "10"
  }
}
```

Prices are positive general-credit amounts with up to three fractional digits. The maximum unit price is 9000000000000 credits. The cap is a nonnegative decimal integer string. Stock counters in GET responses are derived and cannot be submitted as editable settings. A stale revision returns `conflict`. Each successful change creates a new revision. Existing receipts retain their original price and revision.

## Wallet and exchange

| Method | Path | Authority |
| --- | --- | --- |
| GET | `/api/limited-activities/picture-book/wallet` | User session |
| POST | `/api/limited-activities/picture-book/exchange` | User session, CSRF and Idempotency-Key |

Wallet responses contain `general`, `sketch_paper`, and `sketch_brush` as exact decimal strings. Activity currency balances are whole units; general credits allow three fractional digits. Reading a wallet does not create activity accounts.

For example, this request exchanges general credits for two sheets of paper.

```json
{"asset":"sketch_paper","quantity":"2","expected_unit_price":"1000"}
```

Only `sketch_paper` and `sketch_brush` are accepted. Quantity is a positive whole number encoded as a string. The default cost is 1000 general credits per sheet or 10000 per brush. Exchanges cannot be reversed and the two activity currencies cannot be exchanged for one another.

For a new exchange, send the unit price the user reviewed as `expected_unit_price`. Take this decimal string from the selected item's `paper_price` or `brush_price` in the activity details. A missing or changed price stops a new debit with HTTP 409. Refresh the details and show the revised total before asking the user to confirm. A change to the other item's price leaves this exchange valid.

To check an uncertain result, resend the original request with the same key and body, including requests made before the price field was introduced. An existing receipt remains available during its normal replay window even after a price change.

The general-credit deduction, activity-currency issuance, cumulative counter and receipt commit in one transaction. A failed exchange changes none of them. Values must fit the ledger's signed 128-bit magnitude after conversion to milliunits; multiplication is exact and overflow is rejected.

The brush cap counts the **total ever exchanged** across all users. With the default cap of 10, if eight brushes have been exchanged, only two more are available, even if every player has used theirs. Reducing it below the total already exchanged stops subsequent exchanges without taking existing balances away. Task refunds restore user balances but do not replenish this global capacity. Reopening, pausing and account deletion do not reset the cumulative total. Paper has no configured global cap.

A successful exchange returns `receipt`, `wallet` and `supply`. The receipt contains the local `operation_id`, activity key, configuration revision, asset, quantity, unit price, total cost, ledger sequence and creation time. It does not contain other users or upstream execution information.

## Replay and data handling

Every mutation requires a 22–128-character URL-safe ASCII `Idempotency-Key`. Retry an uncertain response with the same key and the same operation. A matching completed request returns its original receipt. A different payload with that key returns `conflict`. Replay uses the existing 24-hour control-mutation window and rechecks the current session and account authority. A banned account or revoked session cannot retrieve a receipt through replay.

Responses use `Cache-Control: no-store`. Requests reject unknown or duplicate JSON fields, unsupported query parameters and oversized bodies. Balances and monetary counters must never be parsed through floating-point arithmetic.

Account export includes the owner's exchange receipts and exact balances. Exchange receipts follow long-term ledger retention. Account deletion removes their owner association while retaining anonymous accounting facts and cumulative global totals. Configuration history similarly removes an administrator's user reference when that account is deleted.

## Lake Notes

Lake Notes is now a permanent free minigame. See [its API and settings](lake-notes.md). Existing profiles, catches, balances and activity payment records are preserved.
