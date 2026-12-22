# Two-copy offline upgrade

This Linux operator tool takes one acknowledged stopped-source recovery set and prepares an audit database and a conversion database. The operator can run the source audit concurrently with a single explicit conversion. The installer consumes one authorization after the full source audit, conversion, separate two-site boot and independent receiver have succeeded.

## Inputs

Use Python 3.11 or later, a native private filesystem with working file locks and fsync, the reviewed Linux release binaries, and a SQLite build capable of reading the application's schema. When the distribution SQLite reports an argument limit while parsing application triggers, use the reviewed maintenance SQLite library with Python. Apply CPU, memory, temporary-space and wall-time budgets to these jobs according to the measured release plan. Size for two source databases, conversion sidecars, a compressed candidate and a temporary additional startup copy. Reserve capacity on the receiving host for its package and the chosen installation and recovery route.

The source is a direct-source custody directory. Its name equals the snapshot ID. It contains `source.tar.gz`, `context.json`, `source.sealed.json`, `source.emitted.json` and `source.local-custody.json`. Obtain the SHA-256 of the last file from the successful authenticated custody acknowledgement. A preseeded source uses the same completed recovery set. Keep this directory and the stopped original available. For a Windows custody store mounted in WSL, verify its Windows ACL through the custody workflow. Working copies belong on private Linux storage.

Set the shell variables below from the current release handoff. Use absolute paths. `TARGET`, `CONVERTER_SHA` and `SERVER_SHA` must come from the approved build record. The operator controls the work and receive directories and the authenticated SSH endpoint. Keep the tools and binaries outside those directories.

```bash
set -euo pipefail
umask 077
tool=/opt/nonbiri-tools/dual-upgrade/dual_upgrade.py
private=/var/lib/nonbiri-upgrades
install -d -m 0700 "$private"
job="$private/$SNAPSHOT"
op() { python3 -B "$tool" "$@"; }
sha() { sha256sum "$1" | cut -d' ' -f1; }

op prepare "$job" --custody "$CUSTODY" --custody-sha "$CUSTODY_SHA" \
  --target-commit "$TARGET" --converter "$CONVERTER" --converter-sha "$CONVERTER_SHA" \
  --server "$SERVER" --server-sha "$SERVER_SHA"
```

Prepare requires a new job directory. It matches the source to the converter's registered commit, schema and manifest and checks the target descriptors of both release binaries. It streams the complete archive once, checks compressed and per-member hashes, source ownership and modes, exact member inventory and custody metadata. Only database, sidecar and configuration members enter each private work directory. The old release remains in the complete original archive. Successful preparation publishes `job.json` last. It carries a fresh job ID even if another rehearsal used the same snapshot.

### Reuse copies from a streaming receiver

By default, use the complete archive as above. A trusted receiver that checks
the archive while the stopped service is sending it can write the two working
copies at the same time. This saves one full decompression during maintenance.
The receiver must verify the compressed stream, original manifest, permissions,
exact member list and all member digests. It must write the same verified bytes
to two separate files for each database, sidecar and configuration member.
Keep the full recovery set and its independent on-disk verification.

Use a new private sibling of the intended job. Within it, write the copies
under `audit/` and `convert/`, retaining the `database/` and `config/`
subdirectories. Flush and sync the files and directories. After verification,
the receiver can use `source.pair_record(pair, context, receipt)` and
`common.publish(pair / "pair.json", record)`. The receipt fields needed here
are `context_sha256`, `archive_sha256` and `archive_bytes`. Retain the SHA-256
of this record as a separate trusted output of that verification.

Wait for the complete custody acknowledgement. Then add
`--verified-pair "$PAIR" --pair-sha "$PAIR_SHA"` to the prepare command.
Use the digest from the receiver. Recreating a record from unverified files
would lose the evidence that the receiver checked their contents. Prepare
compares the receipt, manifest and both sets of file identities, then renames
the staging directory to the new job. Only a completed `job.json` can be used
in the following steps. If the copies changed or staging was interrupted,
keep the original recovery set and prepare a new job from it without these
two options.

## Run the two branches

Run these commands in separate supervised shells or units using the same job. Each command waits for its own child. Allow both final exits to be collected. For v1.6.2, use resumable source audit mode with the reviewed converter that implements that option. The ordinary `check` runs the converter's complete check without resumable receipts.

```bash
op check "$job" --resume-audit --timeout 110m
```

```bash
op apply "$job" --timeout 45m
op seal "$job"
```

Inspect `check.log` and `apply.log` privately for converter progress. Each successful branch preserves its actual JSON stdout and an exit receipt. A recorded success is idempotent. Only the explicit apply command can invoke conversion. A source failure blocks installation even if conversion has already produced a candidate.

Seal normalizes a closed WAL if needed, refuses a hot rollback journal, checks the standalone target schema, protects the raw database, and checks both the compressed and expanded SHA-256 and length. The normalized database stays under `convert/database/`. Never start a service on either prepared database. The package is `candidate.db.gz` and the seal is `candidate.json`.

### Reclaim unused space on the target

