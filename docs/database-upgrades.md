# Database upgrades

## Supported databases

v1.6.3 keeps schema 66 and the database marker `v1.6.2`. Stop the existing
instance and preserve its complete recovery set before switching builds.
Check both [compiled descriptors](#recovery-after-an-interruption) and the
source database. Skip conversion only when the release marker, schema,
manifest and DDL hash match the target exactly.

**Upgrades from schema 64 and earlier reset Fat Fish.** [Review the data loss and export your designs first](#fat-fish-data-loss-in-schema-65).

| Starting state | How to use v1.6.3 |
| --- | --- |
| Fresh deployment | Start with the database file and SQLite sidecars absent. The service creates schema 66 directly. |
| v1.6.2 or v1.6.3, exact schema 66 | Start the service with its matching configuration and master key. No offline conversion is needed. |
| Exact v1.6.1 schema 65 | Run the offline upgrader to add model settings and request log indexes. Existing Fat Fish levels, challenges and payments are preserved. |
| Exact v1.6.0 schema 64 | The offline upgrader also performs the Fat Fish reset. Existing wallet indexes, Blue Whale saves and other games skip the older conversions. |
| Exact v1.5.1 schema 63 | Run the offline upgrader to settle outstanding Blue Whale voyages, add A11–A20, and prepare the account language and active-user records. |
| Exact v1.5.0 schema 62 | Run the offline upgrader. It converts saved Lake Notes data to the new rule identifier, retires Gateway capability declarations, updates Whale Haven visits, and adds five Blue Whale rankings, four save slots and challenge rewards. |
| Exact v1.4.3 schema 59 | The same converter also prepares caller-input receipts and Blue Whale storage. Existing balances and failure counts carry forward. |
| Exact v1.4.2 schema 56 | Use the v1.6.2 offline upgrader to extend caller-error receipts and preserve fractional reservation discounts. |
| Exact v1.4.0 / v1.4.1 schema 55 | The same converter also adds sign-in presentation settings. |
| Exact v1.3.10 through v1.3.12 schema 54 | The same converter also applies the model-usage conversion. |
| Earlier supported database | Use the v1.3.12 upgrader first, then convert its schema 54 database using v1.6.2. |

For conversions from schema 56 or earlier on sites using the former Whale Haven defaults of 28 g per meal and 35 g per visit coin,
conversion adds a settings revision with a rate of 28 g per coin. Earlier meals
use the settings effective at settlement. Custom meal sizes and coin rates keep
their configured values.

Conversions from schema 63 and earlier build the wallet history lookup from existing nonzero user entries. The index preserves the meaning of balances and ledger amounts. The service reads the completed lookup when a user opens wallet history.

The converter identifies each source layout by its schema manifest.

| Source reference | Schema | Manifest SHA-256 |
| --- | --- | --- |
| v1.3.12 (`03456c51`), shared by v1.3.10–v1.3.12 | 54 | `ca682daf10a780b8ab38d4095301324a1f007af3fb2ac159fbbbf0daef0107b5` |
| v1.4.1 (`b1700f25`), shared by v1.4.0 and v1.4.1 | 55 | `a4c97524571580d8b513789c2a4d1b1ec80c1bdedec8d1eace14bcdcbc291ee4` |
| v1.4.2 (`1bb01bdb`) | 56 | `5bfd5783118b05d6a6970bdf269bf6f3816aeeeed152ca0fcaa916b33a425358` |
| v1.4.3 (`e8df00e5`) | 59 | `635ba234295c6253362179f1cbf0dcf15c5fb90dde6e28f96adfaf4817089d98` |
| v1.5.0 (`6ec2ebff`) | 62 | `f67b4cb44752ca8c6243b2db47fc65fe3159b1c2f92b70bdf540356c0931ba56` |
| v1.5.1 (`ec7af69a`) | 63 | `ccb27dce3a8ca551d57cb8bd13e221044f66240f7d7ab5295aa6ab48999d33df` |
| v1.6.0 (`d9296f0d`) | 64 | `e21147a5ea8aadfe5726627ff0d950ced1191893fc6f83ca3ebb5147f9b32163` |
| v1.6.1 (`a2ceef8c`) | 65 | `243ef6e38df65b38d1d7f7d58d46944ae4ef925a8f5f324cdf0c233b8825832c` |

For earlier releases, check the v1.3.12 source matrix before the first conversion.
Unregistered, damaged and newer layouts require separate investigation.
[v1.3.12 upgrade guide](https://github.com/waiting-here/NonbiriAPI/blob/v1.3.12/docs/database-upgrades.md)

The service opens only exact current storage. A startup mismatch reports the
required version, the actual version when readable and the upgrade entry point.
An empty placeholder file, partial database or orphaned sidecar is an error.
The SQLite application ID stays `0x4E425249` and its `user_version` stays 2.

## Model settings and log queries in schema 66

The upgrader leaves automatic omission of unsupported sampling fields off for all
personal and shared models. It keeps existing manual exclusions, model revisions
and cached request adaptations. New columns distinguish actual omissions on
dispatched attempts from decisions during route selection. Historical records
keep unknown values. The converter never reconstructs them from current settings.

The upgrade builds indexes for request history, model searches, non-200 statuses
and rejections before dispatch. Allow space for the new indexes, temporary
sorting files, the transaction journal and a separate recovery set. Rehearse on a
consistent copy with the same retention window and check peak disk use. The
index build, target checks and version update share a single transaction.

## Fat Fish data loss in schema 65

This section applies only to source schemas 64 and earlier. The conversion
from v1.6.1 skips the reset and omits `fat_fish_reset` from the report.

**Export any levels you want to keep before stopping the old server.**
Keep a complete, restorable backup. The schema 65 step
erases the Fat Fish library, drafts, versions, playtests, periods, maps,
challenges, unlocks, scores and rankings. It clears the schedule and hides
the activity. An export can recover a design. It cannot restore a season or
its scores. Import the designs you want, test them again, and publish a new
period before announcing a reopening.

Inspect `fat_fish_reset` in the JSON from `--check`. It reports affected
row counts and the number of tickets to refund. The converter verifies
the original payment and payer of each open paid challenge. A mismatch
stops the conversion. In one transaction, `--apply` refunds these active
or verifying tickets in General credits and resets the activity. Prepared
challenges and free games receive no refund. The reset erases unlock
progress without refunding the original unlock fees. Charges and rewards
for settled games remain final. The ledger, payment and reward receipts,
and administrative history remain under their existing retention rules.

Starting or restarting the service never performs this reset. Repeating
the conversion on the exact target returns `current` and preserves new play.
A request saved by a pre-upgrade tab may now conflict. Refresh the page
before editing or playing again.

## How much disk space is available for the upgrade?

On a stopped working copy with its matching SQLite sidecars, get a quick
snapshot before deciding whether to investigate individual tables.

```sh
python3 scripts/operations/database-size.py --summary-only /path/to/copy.sqlite
```

- `total_file_bytes` adds the file lengths on disk, including any WAL, shared
  memory and rollback journal. Check the volume's available space separately.
- `logical_bytes` counts the pages SQLite can see, including committed changes
  in the WAL. Do not add it to the file lengths.
- `freelist_bytes` is space SQLite can reuse inside the database. The filesystem
  cannot use those pages for another file. Compare `nonfree_bytes` between
  backups to see whether the occupied portion is growing.

Omit `--summary-only` for a full breakdown by table and index, including
unused space inside B-tree pages. This reads the database with SQLite's
`dbstat` module and can take minutes. Neither mode checks integrity or
estimates peak disk space. Keep the source audit and rehearsal below.

### Returning free pages to the filesystem

For an upgrade with a large freelist or many sparsely filled pages, rehearse
the [optional compaction step](../scripts/operations/dual-upgrade/README.md#reclaim-unused-space-on-the-target).
Use `op seal "$job" --compact` on the upgrade host once conversion succeeds.
The separate audit may still be running. Its success is required before installation.
It copies the converted data into a new file and verifies the copy before
packaging it. Allow room for a third database, the archive and temporary
files. Include the extra time in the outage estimate. Without this option,
SQLite keeps the freed pages for future writes. Both paths still require a
boot test and two independent recovery sets.

### Keeping the stopped database on a small volume

If the new database fits beside the old one but there is no space for an
additional gzip, the [expanded-only receiver](../scripts/operations/dual-upgrade/README.md#keep-the-original-on-a-small-database-volume)
can verify and unpack directly onto the database volume. The upgrade host
retains the sealed package. This mode requires the matching keep installer.
A lost partial transfer will need a fresh upload.

## One-time conversion

Skip this section when updating an exact v1.6.2 database to v1.6.3.
Follow the [deployment procedure](deployment.md#manual-deployment-procedure)
for backup, startup checks and reopening.

[Rehearse against an isolated, consistent backup](deployment.md#manual-deployment-procedure).
Use the target revision's [migration tool](../scripts/migrations/v1.6.2/README.md),
the source's protected environment and the original master key. Measure
the audit, conversion, commit and first start separately. Allow for database
growth, temporary SQLite files and the complete recovery set. The tool's
default timeout is **30 minutes** per invocation. Adjust `--timeout` to fit
your measurements.

1. Stop the old service. Preserve the database and sidecars, their master key,
   running build, environment and deployment configuration together.
2. Audit the stopped source with `--check`. This checks credentials, SQLite
   integrity, foreign keys and source-specific data. Resolve failures before
   switching versions.
3. Run `--apply` explicitly with exclusive database access. It verifies source
   identity and validates the converted target inside the transaction. It does
   not repeat the full source audit.
4. Start the matching service. Confirm readiness and recovery before opening
   access. No startup or deployment hook performs the conversion.

```sh
./scripts/migrations/v1.6.2/migrate.sh --check --database /path/to/database.sqlite
```

After a successful audit, use the same stopped source for the conversion.

```sh
./scripts/migrations/v1.6.2/migrate.sh --apply --database /path/to/database.sqlite
```

The [two-copy procedure](../scripts/operations/dual-upgrade/README.md) can run
audit and conversion in parallel when its separate workspace, custody and disk
requirements are met. Use distinct copies of the same verified snapshot.
Both jobs must succeed before installing the result.

### Recovery after an interruption

Keep traffic closed and confirm the previous process has stopped. The converter
rolls back an uncommitted transaction. It can also commit successfully and
then fail to deliver its final JSON. If the outcome is unclear, run `--check`
on the same stopped database. `ready` identifies an accepted source and
`current` identifies the target. For any other result, keep the files intact
and investigate. A target check cannot replace a required source audit.

The database commit makes that file incompatible with the old server. The
deployment tool can have a separate point after which restoring the old
snapshot would lose work. Check its recorded state before attempting recovery.

- Restore the complete matching recovery set only while the service is stopped,
  admission has stayed closed, and the deployment tool confirms rollback is
  still allowed.
- Once the tool commits the cutover, records an intent to reopen, or attempts
  to reopen admission, preserve the target and recover forward. The earliest
  of those events counts, even if the public health check later fails. If in
  doubt, keep both sets intact until the deployment state is clear.

The following commands print their compiled identities without loading
configuration or opening storage. The v1.6.3 service declares database release `v1.6.2` and exact schema 66.
The upgrader lists the accepted source versions and their source identities.

```sh
./nonbiriapi maintenance schema-info --json
./scripts/migrations/v1.6.2/migrate.sh --schema-info --json
```

## Schema changes

### Sources earlier than schema 64

During the offline upgrade, large unexpired Lake Notes replies are compressed
when that saves space. This preserves each confirmed result and its original
expiry. On a busy server, allow time and journal space for up to a day's
worth of replies. The sealed transfer can still grow even if the database
shrinks. Check both sizes before you choose how to receive it.

Schema 64 packs Lake Notes casts and groups abuse audit observations by
account, minute and process. The conversion separates the 400-day charity
and donation receipts from the 30-day request records. It preserves receipt
deadlines and account balances. After startup, regular cleanup works through
eligible old records in batches. The first pass can take longer on sites
with accumulated history. Check **Alerts** for its last success, next retry
and any paused domains.

Schema 64 preserves earlier loan and pool entries. The first new loan after
upgrade debits the platform's game credits and credits its general balance.
No earlier receipt needs a second charge. Replace any local calls to the
previous pool adjustment endpoint with [platform transfers](activity-and-credits.md#move-credits-into-or-out-of-activity-pools).
Update administrator clients before using the new transfers.

Schema 64 raises the Blue Whale level limit to A20. The converter initializes the A11–A13, A14–A16 and A17–A20 amounts from the previous A8–A10 amount for each mode, including zero. A missing source amount uses that mode’s default. These nine amounts can then be edited independently. Existing first clears, personal bests and badges carry forward. Players can
manually claim the donation credit for honors earned before the upgrade.
The converter pays no badge rewards.

Whale Haven and cash-out start closed on fresh installs and upgrades from
schema 54. Schemas 55, 56, 59, 62 and 63 keep the operator's two switches.
The converter fills missing neighbor-search settings in each saved revision.
An eligible whale tries a neighbor first 75% of the time and checks up to 16
open homes by default. A visit still depends on finding a host. Operators can
change both values in game settings. Existing visits keep their original terms.

The new activity tables start empty. The site records participation as it
happens, instead of inferring visits from logins or purchases in old logs.
See [Active users](activity-and-credits.md) for how the first partial day
affects weekly and monthly counts.

Schema 64 cancels playing and sealed express, standard, boss rush and escort voyages at every challenge level. It refunds the original ticket split, including a receipt for a free ticket. An Endless voyage settles at its last confirmed checkpoint. At entry into Endless this is the standard clear. Confirmed ranks and rewards stay on record. Each terminal outcome releases the outstanding reservation. Existing accounts receive their first foreground-language record on their next authenticated foreground visit.

### Sources earlier than schema 63

Schema 63 audits stored declarations before retiring `gateway_model_capabilities` and `gateway_model_capabilities_state`. Review `gateway_changes` in the [offline check](gateway-model-controls.md) for changes to standard presets, including removal of their local output ceilings and the switch to on-demand reasoning. Unsupported controls such as lossy `omit_false` storage, custom token caps, or reduced effort sets stop the upgrade and leave the source unchanged.

The converter adds six indexes for cleanup of expired duel history and picture-book configurations. It adds Whale Haven general-credit `chazuke` defaults and `whale_haven_visits.chazuke_eaten_grams`.

Existing Picture Book models keep their availability, effective settings and prices. An inherited setting retains its source when an administrator changes a price or toggles availability. Accepted tasks keep their model and price revisions.

Lake Notes uses a new rule identifier. The offline upgrade preserves confirmed progress, rewards and valid operation receipts. At startup, unfinished casts follow the usual restart policy and return the bait spent. Players with a tab open during the upgrade must reload it once to see their saved state. Inputs still waiting in the browser are lost when the page reloads.

The converter merges unexpired account report windows that it can match to the original account's stable identity. It retains their counts and original expiration. It also fills missing donation credential comparison material from each retained, non-orphaned key's authenticated ciphertext. Historical donation records with no proven body remain unchanged.

For Likes matches on retired catalogs, the offline converter releases queued entries and refunds unfinished matches to their original wallets. Participants can still open completed matches and their rounds with the original catalog. The converter preserves finalized payments, request receipts and existing anonymous reports. An unknown catalog or invalid saved game stops the conversion and rolls back the transaction.

When upgrading a schema 62 database, the converter creates five Blue Whale rankings. It keeps the original ticket splits, payouts and ledger history. Each original first clear counts for A0 and unlocks A1 in that mode. The converter retains the two base amounts and adds the challenge rewards. Outstanding voyages settle during the schema 64 step described above. Existing schema 63 rankings are preserved.

### Sources earlier than schema 62

The schema 62 step creates Blue Whale sessions, per-mode personal bests and the accounts needed for paid voyages. Blue Whale starts closed when first introduced. Existing game records retain their balances and ranks.

The v1.5.0 migration records the release in the database and converts stored Lake Notes checkpoints to the current encoding, preserving the sampled encounter, progress, rewards and rules for ongoing casts. Game settlement history, ledger entries and signed receipts retain their recorded facts.

The schema 62 step also extends the caller-input receipt constraint for recognized third-party parameter errors. Existing failure counts and receipts carry forward.

Schema 59 stores free companion matches, preferences, authorized history snapshots and program versions. It extends terminal-state constraints for LinkLink, RPS and Lake Notes. The offline converter preserves retained results and their dependent records. Startup cancels unfinished companion matches and clears waiting entries, including legacy AI challenges. Charged entries are refunded to their original sources or outstanding reservations are released. Already committed results, first-clear receipts and Whale Haven visits, production and wages retain their existing rules.

The v1.4.3 conversion indexes request logs with a caller error by error code, start time and row ID. The index includes completion time for retention checks and the historical model and route for charity-model searches. The offline upgrade builds it in the same transaction as the version change.

The same conversion extends the caller-error receipt constraint to accept the numeric
Google error code `400` for a verified HTTP 400 input rejection. Conversion
copies the existing receipts and reinstates their dispatch and immutability guards.

It also adds a nullable integer basis-point snapshot to charity reservations. Older reservations retain the integer percentage recorded at admission.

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

## Current account export

Account export uses format 44. It adds the owner's automatic sampling preference for each personal model. It includes retained Blue Whale sessions, five-mode rank records, first achievements, permanent badges and claim status. It includes the owner's model
consumption limits and usage plus Whale Haven balances, home when adopted and
currency movements. It includes up to 400 site days of the owner's participation
dates and categories, as well as retained companion games, player actions and preferences. Whale Haven records automatic visits, foraging trips and keeper-fed meal progress. The download is `nonbiriapi-account-export-v44.json`.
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
