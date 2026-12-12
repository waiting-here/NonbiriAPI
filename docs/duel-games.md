# Two-player games

[简体中文](#双人游戏)

Try a [free companion match](#free-companion-matches) to practise bidding.
To learn why two models can drain the same battery, run the ten-round
tutorial in [Turn-based Battle Minigame](#turn-based-battle-minigame-test).
You can try either without spending credits.

## Human matches, tickets and refunds

Bidding Duel and Turn-based Battle Minigame (Test), called Likes in the API,
use separate queues.
You can play one of each at a time. A single game allows one queue or
match across its modes. Fresh installations start with both games disabled.
Joining locks the game, mode, price and three fee rates. Game credits pay
first, then general credits. A negative wallet leaves the other wallet's
positive funds available. In-game points determine the winner.

| Outcome | What happens to your ticket |
| --- | --- |
| Leave the queue, wait 120 seconds without a match, draw or receive a system cancellation | A refund goes to the original wallets. |
| Win | Get your ticket back and collect the other player's ticket as general credits after fees. Platform, welfare and Thursday fees round down separately. |
| Surrender | The match counts as a loss. |

A disconnection leaves the server clock running. A restart, account ban or
account deletion cancels an unfinished match. Late settlement cannot
recreate a deleted wallet.

Each game has four once-only newcomer tasks. Bidding pays 10,000 general
credits in total and the battle game pays 18,000. Completion and victory
can stack. System cancellation awards nothing. The game page shows which
tasks you have completed.

## Bidding Duel

Bid with your hand and score with the reward cards. You each get one
card of each rank from A to K, in fixed slots. Once played, a card goes
grey and cannot be used again. Your separate reward decks are shuffled.

1. Reveal one reward per player. In rounds 1–12 you take turns as dealer,
   six turns each. A dealer with an unused joker has 10 seconds to play
   it or keep it. The joker doubles only that player's new reward. Round
   13 skips the joker.
2. Lock one remaining card within 20 seconds. A hidden bid stays in hand
   until both players lock or time runs out. A timeout plays the lowest
   remaining card.
3. The higher bid takes both rewards and the carry. A tie rolls the pool
   forward. A final-round tie discards it. After 13 rounds the higher
   total wins. Equal totals draw.

For example, the previous tie left 5 points. Your reward is 3 and your
opponent's is 7. Spend your joker and the pool becomes 5 + 6 + 7 = 18.
Either player can win all 18 by making the higher bid.

Red uses hearts (♥) in hand and diamonds (♦) for rewards. Black uses
spades (♠) in hand and clubs (♣) for rewards. Suits stay with the seat
across views and themes. The deck shows unused rewards sorted by value.
You can reconstruct the actual order after the match from the
[randomness proof](game-randomness.md).

Reward draws, both bid reveals and collection of the whole pool play in order.
The presentation stays in view while scrolling. Reduced motion keeps the cards
and outcome visible without movement. It never exposes unrevealed cards.

## Free companion matches

In Bidding and Likes, choose free companion play to challenge the built-in opponent. Bidding uses the 13-round rules. Likes supports quick and standard play, with a separate blind loadout choice. You may require an AI role, harness or particular skills. Both seats lock simultaneous choices privately and reveal them together.

Companions use the same hidden-information rules as a human at that seat. You can leave and resume while the service is running. Waiting for a player has no timer. An AI decision has 20 seconds from the start of execution, including setup. A failure, invalid move or timeout ends the match. Open the history to replay from your seat. Companion games have no entry payment, first-clear award or ranking. Retired paid challenges retain their existing receipts and historical results. [Companion setup, memory and replay](ai-players.md)

## Turn-based Battle Minigame (Test)

| Mode | Starting coins | Like target | Round limit |
| --- | ---: | ---: | ---: |
| Quick | 100 | 60 | 25 |
| Standard | 500 | 300 | 75 |

Choose one of five characters, an optional harness and a legal skill set.
The field guide lists each mode's skill, buff, harness, resource and
upgrade values. Your speed mode lights up the page. Overload warnings take
priority. Only your own status changes the page effect. Reduced motion
keeps a static indicator.

You can save up to 10 private Custom presets to your account and use them across
devices. Each preset stores the mode, character, optional harness and ordered
skills and an optional private name of up to 20 Unicode code points. Names may repeat; an empty name uses the slot label. Renaming or clearing a name does not load or change a loadout, mode or harness. Saving over an occupied slot requires explicit confirmation. Loading a
preset fills those pre-match choices only; it does not join a queue or spend
credits. Only you can use your presets. If a saved loadout no longer follows the
current rules, the service explains the problem instead of silently changing it.

Each new match has a full 30-second planning period per round. Existing
matches and historical replays retain their saved 20-second rules. Purchases and the cast are one
frozen plan. Without stun, a main cast is required before confirmation. While
stun remains after the proposed affordable purchases, the only submission
button is **Skip casting**. If those purchases remove stun, select a main cast
and use **Lock in plan**. A timeout still follows the server's automatic rules.

When both plans lock or time expires, the server commits the complete round
and starts a step-by-step presentation. Every cast receives its own reading
time, with no fixed total duration. Both sides reveal together through
shopping and charging, payment and overload, cleansing and buffs, awarded
likes, additional effects and round-end changes. Numbers and bounded resource
bars animate from the server's before/after facts. API reserve, gold and trial
reserve have numeric feedback without capacity bars. Round-start refills also
animate during the next planning period without shortening its 30 seconds.

Only successful casts show a character action illustration. Failed or
cancelled casts show their reason. Stun is a buff and overload is a separate
state, each with its own chibi illustration slot. The shared battery and
overload receive extra visual emphasis. The character, action, outcome and
harness illustrations are bundled as transparent local images.

Music and effects have separate switches, off by default, remembered per game
in this browser. Turn-based Battle Minigame (Test) music follows your own overload, speed and battle states;
changes crossfade over one beat starting at the next beat on a shared timeline.
Result music starts after the final settlement animation. Changing mode or
loadout, or joining a queue, returns to lobby music. Defeat cuts the background
and, when effects are enabled, plays a single short sting before silence.
Account local preferences offers lightweight or lossless music for the next
activation or game entry. Audio pauses in the background and releases on exit.

### Why did both players overload?

Suppose there are 10 units of energy after shopping. A plan for 6 and
another for 4 fit exactly. Raise the second plan to 5 and both players
overload. A player using zero energy can still act if their own resources
cover the cost.

The shared-energy check uses the battery after both players' purchases and
each frozen plan's declared energy quote. An exact fit is allowed. If total
demand exceeds the battery, it empties and only players with a positive quote
overload. Their cast payment and effects are cancelled; their purchases stay.
A zero-energy opponent keeps their own statuses and resolves normally, subject
to their own resource checks. Two positive quotes still overload both players
and retain the existing double-overload result rule. Flash follow-up casts
perform their separate energy checks.

Use **Round log** during a match to inspect already settled rounds. Logs do not
pause the timer. Reconnecting resumes the current server timeline, without
replaying expired animation; repeated polls do not restart the same round.
Reduced-motion mode retains every final number, before/after change and reason.
Final results and wallet settlement commit immediately; the outcome illustration
appears after the last round's remaining presentation time.

## Current battle rules

Speed mode triples base token, energy and image costs, doubles final skill likes and changes a one-turn overload into two turns. Coin costs stay unchanged. Every Thunder rank and distilled version self-inflicts overload; its 24/20/12-like values stay unchanged. Stun remains a separate buff.

Claude Code gains an independent +1 like for each distinct enemy negative buff actually applied by a main/extra/Flash cast, alongside its original SOTA attempt. Multiple layers or a repeated buff count once per application; a fully resisted effect does not count, and a derived SOTA effect cannot recurse. This like is not doubled as a skill like. Antigravity adds +2 to normal attacks. Copilot adds +2 only when strictly behind at round start and the skill's original base likes are positive. The field guide and server preview apply all existing ordering and limits. Saved previous matches and replays retain their saved catalog and algorithms.

Subscription Squeeze applies two layers (one/two for Distillation I/II). Each locks 90 K burst capacity until the next total subscription refresh, with no stack limit. Displaced balance remains locked and cannot pay for skills; cleansing restores it. Burst refreshes still respect the lock. The burst bar distinguishes usable capacity, locked capacity and its preserved balance.

## Character passives and resistance

Every character has one always-active passive, separate from equipped skills. ChatGPT retains its image quota and DeepSeek its subscription-free resources. Claude's successful main skill with positive original base likes gains base likes equal to the opponent's pre-cast debuff layers, doubled when Claude is strictly ahead before casting. Extra skills and follow-ups do not trigger it. Gemini gains one base like on executed normal attacks, including Flash follow-ups; distilled PUB41 remains a special skill. Existing decay and subsequent modifiers still apply.

GLM has 25% resistance, rising to 50% while strictly behind. DeepSeek has 25% effect hit, rising to 50% while strictly ahead. Each main step, paired extra-skill slot and Flash batch uses a shared score snapshot. Each attempted enemy debuff layer succeeds with probability `min(1,(100+hit)/(100+resistance))`. Overload, speed mode and self-inflicted effects are outside this check. Partial resistance applies only successful layers; full resistance adds nothing and does not refresh duration. Claude Code's additional SOTA debuff follows successful application and has its own resistance check, without recursion. Saved older matches retain their original catalog and rules.

Normal application, partial resistance and full resistance have distinct feedback. Follow-up effects grow through three capped levels within a round. All six games synchronize sound with server events, coalesce batch results and avoid replay after reconnect. Music ducks and resumes at its original position. Muting and reduced motion preserve the same result and values.

## Learning, availability and reminders

Closed games and modes disable matching. Learning, the field guide, history and
already-started matches remain reachable. Visible pages refresh admission settings
periodically, on focus and after a rejected entry; the message distinguishes a
closed game, a closed mode and changed matching conditions.

Effect summaries appear on equipment, action and status cards. The field guide
separates original and distilled versions, links relevant terms and keeps flavor
quotes apart from mechanics. Desktop readers can see related explanations side by
side; phone readers can follow links and return to the previous entry.

An optional local tutorial equips ChatGPT with Codex, Usage reset, Hello, world!,
Regenerate, Pedal faster and Words and pictures. A scripted Claude opponent plays ten quick-mode rounds ending 66–60. Teaching waits for your actions,
can be skipped at any time, and never queues, spends credits, awards prizes or
creates a real match. The browser remembers completion or skipping; replay starts
from the beginning. Applying the loadout only fills the normal form. A real queue
or match discovered from another tab immediately takes precedence.

An unconfirmed live plan receives extra visual emphasis below five seconds, with
at most one short sound per second when effects are enabled. Locking, timeout and
automatic overload recovery stop the warning. Hidden pages do not play or replay
missed ticks. Reduced motion retains the static emphasis.

Overload highlights the resource shortage recorded at the failed payment: shared
battery, mixed burst/API, API-only, or the deficient subscription quotas. A total
quota bottleneck is also marked. API remains a numeric balance. Highlights follow
the settlement timeline; old records without details use a generic explanation.
Gold shortage remains an invalid plan. Image shortage follows the token-shortage warning: you may deliberately confirm it, but the failed action pays no cost, awards no likes and applies no effect, and overload/cancellation follows the normal rules. Image balances never become negative.

## History and privacy

Players can read their own complete results for 30 days after settlement.
Unused opposing Turn-based Battle Minigame (Test) equipment remains hidden during a match and is
revealed at its end. Current profile preferences control live player names;
personal exports do not contain the opponent's identity or a saved name copy.

Administrators can filter and export recent complete records or long-term
anonymous archives. Stewards cannot use these administration endpoints.
At 30 days, normal access ends even if cleanup has not run. The archive retains
rules, equipment, rounds, random draws and results, but removes users, original
match and operation IDs, timestamps, payment sources and cross-match identity
links. Account deletion removes or de-identifies associated data immediately.

The administration page downloads one ZIP containing UTF-8 `records.ndjson`
and a final `manifest.json`. Anonymous downloads include recent records with
identities, original IDs, timestamps and payment sources removed. Without a
time range they also include all undated archives; with a time range, only
records that still retain dates can be selected. Other selected filters apply
to both sources. Archive previews show the stored long-term records.

`GET /admin/api/games/{bidding|likes}/history/download` accepts the dataset and
history filters, excluding `cursor` and `limit`. The server streams bounded
pages (100 records, 8 MiB, five seconds per read), with one active ZIP per game,
a one-hour overall limit and a 30-second stalled-write limit. The manifest
counts exported records and expired records skipped during reading. Restart an interrupted download. A complete ZIP must contain its manifest. Existing paged JSON export endpoints retain their dataset and signed
cursor semantics.

Optional preset names appear only in the owner’s account export. Account deletion removes them.

## 双人游戏

想练暗标，可以在《竞标对决》先约一局免费 AI 陪玩。想试两人共用一块电池怎么抢赞，先走一遍《回合制对战小游戏（测试）》的十轮教学。真人匹配才要看门票，入队前可以先看本局的费用。

### 真人匹配、门票和退款

《竞标对决》和《回合制对战小游戏（测试）》各自匹配两名玩家，可以同时进行，但同一款游戏只能排队或参加一局。入队时冻结模式、票价和三项抽成。全新安装时两款游戏初始关闭。竞标的四项一次性新人任务合计奖励 10,000 通用积分，对战四项合计 18,000。同局的完成与获胜奖励可以叠加，系统取消不奖励。具体任务和服务端完成状态见游戏页面。

门票先扣游戏积分，不够再扣通用积分。即使一个钱包欠着积分，另一个钱包的正余额仍可用。入队后，本次票价和费率保持不变。局内分数只决定胜负。

| 发生了什么 | 积分怎么结算 |
| --- | --- |
| 取消排队、120 秒没匹配到、平局或系统取消 | 按付款时的币种退票 |
| 分出胜负 | 胜者收回自己的门票。败者门票分别扣除平台、低保池和疯四池的费用，每项向下取整。余下的部分以通用积分发给胜者 |
| 主动认输 | 按负局结算 |

断线不会暂停真人对局的倒计时。服务重启、封禁或删号会取消未完成的对局。账号删除后，即使对局还有后续处理，也不会重新创建钱包。

### 免费 AI 陪玩

在游戏页点「免费 AI 陪玩」即可和本站内置对手练习。竞标仍打 13 轮。对战支持快速和标准两种模式，双方各自选配装，还能指定 AI 的角色、Harness 或技能。陪玩不收门票，不发首通奖励，也不上排行榜。旧版收费挑战的记录和回执仍可查阅。

AI 和同一座位的真人能看到的信息相同。需要双方同时决定的动作，等两边都锁定再揭晓。你可以慢慢想，服务运行期间离开后也能回来接着玩。AI 从开始执行起有 20 秒做决定，包括准备时间。程序失败、出招无效、超时或服务重启会结束本局。回放从你的座位看当时的局面。记忆偏好和全局记录授权分开设置，详见[陪玩、记忆和回放](ai-players.md)。

### 竞标对决

双方各有 A～K 共 13 张手牌，每张只能用一次。每轮先翻出双方各一张奖励牌，再各自暗投一张手牌。**手牌比大小，奖励牌算分。** 获胜者拿走本轮奖励和前面平局累积的奖励。13 轮总分高者胜，同分打平。

1. 前 12 轮轮流坐庄，每人各 6 次。庄家还留着 Joker 时，有 10 秒决定是否使用。Joker 只把自己本轮新翻出的奖励翻倍。第 13 轮不再使用 Joker。
2. 双方各有 20 秒暗中锁定一张手牌。双方都锁定或时间到后，同时揭牌。超时自动打出剩下最小的一张。打过的牌会变灰。
3. 手牌一样大，奖励留给下一轮。最后一轮仍平，剩下的奖池作废。

例如上轮留下 5 分，这轮你翻出 3 分，对手翻出 7 分。你用 Joker 后，奖池变成 5 + 6 + 7 = 18 分。谁投的手牌大，谁就拿走这 18 分。

红方手牌是红桃 ♥，奖励牌是方块 ♦。黑方手牌是黑桃 ♠，奖励牌是梅花 ♣。换视角或主题不会改变花色。打开牌堆能看按点数排序的剩余奖励牌。实际抽取顺序在终局才可用[随机凭证](game-randomness.md)重建。

### 回合制对战小游戏（测试）

| 模式 | 初始金币 | 目标 | 最多回合 |
| --- | ---: | ---: | ---: |
| 快速 | 100 | 60 赞 | 25 |
| 标准 | 500 | 300 赞 | 75 |

入队前选角色、可选的 Harness 和一套符合规则的技能。查看图鉴可以对照各模式的数值。账号能保存最多 10 套私人预设，在不同设备上使用。预设里有模式、角色、Harness、按顺序排列的技能和可选名称。覆盖前需要确认，加载只填表，不排队也不扣费。旧配装不再符合规则时，页面会指出具体问题。

自定义预设可填写最长20个Unicode码点的私人名称，可重名、可清空。改名不加载或修改配装／模式。名称随本人预设导出并在删号时移除。

每轮有 30 秒一起决定购物和出招，旧局和历史回放沿用当时的时限。没眩晕时必须选主招。若能买到解除眩晕的道具，选好道具后还要选主招，再点「确认方案」。如果购物后仍然眩晕，点「跳过出招」。超时按自动规则处理。

#### 为什么刚买完东西就过载了？

双方用的是同一块电池。比如购物后还剩 10 点电，你报 6，对手报 4，刚好够用。对手改报 5，总需求就超了，两边都过载。只有一方用电且超出余量时，另一方的零耗电技能仍按自己的资源条件结算。

超出电量后，电池清零。过载方不会为失败的技能付费，技能也不生效。已购商品保留。Flash 连答会单独检查电量。

过载按失败付款时记录的事实高亮共享电能、混合支付的瞬发与 API、仅 API 或实际不足的订阅额度。总量构成瓶颈时也标出总量。API 保持数值显示，提示随结算时间轴出现并保留到本次演出结束。旧记录缺少细分信息时只显示通用说明。金币不足仍是非法方案。图像不足与 Token 不足一样提示风险，允许确认后故意释放。失败动作不付款、不得赞、不施加效果，并按原规则过载／取消后续动作，图像余额不会为负。

#### 技能、被动和抵抗

订阅挤兑施加两层（蒸馏 I／II 为一／两层），每层锁定 90 K 瞬发上限，层数无上限，持续到下次订阅总量刷新。被挤出的余额保留，不能用于付款，提前净化可恢复。瞬发刷新仍受锁定限制。瞬发条分别显示可用额度、锁定额度及其中余额。

倍速的基础Token、电能与图像费用乘3，技能最终得赞翻倍，1轮过载变2轮。金币费用不变。各档雷霆及蒸馏版改为自身过载，24／20／12赞保持，眩晕仍是独立状态。Claude Code每次成功施加一种敌方负面Buff独立得1赞，同Buff多层／重复不多计，完全抵抗不计，衍生SOTA不递归且此赞不按技能翻倍。Antigravity普攻加2。Copilot仅在轮初严格落后且技能原始基础赞为正时加2。旧局与回放保留原规则。

每个角色的固有被动持续生效，不占配装。ChatGPT 保留图像额度，DeepSeek 保留无订阅资源。Claude 成功施放原始基础得赞大于零的主技能时，按释放前敌方 debuff 总层数增加基础赞。若己方得赞严格领先，增加两倍层数。额外技能和连答不触发。Gemini 的普攻类技能基础加 1，包含 Flash 连答，蒸馏 PUB41 仍属特殊技能。原有衰减及后续增减、倍率继续生效。

GLM 常驻抵抗 25%，严格落后时为 50%。DeepSeek 常驻效果命中 25%，严格领先时为 50%。主技能、各额外槽位与每批连答分别取双方共同的步骤得赞快照。向敌方施加的每层减益独立按 `min(1,(100+命中)/(100+抵抗))` 判定。过载、倍速等状态和自身副作用不参与。部分抵抗只施加成功层，全部抵抗不加层也不刷新。SOTA 追加减益须由成功施加触发，自身另行抵抗，不递归。旧局沿用保存的旧图鉴与规则。

正常施加、部分抵抗、全部抵抗各有反馈，单回合连答按三档递进并封顶。静音及减少动态仍显示相同结果与数值。

#### 引导、计时和结算演出

新手引导在浏览器本地运行，可随时跳过并重看，浏览器记住完成或跳过状态。引导配装为 ChatGPT＋Codex＋用量重置＋Hello, world!＋重新生成＋加速猛蹬＋图文并茂，对手为 Claude，完整十轮快速对战以 66∶60 险胜结束。讲解及操作等待玩家，不真实匹配、不扣积分、不发奖励、不创建真实记录。“使用教学配装”只填写大厅表单，中途刷新后从头开始。其他标签页出现真实排队或对局时立即恢复真实状态。

配装、选招和状态卡片直接显示效果摘要。词条详情区分原版／蒸馏版本，相关术语可以点击，桌面并排阅读关联解释，手机支持跳转与返回。玩梗独立作为引用展示。

关闭的游戏和模式禁用匹配，学习、词条、历史及已开始的对局仍可访问。页面可见时定期刷新配置，重新聚焦及入队失败后立即同步，并区分游戏关闭、模式关闭与匹配条件变化。

正式对局本人仍需确认时，不足五秒会强调倒计时和操作区。开启音效后每秒最多一次短提示。提交、锁定、超时或自动过载跳过后停止。后台不播放，返回不补播，减少动态模式保留静态强调。

双方锁定或超时后，服务端立即结算，并按内容依次展示方案、购物充电、费用过载、净化与 Buff、实得赞及轮末变化。每一步单独确定时长，连续技能逐个展示，总时长不限。全部结束后新一轮才开始完整 30 秒。资源由服务端提供前后值，界面播放数字和有上限的资源条。API 余量、金币和试用余量只用数字。轮初补充也有动效，不缩短下轮选招。成功施放才展示动作图。眩晕 Buff 和过载状态各有独立 Q 版图。角色、技能、终局和 Harness 使用随程序打包的透明插画。

对战中的“结算日志”可分页查看已结算轮次，不暂停计时。重连按服务端时间继续，不补播过期动画。减少动态效果模式保留完整数值和原因。最终胜负与账务立即提交，界面播完本轮剩余演出再显示胜负图。

竞标按顺序展示奖励抽取、双方亮牌、整个奖池的归属，滚动页面时演出仍保持可见。减少动态模式保留静态牌面和结果。回合制对战中，本人的倍速模式使用全页加速光线，过载使用独立警示，过载优先。对手状态不影响本人的全页效果，减少动态模式保留静态提示。

音乐和音效分别开关，默认关闭，按游戏记住当前浏览器的选择。回合制对战小游戏（测试）音乐按本人过载、倍速、普通对战的优先级播放，共用时间轴，下一拍开始、一拍完成交接。最后一轮完整演出结束后进入结果音乐。修改模式、配装或开始排队时回大厅音乐。失败切断背景，若音效开启则播放一次短片段后静音。账户页本机偏好提供轻量版和无损版音乐，下次开启或进入游戏时生效。页面进入后台暂停声音，离开游戏释放资源。

### 历史和隐私

你和管理员可以查看最近 30 天的完整结果。对战过程中，对手尚未使用的配装保持隐藏，终局后开放。个人导出不含对手的身份或姓名副本。

超过 30 天后，只有管理员能查长期匿名档案，协管没有这项权限。档案保留规则、配装、轮次、随机抽样和结果，移除账号、原始对局与账务标识、绝对时间、付款来源和跨局关联。删号立即移除或匿名化关联资料。

管理员可一次下载 ZIP，里面有逐行记录 `records.ndjson` 和完成清单 `manifest.json`。匿名下载也包含最近记录的匿名版本。设定时间范围时，只能选到仍保留日期的记录。下载中途过期的记录会在清单中列出跳过数。下载中断需要重新开始，完整包应含完成清单。