If the rehearsal shows enough savings to justify the extra time and disk space, replace the first `op seal` above with the following command. The values shown are the defaults. Use the second command at any time to see file sizes and the last stage observed. Status alone cannot confirm success.

```bash
op seal "$job" --compact --timeout-seconds 1800 --reserve-bytes 1073741824
op seal "$job" --status
```

`--compact` runs SQLite `VACUUM INTO` on the upgrade host. Budget for both prepared databases, a third database in the job directory, the gzip package and temporary sort files. Before copying, the tool requires space for all pages outside the freelist plus the reserve. It samples free space during the copy and checks the reserve while packing. The timeout covers copying, hashing and verification of the database. Allow additional time for gzip and readback.

The tool checks SQLite and application identity, schema, sequences, `quick_check` and the mapping from implicit row numbers to business keys in seven tables. It records both database hashes and the conversion receipts in `compact.json`. The candidate seal binds this evidence to the package. After sealing, the temporary copy is released for the separate boot test. Keep the two most recent independent recovery sets.

After an interruption, stop the previous job process before retrying the same command. A verified copy can be reused. An incomplete copy is rebuilt. If space runs low or a check fails before `candidate.json` is published, inspect the error and use `op seal "$job"` to pack the unchanged normalized database. A sealed job cannot switch candidates. The audit, boot, receive and authorization steps apply to both choices.

## Boot and receive

The startup verifier inflates a separate database, uses its own private network namespace, supplies temporary local administrator and OAuth configuration, waits for the user and administrator hosts' actual `/readyz` responses, stops the server cleanly, and removes the running copy. Boot and transfer may run in parallel. Run the boot command as the owner of the private job. This example uses a root-owned job and systemd. Include the maintenance library environment if the host needs it.

```bash
systemd-run --quiet --wait --collect --pipe -p PrivateNetwork=yes -p PrivateTmp=yes \
  -p UMask=0077 -p LimitCORE=0 -p KillMode=control-group \
  /usr/bin/python3 -B "$tool" boot "$job"
```

On the receiver, install the same scripts and create a new private directory for this job. The source stays stopped and intact. The following example runs from the sending host, with `RECEIVER` a trusted SSH alias and the sample constant paths owned by the receiver. The remote path suffix below is the tool's generated lowercase hexadecimal ID. The remote shell must propagate the Python exit status.

```bash
id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["binding"]["job"])' "$job/job.json")
[[ "$id" =~ ^[0-9a-f]{32}$ ]]
remote="/var/lib/nonbiri-return/$id"
remote_tool=/opt/nonbiri-tools/dual-upgrade/dual_upgrade.py
ssh_opts=(-o BatchMode=yes -o StrictHostKeyChecking=yes)
ssh "${ssh_opts[@]}" "$RECEIVER" "umask 077 && mkdir -p -m 0700 '$remote'"
scp "${ssh_opts[@]}" "$job/candidate.json" "$RECEIVER:$remote/candidate.json"
csha=$(sha "$job/candidate.json")
ssh "${ssh_opts[@]}" "$RECEIVER" \
  "python3 -B '$remote_tool' receive '$remote' --candidate '$remote/candidate.json' --candidate-sha '$csha'" \
  < "$job/candidate.db.gz"
rsha=$(ssh "${ssh_opts[@]}" "$RECEIVER" "sha256sum '$remote/received.json'" | cut -d' ' -f1)
scp "${ssh_opts[@]}" "$RECEIVER:$remote/received.json" "$job/returned-receipt.json"
op authorize "$job" --received "$job/returned-receipt.json" --received-sha "$rsha"
```

Receive checks the wire stream and rereads the stored package before publishing `received.json`. An interrupted partial transfer restarts from the beginning at the same receiver. A completed receiver can be reverified without uploading the large package again by running its same command with stdin from `/dev/null`. A mismatched job needs its own receiver directory.

### Keep the original on a small database volume

Use the actual lengths from `candidate.json`. Measure free space **after** staging the new executable and while the original is still present. Leave room for the operator's reserve, sidecars and unrelated growth.

| Receiver option | Extra database files at the receiver | Use when |
| --- | --- | --- |
| Default | `gzip_bytes` during transfer, plus `raw_bytes` at installation | The host uses the normal compressed installer. Check installation and full restore space separately before deciding whether to release the source. |
| `--expand-in DIR` | `gzip_bytes` and `raw_bytes` together | The compressed package should be reusable on the receiver. It can be on a different volume. |
| `--expand-in DIR --expanded-only` | `raw_bytes` plus small receipts | The expanded file fits on the database volume alongside the original. Keep the sealed gzip on the upgrade host. |

Direct adoption of either expanded file requires the [same-volume installer](../upgrade-route/README.md) with `register --strategy keep`. Use `extend_host.py` with the reviewed dual-upgrade host kit for this release. Use a fresh owner-only parent on the actual database volume, separate from the live database, receiver, controller stage and recovery directories. For example, run the following on the receiving host with the authenticated candidate stream on stdin. This replaces the default `receive` command.

