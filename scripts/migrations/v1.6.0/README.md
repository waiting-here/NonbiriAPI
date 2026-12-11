# One-time migration to v1.6.0

Run this script after stopping NonbiriAPI and preserving its database, SQLite sidecars, master key and deployment configuration together. It accepts the released database layouts used by v1.3.10 through v1.5.1. The target is v1.6.0, schema 64. Earlier registered sources first use the v1.3.12 bridge. [Source fingerprints and recovery procedure](../../../docs/database-upgrades.md)

Load the existing `NONBIRI_MASTER_KEY` or `NONBIRI_MASTER_KEY_FILE` from the protected deployment environment. Run the following commands from the target checkout.

```sh
./scripts/migrations/v1.6.0/migrate.sh --check --database /path/to/database.sqlite
./scripts/migrations/v1.6.0/migrate.sh --apply --database /path/to/database.sqlite
```

| Invocation | Result |
| --- | --- |
| `--schema-info --json` | Print the target release, schema and accepted fingerprints without opening a database. |
| `--check` | Audit the source read-only. A convertible source returns `ready`. |
| `--apply` | Verify the source, convert in one exclusive transaction and validate the target before commit. Success returns `converted`. |
| Either mode on the target | An exact target returns `current`. |

### Resuming a source audit

Use a private, stopped audit copy of the accepted recovery set. Keep the verified custody receipt for the complete set, its matching deployment configuration and the same compiled helper. Load the matching master key as above. Repeat this command after an interruption.

```sh
./scripts/migrations/v1.6.0/migrate.sh --check --resume-audit \
  --database /maintenance/audit/database.sqlite \
  --audit-seal /maintenance/source.local-custody.json \
  --audit-config /maintenance/audit/config/admin.env --timeout 110m
```

Each invocation fingerprints the actual main file, nonempty WAL, deployment configuration, custody receipt and running executable. The master key authenticates the combined identity and the per-step results. The custody receipt must already have been verified against the complete recovery set. Keep all inputs stationary throughout the check. SQLite may recreate the shared-memory read index and an empty WAL. A rollback journal requires a matching recoverable source.

The helper saves each completed step and its duration in `DATABASE.v160-audit.json` beside the audit database. Stderr identifies the check in `step` and reports `completed` or `reused`. For schema 63 these checks cover stored credentials, SQLite quick check, foreign keys, ledger and reservations, active donation receipts and source configuration. Earlier releases also run their historical checks. On success stdout includes `audit_identity`. An interrupted SQLite statement starts again. A damaged receipt or changed input requires a new private working copy from the accepted recovery set or a full `--check`.

When converting a source, apply performs the target foreign-key check and target structure and configuration validation inside its exclusive conversion transaction. The two target timings are reported separately.

For all supported sources, offline conversion updates matching historical
assistant defaults, retains custom templates and explicit tool choices, and
fills the original default driver fields. It upgrades active donation receipts
without extending their expiry or inventing historical key counts. A receipt
that cannot be represented within its size limit reports its original
expiration time. Keep the source and rerun the check once that time passes.
The running service only reads the current storage format.

For schema 63, conversion cancels ordinary playing and sealed voyages at every level and refunds their original wallet split. Endless voyages settle at the last confirmed checkpoint. Both outcomes release reservations and preserve confirmed achievements. The foreground-language table starts empty. The upgrade indexes all retained nonzero entries attached to user wallets, including older entries that can still anchor pagination. The new table replaces the former partial index on personal entries. Refunds update the table in the same transaction.

For earlier sources, the conversion keeps the source, manual and effective capability documents of every picture-book model revision, including inherited settings. It records inherited parameter keys and catalog type separately and marks usable policies ready. Model availability, pricing revisions and accepted task receipts keep their original values and references.

The database path defaults to `NONBIRI_DB_PATH` and the deadline to 30 minutes. Override it with `--timeout` for a larger instance. Progress goes to stderr and the JSON result to stdout. Failure or cancellation returns a nonzero exit code. Start the new service after a successful conversion. To recover before reopening, restore the complete matching recovery set.

The script builds its helper using the Go toolchain specified by the source tree. For a production host without Go, build the helper for the host's OS and architecture on the build machine. Transfer it alongside `migrate.sh` and invoke the same commands there. This command builds the Linux/amd64 helper.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o nonbiri-migrate-v1.6.0 ./scripts/migrations/v1.6.0
```
