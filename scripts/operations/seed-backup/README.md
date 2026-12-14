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

In the default coarse mode the receiver uploads the seed's block signatures. The sender independently runs the kit's complete canonical tar/pigz emission to a digest sink, retaining its normal emission receipt. A second sequential read produces a gzip stream of copy/literal blocks, final WAL and SHM if present, environment, master key, unit, previous release and metadata. The receiver reconstructs the exact archive with the same compressor. A shortened main file ends at its final length. Omitted final sidecars are absent from the package.

After the sender/transport exits successfully, both archive sizes and digests must match. The kit reads the whole archive, verifies gzip, tar members, release binding, file permissions/ownership in the manifest and all contents. A separate SHA-256 pass reads the fsynced compressed file from disk. A verified attempt is published under the requested snapshot name. Its printed receipt hash belongs to `source.local-custody.json`. Upload that receipt via the existing trusted acceptance path, wait for acceptance for this seal, then run the authorized conversion or cutover.

The canonical tar represents archive members as root-owned restricted files. The kit restores the Linux metadata recorded in the manifest. The receipt also binds `transport.json` through `seed_transport_sha256`. This record retains source-directory uid/gid/mode for the database, previous release and config parents, and separately identifies actual compressed delta-wire bytes and the complete archive. Retain it with the receipt. When rebuilding a host, provision the recorded directories with the required ownership/modes and recheck the release directory after installation. Reuse the release kit's restore procedure and its gates for failed/live destinations.

## Selecting the wire protocol

The receiver explicitly selects one protocol. The sender echoes its identity and the stopped context. A peer that cannot speak the selected protocol fails the attempt. Start a fresh receive to choose a different mode. All modes produce the release kit's original gzip/tar and complete the same member, disk and custody checks.

| Receive option | Receiver prerequisites | Wire traffic and work |
| --- | --- | --- |
| `--transfer full` | The stopped context digest and matching release kit. Omit `--seed-dir`. | The release kit streams its canonical archive once, with length frames up to 1 MiB and its final emission receipt. The receiver writes these exact compressed bytes. |
| `--transfer coarse` (default) | A prepared v1 seed. | One SHA-256 per 256 KiB block goes upstream. Changed coarse blocks and final non-database members go downstream. This interoperates with the original v1 sender and receiver. |
| `--transfer pages` | The same v1 seed, a duplex channel, and `page_delta.py` beside the updated `seed.py` on both hosts. | Within each 64 MiB final-file window the sender asks for 4 KiB SHA-256 signatures only inside changed, overlapping 256 KiB blocks. The receiver calculates those signatures against its private seed. Growth outside the seed goes downstream directly. |

Use `--seed-sha256 "$selected_baseline_digest"` on delta receives to fix the baseline selected by the controller. Truncation uses the final sealed length. The last WAL, SHM, secrets, config, release and unit always come from that seal. The page protocol reads the complete stopped members for the original canonical emission and once more for the delta; its negotiation window avoids a third source scan. Each window with a changed overlapping block can add a round trip. A fully changed 64 MiB window can upload 512 KiB of leaf signatures. The sender buffers one window plus stream/Python overhead. Neither baseline directory nor recovery format needs conversion.

Select the mode on the custody host; the approved stopped sender command stays the same.

```sh
python3 seed.py receive --transfer pages --seed-dir "$private/seed" \
  --seed-sha256 "$selected_baseline_digest" --directory "$private/$snapshot_id" \
  --custody-tools "$kit" --context-sha256 "$stopped_context_sha" -- "$approved_sender"
```

Here `$approved_sender` names a local executable wrapper for the already approved stopped gate and authenticated SSH command. Shell operators belong inside that wrapper. Use an outer timeout that covers the selected route on both hosts.

## Compare complete transfers on an isolated stopped source

The comparison uses a fresh private working directory and one context. Each route has its own copy of the small seal records and its own receipt. The original stopped members and their seal remain available. Two independently paced OS pipes carry the request, signatures, response payload, receipt upload and acknowledgement. Rates measure application bytes after compression in each direction. Local pipe scheduling does not simulate WAN latency, SSH encryption or TCP headers.

```sh
python3 -B compare_transfer.py --custody-tools "$kit" --seal "$sealed" \
  --context-sha256 "$stopped_context_sha" --seed-dir "$private/seed" \
  --seed-sha256 "$selected_baseline_digest" --work-dir "$private/new-comparison" \
  --modes full coarse pages --up-bytes-per-second 2097152 \
  --down-bytes-per-second 10485760 --reserve-bytes 1073741824 \
  --discard-measured-files
```

