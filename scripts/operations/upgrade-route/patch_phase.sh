#!/bin/bash
# Call from a fresh shell. The reviewed per-release common.sh supplies normal deployment operations.
set -Eeuo pipefail
umask 077
kit=$(cd "$(dirname "$0")" && pwd -P)
root=$(dirname "$kit")
[[ "$EUID" == 0 && "$(stat -c '%u:%g:%a' "$root")" == 0:0:700 && ! -L "$root/common.sh" &&
   "$(stat -c '%u:%g:%a:%h' "$root/common.sh")" == 0:0:600:1 ]]
source "$root/common.sh"
manual_init status
python3 -B "$kit/host_anchor.py"
# Use this selected format when the instance controller calls its ordinary backup hooks.
compressed(){ python3 -B "$kit/direct_cli.py" "$@"; }
case "$1" in
  snapshot)
    shift
    python3 -B "$kit/patch_host.py" preflight "$@"
    verify_preflight_source_identity_unchanged
    confirm_target_still_pinned
    verify_pinned_target
    [[ -z "$REHEARSE_UNIT" && -z "$CONVERTER_UNIT" ]]
    SOURCE_SCHEMA_INFO="$kit/source-schema.json" TARGET_SCHEMA_INFO="$kit/target-schema.json"
    SNAPSHOT_BOOT_ID="$(cat /proc/sys/kernel/random/boot_id)"
    trap preserve_exit EXIT
    MANUAL_PHASE=snapshot_started
    save_state
    close_public_admission
    stop_and_seal_source
    MANUAL_PHASE=source_sealed
    save_state
    ;;

  accept|select|revert) exec python3 -B "$kit/patch_host.py" "$@" ;;
  activate)
    shift
    confirm_target_still_pinned
    verify_pinned_target
    python3 -B "$kit/patch_host.py" begin-start "$@"
    source "$STATE"
    # From here a failed start can have written to the selected original DB.
    # Use the controller's accepted full-source recovery before opening.
    trap preserve_exit EXIT
    policy_once
    activate_release
    check_local_readiness
    python3 -B "$kit/direct_cli.py" boundary "$BACKUP_PATH" open_intent
    OPEN_INTENT=1 MANUAL_PHASE=opening
    save_state
    open_public_admission
    save_state
    check_public_health "$SITE_ORIGIN"
    check_public_health "https://$ADMIN_AUTHORITY"
    check_public_readiness "$SITE_ORIGIN"
    check_public_readiness "https://$ADMIN_AUTHORITY"
    observe_opened_service
    policy_restore
    write_deployment_phase complete
    MANUAL_PHASE=complete
    save_state
    finish_public_admission 0
    python3 -B "$kit/direct_cli.py" terminal "$BACKUP_PATH" "$SOURCE_COMMIT" "$TARGET_COMMIT" "$SNAPSHOT_SHA" "$ARCHIVE_SHA"
    ;;
  *) exit 2 ;;
esac
