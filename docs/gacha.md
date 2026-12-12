# The Gacha Simulator

Open **Activities → The Gacha Simulator** to draw cards and revisit
encounters. Choose a task below to see what it costs or unlocks.

| I want to… | Where to start |
| --- | --- |
| Use the welcome tickets | [Your first ten-pull](#getting-started) |
| Tell an SP guarantee from an SSR-tier guarantee | [Rates and guarantees](#rates-and-guarantees) |
| Spend duplicate-card shards | [Mystery shop](#mystery-shop) |
| Set an unlocked scene as my background | [Site appearances](#site-appearance) and [Heartfelt moments](#heartfelt-moments) |
| Schedule a holiday pool | [Pool templates](#administration) and [Year of the Sheep](#year-of-the-sheep) |
| Try the activity without an account | [Local preview](#standalone-local-preview) |

## Integration and content maintenance

`internal/gacha` owns the catalog, rules, balances, transactions and HTTP API.
`web/src/user/activities/gacha` implements the activity presentation. Card
and theme IDs are stable. Catalog and `presets.json` content versions are separate
from the database schema. Adding cards, pool templates or a new period of an
existing activity type requires no DDL. Changes to stored data still follow
the [database upgrade process](database-upgrades.md).

`SyncCatalog` inserts missing built-in templates only. It preserves administrator
edits, does not open pools and does not reset collection, eligibility, pity or
claim records. Published theme membership and accepted pool rules remain fixed.
The rules and configuration contracts below are authoritative for both API and UI.

## Artwork availability

**Disable R-18 built-in artwork** is on by default in site settings. It applies
to both sites. It covers Sweet Hide-and-Seek, Private Encore and the five R-18
[Year of the Sheep themes](#year-of-the-sheep), including thumbnails, covers,
illustrations, backgrounds, animation layers and high-resolution variants.

- **Players** can still see the names and R-18 labels of available items, enter
  open pools, draw and claim rewards. Placeholders replace restricted pictures.
  A saved R-18 site appearance falls back to the default design. A restricted
  Heartfelt moment shows the permanent pool cover. Players cannot newly select
  restricted backgrounds. Ownership, draw results and preferences survive the
  change, so saved artwork can return when the administrator enables it again.
- **Administrators** can search by name and edit draft rosters and rules
  while previews are hidden. An existing pool or template may keep its saved cover.
  To create a pool or save a new template, choose an available cover. Changing
  the cover preserves the selected cards and rates.

When enabled, R-18 choices retain their labels. Individual views and applied
appearances show the artwork without an overlay.

The server checks the current setting before serving an image on either site.
Saving updates the administrator's current tab. Other open tabs
can retain their previous display until the next configuration refresh. A tab
checks again when it becomes visible if the last successful read is at least a
minute old. Reload to check immediately. The switch cannot recall downloaded
files or restrict copies in the public source tree or standalone preview.
See [deployment guidance](deployment.md#artwork-caching) for proxies and CDNs.

## Entry and admission

Administrators can show entrances from **Activity management**. They start
hidden. Hiding an entrance removes the banner but leaves the direct link
and pool schedule active. Site login, account restrictions and maintenance
still apply.

- The main banner appears below Cyber Loan in permanent activities. It
  opens the simulator, with the permanent pool, collection and mystery shop.
- Each open limited pool has a separate banner in limited activities. It
  shows its cover, featured cards and dates, and opens that pool directly.
  Draft, paused, future and ended pools have no banner.

R-18 limited-pool banners label their rating and blur the cover by default.
Clicking the cover reveals it or restores the blur; clicking the separate text
area enters the pool. Revealing a cover lasts only for the current mounted banner.
When the site disables R-18 artwork, the cover remains a neutral placeholder and
cannot be revealed. General-audience banners retain their whole-card link.

Cards are cosmetic collectibles. They cannot be transferred, traded, sold or converted into credits. One-time theme completion rewards grant tickets, credits and cumulative donation credit. Donation credit itself is not a spendable balance.

## Getting started

1. **Collect ten welcome tickets.** Opening the activity for the first time
   grants ten standard tickets.
2. **Choose when to use the first permanent ten-pull.** It guarantees at least
   one SSR. Single pulls leave that guarantee available. Spending some
   tickets on singles means you need to get back to ten for a ten-pull.
3. **Claim both daily tickets.** The two check-in buttons give one standard
   ticket and one limited ticket. You can claim both on the same site day.
   Missed days cannot be claimed later.

Each pull costs one ticket. A ten-pull costs ten. The default purchase
price is 10,000 credits per ticket. Daily resets and calendar-month
limits use the site's time zone.

| Ticket | Direct purchase |
| --- | --- |
| Standard | Game credits first, then general credits |
| Limited | General credits only |

Purchases are one-way. The exchange dialog shows the price and accepts 1–100 tickets per transaction. A changed price must be reviewed before submitting again.

**Perpetual Intelligence** contains all 35 permanent cards. Limited pools contain all permanent cards plus their selected limited cards. Shop-exclusive cards never appear in a pool.

## Cards and collection

The first eleven themes and A Date in the Snow each have five cards: ChatGPT, Claude, GLM, DeepSeek and Gemini. Each SP theme contains one character card. Sweet Hide-and-Seek contains two limited SSR cards, ChatGPT and Claude. Private Encore contains three limited SSR cards, Gemini, GLM and DeepSeek.

| Theme | Rarity | Acquisition |
| --- | --- | --- |
| 悠哉日常 | N | Permanent |
| 今日摸鱼 | N | Permanent |
| 雨后漫游 | R | Permanent |
| 一日店长 | R | Permanent |
| 花庭来信 | SR | Permanent |
| 云端远游 | SR | Permanent |
| 本源回响 | SSR | Permanent |
| 万象化身 | SR | Limited |
| 夏夜花火 | SSR | Limited |
| 童话剧场 | SSR | Limited |
| 口袋应援团 | SR | Shop only |
| 星月神话 · ChatGPT | SP | Limited |
| 逍遥游 · DeepSeek | SP | Limited |
| 镜海相逢 · Gemini | SP | Limited |
| 琥珀誓章 · Claude | SP | Limited |
| 天光与共 · Claude | SP | Limited |
| 偷心预告 · GLM | SP | Limited |
| 明天你好 · Hello, Tomorrow · ChatGPT | SP | Limited |
| 糖夜迷藏 · ChatGPT and Claude | SSR · R-18 | Limited |
| 雪夜赴约 · A Date in the Snow | SSR | Limited |
| 安可谢礼 · Private Encore | SSR · R-18 | Limited |

### Year of the Sheep

The 2027 Lunar New Year collection has ten limited SP themes. Each card
completes a separate theme with its own illustration, cover, animated site
appearance and completion reward. The ten pool templates are unpublished and
have no schedule.

| Character | General | R-18 |
| --- | --- | --- |
| GLM | 墨里生春 · Spring in Ink | 印在掌心 · A Seal in Your Palm |
| Claude | 窗花成双 · Paper Cut for Two | 守岁以后 · After Midnight |
| ChatGPT | 听铃来 · Follow the Chime | 铃声轻些 · Hush, Little Bell |
| DeepSeek | 一河星灯 · A River of Lanterns | 半帘春水 · A Glimpse of Spring |
| Gemini | 第一声春 · Spring’s First Chime | 摘星入怀 · An Armful of Stars |

For example, an administrator reward of *Paper Cut for Two* unlocks that
Claude card, its illustration and its own site appearance. It leaves *After
Midnight* unchanged. Claim the theme reward separately. The pool cover becomes available in [Heartfelt moments](#heartfelt-moments)
only after a pool using that cover opens. Both editions follow the same
[SP rates and guarantees](#rates-and-guarantees).

### Viewing the collection

The catalogue contains 82 cards across 31 themes, including 17 single-card SP
themes. **Collection** shows which cards you own in each available theme.
Open an owned card to see its full illustration, first acquisition time and
bilingual character lines. SSR and SP portraits have looping motion, a pause
control and a static fallback. SP backgrounds move with the character.

A ten-pull reveals cards in draw order on one board. Desktop shows two rows
of five. Phones show rows of four, four and two. N and R cards reveal
automatically. SR cards come into focus on the board. SSR and SP cards
charge up and open full-screen. Click the scene or **Continue** to move past
an SR, SSR or SP encounter.

The first encounter with an SSR or SP plays all its lines before you can skip
or close it, even with reduced motion. New SP cards open with a short prelude
and pause before the second line. Reunions have a separate line. Once the
first encounters finish, **Skip** goes straight to the complete result without
a second request. The result keeps all ten cards visible and shows duplicates
turning into shards. **Draw again** repeats the same quantity when the pool
is open and you have enough tickets.

Sound effects, music, vibration on supported devices, card-back rarity hints
and reduced motion have separate controls. With hints off, unrevealed backs
look identical. Pausing or hiding the page preserves the remaining scene time.
Owning an SSR or SP unlocks both encounter replays, including cards from the
shop or a reward. Close a replay at any time. Replays cost no tickets and
leave ownership, pity and shards unchanged.

Completing a theme immediately unlocks its horizontal illustration: all five cards for each five-card theme, both cards for Sweet Hide-and-Seek, all three for Private Encore, or the single card for an SP theme. Claim its reward separately, once per account: one standard ticket and 10,000 game credits for a permanent theme, or one limited ticket and 10,000 general credits for any other theme, including shop-only and SP themes. Every theme also grants ten cumulative donation credit. All reward components are granted together; retries cannot grant them twice. Published themes keep their original membership. New cards use new themes; new permanent cards join all applicable pools without resetting progress.

## Rates and guarantees

**An SSR-tier result can be an SP or an SSR.** The featured SP rate
applies only when you reach the SSR tier. With the default SP template,
your first SSR-tier result has a 15% chance of being the featured SP. If both the first and second are permanent SSRs,
the third is the featured SP. Check the selected pool for its actual rules.

| Rarity | Default base rate | Long-run rate including pity (approx.) |
| --- | ---: | ---: |
| N | 55% | 51.317544% |
| R | 35% | 32.656619% |
| SR | 9% | 13.817568% |
| SSR tier | 1% | 2.208269% |

The default guarantees are SR or better within ten pulls and an SSR-tier
card within sixty. At the SR threshold, the SSR base chance still applies
and the remaining chance goes to SR. An SSR-tier card resets both counters.
An SR resets only the SR counter. There is no soft pity. The welcome
guarantee is separate.

In limited pools, the default featured share within each SR/SSR tier is 50%. A permanent hit makes the next hit of that same tier featured. SR and SSR guarantees are independent. A pool without featured cards of a particular tier preserves that tier's guarantee. Selection is uniform within the chosen rarity and permanent/featured group.

The Sweet Hide-and-Seek template features only its two SSR cards, with equal weight within the featured group. It uses the default limited SSR rules and shared pity group; SR and lower results come from the permanent pool. The template starts unpublished with no schedule and grants no site appearance. A Date in the Snow follows the same rules and gives equal weight to its five featured SSR cards. Administrators can schedule it at any time of year.

Private Encore uses those same default limited SSR rules and shared pity group,
with equal weight for its three featured SSR cards. Its template starts
unpublished without a schedule and grants no dedicated site appearance.

The 17 SP templates use the SSR tier for draws, guarantees and shards. The
SSR-tier base rate is 1%, with hard pity at 60 pulls. An SSR-tier result has
a 15% chance to be the featured SP. After two consecutive permanent SSR
results, the next SSR-tier result is guaranteed to be the featured SP. An
earlier SP resets the miss count. SR and lower results leave it unchanged.
From empty progress, the SP guarantee takes at most 180 pulls.

All 17 SP templates share one pity group. The ordinary 50% featured SSR
pools have a separate group. The two earliest SP templates, *A Myth of Moon
and Stars* and *Wandering Free*, also feature the five *Myriad forms* SR
cards. The other 15 templates each feature just one SP card. Their SR results
come from the permanent pool and preserve featured-SR progress.

Limited pools with exactly the same rate and guarantee rules, including the miss threshold, share counters and featured guarantees across periods. Different rules have independent progress. Names, artwork and selected limited cards do not define the group. The permanent pool has independent counters.

Changing permanent rules preserves progress. A closer pity threshold takes effect immediately; a farther threshold cannot postpone the protected current cycle. The next cycle uses the new threshold.

## Mystery shop

Each duplicate grants one shard of its rarity. A duplicate SP grants one SSR shard. The following permanent offers are the defaults.

| Cost | Reward | Limit |
| --- | --- | --- |
| 20 N shards | 1 standard ticket | 20 standard tickets per calendar month, combined with the R offer |
| 10 R shards | 1 standard ticket | Same combined limit |
| 5 SR shards | 1 limited ticket | 10 limited tickets per calendar month, combined with the SSR offer |
| 1 SSR shard | 2 limited tickets | Same combined limit; room for both tickets is required |
| 30 N + 15 R shards | One 口袋应援团 card | Once per card; unavailable if owned |

Permanent SSR cards are always available for three SSR shards each by default, including when no limited pool is open. While a limited pool is open, its limited SR cards cost ten SR shards each and SSR cards cost three SSR shards each. SP cards cost nine SSR shards each. A limited card shared by multiple open pools appears once. It remains available while at least one containing pool is open. Paused, future and ended pools do not make limited cards available. All card offers are once per card and unavailable for owned cards, including on reruns. Redemptions do not alter pity.

The **量大管饱 (Bulk bargains)** group offers ten standard tickets or ten limited tickets for 10,000 credits per bundle. Each account may buy each bundle once per calendar day, with independent limits. Both bundles use game credits first and cover any remainder with general credits. Daily availability resets at midnight in the configured site time zone. The charge, ten-ticket grant and daily limit are committed together. Failed purchases consume neither credits nor availability. These fixed offers do not use the configurable single-ticket prices or monthly shard-exchange limits.

Price and monthly-cap changes affect future exchanges. They do not refund past purchases, reclaim rewards or reset usage.

## Administration

Administrators may publish any number of limited pools and reuse saved templates.
The original templates combine 夏夜花火, 童话剧场, 星月神话 or 逍遥游 with the five
万象化身 cards. Under **Templates**, search by template, card or character in
English or Chinese. For example, enter `2027 Claude` for both holiday collections
or `羊年 Claude 全年龄` for the general one. The card picker accepts the same
terms. A template matches `R-18` when either its cover or a featured card
has that rating. An available cover can still be used with restricted cards.

Choose **Load and adjust** to create a pool with a new schedule or **Edit
template** to update the saved configuration. The roster
groups single-card SP themes together. Filtering keeps the selected cards
and edits. **Save as a template** saves the configuration and leaves the pool
editor open. Changes to an existing pool and any dates you enter still need
to be saved on the pool. Set opening and closing times and publish to schedule it.

A pool has a name, built-in cover, schedule, featured card selection and rules. Once opened, its start time, rules and roster are fixed. Administrators may rename it, change its cover, pause/resume it or extend its end time. Different configurations use new pools.

Base probabilities use 0.01% increments and total 100%. The SR threshold is 1–100; SSR is at least the SR threshold and at most 1,000. Consolidated probabilities are calculated from the actual hard-pity algorithm. The SSR featured guarantee supports one or two consecutive misses. Ticket prices, shard prices, separate SSR/SP card prices and monthly limits are configurable.

## Pool statistics

Administrators can open **Statistics** in the activity settings to compare the
permanent pool and each limited period. Pool identity is independent of shared
pity rules, names and repeated themes. The dashboard shows total draws and
distinct participating accounts, rarity totals, the most frequently drawn cards
and a searchable, sortable card table.

Each card has three separate measures: total copies drawn including duplicates,
distinct accounts that drew it in this pool, and first acquisitions that added
it to an account's collection. Owning it before the draw, including through a
different pool, shop or reward, prevents that draw from counting as a first
acquisition. Shop purchases, redemption codes and site-wide rewards are not pool
draws. One ten-pull contributes ten draws; replaying a completed request adds none.

CSV and JSON downloads contain the complete selected pool, including zero-count
cards, independently of the table's current search and page. Chart downloads use
PNG or SVG. Counts remain exact decimal integers in the data downloads; chart
positions and percentages are display calculations. Aggregate statistics persist
when draw details expire, an account is deleted or a pool configuration is removed.
Downloads and administrator statistics contain no participant identities.

## Mystery-shop card statistics

The administrator's shop statistics count successful card redemptions across
the permanent, limited and shop-only card selections. The dashboard shows
redeemed card quantities, distinct redeeming accounts, rarity distribution and
the most redeemed cards, with searchable, sortable card details. Ticket purchases,
daily ticket bundles, shard-to-ticket exchanges, draws and rewards are excluded.
Under the shop's ownership rule, an account can redeem each card once; each
successful card redemption is a first acquisition.

Shop counts use their own lifetime aggregates and do not add to pool draw totals.
The card grant, shard debit and counts commit together; failed or replayed
requests do not add counts. Deleting an account removes its participation
association without subtracting accumulated totals. CSV/JSON downloads contain
the full shop card statistics, and charts support PNG/SVG downloads.

## Site appearance

Obtaining an SP card by drawing, shop redemption or an administrator reward immediately unlocks its matching appearance. It remains available after the pool ends. The site does not select it automatically: choose **Appearance** in the user site and apply an unlocked design. The existing light, dark or system preference chooses its matching palette and background. Each design preserves page layout and provides responsive background cropping; game scenes retain their own style.

With a non-default appearance selected, **View background** in the top bar hides the interface for appreciation. **Return to page** or Escape restores the page and its current input state. Reduced-motion preferences still apply.

An appearance stays out of the selector until its card has been offered in an opened pool or the account owns it. Scheduling a future pool or pausing it before opening does not reveal the design. Previously offered appearances can remain visible as locked choices.

The selected appearance is saved per account. Unlocks derive from owned cards, independently of draw-history expiry. Reading or selecting an appearance grants no tickets or activity rewards.

## Heartfelt moments

Every account can choose **Heartfelt moments** in Appearance. Its default is the standard pool cover. Open **Collection → Heartfelt moments** to select an owned card, an unlocked theme illustration, any standard cover, or a limited cover whose pool has actually opened. A limited cover remains available after its pool closes; drafts, future schedules and pools paused before opening do not unlock it. Completing a theme unlocks its illustration without claiming the theme reward.

For a [Year of the Sheep](#year-of-the-sheep) theme, selecting the card,
illustration or cover plays the same layered scene. Both the character and the
surroundings move. The scene follows the site's light or dark setting, while
the collection keeps each illustration and cover in its original colors.

Earlier themes use a static background with an independent foreground.
SSR and SP cards retain character animation. Other cards, illustrations and
covers stay still. SP selections also point to their dedicated site appearance.
The account remembers the selected artwork when another appearance is active.
Desktop and phone layouts support reduced motion.

## Records and HTTP access

Draw history retains the most recent 180 days. Collection, first-acquisition times, pity and claimed/redeemed states remain while the account exists. Ticket/shard accounting remains independently of draw-detail expiry. Account export includes these records and the appearance selection, saved artwork key, unlocked designs and selection timestamp. Deletion removes personal activity state and clears user and retry-key associations from retained accounting/configuration events.

These routes use station sessions and existing same-origin checks; they are not CallerKey automation endpoints:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/gacha/entry` | Entry visibility, currently open limited pool entrances, whether this account has visited, and site-day free ticket check-in flags (`can_checkin`, `can_checkin_limited`); no welcome reward is granted |
| GET | `/api/gacha/state` | Personal balances, collection, visible themes, pity, pools and prices |
| GET | `/api/gacha/history?cursor=…` | Personal draw history, 50 receipts per page |
| POST | `/api/gacha/actions` | Enter, check in, draw, buy, redeem or claim |
| GET | `/api/appearance` | Selected appearance, remembered artwork and available artwork keys |
| POST | `/api/appearance` | Replace selection and optionally the Heartfelt moments artwork |
| GET | `/admin/api/gacha` | Administrator configuration |
| GET | `/admin/api/gacha/statistics/pools` | Pool totals and distinct participants, numbered pagination |
| GET | `/admin/api/gacha/statistics/pools/{id}/cards` | Per-card counts, first acquisitions and whole-pool chart summaries |
| GET | `/admin/api/gacha/statistics/pools/{id}/export?format=json\|csv` | Complete selected-pool aggregate download |
| GET | `/admin/api/gacha/statistics/shop/cards` | Shop card quantities, distinct participants and chart summaries |
| GET | `/admin/api/gacha/statistics/shop/export?format=json\|csv` | Complete shop-card aggregate download |
| POST | `/admin/api/gacha` | Save settings, a pool or a template, or remove an eligible draft or custom template |

Themes consisting entirely of limited cards stay hidden until a pool containing their cards has opened. Past openings continue to count after a pool ends or is paused; already owned cards remain visible. Scheduled pools paused before opening do not reveal their themes.

The home collection button and collection header use the same progress scope:
cards in currently visible themes whose artwork is permitted by the instance's
content setting. Both the owned count and total use that scope. Restricted
artwork placeholders remain available in the collection, with a note explaining
that these cards are excluded from progress. Content-setting changes do not
delete ownership or alter completion rewards.

Administrator settings accept an optional `entry_enabled` boolean, alongside rules, shop and the expected revision. Omitting it preserves the current switch; new installations default to false.

To remove a draft pool or a custom template, submit `kind` (`delete_pool` or `delete_preset`), `delete_id` (the saved `gp_` or `gt_` identifier) and the object's current positive `expected_revision`. Use the same `Idempotency-Key` and body to retry after a lost response. A confirmed retry returns the current administrator configuration. Concurrent changes require fetching the latest revision.

Draft removal requires a complete configuration history showing that the pool was never published, with zero draws and participants and no card statistics, participant records or draw receipts. A stale revision or an ineligible pool returns a conflict. Only custom templates can be removed. Existing pools retain their copied configuration. The recorded deletion preserves the configuration history and reserves the deleted identifier.

Gacha POST routes require `Idempotency-Key`. Retry uncertain operations with the same key and identical body. Confirmed retries never repeat charges or rewards. Expired draw receipts report completion without a new draw. Price-dependent actions include the displayed `revision`; administrator edits include `expected_revision`. Unknown fields and oversized bodies are rejected.

The state `redeemed` array contains redeemed product IDs: card IDs remain for the lifetime of the account; `bulk-permanent` and `bulk-limited` appear only when bought on the current site-calendar day. Another purchase of that bundle on the same day returns `{"rejection":"daily-limit"}`. Replaying a successful request after midnight returns the current state without purchasing again or consuming the new day's allowance. Exports include each bundle's latest claim timestamp and retained purchase operations; deletion follows the existing activity lifecycle.

The shard-to-ticket products `ticket-n`, `ticket-r`, `ticket-sr` and `ticket-ssr` grant one standard ticket, one standard ticket, one limited ticket and two limited tickets respectively. Their `-unlimited` counterparts grant the same quantities for twice the current corresponding monthly price, without consuming monthly exchange allowance. Both use the current shop revision; shard debit and ticket grant commit atomically. Unlimited exchanges remain available when the monthly allowance is exhausted.

Ticket exchanges appear in account exports as `redeem` operations with exact signed ticket/shard movements and resulting balances, without a card claim or credit operation. They do not add collection cards, shop-card statistics or pool-draw statistics. The shop shows the cheaper monthly alternative while enough allowance remains, without requiring another confirmation to choose unlimited.

Example action bodies:

| Action | Body |
| --- | --- |
| Draw | `{"action":"draw","pool_id":"permanent","quantity":10}` |
| Buy tickets | `{"action":"buy","ticket":"permanent","quantity":10,"revision":1}` |
| Redeem monthly | `{"action":"redeem","product":"ticket-n","revision":1}` |
| Redeem unlimited | `{"action":"redeem","product":"ticket-n-unlimited","revision":1}` |
| Buy a daily bundle | `{"action":"redeem","product":"bulk-permanent","revision":1}` or `{"action":"redeem","product":"bulk-limited","revision":1}` |
| Claim a theme reward | `{"action":"claim","theme":"a"}` |

### Appearance requests

Use `GET /api/appearance` to find the design IDs available to this account.
`visible` includes previews of locked designs. `unlocked` lists designs the
account owns, including any temporarily restricted by the site's content
setting. `moments` lists the account's artwork keys. The server derives
`visible` and `moments` on each read and excludes those lists from exports.
Reading the selection neither opens the activity nor grants tickets.

Send `POST /api/appearance` with a `selected` design ID from the
[appearance catalogue](../internal/appearance/catalog.json). For example,
`{ "selected": "heart-moment", "moment": "card:g-chatgpt" }` selects a
card. Only `heart-moment` accepts a `moment`. Use `card:<card-id>`,
`illustration:<theme-id>` or `cover:<cover-id>`. Omit `moment` to keep the
previous artwork. The body limit is 1 KiB. Repeating a selection leaves its
timestamp unchanged, so this route needs no idempotency key.

The server checks account access, unlocks and content restrictions in the
same transaction. Unknown design IDs and malformed selections are invalid.
Locked or restricted designs are forbidden. Both routes reject query
parameters and return `selected`, `moment`, `moments`, `unlocked`, `visible`
and `updated_at` with `Cache-Control: no-store`.

## Standalone local preview

From `web/`, start the preview with `npm run dev:gacha`. To check the
built version, run `npm run build:gacha` followed by `npm run preview:gacha`.

The preview runs the activity components with browser-local sample data.
Try fresh-account and complete-collection modes, switch between light and
dark themes or Chinese and English, select unlocked appearances and test
single draws, mixed ten-pulls and SP reunions. No live account or site
credits are involved.

**Keep the preview local.** It can display the included R-18 artwork
independently of the deployed site's settings.

See the [artwork and audio notices](../web/public/assets/gacha/NOTICE.md).

New cards follow the [card artwork and presentation standard](gacha-art.md), including their rarity-specific animation, theme illustration and SP appearance requirements.