Use zero for an unlimited direction. Supply a measured `--seal-seconds` to include stop-to-seal in the reported total. With a freshly authorized rehearsal source, measure its stopped gate and actual sealing independently. Optional `--restore-check` accepts a private JSON file such as `{"query":"SELECT COUNT(*) FROM example WHERE value=?","parameters":["last WAL transaction"],"expected_row":[1]}`. The driver compares the one expected row without printing query results.

For every mode the driver reconstructs and acknowledges custody, extracts the complete archive to a separate directory, restores numeric ownership/modes, verifies every restored digest from disk and runs the optional query against the restored database and its final sidecars. Sources with config/key/unit in different directories retain that parent topology. The generated trial uses the same directory metadata captured with the transfer. The driver records timings in each mode's `measurement.json`; verify the requested mode set has completed before comparing. `--discard-measured-files` releases only that mode's generated archive and restored bytes after its measurement is durable. It keeps the metadata under `retired-receipt`; no copy is published as a deployment backup. Without this option the three archives and three expanded restoration directories remain available for examination.

Allow one complete compressed archive plus one expanded restore workspace and free reserve **in addition** to the existing source and baseline when discarding between modes. A production controller performs its own final ACK under its actual stopped gate and separately measures installation, startup and opening. The comparison reports signed custody wall time and isolated restore wall time independently.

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

## Move verified Linux custody to a Windows recovery volume

Use `relocate_custody.py` with private, trusted copies of the matching release kit at both ends. The retained Linux bundle supplies its verified archive, context, seal, emission, receipt and transport record. Obtain the expected context SHA-256, archive SHA-256 and Linux receipt SHA-256 from the trusted controller. If the prior receipt omits its transport hash, supply a separate trusted `--linux-transport-sha256` at both ends.

On Windows, prepare a trusted JSON policy with the absolute paths `inventory`, `destination_parent`, `acl_script` and SHA-256 `acl_sha256`. The destination parent must already exist within the inventory. The script must check the actual owner, private inheritable DACL and every ancestor for reparse points, and fail nonzero for an unsafe path. Pin the policy SHA-256 independently. The reviewed checker runs under native Windows PowerShell. The new directory name must match the release's actual snapshot ID.

Run native Windows Python with `receive-windows --custody-tools WIN_KIT --policy POLICY --policy-sha256 P --snapshot SNAP --context-sha256 C --archive-sha256 H --receipt-sha256 L -- EXPORTER ...`. The exporter is a binary-safe command that runs `relocate_custody.py export-linux --custody-tools LINUX_KIT --directory VERIFIED_BUNDLE --receipt-sha256 L` on the trusted Linux endpoint. Use a binary process pipe. PowerShell text pipelines can alter the bytes.

The receiver validates the original release records and the transport hash. It fsyncs the compressed archive, checks EOF and the real exporter exit, and reopens the Windows file for a full SHA-256. Identical verified compressed bytes allow the existing member audit to be reused. The release kit issues a new local receipt bound to the actual Windows file identity. This receipt additionally binds the policy, storage directory and path, original Linux proof, and new transport record. A completed private staging directory is published with a write-through, no-replace rename. On ordinary failures the private partial is removed. After a forced process kill, identify the particular interrupted staging directory before removing it. The sealed Linux source and previously acknowledged jobs stay unchanged. Allow one compressed archive plus the configured free-space reserve on Windows.

Keep the returned Windows receipt SHA-256 `W` in the trusted record. Reopen with `emit-windows`, using the same Windows policy and pins and adding `--windows-receipt-sha256 W`. Its `--part` options are:

- `verify` checks storage, records, ACLs and rereads the full Windows archive.
- `receipt` streams the new receipt. Pipe it to `stage-receipt-linux --custody-tools LINUX_KIT --directory JOB --context-sha256 C --archive-sha256 H --policy-sha256 P --windows-receipt-sha256 W`. This prepares a private upload on an unacknowledged job. Run the release controller's normal fenced acceptance and verification under its deployment lock. Never replace an accepted receipt.
- `archive` streams exactly the original compressed archive, with no envelope, for the release kit's ordinary restore pipeline.
- `recovery` streams the bound transport metadata and original archive to `restore-linux --custody-tools LINUX_KIT --directory JOB --context-sha256 C --archive-sha256 H --policy-sha256 P --windows-receipt-sha256 W --restore-dir NEW`. This requires the Windows ACK and the seed receiver's authenticated directory metadata. It verifies all members, installs into a fresh private Linux recovery root and publishes only a complete restoration. Optionally add the benchmark's `--restore-check` to check a committed row. The restored image can be opened only after both producer and receiver have exited successfully.

Use a different, explicitly approved parent and corresponding policy for an independent second custody location of the same snapshot. Perform a fresh receive there and retain its own receipt. A copied receipt, a hard link, or a junction cannot authorize a second location. For deployments that never produced parent-directory metadata, use the release kit's original supported restore procedures. A matching large-file digest cannot reconstruct missing metadata.
