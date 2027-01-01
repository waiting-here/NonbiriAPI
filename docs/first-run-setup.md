# Prepare a new server

Use this guide for the first installation on a Linux VPS. If the site already
has a database, keep its master key and follow
[Database upgrades](database-upgrades.md) instead.

1. Choose two hostnames and a Discord application. Create a dedicated service account.
2. Create one master key and a private environment file. The program reads these
   values at startup. See the [configuration reference](configuration.md) for every setting.
3. [Build and install the binary and proxy](deployment.md#build-a-release-binary).
   Return here to [verify the first boot](#7-first-boot-smoke-test) while access is closed.

## 0. Decide these first

Before touching the host, decide and record (privately, outside the repository):

- **Two hostnames.** The user station and the admin station are separate
  origins. Pick a public user origin such as `https://api.example.com` and a
  different admin host such as `admin.example.com`. They must differ.
- **A reverse proxy** that terminates public TLS and forwards to a loopback
  listener. The application is designed to sit behind one; its listen address
  defaults to `127.0.0.1:8080`.
- **A Discord application** for user sign-in (admin sign-in is a local
  username/password, not Discord). Create it in the Discord developer portal and
  note the client ID, client secret, and the redirect URI
  `https://<user-host>/api/auth/discord/callback`.
- **A long, unique administrator password.** It is the only admin credential;
  rotating it (env change + restart) revokes existing admin sessions, so pick one
  you can keep and store it in a password manager.

## 1. Create the service user and directories

Use the host's normal administration tools (full commands in
[deployment.md](deployment.md#prepare-the-host)):

```sh
sudo useradd --system --user-group --home /var/lib/nonbiriapi --shell /usr/sbin/nologin nonbiriapi
sudo install -d -o nonbiriapi -g nonbiriapi -m 0700 /var/lib/nonbiriapi
sudo install -d -o root   -g nonbiriapi -m 0750 /etc/nonbiriapi
```

The service account needs read access to the private configuration directory
and write access to the database directory. Create the release and backup
directories in [the deployment layout](deployment.md#prepare-the-host).

## 2. Generate the master key (do this exactly once)

The master key protects every saved upstream credential with AES-256.
Keep a protected offline copy with the matching recovery set. Generating a
different key will leave those credentials unreadable.

**New installations only.** The following Bash example writes a 32-byte key
as 64 hex digits. The shell refuses to overwrite an existing regular file.

```sh
sudo bash -ec '
  umask 077
  set -o noclobber
  key=/etc/nonbiriapi/master.key
  openssl rand -hex 32 > "$key"
  chown nonbiriapi:nonbiriapi "$key"
'
```

If the file already exists, check which database it belongs to before doing
anything else. The service account must own the file and be able to read it.
Unix modes `0400` and `0600` work. Mode `0640` grants group access and fails
the startup check. Standard and URL-safe base64 keys (padded or unpadded)
also work. A file can also contain exactly 32 raw bytes.

## 3. Prepare the environment file

On a new host, copy [admin.env.example](../admin.env.example) to
`/etc/nonbiriapi/admin.env`. Restrict access **before** filling in secrets.

```sh
sudo chown root:nonbiriapi /etc/nonbiriapi/admin.env
sudo chmod 0640 /etc/nonbiriapi/admin.env
```

Use this group-readable layout only if the dedicated `nonbiriapi` group
contains no unrelated users. An owner-only file is also suitable if the
service manager can read it. Replace every active `CHANGE_ME` placeholder
and review the hostnames, paths and optional settings. Keep the administrator
password, Discord client secret and any bot token out of the checkout.

### Listener and storage

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_LISTEN_ADDR` | no | `127.0.0.1:8080` behind a reverse proxy. Keep it on loopback. |
| `NONBIRI_DB_PATH` | no | `/var/lib/nonbiriapi/nonbiriapi.db`. The service account must write the directory. |
| `NONBIRI_LOG_LEVEL` | no | `info` for production; `debug` only when diagnosing. |

The application requires the database directory to be owner-only and creates a
brand-new database and its sidecars with owner-only permissions. `umask 077`
remains useful defense in depth for a manual launch, but runtime path, owner,
mode, file-shape, and sidecar checks are authoritative.

### Startup and shutdown budgets

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_STARTUP_TIMEOUT_SECONDS` | no | `300` whole seconds by default; inclusive range `30`–`1800`. One total budget covers configuration, validation, database recovery, application initialization, and listener bind. |
| `NONBIRI_SHUTDOWN_TIMEOUT_SECONDS` | no | `30` whole seconds by default; inclusive range `5`–`120`. One total graceful-shutdown budget; expiration makes the process exit nonzero. |

Only integer seconds are accepted; decimals and values outside the stated ranges
are rejected. Blank or unset values use the defaults. The database opening is
one step, not the readiness signal; the application is ready after complete
initialization and explicit listener binding.

### Administrator credential

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_ADMIN_USERNAME` | yes | 1–128 bytes. Set this explicitly. The sample uses `admin`. |
| `NONBIRI_ADMIN_PASSWORD` | yes | 1–4096 bytes. Use a long random password; do not reuse it elsewhere. |

Rotating the password (change the env value and restart) revokes every existing
admin session at its next request. A plain restart with the **same** password
keeps existing admin sessions, so routine deploys do not log the admin out.

### Master key source

Set **exactly one** of:

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_MASTER_KEY_FILE` | one of the two | `/etc/nonbiriapi/master.key` (preferred; the key never appears in the process environment). |
| `NONBIRI_MASTER_KEY` | one of the two | The 64-hex / base64 string inline. Avoid in production; the file form keeps the key out of `ps`/journal snapshots. |

Setting both is a startup error.

### Discord OAuth

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_DISCORD_CLIENT_ID` | yes | 1–512 bytes, from the Discord developer portal. |
| `NONBIRI_DISCORD_CLIENT_SECRET` | yes | 1–4096 bytes, from the portal. |
| `NONBIRI_DISCORD_BOT_TOKEN` | no | Optional [membership checks](discord-access.md) after sign-in. Use the raw bot token. |
| `NONBIRI_DISCORD_OAUTH_SCOPES` | no | Leave unset to use `identify guilds.members.read`. Registration and sign-in without an exemption require both scopes; `identify` alone cannot check guild membership. |

In the Discord application settings, set the OAuth redirect URI to
`https://<user-host>/api/auth/discord/callback` (the user station, not the admin
host). Set the [membership conditions](discord-access.md) in the admin station before opening registration.

### Public origins

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_SITE_BASE_URL` | yes | The user station origin, e.g. `https://api.example.com`. Scheme must be `http` or `https`; no userinfo, path, query, or fragment; a trailing slash is stripped. |
| `NONBIRI_ADMIN_HOST` | no | The admin station host, e.g. `admin.example.com`. If unset it is derived as `admin.` + the user host. It must differ from the user host. An IPv6 user host requires an explicit admin host. A `:port` is allowed. |

These are origins/hostnames, never full paths. The two stations are
deliberately separate so the admin surface is independently restrictable.

### Trusted proxy addresses

| Variable | Required | Value |
| --- | --- | --- |
| `NONBIRI_TRUSTED_PROXY_CIDRS` | no | Comma-separated CIDRs allowed to supply `X-Forwarded-*` metadata. Defaults to `127.0.0.0/8,::1/128`. Bare IPs are accepted; `none` disables forwarding entirely. |

**Set this to only your reverse proxy's address.** The application ignores
forwarding headers from any other source, and malformed/duplicate headers are
discarded wholesale in favor of the direct peer. Listing a broader range lets a
caller forge its apparent IP and defeat the per-IP OAuth admission throttle. If
the proxy runs on the same host, the loopback default is correct; if it is on a
separate private address, put that address here.

## 4. Permissions checklist

Before the first boot, confirm:

- `/etc/nonbiriapi/master.key` — `0400` or `0600`, owned by `nonbiriapi:nonbiriapi`.
- `/etc/nonbiriapi/admin.env` — `0640`, owned by `root:nonbiriapi`, with `nonbiriapi` a dedicated group containing no unrelated accounts.
- `/var/lib/nonbiriapi` — `0700`, owned by `nonbiriapi:nonbiriapi` (required by the runtime owner-only check).
- No secret appears in the repository, in a backup that is not key-grade, or in a
  shell history file. Treat the database and backups as carefully as the master
  key — they contain encrypted upstream credentials and private account data.

## 5. What the configuration loader validates

The loader collects the validation problems below and reports them together. Resource-opening failures (for example, an invalid/unavailable listen address or unwritable database directory) are separate startup errors. The configuration load fails if any of these is true:

- No master key, or both `NONBIRI_MASTER_KEY` and `NONBIRI_MASTER_KEY_FILE` set,
  or the value does not decode to exactly 32 bytes; on Unix the file must also be a stable owner-only regular file (no final symlink, mode `0400`/`0600`).
- `NONBIRI_ADMIN_USERNAME`, `NONBIRI_ADMIN_PASSWORD`,
  `NONBIRI_DISCORD_CLIENT_ID`, or `NONBIRI_DISCORD_CLIENT_SECRET` is empty, over its bound, invalid UTF-8, or contains a control character; a scope override is also bounded/control-free.
- `NONBIRI_SITE_BASE_URL` missing, or not an `http`/`https` origin (userinfo,
  path, query, or fragment present).
- The admin host equals the user host, or is not a valid hostname.
- `NONBIRI_TRUSTED_PROXY_CIDRS` malformed (use `none` to disable cleanly).
- The startup or shutdown budget is not a whole integer number of seconds within
  its inclusive range.

The error message names each offending variable; it never prints secret
material.

## 6. Prepare a Generation 2 database path

For a fresh start, the configured database and its `-wal`, `-shm` and `-journal` paths
must all be absent. Fresh v1.6.3 storage uses schema 66 and the `v1.6.2` marker.
An exact v1.6.2 database opens directly. For older sources, the
v1.6.2 [standalone upgrader](database-upgrades.md#one-time-conversion) accepts
the released database layouts from v1.3.10 through v1.6.1. Older supported
releases first use the v1.3.12 tool.

**Upgrading from schema 64 or earlier deletes Fat Fish levels and play history.**
Export level designs before stopping the old site. Review the
[Fat Fish reset](database-upgrades.md#fat-fish-data-loss-in-schema-65) for ticket refunds and reopening.

Stop writes, stop the old service and verify a complete matching recovery set.
If conversion is required, invoke the upgrader explicitly before starting the target. The service,
startup scripts and deployment helpers must not apply upgrades implicitly.
Empty placeholder files and unsupported earlier structures are rejected.
Check the [restart and upgrade behavior](deployment.md#database-compatibility-and-version-changes)
of unfinished games, including Blue Whale saves.

On a true fresh start the process creates a Generation 2 SQLite database with `application_id=0x4E425249` and `user_version=2`, validates the complete schema, and seeds these safe states:

- maintenance mode on;
- new registration off;
- activities, charity, and donation intake off;
- the game master switch and every game-specific switch off;
- management-assistant chat closed and automatic review off;
- R-18 artwork disabled and no limited gacha pool published.

If a main file or sidecar already exists, the process checks file identity, the SQLite header, the registered structure and the key-check record before opening the database for writes. It rejects an unsupported generation, unexpected structure, corrupt file or invalid sidecar before applying repairs or business recovery. SQLite may create shared memory or an empty WAL during a read-only check. Leave the files together. Never use `touch` or manual DDL to prepare the database.

For a cutover, stop the old service and retain a verified complete source snapshot before moving the old database set out of the configured path. The complete snapshot must keep the database/sidecars, matching release, environment/configuration, master key, and systemd unit together. See [deployment.md](deployment.md#database-compatibility-and-version-changes); deleting or replacing an existing database requires a separate explicit destructive operation and is never an ordinary first-boot step.

## 7. First-boot smoke test

After the systemd unit is installed and started (see
[deployment.md](deployment.md#example-systemd-unit)):

```sh
sudo systemctl status nonbiriapi.service
sudo journalctl -u nonbiriapi.service -n 100 --no-pager
```

Then through the reverse proxy, confirm:

1. `GET https://<user-host>/healthz` returns `{"status":"ok"}`. This confirms
   the process responds. Check readiness separately.
2. `GET https://<user-host>/readyz` returns HTTP 200 with
   `{"status":"ready"}` only when fully initialized and the listener is bound
   and serving. During shutdown or after a critical worker fails, it returns
   HTTP 503 with `{"status":"not_ready"}`. Before initialization and listener
   binding, the request may be unreachable. Opening the database alone is not
   readiness.
3. The user station loads and clearly shows the maintenance state. OAuth start,
   callback and all other user APIs remain intentionally unavailable while
   maintenance is on.
4. The admin station (`https://<admin-host>`) shows the admin login, and the
   configured username/password signs in.
5. After signing in to the admin station, choose the [Discord membership rules](discord-access.md)
   for registration and sign-in, review and
   apply the instance-specific legal text and donation guidance, configure any
   mainstream channel templates, verify all necessary limits and upstream
   settings, and prepare and restore-test a complete snapshot before inviting
   the first user.
6. Only after those checks pass, turn maintenance off. Keep registration,
   activities, charity, donation intake, and games closed unless a controlled
   acceptance test or onboarding window is intended.
7. For a disposable new-user OAuth test, deliberately open registration, confirm
   that Discord sign-in reaches the callback and creates the expected account,
   then complete an end-to-end call. Close registration again if onboarding is
   not yet intended. Enable activities, charity, donation intake, and games only
   after their configuration, recovery, and accounting behavior have also been
   verified. Fresh defaults never opt the site in.

Do not treat a running process alone as a successful deployment. A clean
journal with both stations reachable and the login boundary enforced is the
minimum acceptance bar.

## 8. Do not

- Do not regenerate the master key for an existing database.
- Do not commit `admin.env`, `master.key`, or any real secret to the repository; the environment file itself is secret-bearing.
- Do not widen `NONBIRI_TRUSTED_PROXY_CIDRS` beyond the reverse proxy.
- Do not bind the listener to a public interface when a reverse proxy is in
  front.
- Do not reuse, rename into place, or open an earlier database as a Generation 2
  database. Preserve it as a complete protected snapshot instead.
- Do not weaken the authentication, ownership, egress, secret, stream, or
  no-store boundaries to customize a deployment; customize via source and
  rebuild instead.

## Embedding smoke check

For embeddings, select an OpenAI-compatible upstream and use its documented versioned base; the connector appends `/embeddings` without inserting `/v1`. Alternatively, explicitly select `ai-sdk-gateway-v3` or `ai-sdk-gateway-v4` with its complete native base and a working `/embedding-model` endpoint. Both accept text input and float/base64 output; common `dimensions` is supported only in v4 and the returned dimension must match. Enable `embeddings` in the platform model's `model_types`, bind a model that the upstream supports, then call `POST /v1/embeddings` with a short text and with a batch. Check the platform model name, vector indexes, configured encoding and reported usage. Personal and charity models share this entry point. Verify charity input pricing, one-call batch accounting and existing limits before opening a donated resource. The Anthropic-compatible connector does not provide embeddings or rerank. The [API contract](api-contract.md#24-native-ai-sdk-gateway-v3v4-compatibility) lists all four Gateway service mappings and their strict fields, plus the historical Runable embedding limitation. Model discovery does not prove that a deployment supports these services, and no automatic version switching occurs.


## Image-generation smoke check

Enable `images_generations` in the personal or charity platform model's `model_types` and bind an OpenAI-compatible image model. Send a small `POST /v1/images/generations` request with the platform model name, `prompt`, `n:1` and `stream:false`. Check returned base64 or URL data and usage; the platform never downloads returned URLs. With `stream:true`, verify a completed event after any partial images. A partial-only response is a failure. Verify the configured charity prices, one-call accounting for multiple images, and missing-usage settlement before opening a donated resource. Image responses and cumulative streams are bounded to 64 MiB; size shared concurrency for the available memory.
