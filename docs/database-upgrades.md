# Database upgrades

## Supported databases

v1.5.0 uses schema 62 and requires the release marker `v1.5.0`. Stop the existing instance and preserve its
complete recovery set before running the explicit offline conversion.

| Starting state | How to use v1.5.0 |
| --- | --- |
| Fresh deployment | Start with the database file and SQLite sidecars absent. The service creates schema 62 directly. |
| v1.5.0, exact schema 62 | Start the service with its matching configuration and master key. |
| Earlier v1.5.0 database, schema 61 | Run the offline conversion to add Blue Whale sessions, first-clear accounting and mode leaderboards. |
| Earlier local v1.5.0 candidate, schema 60 | Run the versioned script to prepare current saved data and install the release marker. |
| Exact v1.4.3 schema 59 | Use the offline upgrader to extend caller-input receipts. Existing receipts and failure counts are preserved. |
| Exact v1.4.3 development schema 58 | Use the offline upgrader to add companion matches, program versions and support for system-cancelled games. |
| Exact v1.4.3 development schema 57 | The same conversion also builds the caller-error search index. |
| Exact v1.4.2 schema 56 | Use the v1.5.0 offline upgrader to extend caller-error receipts and preserve fractional reservation discounts. |
| Exact v1.4.0 / v1.4.1 schema 55 | The same converter also adds sign-in presentation settings. |
| Exact v1.3.12 schema 54 | The same converter also applies the model-usage conversion. |
| Earlier supported database | Use the v1.3.12 upgrader first, then convert its schema 54 database using v1.5.0. |

For conversions from schema 56 or earlier on sites using the former Whale Haven defaults of 28 g per meal and 35 g per visit coin,
conversion adds a settings revision with a rate of 28 g per coin. Earlier meals
use the settings effective at settlement. Custom meal sizes and coin rates keep
their configured values.

The converter identifies each source layout by its schema manifest.

| Source reference | Schema | Manifest SHA-256 |
| --- | --- | --- |
| v1.3.12 (`03456c51`), shared by v1.3.10–v1.3.12 | 54 | `ca682daf10a780b8ab38d4095301324a1f007af3fb2ac159fbbbf0daef0107b5` |
| v1.4.1 (`b1700f25`), shared by v1.4.0 and v1.4.1 | 55 | `a4c97524571580d8b513789c2a4d1b1ec80c1bdedec8d1eace14bcdcbc291ee4` |
| v1.4.2 (`1bb01bdb`) | 56 | `5bfd5783118b05d6a6970bdf269bf6f3816aeeeed152ca0fcaa916b33a425358` |
| v1.4.3 development (`5a506879`) | 57 | `c5ce69539353d996e43de54ec225d9f30d9799268e83b220b6d378080967181b` |
| v1.4.3 development (`b1472fa8`) | 58 | `c02d5c155505cd7baf0f5b50e5b5ebe011d7694d590dca70d6c09617f7a29ffc` |
| v1.4.3 (`e8df00e5`) | 59 | `635ba234295c6253362179f1cbf0dcf15c5fb90dde6e28f96adfaf4817089d98` |
| v1.5.0 development (`6e64ff8f`) | 60 | `c550dfc053445d99b99d96dcdd2f33b252a72a9fd5cc48a9d9a49e17b53111a8` |
| v1.5.0 development (`f87973e4`) | 61 | `2f4dc9a40e78c004775b2a9dd7bf1e9f76d9b7f6e143bb3704669561fab0408b` |

