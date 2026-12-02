#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
go_command=${GO:-go}
python_command=${PYTHON:-python3}
service_deps=$("$go_command" list -deps .)
if grep -Eq '/(scripts/migrations|internal/dbtest)(/|$)' <<< "$service_deps"; then
    printf 'The service imports offline migration or database test code\n' >&2
    exit 1
fi
declare -a sources
for schema in {54..61}; do
    sources[schema]=$(bash "$root/scripts/ensure-upgrade-source.sh" --schema "$schema")
done
# Environment paths are consumed by native Go test processes on Windows too.
native_path() {
    if command -v cygpath >/dev/null; then cygpath -am "$1"; else printf '%s\n' "$1"; fi
}
temporary_base=$(cd "${TMPDIR:-/tmp}" && pwd -P)
umask 077
temporary=$(mktemp -d "$temporary_base/nonbiri-upgrade.XXXXXXXX")
cleanup() {
    local resolved
    resolved=$(cd "$temporary" && pwd -P) || return
    case "$resolved" in
        "$temporary_base"/nonbiri-upgrade.*) rm -rf -- "$resolved" ;;
        *) return 1 ;;
    esac
}
trap cleanup EXIT
mkdir "$temporary/released" "$temporary/data"
git archive "${sources[54]}" -- go.mod go.sum internal | tar -x -C "$temporary/released"
"$python_command" - "$root" "$temporary" <<'PY'
import json, pathlib, sys
root, temporary = map(pathlib.Path, sys.argv[1:3])
released = temporary / "released"
replacements = {
    str(released / ("internal/ledger/" + name + ".go")):
        str(root / ("internal/db/testdata/" + name + ".go.txt"))
    for name in ["released_governance_facts_test", "released_upgrade_fixture_test", "released_economy_audit_fixture_test"]
}
(temporary / "overlay.json").write_text(json.dumps({"Replace": replacements}), encoding="utf-8", newline="\n")
PY
export CGO_ENABLED=0
export NONBIRI_RELEASED_FIXTURE=$(native_path "$temporary/data/wallet.db")
export NONBIRI_UPGRADE_FIXTURE="$NONBIRI_RELEASED_FIXTURE"
export NONBIRI_ECONOMY_AUDIT_FIXTURE="$NONBIRI_RELEASED_FIXTURE"
(
    # The released binary creates the populated source using its own schema.
    unset NONBIRI_RACE_TEMPLATE_PATH NONBIRI_RACE_TEMPLATE_SHA256 NONBIRI_RACE_TEMPLATE_ID
    cd "$temporary/released"
    "$go_command" test -c -overlay "$temporary/overlay.json" -o "$temporary/released-wallet.test" ./internal/ledger
    "$temporary/released-wallet.test" -test.run '^TestWriteReleasedUpgradeFixture$' -test.v -test.timeout 2m
)
mkdir "$temporary/bin"
cp "$root/scripts/migrations/v1.5.0/migrate.sh" "$temporary/bin/migrate.sh"
"$go_command" build -o "$temporary/bin/nonbiri-migrate-v1.5.0.exe" ./scripts/migrations/v1.5.0
NONBIRI_UPGRADE_TARGET_SCHEMA=$("$temporary/bin/nonbiri-migrate-v1.5.0.exe" --schema-info --json |
    "$python_command" -c 'import json, sys; print(json.load(sys.stdin)["schema_version"])')
export NONBIRI_UPGRADE_TARGET_SCHEMA
export NONBIRI_UPGRADE_CLI=$(native_path "$temporary/bin/migrate.sh")
export NONBIRI_UPGRADE_SHELL=$(native_path "$(command -v bash)")
"$go_command" test -count=1 -v -timeout=10m -run '^TestConvertReleasedDatabase$' ./scripts/migrations/v1.5.0/migration
NONBIRI_STABLE_UPGRADED_FIXTURE="$NONBIRI_RELEASED_FIXTURE" "$temporary/released-wallet.test" -test.run '^TestReleasedRejectsStableSchema$' -test.v -test.timeout 2m
"$go_command" test -count=1 -v -timeout=2m -run '^TestEconomyAuditCatchUpFromReleasedBinary$' ./internal/economyaudit
check_attendance_source() (
    source_dir="$temporary/attendance-$2"
    mkdir "$source_dir"
    # Later source fixtures also import their own offline migration packages.
    git archive "$1" -- go.mod go.sum internal scripts | tar -x -C "$source_dir"
    cp "$root/internal/attendance/released_test.go" "$source_dir/internal/attendance/"
    export NONBIRI_UPGRADE_SOURCE_SCHEMA="$2"
    export NONBIRI_RELEASED_ATTENDANCE_FIXTURE=$(native_path "$temporary/data/attendance-$2.db")
    if [[ "$2" == 56 ]]; then
        export NONBIRI_RELEASED_SCHEMA56_FIXTURE="$NONBIRI_RELEASED_ATTENDANCE_FIXTURE"
    elif [[ "$2" == 57 ]]; then
        export NONBIRI_DEVELOPMENT_SCHEMA57_FIXTURE="$NONBIRI_RELEASED_ATTENDANCE_FIXTURE"
    elif [[ "$2" == 58 ]]; then
        export NONBIRI_DEVELOPMENT_SCHEMA58_FIXTURE="$NONBIRI_RELEASED_ATTENDANCE_FIXTURE"
    elif [[ "$2" == 59 ]]; then
        export NONBIRI_RELEASED_SCHEMA59_FIXTURE="$NONBIRI_RELEASED_ATTENDANCE_FIXTURE"
    elif [[ "$2" == 60 ]]; then
        export NONBIRI_DEVELOPMENT_SCHEMA60_FIXTURE="$NONBIRI_RELEASED_ATTENDANCE_FIXTURE"
    elif [[ "$2" == 61 ]]; then
        export NONBIRI_DEVELOPMENT_SCHEMA61_FIXTURE="$NONBIRI_RELEASED_ATTENDANCE_FIXTURE"
    fi
    (
        unset NONBIRI_RACE_TEMPLATE_PATH NONBIRI_RACE_TEMPLATE_SHA256 NONBIRI_RACE_TEMPLATE_ID
        cd "$source_dir"
        "$go_command" test -c -o "$source_dir/attendance.test" ./internal/attendance
        "$source_dir/attendance.test" -test.run '^TestWriteReleasedAttendanceFixture$' -test.v -test.timeout 2m
    )
    "$go_command" test -count=1 -v -timeout=5m -run "^$3$" ./scripts/migrations/v1.5.0/migration
    "$go_command" test -count=1 -v -timeout=2m -run '^TestReplayReleasedAttendance$' ./internal/attendance
    "$source_dir/attendance.test" -test.run '^TestReleasedAttendanceRejectsUpgradedSchema$' -test.v -test.timeout 2m
)
check_attendance_source "${sources[55]}" 55 TestConvertReleasedAttendanceDatabase
check_attendance_source "${sources[56]}" 56 TestConvertReleasedSchema56Database
check_attendance_source "${sources[57]}" 57 TestConvertDevelopmentSchema57Database
check_attendance_source "${sources[58]}" 58 TestConvertDevelopmentSchema58Database
check_attendance_source "${sources[59]}" 59 TestConvertReleasedSchema59Database
check_attendance_source "${sources[60]}" 60 TestConvertDevelopmentSchema60Database
check_attendance_source "${sources[61]}" 61 TestConvertDevelopmentSchema61Database
printf 'Upgrade sources: %s\n' "${sources[*]}"
"$go_command" version
