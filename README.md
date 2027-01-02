# NonbiriAPI

[简体中文](README.zh-CN.md) · [Set up a server](docs/first-run-setup.md) · [Upgrade](docs/database-upgrades.md) · [HTTP API](docs/api-contract.md) · [Get help](SUPPORT.md)

NonbiriAPI is a self-hosted AI gateway. It gives a community one
OpenAI-compatible address for its models.
Members can bring their own provider keys, use models shared by others, or
donate some of their quota. A member can switch providers behind a model name
without reconfiguring every client. Operators choose which donations to accept,
set prices in site credits and investigate calls by request ID.

This checkout describes **v1.6.3**. A running site can be on a different version.
See the [changelog](CHANGELOG.md) for the changes in each release.

> **Content note** · The repository includes adult artwork. Both web interfaces
> hide it by default. See [artwork settings](docs/gacha.md#artwork-availability)
> before hosting or redistributing the assets.

## Connect a client

If you already have a site address, sign in with Discord on the user site.
You can use the service without installing this repository.

1. In **API access**, choose **Create key**. Save the full key while it is visible.
   Replacing it immediately invalidates the old one in every client.
2. Choose a model. For a shared model, open **Charity** to check access,
   price and any minimum input length. For your own provider, follow
   [Connect a provider](#connect-a-provider) first.
3. In your client's OpenAI-compatible settings, copy these three values from
   **API access**.

| Client field | What to enter |
| --- | --- |
| Base URL | The user site's API address, for example `https://api.example.com/v1`. If the client adds `/v1` itself, enter only the origin. |
| API key | Your **site API key** (called a `CallerKey` in the API contract). Enter your provider key only in **My services**. |
| Model | The full model name, including its prefix. Select a model on the site to check which operations it supports. |

**Check the connection for free.** Expand **Check API access** to copy the
`curl` command for this site. It reads `GET /v1/models`. HTTP 200 with an
empty `data` array means the key worked and no models are currently available
to your account. If a model appears but the call fails, open **Records → Calls**
and use the request ID to [trace the failure](docs/api-contract.md#request-failure-observations).
Sending a generation request can incur charges.

To try a particular operation, choose it in **Charity** and open the model's
setup check. A model can have a working embeddings route while its chat route
is unavailable. Check the operation, current access and any minimum chat
length before using the example. Switching to a different API also changes
the example body and the command shown in request debugging. Opening the
debug page does not start a session.

Some models allow the site to [ignore unsupported sampling parameters](docs/request-admission.md#optional-sampling-parameters).
Check that setting if you rely on a fixed seed or a particular sampling
value. The request log shows which parameters were actually omitted.

### Connect a provider

In **My services → Services**, enter the provider's API address and key.
Choose the protocol if it differs from the OpenAI-compatible default.
Click **Add and fetch models**, select models and save. If fetching fails
after the service was saved, retry on that service or add a model manually.

Suppose your client already uses `my/chat`. A second provider's `chat` can
have its own editable name such as `my/chat-2`. Choose **Add to existing model**
only if both sources should answer `my/chat`. You can review the provider,
masked key and upstream model before saving.

To share access, start a donation from the key and choose its scope and limits.
Replacing a provider key updates personal use. This leaves approved donations
on their existing key version. To stop sharing that version, withdraw access or
have the replacement approved. See
[services, model lists and donations](docs/service-connections.md).

## Configure and deploy

One Go process serves two embedded React sites on separate hosts and uses
one local SQLite database. The production target is Linux/amd64. Windows
supports development and build checks.

| Starting point | Next step |
| --- | --- |
| New server | [Prepare the two hosts, Discord app and master key](docs/first-run-setup.md). Keep [the environment file](admin.env.example) outside the checkout. Choose a writable folder and a database file that does not exist yet. |
| New build | [Build from source](#build-and-develop), then [install the service and TLS proxy](docs/deployment.md). Build with `-tags dist` to embed both stations. A build without that Go build tag serves placeholder pages. |
| First sign-in | New sites start in maintenance with registration and public features closed. Configure [Discord access rules](docs/discord-access.md), review site policies and test recovery before opening. Sign-in checks work without a bot. |
| Existing instance | [Check the source version](docs/database-upgrades.md), rehearse on a consistent copy, stop writes and save a complete recovery set. From v1.6.2 with the exact current schema, switch builds directly. Older supported databases require an explicit [offline migration](scripts/migrations/v1.6.2/README.md). |

**Upgrading from v1.6.0 or earlier erases Fat Fish levels and play history.** Export
designs before stopping the old server. The converter hides the activity,
clears its schedule and refunds open paid tickets. Read the
[reset and backup instructions](docs/database-upgrades.md#fat-fish-data-loss-in-schema-65)
before running it.

v1.6.3 creates or opens **schema 66** with the `v1.6.2` database marker.
The offline tool accepts released layouts from v1.3.10 through v1.6.1.
Earlier supported releases first use the v1.3.12 tool. Account exports use
format 44. Keep the database, SQLite sidecars, matching master key,
configuration and build together. Upgrades are one-way. Check your deployment
tool's [recovery boundary](docs/database-upgrades.md#recovery-after-an-interruption)
before switching. Once the deployment is committed or reopening has begun,
preserve the current database and all subsequent writes.

## Build and develop

Use Go **1.26.11**, Node.js **22.23.4+** (22.x), **24.22.1+** (24.x) or
**26.12.1+** (26.x), npm **12.0.1** and Bash (Git Bash on Windows).
Run these commands from the repository root.

```sh
npm --prefix web ci
npm --prefix web run build
CGO_ENABLED=0 go build -buildvcs=true -tags dist -trimpath -o nonbiriapi .
```

The binary embeds the two sites and runs without Node.js or a C runtime.
See [Contributing](CONTRIBUTING.md) for local checks, browser fixtures and CI.

## Architecture

| Follow the request | Implementation |
| --- | --- |
| Start the server, recover work and match a route | `main.go`, `internal/app/`, `internal/db/` |
| Connect to providers | `internal/connector/`, `internal/forward/`, `internal/egress/` |
| Settle credits, export or remove account data | `internal/ledger/`, `internal/lifecycle/` |
| Review a proposed management action | `internal/aiagent/`, `internal/agentrequest/` |
| Find a screen or shared control | `web/src/user/`, `web/src/admin/`, `web/src/shared/` |

Shared controls use React Aria Components and native HTML. Game canvases
and charts have their own rendering and accessibility limits.

## Optional games and artwork

Whale Haven lets players adopt and care for a whale, visit other open homes,
and see which guests are eating or working. Players can hire consenting guests
and earn social rewards. Whale coins and conch
shards also work with site rewards and authorized user-resource management.
Administrators can adjust the chance that an eligible whale looks for a meal
next door and how many homes it tries. The game and its optional cash-out
both start closed. [Whale Haven](docs/api-contract.md#whale-haven)

Bidding Duel, Likes Duel and AI Gwent offer free matches against their built-in opponents. Leave a game and return while the server is running, or replay it after it ends. A server restart cancels unfinished matches and clears waiting queues. Whale Haven visits, wages and offline production continue under their existing schedules. [Game companions](docs/ai-players.md)

Blue Whale (Test) offers Express, Standard, Endless, Boss Rush and Escort. Clear Standard to continue into Endless on the same ticket. Save at an upgrade choice and resume from the same hand. Express and Standard unlock A0–A20 independently. Endless uses the Standard level. Each mode has one leaderboard with seven-day, thirty-day and all-time views. There are 65 first-time rewards. Each of the six honors also grants 10 donation credits when claimed. Open a badge with a red dot and use the claim button in its details. Previously earned badges qualify. Your general and game credits stay unchanged.

The game starts closed. Administrators can change the shared entry price (100 credits by default), five base rewards and eighteen amounts across six level bands. [Blue Whale rules](docs/api-contract.md#blue-whale-test)

The optional Gacha Simulator includes [ten Lunar New Year SP themes](docs/gacha.md#year-of-the-sheep)
for the Year of the Sheep. Each character has a general and an adult-only R-18
card. Each card completes a separate theme and unlocks its illustration and
animated site appearance in light and dark modes. The ten pool templates have no
schedule and publish no pools automatically. See the [art guide](docs/gacha-art.md)
for the layered artwork, including Hello, Tomorrow and Amber Vow.

All five original Gacha Simulator characters (ChatGPT, Claude, DeepSeek, Gemini
and GLM) are adult women aged 18 or older. Their ages are the same in the
regular and chibi art styles.

The public source distribution includes adult nudity in the five R-18 New Year
themes and two limited SSR themes. Sweet Hide-and-Seek features ChatGPT and
Claude with transparent clothing. Private Encore features Gemini, GLM and
DeepSeek. Neither SSR theme grants a dedicated appearance.

An administrator can enable [R-18 artwork](docs/gacha.md#artwork-availability).
Both sites disable it by default, including thumbnails, covers, illustrations,
animation layers and backgrounds. The sites show placeholders or
safe backgrounds and preserve collections, draw results and saved preferences.

## Technical guides

| Task | Guides |
| --- | --- |
| Call or integrate a model | [HTTP contract](docs/api-contract.md), [connectors and operations](docs/direct-inference.md), [message formats](docs/content-protocols.md), [admission checks](docs/request-admission.md) |
| Configure routing | [Gateway controls](docs/gateway-model-controls.md), [session headers](docs/charity-session-headers.md), [Cloudflare egress](docs/cloudflare-egress.md) |
| Run shared models | [Binding donated keys](docs/charity-bindings.md), [prices and usage](docs/charity-context-pricing.md), [discounts](docs/charity-discounts.md), [automatic backoff](docs/api-contract.md#413-smart-donated-key-backoff) |
| Delegate work | [Steward permissions](docs/steward-permissions.md), [steward automation](docs/steward-automation.md), [operation history](docs/api-contract.md#79-management-operation-history) |
| Use the experimental assistant | [Access and approvals](docs/api-contract.md#78-experimental-ai-assistant), [presets](docs/ai-agent-presets.md), [ChatGPT](docs/chatgpt-agent.md), [Codex](docs/codex-agent.md) |
| Understand site usage | [Active accounts, cleanup and credit circulation](docs/activity-and-credits.md) |
| Manage platform balances | [Fee retention, retirement and award funding](docs/activity-and-credits.md#manage-platform-credits) |
| Operate a site | [Configuration](docs/configuration.md), [database access](docs/database-access.md), [performance checks](docs/performance-validation.md), [data lifecycle](docs/data-lifecycle-checklist.md) |
| Integrate games | [Game modules](docs/game-modules.md), [randomness](docs/game-randomness.md), [duels](docs/duel-games.md), [game companions](docs/ai-players.md) |
| Check game rules | [Blackjack](docs/blackjack.md), [Steady Catch](docs/steady-catch.md), [AI Gwent](docs/ai-gwent.md), [Lake Notes](docs/lake-notes.md), [Fat Fish editor](docs/fatfish-editor.md) |
| Run activities | [Gacha](docs/gacha.md), [art assets](docs/gacha-art.md), [check-ins](docs/attendance.md), [periods](docs/limited-activities.md), [image activity](docs/image-activity.md), [rewards](docs/rewards.md) |
| Prepare a release | [Release checklist](docs/release-checklist.md), [repository settings](docs/github-settings.md) |

## Privacy and licensing

Active-user reports keep 400 site days of activity categories. The owner
can export their own dates and categories. Account deletion removes the
link to the account and leaves the historical counts intact.

Operators maintain privacy and terms text for their site's actual practices.
Providers have their own retention policies. Even with `store:false`, a provider
may retain data. Restricted error diagnostics can include content echoed by
providers. Report vulnerabilities [privately](SECURITY.md).

Code is licensed under [AGPL-3.0](LICENSE). See [NOTICE](NOTICE),
[frontend notices](web/THIRD_PARTY_NOTICES.md) and
[audio credits](web/src/shared/assets/game-audio/NOTICE.md).
