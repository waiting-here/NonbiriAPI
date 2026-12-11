# Preposition a direct-source recovery archive

This Linux helper moves the database baseline to the custody host while the service is available. During maintenance it reads the final stopped source, transfers database blocks that differ at the same offset, and sends every other final member in full. The custody host builds a standalone `source.tar.gz` and issues the release kit's local custody receipt. The source controller still accepts the receipt under its deployment lock before entering `backup_ready`.

Both hosts need Python 3.11+ and the reviewed **same release-specific direct-source kit**. Supply its directory with `--custody-tools`. The kit provides `compressed_snapshot.py`, `direct_source.py`, the pinned `pigz_stream.py` compressor and their release-specific dependencies. It defines the permitted members, schema identities, archive layout, file metadata, compression options and restoration checks. Choose the final approved Linux custody volume before receiving. The receipt binds the file identity on that volume. A later copy to a different filesystem needs the storage protocol's verified relocation and a corresponding custody binding. A Windows ACL inventory accessed through WSL needs its own receiver/storage qualification. The controller owns the stopped-service check, admission fence, deployment lock and explicit conversion. These commands run as Linux root in canonical root:root 0700 storage directories. New files use mode 0600.

## Before maintenance

Use a static copy from a previously accepted stopped backup or an authorized consistent snapshot. Obtain its database SHA-256 from its trusted inventory. The baseline is an optimization and can represent an earlier point in time. Never point this command at an active SQLite file. Prepare on local storage, including when the baseline is already available there.

```sh
python3 seed.py prepare --database "$immutable_db" --sha256 "$baseline_sha" --seed-dir "$private/seed"
```

To preposition from another host, stream the same immutable database over the approved authenticated transport. The remote read command must produce only database bytes. Check both exits before scheduling the maintenance.

```sh
set -o pipefail
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes "$source_host" "$read_snapshot_db" |
  python3 seed.py prepare --database - --sha256 "$baseline_sha" --seed-dir "$private/seed"
```

The published seed contains one database, one 32-byte SHA-256 per 256 KiB block and their identity record. The trusted digest must match before publication. When taking an online snapshot, measure acquisition time, application write latency and WAL peak independently. Reading an existing stopped copy avoids touching the serving database.

## Final transfer

After drain and stop, create the **new** seal with the current release controller. Obtain the expected snapshot ID and SHA-256 of its canonical `context.json` from that controller. Its canonical context includes the source and target identities, final member hashes, lengths, file ownership and modes. Use a fresh destination whose basename is this snapshot ID. A change to the seal calls for the new identity.

The approved remote driver must hold the controller's stopped gate during `send` and provide the binary stdin/stdout channel. Its body executes the equivalent of the following command after checking the gate.

```sh
exec python3 "$seed_tool" send --custody-tools "$release_kit" --directory "$sealed_snapshot"
```

Start the receiver on the custody host. Set a total timeout from the measured budget. Use the existing trusted SSH host/key settings and bound connection failures.

```sh
timeout --kill-after=30s "$window_budget" python3 seed.py receive \
  --seed-dir "$private/seed" --custody-tools "$release_kit" \
  --directory "$private/$snapshot_id" --context-sha256 "$stopped_context_sha" -- \
  ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "$source_host" "$stopped_sender_command"
```

For two local processes use `-- python3 seed.py send --directory "$sealed_snapshot" --custody-tools "$release_kit"` under the same stopped gate. `--reserve-bytes` on prepare/receive reserves free space while writing (default 1 GiB). Budget separately for the service's operating headroom, seed, final compressed archive, retained failure attempts, and any conversion/restore workspaces.

The receiver uploads the seed's block signatures. The sender independently runs the kit's complete canonical tar/pigz emission to a digest sink, retaining its normal emission receipt. A second sequential read produces a gzip stream of copy/literal blocks, final WAL and SHM if present, environment, master key, unit, previous release and metadata. The receiver reconstructs the exact archive with the same compressor. A shortened main file ends at its final length. Omitted final sidecars are absent from the package.

After the sender/transport exits successfully, both archive sizes and digests must match. The kit reads the whole archive, verifies gzip, tar members, release binding, file permissions/ownership in the manifest and all contents. A separate SHA-256 pass reads the fsynced compressed file from disk. A verified attempt is published under the requested snapshot name. Its printed receipt hash belongs to `source.local-custody.json`. Upload that receipt via the existing trusted acceptance path, wait for acceptance for this seal, then run the authorized conversion or cutover.

The canonical tar represents archive members as root-owned restricted files. The kit restores the Linux metadata recorded in the manifest. The receipt also binds `transport.json` through `seed_transport_sha256`. This record retains source-directory uid/gid/mode for the database, previous release and config parents, and separately identifies actual compressed delta-wire bytes and the complete archive. Retain it with the receipt. When rebuilding a host, provision the recorded directories with the required ownership/modes and recheck the release directory after installation. Reuse the release kit's restore procedure and its gates for failed/live destinations.

## Interruption and verification

A failed attempt stays in the printed private attempt directory. The original seed, stopped source and published custody directories stay intact. If `transport.json` was durably recorded after successful transport, verification can continue offline with the trusted context digest.

```sh
python3 seed.py verify --attempt "$attempt_snapshot" --custody-tools "$release_kit" \
  --context-sha256 "$stopped_context_sha"
```

An incomplete transport or damaged archive needs a fresh receive from the same unchanged seal. A changed source needs a new stopped seal and destination. Review partials and reclaim their space after preserving required evidence. Verification locks the attempt and refuses a conflicting published destination. Only the published package and an accepted receipt may advance the controller.

## Maintenance budget and qualification

Keep the full stopped custody gate for this deployment. Substitute the delta **transfer** after a rehearsal of this release's actual kit, restored package, stopped gate and authenticated transport. Compare end-to-end elapsed time on a representative source with the approved full transfer. Include the seed acquisition's online impact, final churn, both directions' bandwidth and both hosts' I/O and compression capacity.

In addition to the controller's original sealing/hash pass, the sender reads the final members once for the independent canonical emission and again for the delta. The receiver fully hashes its local seed, reads reusable blocks to rebuild the full archive, then reads the compressed file twice for member verification and disk digest. Its temporary archive becomes the published file by rename. There is no second mutable full database at either endpoint in this transport. A highly rewritten database can favor the existing full-stream route.

The receiver reports the complete archive size, compressed delta bytes, changed main-file bytes, and timings for seed hash, sender emission, delta generation, overall reconstruction, member audit and disk reread. Sender delta timing includes backpressure from the peer. Time the original seal, baseline provisioning and final receipt acceptance separately. A small warm-cache fixture cannot establish a production window.

Run the integration fixture on Linux against the matching kit's service schema descriptors and archive kind.

```sh
python3 -B test_seed.py --custody-tools "$release_kit" --source-schema "$source_schema" \
  --target-schema "$target_schema" --kind "$archive_kind"
```

It creates only synthetic temporary files. It exercises final growth and shrinkage, changed old blocks, WAL-only commits, rotated configuration/key and original numeric permissions, missing members, a changed seal, damaged seed, interrupted and nonzero transport, valid compressed bytes carrying wrong contents, truncated on-disk archives and offline verification restart. It accepts the real local receipt and restores the final WAL transaction using the supplied release kit.
