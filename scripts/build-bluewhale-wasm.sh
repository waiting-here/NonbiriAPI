#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
asset=web/public/assets/bluewhale/rules.wasm
case "${1:-}" in
  "") output=$asset; mkdir -p "$(dirname "$asset")" ;;
  --check) output=$(mktemp); trap 'rm -f -- "$output"' EXIT ;;
  *) echo "Usage: $0 [--check]" >&2; exit 2 ;;
esac

CGO_ENABLED=0 GOOS=wasip1 GOARCH=wasm "${GO:-go}" build -trimpath -buildvcs=false \
  -buildmode=c-shared -ldflags='-s -w -buildid=' -o "$output" ./internal/game/bluewhale/replay/wasm
if [[ ${1:-} == --check ]]; then
  cmp "$output" "$asset" || { echo "Rebuild the blue whale rules with $0" >&2; exit 1; }
fi
