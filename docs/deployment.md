# VPS deployment with systemd

Deploy one Linux/amd64 instance behind a TLS reverse proxy. Keep its SQLite
database on local storage. The commands below assume Ubuntu and the sample
paths. Adapt the service account, paths and hostnames for your server.

| Starting point | Procedure |
| --- | --- |
| First install | [Prepare the host](#prepare-the-host), [build](#build-a-release-binary), [install the unit](#example-systemd-unit), [configure the proxy](#reverse-proxy-requirements) and [test sign-in](first-run-setup.md#7-first-boot-smoke-test). |
| Upgrade | [Identify the database](#database-compatibility-and-version-changes), then use the [deployment procedure](#manual-deployment-procedure). Prepare the new build before closing access. |
| Restore | Keep the [matching recovery set](#backup-and-restore-test) and check the [deployment state](database-upgrades.md#recovery-after-an-interruption) before restoring it. |
| Change a setting | Check whether it takes effect [online or at startup](configuration.md). See [image activity operations](image-activity.md) for that feature. |

## Recommended layout

```text
/etc/nonbiriapi/admin.env       # 0640, root:nonbiriapi (secret-bearing; dedicated group only)
/etc/nonbiriapi/master.key      # 0600, nonbiriapi:nonbiriapi
/opt/nonbiriapi/releases/<ver>/nonbiriapi
/opt/nonbiriapi/current          # symlink to the active release directory
/var/lib/nonbiriapi/nonbiriapi.db
/var/backups/nonbiriapi/
```

Use a dedicated system user such as `nonbiriapi`. The service only needs to read its environment/key files and write its database directory.

## Prepare the host

Follow [first-run setup](first-run-setup.md) once for the service user,
database directory, private environment file, master key and Discord application.
If a database already exists, preserve its original key. Create the release and
backup directories separately.

```sh
sudo install -d -o root -g root -m 0755 /opt/nonbiriapi/releases
sudo install -d -o root -g root -m 0750 /var/backups/nonbiriapi
```

In the sample layout, set `NONBIRI_DB_PATH=/var/lib/nonbiriapi/nonbiriapi.db`
and `NONBIRI_MASTER_KEY_FILE=/etc/nonbiriapi/master.key`. Keep the listener on
loopback when a reverse proxy runs on the same host.

For a manual launch outside the example systemd unit, the application enforces owner-only access to the database directory and files. It resolves the database directory to an absolute path and verifies that the current account owns it with no group/other access. Existing database/WAL/SHM paths must already be owner-owned regular non-symlink files with mode `0600`; a permissive, wrong-owner, substituted, or non-regular source is rejected without chmod, creation, removal, or SQLite recovery. Fresh files are created as `0600`, and later SQLite sidecars inherit that owner-only mode. Setting `umask 077` remains useful defense in depth but is not the sole protection.

## Build a release binary

Build on a controlled Linux/amd64 host or in a clean checkout that produces that exact target. The race gate requires a working C compiler for Go's race detector; the final production build remains `CGO_ENABLED=0`.

```sh
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run build
scripts/check-go.sh
scripts/race-check.sh
CGO_ENABLED=0 go build -buildvcs=true -tags dist -trimpath -o nonbiriapi .
```

The `dist` build tag is required for the real frontend. An untagged binary contains development placeholder pages. Verify the output before installation with `go version -m ./nonbiriapi` and a temporary configuration/database.

On the build host, record the exact commit with `git rev-parse --verify HEAD`.
Transfer the verified binary and commit ID to the target. In the installation
shell, set `version` to that ID, then install in a new release directory.

```sh
release=/opt/nonbiriapi/releases/${version:?Set version to the verified commit ID}
sudo mkdir -m 0755 "$release" &&
  sudo install -o root -g root -m 0755 nonbiriapi "$release/nonbiriapi"
```

On a new installation, point `current` at that directory now. For an upgrade,
switch only at [deployment step 5](#manual-deployment-procedure), after a
successful conversion if one is needed.

```sh
sudo ln -sfn "$release" /opt/nonbiriapi/current.next
sudo mv -Tf /opt/nonbiriapi/current.next /opt/nonbiriapi/current
```

On the intended Ubuntu target, `mv -T` replaces the symlink itself rather than following it; creating the temporary link and renaming it avoids an unlink/create gap.

Keep at least one previous release directory until the new release has passed its health and functional checks.

## Example systemd unit

Copy [deploy/nonbiriapi.service.example](../deploy/nonbiriapi.service.example) to `/etc/systemd/system/nonbiriapi.service`, review every path and hardening option, then run:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now nonbiriapi.service
sudo systemctl status nonbiriapi.service
sudo journalctl -u nonbiriapi.service -n 100 --no-pager
```

The service account needs read access to its environment and key, permission
to execute the binary, and write access to the database directory.
Keep systemd's `TimeoutStopSec` longer than `NONBIRI_SHUTDOWN_TIMEOUT_SECONDS`
so the process can finish shutdown. The sample allows 45 seconds for the
default 30-second budget. Increase the unit timeout if you raise that budget.

`NONBIRI_STARTUP_TIMEOUT_SECONDS` defaults to `300` and accepts whole integer seconds from `30` through `1800`; it is one total budget for configuration, validation, database recovery, application initialization, and listener binding. `NONBIRI_SHUTDOWN_TIMEOUT_SECONDS` defaults to `30` and accepts whole integer seconds from `5` through `120`; it is one total graceful-shutdown budget, and expiration causes a nonzero process exit. See [configuration.md](configuration.md#startup-environment) for the full environment reference. Opening the database alone does not mean the application is ready.

The anonymous `GET /readyz` returns HTTP 200 with `{"status":"ready"}` only when fully initialized and the listener is bound and serving. During shutdown or after a critical worker fails, it returns HTTP 503 with `{"status":"not_ready"}`. Before initialization and listener binding, requests may be unreachable. `/healthz` reports liveness only.

## Reverse proxy requirements

Configure the public user host and the separate admin host in DNS and TLS. The proxy should:

- forward the original Host and the correct HTTPS scheme;
- be the only source included in `NONBIRI_TRUSTED_PROXY_CIDRS`;
- preserve long-lived SSE responses without imposing a shorter buffering or idle timeout than the application contract;
- apply both per-client and global rate limits to the unauthenticated
  `/api/auth/discord/start` route and to the session-gated
  `/api/auth/elevate` route; OAuth states expire after ten minutes and the shared
  in-process pending-state store holds at most 4096 live entries. Each flow can
  occupy at most 3840 entries, leaving capacity for 256 entries of the other flow.
  This reservation prevents one flow from filling the entire store; distributed
  login-start floods still require proxy admission control. Test chosen limits
  without weakening callback availability.
  The application additionally enforces an in-process per-client-IP admission
  throttle on both routes as a second layer (configurable at runtime via the
  `oauth_start_rate_limit` / `oauth_start_rate_window_seconds` /
  `oauth_start_rate_penalty_seconds` site_config keys; setting
  `oauth_start_rate_limit=0` disables it and falls back to the proxy limit
  alone). The proxy limit remains the outer boundary either way;
- restrict the admin host independently where possible;
- avoid logging `Authorization`, cookies, request bodies, or upstream credentials.

Before a forwarded response is returned to a caller, the application scans it for the exact
upstream credential and explicitly sensitive request-adaptation values sent in the same request, both as literal wire
bytes and across decoded JSON / SSE string fragments, and truncates the response if that
credential reappears. This response guard is a defense-in-depth layer, not a general
data-loss-prevention filter: it matches those exact known values, so it does not detect
an encoded, truncated, or otherwise transformed key, and it does not detect arbitrary other
sensitive data an upstream may return. Treat each caller key as a sensitive credential and
protect it at the proxy, storage, and logging boundary; the guard is one layer, not a
substitute for choosing trusted upstreams and keeping key material private.

The application accepts forwarding metadata only from configured trusted proxy addresses. An invalid or duplicate `X-Forwarded-For` falls back to the direct peer address, even if another IP header is valid. The application does not use `CF-Connecting-IP` or `True-Client-IP` as an alternative source.

Review upstream operators as a trust boundary. Their reported usage determines actual charges and donation rewards and may exceed the admission reserve; the platform cannot independently verify a provider's token accounting. Public HTTP endpoints remain supported, but send credentials and content without transport encryption. Prefer HTTPS and review any HTTP exception before approving a donated source.

Original-error diagnostics may retain a credential or other private content echoed by an upstream. Administrators and stewards with `logs.unredacted` can read complete authorized saved content. Level-5 log and diagnostic reads require the corresponding grants; without `logs.unredacted`, upstream details redact IPv4 addresses and non-mainstream DNS identifiers. Source IPs and other authorized fields remain visible. Protect the database and its backups accordingly. Ordinary user displays still redact IPv4 addresses. Silent retries before an accepted response can also duplicate provider work when delivery is uncertain. Personal routes default to retries off; charity routes stop retrying as soon as HTTP 200 is received. See the [API contract](api-contract.md) for billing and error behavior.

Source auditing distinguishes a direct peer, a validated forwarded client and a fallback peer. Before using shared-IP findings, verify the complete direct/CDN → Nginx → application chain for both IPv4 and IPv6, including an untrusted client-supplied forwarding header and malformed or duplicate values. A proxy address incorrectly treated as a client can associate many unrelated users. Fallback-quality addresses are excluded from shared-IP findings, but configuration still determines whether a forwarded address is trustworthy. Client headers are self-reported clues and cannot establish the identity of a relay or application.

### Protecting the management entry

Use a separate identity boundary for the administrator host. Protect the DNS/CDN
account and its recovery email with MFA, and keep recovery methods outside the VPS.
Encrypted storage and hidden credential fields limit exposure; an administrator
can still change upstream destinations, so protecting administrator access matters.

For a Cloudflare deployment:

1. Create an Access application for the exact administrator hostname and allow only
   the intended identities. Require [independent MFA](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/independent-mfa/)
   with Windows Hello or a security key. Enroll a recovery authenticator before
   enforcing it. Use a practical session duration, such as 24 hours, and test it
   in a separate browser session. Keep the application's own administrator login.
2. Leave the public user host and model APIs outside this application. For automated
   checks, scope any exception to the anonymous `/healthz` and `/readyz` paths,
   or use a dedicated [service-auth policy](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).
   Do not bypass the whole admin API or treat an Access token as an application session.
3. Restrict origin HTTPS to Cloudflare ranges and use a private, zone-specific
   [Authenticated Origin Pull certificate](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/set-up/zone-level/).
   A shared Cloudflare certificate authenticates Cloudflare traffic but does not
   identify the owning zone. Keep the normal server certificate and Full (strict)
   validation as well. Public HTTP should only redirect or serve an intentionally
   configured certificate challenge; it must not proxy application traffic.
4. Install the private CA at Nginx, enable client-certificate verification in
   optional mode, and confirm the expected certificate arrives on both hosts.
   Then require it. Validate with `nginx -t` before each reload, including the
   deployment helper's loopback health probes; use only a local probe path if
   those probes do not carry the origin-pull certificate. Direct external requests
   and requests without the private client certificate must be rejected.
5. Keep a working SSH recovery session during the change. Verify management login,
   revocation, public pages, CallerKey calls and SSE. If access is lost, restore the
   affected proxy or Access configuration through the recovery channel; a network
   policy failure does not call for restoring an old application database.

Keep SSH key authentication and review listeners against their actual workloads.
An origin address can become known through DNS history or other hosted services;
restrict access independently of whether the address is known. Review optional
systemd restrictions on the target host: local-interface discovery uses netlink
on Linux, so an address-family allowlist must include `AF_NETLINK`.

### Nginx and Cloudflare notes

When Nginx is on the same host, keep the application on loopback and set `NONBIRI_TRUSTED_PROXY_CIDRS=127.0.0.1/32,::1/128`. These are the application's trusted Nginx peers; configure Cloudflare's trusted ranges at Nginx instead.

If Cloudflare proxies the public hosts, configure the Nginx realip module for **both the user and administrator `server` blocks**. Set `set_real_ip_from` using Cloudflare's current official [IPv4 list](https://www.cloudflare.com/ips-v4/) and [IPv6 list](https://www.cloudflare.com/ips-v6/), and use `real_ip_header CF-Connecting-IP`. Both servers can inherit the same settings from `http` or include the same validated configuration. An administrator-only setting leaves the user host recording Cloudflare peers. Preferably firewall public origin TLS ports to those ranges; keep the range configuration current.

`real_ip_recursive` defaults to `off`. Cloudflare's standard `CF-Connecting-IP` contains one address, so recursive search is unnecessary for this setup. Recursion matters when the chosen header contains a chain: `on` selects its last non-trusted address, while `off` selects its last address after the original peer matches `set_real_ip_from`. Choose it according to the actual trusted proxy chain. See the [Nginx realip directives](https://nginx.org/en/docs/http/ngx_http_realip_module.html) and [Cloudflare header semantics](https://developers.cloudflare.com/fundamentals/reference/http-headers/).

After Nginx has validated the direct peer, discard any client-supplied forwarding chain and send one canonical client address to the application. A representative location block is:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Real-IP $remote_addr;

    proxy_buffering off;
    proxy_read_timeout 1200s;
    proxy_send_timeout 1200s;
}
```

Use separate `server` blocks/certificates for user and administrator hosts so the administrator host can have stricter network or identity controls. Adjust the upstream port and timeouts to the actual deployment; test SSE through the complete Cloudflare → Nginx → application path.

Overwrite forwarding headers with the validated `$remote_addr`; do not append a client-supplied chain using `$proxy_add_x_forwarded_for` at this boundary. Validate the Nginx configuration before reload, then check both hosts with IPv4/IPv6 clients and direct requests carrying forged Cloudflare/XFF headers. A direct peer outside the configured Cloudflare ranges must not control the forwarded client address.

The audit address is the network address reported by this trusted path. It does not establish a final device's identity or bypass a visitor's own proxy. Cloudflare Worker subrequests and Pseudo IPv4 can also change the address reported in visitor headers; account for those [documented header behaviors](https://developers.cloudflare.com/fundamentals/reference/http-headers/).

A proxy correction affects new captures. Source records retain the selected address and its quality, without raw `CF-Connecting-IP`, `X-Forwarded-For` or `CF-Ray`. If earlier trusted per-request evidence was not retained, historical visitor addresses cannot be reconstructed from those records. Do not replace them using an account's newer address or approximate time/User-Agent matches.

Model calls allow up to 900 seconds for upstream response headers and 1200 seconds for the whole logical request, including retries and streaming. Keep proxy timeouts at least 1200 seconds. These are application defaults, not editable site settings. Model discovery retains its separate five-minute worker budget.

### Reading the minute aggregates

The process logger emits a `runtime performance` aggregate at INFO once per minute.
Fixed route groups contain completed, active, peak, server-error and cancellation
counts, plus duration p50/p95/p99 and maximum in milliseconds. Percentiles are
histogram bucket upper bounds; `first_response_p95_ms` measures the first final
header/body/flush, not the first model token. The aggregate covers every request
reaching the application, including station-boundary refusals. `http.completed`
is the window's total completed requests, `http.active` is active work at emission,
and `http.peak` is the true simultaneous peak across routes. Do not sum route
peaks. Proxy refusals that never reach the process are outside these counters.
Long streams span windows and complete when their handler returns.
Starting in v1.6.3, read `/api/debug/events` separately from short requests.
It measures the lifetime of the debug stream, including time spent waiting
for events. When comparing totals with v1.6.2, add it back to `/api/other`.
The account stream still uses `/api/events`.

In v1.6.2, `writer_version: 2` adds writer occupancy and the following
breakdowns in `routes`. When comparing releases, group the new routes such
as `/api/gacha/actions` and `/api/rewards/redeem` with their former
`/api/other` bucket.

- For POST `/v1/chat/completions`, `chat.attempted_requests` counts requests
  that entered a connector. `connector_attempts` counts each entry including
  retries. These are counted on completion and do not prove provider receipt.
  `no_status` counts requests that finished without an observed HTTP status.
  Each of 401, 404, 429, 500, 502 and 503 in `chat.responses` has its own `total`. Its parts
  are `platform_before_identity`, `platform_before_attempt`,
  `platform_after_attempt`, `upstream_after_attempt` and `unclassified`.
  Missing or inconsistent evidence stays unclassified. A later stream error
  cannot replace a 200 already sent to the client. The upstream bucket
  identifies the error source in the response envelope. A gateway failure
  can also occur while handling a provider's HTTP 200 response.
  Version 1.6.3 adds 404, 500 and 502. For 404, a model lookup can fail before
  any connector is attempted. A provider can also return 404 after dispatch.
  Check the source and stage before drawing conclusions. Version 1.6.3 also adds
  `chat.recorded_failures`. It counts confirmed request completions for these
  six failure codes. For each code, `same_status`, `after_200`, `other_status` and
  `no_status` partition its `total` by the first HTTP status observed on
  this site. Requests rejected before admission, intermediate attempts and
  pending recovery are excluded. A confirmed 502 sent as HTTP 502 contributes
  to both breakdowns. Never add their totals.
  All remaining 5xx codes share two optional counters in v1.6.3.
  `chat.other_5xx_responses` uses the same source breakdown as `responses`.
  `chat.other_5xx_recorded_failures` uses the delivery breakdown from
  `recorded_failures`. The two status codes must match exactly to count as
  `same_status`. For example, a recorded 524 with a 522 response counts as
  `other_status`. Include these counters when calculating 5xx totals.
- From v1.6.3, POST `/v1/embeddings` and POST `/v1/images/generations` have
  separate `embeddings` and `image_generations` counters. Both use the same
  attempt, response and failure breakdowns as chat. For all three routes,
  `before_attempt_503` groups authenticated platform 503 responses before
  the first connector attempt by a fixed set of error codes. The field
  `canceled_by_elapsed` groups canceled requests by whole elapsed seconds,
  from `0s` through `29s`, then `30s+`. Each group separates `before_attempt`
  and `after_attempt`.
- For each of these three POST routes, `retries` is present when at least
  one completed request entered a connector twice or more. Its `total`
  counts these requests once each. Divide by `attempted_requests` for the
  share of attempted requests that retried. Subtract `attempted_requests`
  from `connector_attempts` for the number of extra entries, which can
  exceed the number of retried requests. `three_or_more` and `four_or_more`
  count requests with at least three and at least four entries, respectively.
  The first HTTP status sent to the caller partitions `total` into
  `status_200`, `status_4xx`, `status_5xx`, `other_status` and `no_status`.
  `retries.upstream_429` and `retries.upstream_503` count retried requests
  whose first non-informational HTTP status was a 429 or 503 attributed to
  the upstream. Each is included in the corresponding `status_4xx` or
  `status_5xx` and `responses.<status>.upstream_after_attempt` totals.
  Subtract the retry count from that upstream total to get responses
  after a single connector entry. A request retried after two upstream
  429s that then succeeds contributes two to `retry_previous_status.status_429`
  and zero to `retries.upstream_429`. A missing retry counter means zero
  in v1.6.3. The number is unknown in older versions.
  `recorded_after_200` counts retried requests with a tracked failure
  confirmed after an initial 200. `canceled` counts retried requests whose
  outer context had ended at handler exit. These flags can overlap.
  A 200 alone cannot confirm successful stream completion.
- On the same routes, `retry_previous_status` counts extra connector entries
  by the preceding attempt's reported upstream status. For example, a
  429 followed by a 503 and then success adds one to `status_429` and one
  to `status_503`. The sum across all buckets equals `connector_attempts`
  minus `attempted_requests`. There are separate buckets for 200, 401,
  403, 404, 429, 500, 502 and 503. Other statuses use `other_4xx`,
  `other_5xx` or `other_status`. Use `no_status` when the previous result
  had no HTTP status. Skipped candidates and waits that end without
  another connector entry contribute nothing. These counts cannot establish
  the cause of a retry, the provider's identity or the final outcome.
- Starting in v1.6.3, the `chat`, `embeddings` and `image_generations`
  sections include `egress_wait` when a request had to wait for outbound
  capacity. Counts belong to the window in which the request completed.
  `requests` counts each affected request once. `waits` counts blocked
  acquisitions across all attempts. Each contributes one to `global_only`,
  `endpoint_only` or `both` according to the limits reached on its first
  check. Further wakeups during that wait do not add counts. `interrupted`
  counts waits that ended on cancellation or timeout. A timed-out attempt
  may still be followed by a successful retry.
  Timing starts on the first block and stops at permit acquisition or
  interruption. Sum the waits for each request before truncating to
  milliseconds. `total_ms` sums those values and `max_request_ms` is the
  largest. `requests_ge_20s` counts requests with at least 20 seconds of
  cumulative waiting. A sub-millisecond wait can contribute zero milliseconds.
  Other work includes authorization, dispatch checks, networking, provider
  processing and settlement. Subtracting these waits from total latency
  cannot isolate provider processing time.
- For chat only, `chat.elapsed_ge_20m` appears in v1.6.3 when at least one
  completed POST took 20 minutes or longer from HTTP handler entry to exit.
  Each request contributes once to `total` in its completion window. The
  first status uses the same five categories as `retries`. `recorded_success`
  counts confirmed logical successes. `recorded_after_200` and `canceled`
  use the definitions above. A late disconnect can overlap with success.
  `attempt_deadline` counts requests with an unsuccessful connector return
  where the execution deadline had expired while the outer request was
  still active. This check runs after any response conversion and before
  attempt settlement. It excludes deadlines reached only during admission,
  retry backoff or settlement. `deadline_with_200` is the subset with an
  initial HTTP 200. Elapsed time alone cannot establish a timeout.
- For embeddings only, `slow_by_elapsed` counts completed requests taking
  at least 20 seconds. The ranges `20s-30s`, `30s-60s`, `60s-120s` and
  `120s+` include their lower bound. Sum their `total` counts to get the
  number of slow requests. Each request counts once, including retries.
  For each range `connector_attempts` counts connector entries and
  `retried_requests` counts requests with more than one entry. The five
  delivery counts `status_200`, `status_4xx`, `status_5xx`, `other_status`
  and `no_status` add up to `total`. They refer to the first non-informational
  status on this site. A handler can fail after sending HTTP 200.
  `before_attempt` counts requests with no connector attempt. `no_status`
  counts those without an observed final HTTP status. `first_response_ge_20s`
  counts requests where the site first issued a final HTTP status at least
  20 seconds after handler entry, including local responses. These flags can
  overlap with `canceled` and `server_errors`. Use `canceled_server_errors`
  for the intersection of those last two counts. In v1.6.3 each range also
  reports `egress_wait_requests` and `egress_wait_ms` when nonzero, using
  the same request and millisecond units as `egress_wait`. Use the range's
  `total` as the denominator for the fraction that waited for capacity.
- On POST `/api/gacha/actions`, `gacha_draws` counts draw requests reaching the
  service with a valid action shape and idempotency key. Each contributes one
  `single.*` or `ten.*` count in the HTTP completion window. `committed` means a
  new draw transaction committed. `replayed` includes expired receipts. Both
  `tickets` (insufficient tickets) and `closed` (pool unavailable) can return
  HTTP 200. `other` includes conflicts and failures. A ten-pull counts once.
  Use only the two committed counts to estimate new draws. Neither a commit
  nor an HTTP 200 proves that the client received the result. Actions other
  than draws, requests rejected before validation and taps that never sent a
  request are outside these counts. Unused buckets are omitted.
- For POST `game.lake-notes`, divide `lake_checkpoints.conflicts` by
  `lake_checkpoints.completed` to measure 409s among saves. Exclude empty
  windows and sum counts before dividing. Each conflict has one entry in
  `reasons` for a reused key with changed input (`receipt`), changed control
  or revision (`changed`), an ended or paused cast (`ended`, `paused`),
  discontinuous input (`input`), progress ahead of the clock (`clock`),
  a replay after control changed (`replay_changed`) or `other`. The 200
  counters `stopped` and `readonly_replays` distinguish first replies from
  retries for read-only, unfinished casts. A conflict alone cannot tell
  whether progress was lost.
- For a request log search phase taking at least 500 ms, `slowest_shape`
  describes the slowest qualifying sample that minute. Its duration is
  `slow_max_ms`. The phase-wide `max_ms` can also include longer operations
  without a search shape, such as an export. Only filter presence and page
  and time-range buckets appear. No filter values are captured.

For both `/admin/api/logs` and `/api/steward/logs`, the pressure monitor
(`/pressure`), diagnostic storage summary (`/diagnostic-capacity`) and
request detail (`/{id}`) have separate timers. Through v1.6.0 the detail
timer included all three. Compare like operations across the same time window.

`db_waits` and `db_wait_ms` are database-pool deltas for the whole process;
`db_in_use` and `db_open` are samples at emission. The same fields are separated
under `db_pools.writer` and `db_pools.reader` as `waits,wait_ms,in_use,open`.
Wait time sums all waiters and can exceed wall time; a fall in writer waiting
must be compared with reader waiting too. Pool sizes remain one and two.

Use `occupancy.hold.<root>` to measure time with a writer connection checked
out, including work outside transactions. The root identifies a known
`operation.<name>`, `retention.<domain>`, `worker.<job>` or
`http.<method>.<route>`. Include `unclassified` when summing hold time.
For a busy root, inspect `occupancy.<phase>.<root>` for `transaction`,
`commit`, `rollback`, `exec`, `rows`, `prepare` or `ping`. These phases
can overlap each other and the hold. Sum only hold rows for occupied time
and compare their `active_ms` with the window length and writer wait time.

`connection.<operation>` measures connection acquisition; `transaction.<operation>`
measures work from begin through commit/rollback and connection return. Fixed
operations include `session`, `personal_models`, `charity_models`,
`charity_capability`, `catalog`, `catalog_check`, `fishing_cleanup`, `donation_expiry`,
`lake_checkpoint`, `lake_mutation`, `lake_profile`, `lake_recovery`,
`lake_retention`, `claim_accept`, `claim_prepare`, `claim_release`,
`claim_attempt`, `claim_complete`, `claim_batch`, `fishing_settle`, `reward_delivery` and
`activities_projection`, `lifecycle_checkpoint`, `legal_hold_expiry` and
`legal_hold_retention`. Transaction timing includes `BeginTx` after pool
acquisition. Fishing settlement returns its connection before publishing events.
Use `catalog` for model list reads and `catalog_check` for the onboarding
check that looks for one usable model. Each operation has its own connection
and transaction timings.
From v1.6.3, compare reader acquisition and transaction times separately for
`fishing_rank_single`, `fishing_rank_recent_single` and `fishing_rank_total`.
`phase.expire.fishing_rank_total` covers the expiry check and any catch-up
before the total board acquires its ranking snapshot. It overlaps any
`fishing_cleanup` transactions it triggers.
Database phases count non-cancellation errors in `failures` and interrupted work
in `canceled`. Game-state transaction timing starts after the writer lock and
decision clock. Background workers use the same observer as requests.

HTTP groups count statuses of 500 or higher and handlers that did not return
normally in `server_errors`. At handler exit, `canceled` counts incoming request
contexts with an error. It includes the `deadlines` subset whose incoming
context expired. Child operations can time out independently. When either
`server_errors` or `canceled` is positive, `canceled_server_errors` counts
requests in both groups. Its presence, even as zero, indicates that both
the overlap and incoming deadlines were measured. Overlap alone cannot
establish which event came first or which status reached the caller. Earlier
versions did not measure the overlap or incoming HTTP deadlines.

`operation.activities_publish`, `operation.lifecycle_recovery` and
`operation.lifecycle_retention` cover the complete operation, including waits
and multiple transactions; they do not measure one continuous connection hold.
Lifecycle passes also expose `operation.lifecycle_recovery.<domain>` and
`operation.lifecycle_retention.<domain>` using fixed domain names. Domain timing
adds up the domain's own batches and pool waits. It excludes other domains'
turns. Worker checkpoints and legal-hold batches separately measure connection
acquisition and holding time.

From v1.6.3, each retention domain's `retention` object reports calls in
the minute in which each batch finished. Divide `limit_sum` by `batches`
for the average requested batch size. Only valid results contribute to
`accepted` and `processed`. Processed units can include protected items
and scans without a deletion. The ledger splits them into newly eligible
operations (`ledger_due`), earlier operations revisited (`ledger_rechecked`)
and terminal request rows scanned (`terminal_scanned`).

`budget_misses` includes exhausted retries. `budget_cuts`, `wait_caps`
and `growth_caps` count actual reductions of the proposed next limit
after a missed budget, new writer contention or restrained regrowth.
A cap can limit growth without reducing the size below the previous
batch. A final batch can complete the domain after earlier batches were
counted in other minutes. Pool waits and transaction counts have separate
denominators.

During a backlog, cleanup takes turns across domains and checks for due
recovery work every 30 seconds between batches. All batches in one cleanup
pass use the same cutoff. A successful pass schedules the next one six hours
from that cutoff. Success and recovery times reflect when the pass finishes.
Temporary errors retry 30 seconds after the pass finishes. Repeated failures
double the delay up to one hour. For a paused domain, inspect **Alerts**, fix
the reported consistency problem and resume cleanup there. Marking an alert
resolved leaves the schedule unchanged. A successful full pass closes the
open cleanup alert.

From v1.6.3, `operation.risk_minutes` measures risk observation batches
at completion, including connection waits. Its `risk_minutes.observations`
is the sum of `direct_updates`, `upserts`, `skipped` and `unconfirmed`.
Several observations can refer to the same account or storage row.
`gap_inputs` counts supplied gaps, excluding any added by triggers.
`unconfirmed_gaps` is the subset without a confirmed outcome.

From v1.6.3, `risk_scan.<kind>.<stage>` measures work inside scan worker
write transactions for `users`, `user_ips`, `shared_ips` and `client_hits`.
`next` selects and starts a new group or reads the next client batch.
A final empty lookup counts as a successful selection. `group` processes a
batch, including result links and publication. Resuming a pending group
skips selection. `checkpoint` saves progress or completion and includes
commit. `risk_scan.expiry` covers the worker's expiry and revoked-access
cleanup transaction after acquisition. Idle checks add no rows. Compare
these times with `occupancy.hold.worker.risk_scans` without adding them.
The hold also covers authorization and other work outside these stages.

Lake operations also expose fixed `phase.<phase>.<operation>` rows for
request preparation, authorization, configuration, profile reads, rules, encoding, writes,
idempotency, active-action recording, response projection and commit.
Preparation runs before acquiring a connection. Other phase rows overlap their
parent transaction; do not sum them with the parent.

Completion scheduling exposes `operation.claim_attempt` and
`operation.claim_complete` for each caller, `phase.queue.<operation>` until
execution or cancellation, and `phase.execute.<operation>` for each body.
Queue `active` and `peak` include the leading item waiting for the writer.
`connection.claim_batch`, `transaction.claim_batch` and
`phase.commit.claim_batch` describe the shared transaction. Independent retries
and queue overflow retain the individual connection/transaction labels.
`completion.batch_1` through `completion.batch_4` count attempted batch sizes;
`completion.overflow` and `completion.hold_budget` count fallback admissions
and early yields. `completion.fallback` measures independent recovery after a
failed outer transaction, and `completion.close` measures scheduler drain.
Queue time includes shared acquisition and earlier work in a batch: it overlaps
pool waits and transaction time. Compare client latency and completed work;
do not add these totals or treat a lower pool wait as eliminated queueing.

Each row's `active_ms` integrates concurrent elapsed time inside this window,
including unfinished work. A transaction spanning two windows contributes to
both windows even while `completed` and `max_ms` are still zero. Percentiles
and maximum continue to describe operations completed in the current window.

These aggregates contain no identities, raw paths, SQL, query strings, headers
or bodies and add no database records. Apply ordinary process-log rotation.
Collect CPU, RSS/available memory and network throughput using host tools;
application concurrency alone does not establish capacity. Compare equivalent
load windows and account for request mix when evaluating a deployment.

The image activity accepts a task promptly and uses separate status/image reads; the browser does not hold one generation connection open for its 30-minute default execution deadline. All provider requests are made by the server under the activity's shared limits. Configure the endpoint and encrypted key privately in the administrator station, and review the [image activity guide](image-activity.md). The separate `/v1/images/generations` API serves CallerKey requests through platform models with image generation enabled; it uses the model-call timeouts above and does not use the activity queue or image cache.

Allow sufficient process memory beyond the activity's default 512 MiB budget, database and normal request overhead. Images and queued prompts are intentionally not durable: maintenance cancels queued image tasks with refunds, dispatched work continues where possible, and stopping the service loses cached images. A restart refunds queued tasks with lost payloads; known upstream tasks resume queries, while uncertain submissions pause new dispatch and require administrator recovery. Do not attempt to recover an uncertain result by manually repeating its generation POST.

Administrators configure the model request-body limit with `model_request_body_limit_mib`, an integer from 1 to 64 MiB, defaulting to 10 MiB. Match the reverse-proxy body limit to the intended application limit; for example, a 64 MiB application limit needs Nginx `client_max_body_size 64m` on both relevant hosts. Oversized application requests return 413 before upstream dispatch or credit reservation. Other APIs retain their own limits.

Raw error retention defaults to 30 days, 1 MiB per event and a 1 GiB raw-payload budget. Database, indexes, WAL, summaries and backups need additional disk capacity; the payload cap is not a disk-size cap. Held bodies count toward it. Full capacity omits new originals, leaving safe summaries and API service available. Restrict diagnostic pages and snapshots: original errors can contain prompts or credentials echoed by an upstream, despite the absence of active request-body logging. Review instance legal overrides for these source/error policies before opening the new behavior; they are preserved, not automatically rewritten by upgrade.

### Artwork caching

Preserve the application's cache headers at the reverse proxy and CDN on
**both** hosts. Content-hashed JavaScript, CSS, MP3s and built files under
`/assets/media/` can be cached for one year. Reserve that directory for
bundler output. HTML and SPA fallbacks use `no-store`. Fixed-path artwork
needs revalidation unless the application confirms the image version in the
URL against the current build manifest. Include the query string in the cache
key and retain the application's response headers.

Route `/assets/gacha/` through the application so the current
[R-18 setting](gacha.md#artwork-availability) applies to direct requests,
including high-resolution images and animation layers. R-18 artwork uses
`Cache-Control: no-store` even when enabled. The application returns 403
when disabled. Serving this directory from a static mirror or overriding
these headers with a blanket asset cache rule bypasses the setting. Purge
any copies previously stored under such a rule.

## Proxy maintenance page

Install [maintenance.html](../deploy/maintenance.html) as /usr/share/nonbiriapi/maintenance.html, readable by Nginx. Include [the map example](../deploy/nginx-maintenance-map.conf.example) once in the http block and [the server example](../deploy/nginx-maintenance-server.conf.example) in each existing user/admin server block. Keep the existing TLS, proxy headers, SSE, trusted-proxy and rate-limit settings. Ensure each application proxy location inherits proxy_intercept_errors off and the fallback error_page directive; a location with its own error_page needs the same fallback rule.

The shared page works without the application and offers Chinese/English text, light/dark colors and a keyboard-accessible refresh button. Nginx-generated 502/503/504 responses become 503 with Retry-After: 30 and Cache-Control: no-store. /admin/api, /api, /v1 and their subpaths, plus /healthz and /readyz, receive JSON. Application responses, including application 4xx/5xx, pass through unchanged because [proxy_intercept_errors](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_intercept_errors) is off.

This fallback also covers proxy timeouts or invalid upstream responses before response headers reach the client. It cannot replace an interrupted response after headers were sent, or handle failures before the request reaches Nginx. Test the actual layout with nginx -t before reload, then check both hosts with an unavailable upstream, an application-generated error and recovery.

## Assistant connections and failure review

Codex authorization is performed by an administrator on the displayed official
device-code page; the server needs no external CLI or local-browser callback.
Preserve the encrypted connection with the database and master key. Disconnect
clears active credentials; old protected recovery sets may still contain them. Only
explicit administrator-chat and individual-steward bindings may use it; see
[the connection guide](codex-agent.md). A deployment check must not treat local
fixtures as real account/workspace authorization or model availability.

Validate model discovery and the separate read-only quota query through the
administrator connection UI. Record the actual upstream result and optional
fields rather than assuming a plan's capabilities from local connection status.
The card distinguishes official account quota from retained local Codex usage;
see [usage and recovery](codex-agent.md#usage-and-limits). A normal authenticated
read can renew an expired or rejected access token through the existing connection.

For failures, inspect the recorded final result, actual client HTTP delivery
and confirmed upstream status separately. A 200 or a successful proxy write
can precede a later protocol/read failure. Structured failure facts are bounded
and follow existing diagnostic access and retention; missing historical facts
remain unavailable. The separate raw-error capacity and privacy rules above
continue to apply.

Connection, model-catalogue and quota failures use separate administrator-only
[operation diagnostics](api-contract.md#administrator-operation-diagnostics),
retained for 30 days and bounded to 1,000 recent records. Their safe lookup ID
does not identify a synthetic inference call. A diagnostic storage failure leaves
the original error available with `saved:false`; the ID alone does not guarantee
that a later lookup will succeed. Upstream authentication errors retain their
own status in the details and do not acquire the site's login/session semantics.

## Database compatibility and version changes

**[Upgrades from schema 64 or earlier reset Fat Fish](database-upgrades.md#fat-fish-data-loss-in-schema-65).** Export any level designs you want to keep while the old service is still running.

A fresh v1.6.3 installation creates schema 66 with the `v1.6.2` database marker.
Stop an existing service and preserve the matching recovery set. When moving
from v1.6.2, compare the schema, marker, manifest and DDL hash. An exact
match needs only a change of build. For older sources, explicitly run the v1.6.2
[standalone upgrader](../scripts/migrations/v1.6.2/README.md) on the matching released database from v1.3.10 through v1.6.1. Earlier registered databases first use the
v1.3.12 tool. Account exports use format 44. See [database upgrades](database-upgrades.md)
for the source fingerprint, conversion and recovery procedure.

The service and upgrader expose their compiled identities via
`maintenance schema-info --json` and `--schema-info --json`, respectively.
The service requires the v1.6.2 release marker and exact schema 66 and declares no conversions. The tool
lists the supported release fingerprints. Deployment hooks stop on mismatches so the operator can
preserve the source and deliberately invoke conversion.

The server validates the current schema before starting workers. Startup resolves unfinished games and waiting entries under each game's rules. Where a game cancels a ticket, it refunds the original wallets or releases the reservation. A normal restart cancels active Blue Whale voyages and keeps sealed saves. The [conversion from schemas earlier than 64](database-upgrades.md#sources-earlier-than-schema-64) also settles sealed voyages. Committed results stay available. Whale Haven production, visits and wages continue across restarts.

The three game companions run inside the main server. In this build the global program-upload switch and each game's upload switch are fixed off. Administrators can enable companion play for each game. [Game companions](ai-players.md)

Use `./nonbiriapi maintenance verify` on a stopped current database or consistent
copy when a full historical/credential audit is needed. Historical conversion
commands remain outside the running service. Use the database release and schema in the target descriptor to determine whether migration is required.

Preserve the database, master key, encrypted instance matching material,
configuration and matching binary together. Switching binaries cannot reverse a
schema upgrade; a server expecting an older or different schema cannot open it.
Fresh creation requires the database and sidecars to be absent and starts with
maintenance on and public features closed. Fresh installs and schema 54 sources
start Whale Haven and its separate cash-out setting closed. Upgrades from
schemas 55, 56, 59, 62 and 63 preserve both switches. Check their saved
values in the administrator's game settings. Publishing instance legal text
remains a separate operator action.

## Manual deployment procedure

1. Pin the target to an exact commit and inspect its descriptor. Reuse valid CI
   and platform evidence; a complete PR run does not need a simultaneous manual
   full run. Rehearse changed storage/conversion and startup behavior once using
   an isolated consistent copy of the verified current source.
2. Build the Linux/amd64 `CGO_ENABLED=0 -tags dist -trimpath -buildvcs=true`
   binary in a clean controlled checkout. Build the converter from that same
   commit when required. Record the commit, tree, toolchain and artifact hashes.
   Transfer verified artifacts; the VPS does not repeat full builds or tests.
   A branch deployment pins the selected commit and needs no tag or GitHub Release.
3. Close admission, drain accepted work and stop the service. Take one complete
   protected recovery snapshot containing the database and existing sidecars,
   exact source release, environment, master key, unit, manifest and checksums.
   An unchanged stopped-state retry reuses that snapshot.
4. If the schema differs, verify that the matching upgrader declares the exact
   source. After the recovery set is ready, deliberately invoke
   `./scripts/migrations/v1.6.2/migrate.sh --apply --database /path/to/database.sqlite` under
   exclusive database access with the existing key. Use `--check` for the separate
   full audit, or reuse a valid audit of this exact stopped source.
   [Compare the serial and two-copy paths](database-upgrades.md#one-time-conversion).
   Complete the manual switch after conversion so the target service starts on
   its new database.
5. Switch to the prepared release and start it once. Confirm both local station
   health endpoints and the running binary identity, then reopen admission.
   Verify public hosts, login boundaries and changed pages alongside about
   60 seconds of process/error observation. Extend only for a concrete fault.
6. Remove finished verification copies and duplicate artifacts. Keep the two most
   recent successful ordinary recovery sets and any independently required
   disaster-recovery, legal or unresolved-incident material. Check actual references
   before removing old releases or snapshots.

Before restoring a snapshot, check the [recovery boundary](database-upgrades.md#recovery-after-an-interruption).
Your deployment tool may commit the cutover before the public site opens.
After that commit, an intent to reopen or any attempt to reopen, keep the
target data even if a health check fails.

## Backup and restore test

Use an isolated directory with the recovery set's matching binary and key. Reuse
valid restore evidence for an unchanged procedure. Never connect an external
SQLite client to the online production database or rehearse against its active
path. The conversion rehearsal is not another long-lived recovery set.

## Starting fresh from an unsupported version

Preserve the complete stopped source set and select a separate empty database
path. Do not copy tables or credentials into the fresh database manually. Review
required settings and closed admission gates before opening it; retain the source
only while it has a defined recovery or retention purpose.

## Deployment limits

Production targets Linux/amd64. Published releases contain source; deployment
artifacts are built from the selected commit. Real OAuth and upstream success
flows use disposable staging credentials for pre-deployment acceptance. Use a
maintenance window and retain matching binary, environment, key and database.
