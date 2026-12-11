#!/bin/bash
set -Eeuo pipefail
kit=$(cd "$(dirname "$0")" && pwd -P)
root=$(dirname "$kit")
[[ "$EUID" == 0 && "$(stat -c '%u:%g:%a' "$root")" == 0:0:700 && ! -L "$root/common.sh" &&
   "$(stat -c '%u:%g:%a:%h' "$root/common.sh")" == 0:0:600:1 ]]
source "$root/common.sh"
manual_init status
python3 -B "$kit/host_anchor.py"
exec python3 -B "$kit/after_open.py" "$@"
