# One-time migration to v1.6.2

**Only sources at schema 64 and earlier lose Fat Fish levels, periods, challenges and rankings.**
Export designs on the old server. Check the `fat_fish_reset` counts before
applying. Open paid challenges receive a ticket refund. Other settled
payments stand. [Data loss and recovery](../../../docs/database-upgrades.md#fat-fish-data-loss-in-schema-65)

Run this script after stopping NonbiriAPI and preserving its database, SQLite sidecars, master key and deployment configuration together. It accepts the released database layouts used by v1.3.10 through v1.6.1. The target is v1.6.2, schema 66. Earlier registered sources first use the v1.3.12 bridge. [Source fingerprints and recovery procedure](../../../docs/database-upgrades.md)

Use the original `NONBIRI_MASTER_KEY` or `NONBIRI_MASTER_KEY_FILE` from the
protected deployment environment. The examples assume a stopped instance
and run from the target checkout. Measure the time for each step during
rehearsal and change `--timeout` if the 30-minute default is too short.

**Audit the source.** Inspect the exit code and the JSON result on stdout.
The tool writes progress to stderr.

```sh
./scripts/migrations/v1.6.2/migrate.sh --check --database /path/to/database.sqlite
```

**Convert a ready source.** Keep the database stopped between the audit
and the conversion. `--apply` checks the source identity, then validates
the converted target before commit. It does not run the full `--check` audit.

```sh
./scripts/migrations/v1.6.2/migrate.sh --apply --database /path/to/database.sqlite
```

| Invocation | Result |
| --- | --- |
| `--schema-info --json` | Print the target release, schema and accepted fingerprints without opening a database. |
| `--check` | Audit the source read-only. A convertible source returns `ready`. |
| `--apply` | Verify the source, convert in one exclusive transaction and validate the target before commit. Success returns `converted`. |
| Either mode on the target | An exact target returns `current`. |

## Resuming a source audit

Use a private, stopped audit copy of the accepted recovery set. Keep the verified custody receipt for the complete set, its matching deployment configuration and the same compiled helper. Load the matching master key as above. Repeat this command after an interruption.

```sh
./scripts/migrations/v1.6.2/migrate.sh --check --resume-audit \
  --database /maintenance/audit/database.sqlite \
  --audit-seal /maintenance/source.local-custody.json \
  --audit-config /maintenance/audit/config/admin.env --timeout 110m
```

Each invocation fingerprints the actual main file, nonempty WAL, deployment configuration, custody receipt and running executable. The master key authenticates the combined identity and the per-step results. The custody receipt must already have been verified against the complete recovery set. Keep all inputs stationary throughout the check. SQLite may recreate the shared-memory read index and an empty WAL. A rollback journal requires a matching recoverable source.

The helper saves each completed step and its duration in `DATABASE.v162-audit.json` beside the audit database. Stderr identifies the check in `step` and reports `completed` or `reused`. For schemas 64 and 65 it checks credentials, SQLite integrity, foreign keys, ledger and reservations, and source controls. The Fat Fish counts and open payments are checked on every audit of schema 64 or earlier. For schema 63 the checks cover stored credentials, SQLite quick check, foreign keys, ledger and reservations, active donation receipts, saved Lake Notes casts (`saved_games`) and source configuration. Earlier releases also run their historical checks.

On success stdout includes `audit_identity`. An interruption restarts the unfinished step, including any partial scan of the cast history. A damaged receipt or changed input requires a new private working copy from the accepted recovery set or a full `--check`.

When converting a source, apply performs the target foreign-key check and target structure and configuration validation inside its exclusive conversion transaction. The two target timings are reported separately.

## What changes during conversion

Schema 66 adds opt-in sampling settings, records which optional fields were
omitted on new dispatches and builds the request log indexes. Rehearse with
enough space for the database, backups, temporary sorts and transaction log.
Schema 65 sources retain all game data. Schema 64 sources also need the
Fat Fish reset and rule update. Sources
through schema 63 also update matching historical
assistant defaults, retain custom templates and explicit tool choices, and
fill the original default driver fields. The tool upgrades their active donation receipts
without extending their expiry or inventing historical key counts. A receipt
that cannot be represented within its size limit reports its original
expiration time. Keep the source and run a fresh `--check` after that time
without `--resume-audit`. Resuming retains the original audit time.
The running service only reads the current storage format.

For schema 63, conversion cancels ordinary playing and sealed voyages at every level and refunds their original wallet split. Endless voyages settle at the last confirmed checkpoint. Both outcomes release reservations and preserve confirmed achievements. The foreground-language table starts empty. The upgrade indexes all retained nonzero entries attached to user wallets, including older entries that can still anchor pagination. The new table replaces the former partial index on personal entries. Refunds update the table in the same transaction.

For earlier sources, the conversion keeps the source, manual and effective capability documents of every picture-book model revision, including inherited settings. It records inherited parameter keys and catalog type separately and marks usable policies ready. Model availability, pricing revisions and accepted task receipts keep their original values and references.

## Running the tool

The database path defaults to `NONBIRI_DB_PATH`. A nonzero exit can also mean the tool could not write its result after committing the conversion. If interrupted, confirm the process has stopped. Keep the service closed and run `--check` on the same file to distinguish a ready source from the current target. Preserve audit and conversion evidence separately.

Check the deployment tool's [recovery boundary](../../../docs/database-upgrades.md#recovery-after-an-interruption) before restoring a complete matching recovery set. A committed cutover, a recorded intent to reopen or an attempted reopening requires preserving the target, even if public access has not been confirmed.

The script builds its helper using the Go toolchain specified by the source tree. For a production host without Go, build the helper for the host's OS and architecture on the build machine. Transfer it alongside `migrate.sh` and invoke the same commands there. This command builds the Linux/amd64 helper.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o nonbiri-migrate-v1.6.2 ./scripts/migrations/v1.6.2
```