The v1.3.12 tool accepts its registered schema 16–26 and 33–53 sources.
Consult that tool's source matrix before attempting the first leg.
Unregistered, damaged and newer layouts require separate investigation.
[v1.3.12 upgrade guide](https://github.com/waiting-here/NonbiriAPI/blob/v1.3.12/docs/database-upgrades.md)

The service opens only exact current storage. A startup mismatch reports the
required version, the actual version when readable and the upgrade entry point.
An empty placeholder file, partial database or orphaned sidecar is an error.
The SQLite application ID stays `0x4E425249` and its `user_version` stays 2.

## One-time conversion

1. Stop the service. Preserve the database and any sidecars, matching master
   key, environment, application and deployment configuration as a complete
   recovery set.
2. Use the [v1.5.0 migration script](../scripts/migrations/v1.5.0/README.md) from the target service revision. Supply the existing master key through the protected deployment
   environment and run the conversion with exclusive access.
3. Start the target on the converted database. Current-schema validation and
   unfinished-work recovery run before normal service resumes.

```sh
./scripts/migrations/v1.5.0/migrate.sh --check --database /path/to/database.sqlite
./scripts/migrations/v1.5.0/migrate.sh --apply --database /path/to/database.sqlite
```

Use `--check` for an optional offline audit of credentials, integrity and
foreign keys. Conversion checks the source and validates the target before
committing. A failed or cancelled conversion rolls back. Successful upgrades
go forward only. Preserve any new data accepted after reopening. Service startup
and deployment hooks never invoke `--apply`.

The following commands print their compiled identities without loading
configuration or opening storage. The service declares release `v1.5.0` and exact schema 62.
The upgrader lists the accepted source versions and their source identities.

```sh
./nonbiriapi maintenance schema-info --json
./scripts/migrations/v1.5.0/migrate.sh --schema-info --json
```

## Schema changes

Schema 62 adds Blue Whale sessions, per-mode personal bests and the accounting needed for paid voyages. New and upgraded installations keep Blue Whale closed until enabled. Existing game records retain their balances and ranks.

Schema 61 records the release in the database. The migration converts stored Lake Notes checkpoints to the current encoding, preserving the sampled encounter, progress, rewards and rules for ongoing casts. It fills missing Whale Haven settings with the defaults previously used for those revisions. Game settlement history, ledger entries and signed receipts retain their recorded facts.

Schema 60 extends the caller-input receipt constraint for recognized third-party parameter errors. Existing failure counts and receipts carry forward.

Schema 59 stores free companion matches, preferences, authorized history snapshots and program versions. It extends terminal-state constraints for LinkLink, RPS and Lake Notes. The offline converter preserves retained results and their dependent records. During startup the target cancels unfinished games and clears waiting entries, including legacy AI challenges. Charged entries are refunded to their original sources or outstanding reservations are released. Already committed results, first-clear receipts and Whale Haven visits, production and wages retain their existing rules.

Schema 58 indexes request logs with a caller error by error code, start time and row ID. The index includes completion time for retention checks and the historical model and route for charity-model searches. The offline upgrade builds it in the same transaction as the version change.

Schema 57 extends the caller-error receipt constraint to accept the numeric
Google error code `400` for a verified HTTP 400 input rejection. Conversion
copies the existing receipts and reinstates their dispatch and immutability guards.

Schema 57 also adds a nullable integer basis-point snapshot to charity reservations. Older reservations retain the integer percentage recorded at admission.

Schema 56 adds optional campaign covers and featured sign-in milestones.
Existing campaigns keep the original illustration and have no featured days.
The conversion preserves reward amounts, progress, sign-ins and awards.

Schema 55 adds cumulative call and credit limits and usage for each donation
key and exact upstream-model pair. The conversion preserves total, input and
output token counters and reservations. It reconstructs calls, credits and
outstanding reservations from surviving receipts attributed to the model.
Migrated model rows carry `historical_costs_partial`. Earlier usage without
reliable attribution stays at key scope. Whole-key counters and account balances
retain their recorded values.

Schema 55 also adds model-scoped Google quota waits, per-attempt failure and
backoff records, and Whale Haven settings, balances, homes, visits and receipts.
Model waits start empty. Conversion derives historical log details only where
retained evidence supports them. Whale Haven and cash-out both start closed.
Existing game saves and recorded decisions keep their original rules and facts.

Account export uses format 41. It includes retained Blue Whale sessions, bests and per-mode first-clear flags. It includes the owner's model
consumption limits and usage plus Whale Haven balances, home when adopted and
currency movements. It also includes retained companion games, player actions and preferences. Whale Haven records automatic visits, foraging trips and keeper-fed meal progress. The download is `nonbiriapi-account-export-v41.json`.
[Account export contract](api-contract.md#9-export-privacy-and-account-deletion)
[Earlier schema changes](https://github.com/waiting-here/NonbiriAPI/blob/v1.3.12/docs/database-upgrades.md#schema-changes)

## Content versions and accounting operations

Card, theme and pool-template IDs remain stable. The gacha catalog and
`internal/gacha/presets.json` have content versions independent of the database.
Catalog synchronization inserts missing templates without overwriting administrator
edits or opening a pool. New cards, templates and new periods of an existing
activity type do not require DDL. Eligibility, pity counters and claim records
remain attached to their existing IDs.

Accounting operation kinds and their association rules are registered in Go,
so adding a valid operation does not rebuild an enum-constrained ledger table.
Database constraints still enforce amount bounds, references, uniqueness,
idempotency, immutable facts and necessary state transitions. A new persistent
meaning still needs an explicit migration and lifecycle coverage.

Saved game encodings and simulation rules have their own versions. Retained
rounds must keep their exact rules, random state and settlement facts; closing an
entry does not retire saves, entitlements or receipts. See
[game modules](game-modules.md) and the
[data lifecycle checklist](data-lifecycle-checklist.md) for integration obligations.
