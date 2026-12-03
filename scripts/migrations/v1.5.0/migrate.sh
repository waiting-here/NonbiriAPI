#!/usr/bin/env bash
# Run from the release source tree, or beside the matching prebuilt helper.
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
name=nonbiri-migrate-v1.5.0
for helper in "$script_dir/$name" "$script_dir/$name.exe"; do
    if [[ -x "$helper" && -f "$helper" ]]; then
        exec "$helper" "$@"
    fi
done

root=$(cd -- "$script_dir/../../.." && pwd -P)
umask 077
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/nonbiri-migration.XXXXXXXX")
helper="$build_dir/$name.exe"
child=
cleanup() {
    if [[ -n "$child" ]]; then
        kill -TERM "$child" 2>/dev/null || true
        wait "$child" || true
    fi
    rm -f -- "$helper"
    rmdir -- "$build_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
CGO_ENABLED=0 "${GO:-go}" -C "$root" build -o "$helper" ./scripts/migrations/v1.5.0
# Preserve the operator's current directory for relative database and key paths.
"$helper" "$@" &
child=$!
status=0
wait "$child" || status=$?
child=
exit "$status"