~~~bash
python3 -B "$remote_tool" receive "$remote" --candidate "$remote/candidate.json" \
  --candidate-sha "$csha" --expand-in "$staging_parent" --expanded-only \
  --reserve-bytes "$reserve_bytes"
~~~

The receiver verifies both lengths and hashes in transit, syncs the unstarted database and verifies its on-disk digest. The receipt identifies the exact inode. An interrupted stream needs the same upload again. A complete verified rename can finish the receipt without another upload. An interrupted installation after the rename rechecks the staged bytes. The old database stays in the controller's original directory until the normal recovery boundary.

Continue with the same returned receipt, `authorize` and conversion result handoff. The enhanced installer supplies `admit --keep-expanded` with the verified path under its deployment lock. It refuses `release` for an expanded-only job. Keep the upgrade host's package available for another transfer or for the next baseline. Use a new receiver if you switch modes. Neither path replaces either of the two independent complete recovery sets.

## Gate the installer

Move the resulting authorization over the authenticated channel. When preparation succeeds, register its generated job ID in the current closed-source deployment controller. At installation the controller supplies this active job ID, its accepted custody SHA and its reviewed authorization SHA. A superseded job for the same source must stay blocked. Run `admit` under that controller's deployment lock immediately before releasing the old source or installing. In the default compressed route the command checks the authorization, the local received file's device, inode, size and timestamps, the current custody identity and candidate seal. On success it prints the accepted candidate declaration SHA-256 and exits zero.

```bash
asha=$(sha "$job/authorization.json")
scp "${ssh_opts[@]}" "$job/authorization.json" "$RECEIVER:$remote/authorization.json"
# On the receiver, using its current closed-source controller's values:
python3 -B "$remote_tool" admit "$remote" --authorization "$remote/authorization.json" \
  --authorization-sha "$asha" --job-id "$ACTIVE_UPGRADE_JOB" --custody-sha "$ACCEPTED_CUSTODY_SHA"
```

For the default route pass the accepted `candidate.json`, package and actual `apply-stdout.json` to the current release's installer. The installer must keep the service closed, verify both hashes and lengths while expanding into its own private temporary file, restore the source database owner and mode, fsync and atomically publish the target. Retain the original source and complete recovery set until the release controller's approved release point. Activation, reopening, post-open observation and retirement belong to the release controller.

## Recovery points

| Observation | Operator action |
| --- | --- |
| Prepare interrupted before `job.json` | Keep the acknowledged archive. Check free space and retire only the incomplete private preparation before preparing the same source again. |
| Check interrupted or busy | Inspect the owning unit and its children. Once stopped, run check again. Resumable mode verifies complete signed substeps against the same main DB, WAL, configuration, custody seal, key and converter. |
| Apply intent exists without successful `apply.json` | Preserve work files and logs. An interrupted caller may leave a converter holding the lock. Inspect the unit and actual exit. Treat a possible committed transition as unresolved. Keep the original old service recoverable; do not repeat conversion or infer success from target schema alone. |
| Apply completed, compression interrupted | Re-run seal on the same job. It reuses the sealed target and rebuilds an incomplete package. If interruption changed the DB or its sidecars during normalization before the normalized receipt was durable, the tool stops for reconciliation. |
| Boot or receive interrupted | Keep the sealed candidate. Inspect the previous unit and private scratch, rerun that branch when its child has stopped, then obtain the current receiver receipt. |
| Audit or join failed, old source still available | Preserve evidence and end the attempted installation. Use the site's source recovery or old-version restart procedure while still fenced, then verify both sites. |
| Target has been used or reopening has begun | Retain subsequent writes and recover under the live release controller's state. |

## Small end-to-end rehearsal

Run `python3 -B -m unittest -v test_compaction test_receive` in this directory for synthetic file and restart tests. Add `--compact` to the following rehearsal to run the full handoff with a compacted candidate.

`smoke.py` creates an isolated synthetic v1.6.1 source with its real service and a nonempty WAL, invokes the real converter and target server, and restores the old service from the original archive. It tests interrupted conversion, lock exclusion, source audit failure after a successful conversion, mixed job receipts, partial transport, delayed boot and receiver-side mutation. Use a Linux v1.6.1 server for `OLD_SERVER` and Linux v1.6.2 builds for `SERVER` and `CONVERTER`. The old service must report schema 65 and the new pair must agree on schema 66. These probes can use stub frontend assets. Verify the actual release assets separately.

Run in a supervised private network and temp namespace with Python linked to a compatible SQLite. Full distribution binaries require more time and space for the copies. Adjust the resource limits to fit the rehearsal host.

```bash
systemd-run --quiet --pipe --wait --collect -p PrivateNetwork=yes -p PrivateTmp=yes \
  -p MemoryMax=3300M -p MemorySwapMax=0 -p CPUQuota=185% -p RuntimeMaxSec=3600s \
  /usr/bin/python3 -B /opt/nonbiri-tools/dual-upgrade/smoke.py \
  --old "$OLD_SERVER" --server "$SERVER" --converter "$CONVERTER" --resume-audit
```
