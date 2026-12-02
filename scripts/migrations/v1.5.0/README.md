# One-time migration to v1.5.0

Run this script after stopping NonbiriAPI and preserving its database, SQLite sidecars, master key and deployment configuration together. It accepts the registered source layouts from schema 54 through 61, including v1.4.3 (59) and the earlier v1.5.0 candidates (60 and 61). The target is v1.5.0, schema 62. Earlier registered sources first use the v1.3.12 bridge. [Source fingerprints and recovery procedure](../../../docs/database-upgrades.md)

Load the existing `NONBIRI_MASTER_KEY` or `NONBIRI_MASTER_KEY_FILE` from the protected deployment environment. Run the following commands from the target checkout.

```sh
./scripts/migrations/v1.5.0/migrate.sh --check --database /path/to/database.sqlite
./scripts/migrations/v1.5.0/migrate.sh --apply --database /path/to/database.sqlite
```

| Invocation | Result |
| --- | --- |
| `--schema-info --json` | Print the target release, schema and accepted fingerprints without opening a database. |
| `--check` | Audit the source read-only. A convertible source returns `ready`. |
| `--apply` | Verify the source, convert in one exclusive transaction and validate the target before commit. Success returns `converted`. |
| Either mode on the target | An exact target returns `current`. |

The database path defaults to `NONBIRI_DB_PATH` and the deadline to 30 minutes. Override it with `--timeout` for a larger instance. Progress goes to stderr and the JSON result to stdout. Failure or cancellation returns a nonzero exit code. Start the new service after a successful conversion. To recover before reopening, restore the complete matching recovery set.

The script builds its helper using the Go toolchain specified by the source tree. For a production host without Go, build the helper for the host's OS and architecture on the build machine. Transfer it alongside `migrate.sh` and invoke the same commands there. This command builds the Linux/amd64 helper.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o nonbiri-migrate-v1.5.0 ./scripts/migrations/v1.5.0
```
