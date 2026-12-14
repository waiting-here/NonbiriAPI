# 二十一点 / Blackjack

## 中文

**先选金额，再点「加入队列」。** 选快捷金额不会扣款。加入队列时，系统先从游戏积分钱包预留基础投入，不够的部分再用通用积分补齐。本次投入和三项费率随之确定。发牌前退出会原路退还，发牌后就不能退了。

### 一局有多久

全站一张牌桌，最多九席，一人也能开局。服务器每分钟第 0 秒和第 30 秒开一局。全桌提前完成时，剩余时间用来展示结果，下一局照常开。空局不留记录。

| 阶段 | 时长 | 你能做什么 |
| --- | --- | --- |
| 落座 | 5 秒 | 确认座位，保存随机承诺，或退出退款 |
| 决策 | 20 秒 | 和其他玩家同时操作。倒计时结束时，未完成的手牌自动停牌 |
| 结果 | 至少 5 秒 | 看每手牌的输赢、费用和实收。想再玩就重新排队 |

系统按首次有效入队的顺序安排座位。前九人入座，最多 4,096 人候补。有人在落座时退出，队首就能补位。没排到会保留位置，可以随时退出退款。刷新、重试或多开标签页都不会改变位置。玩完一局后，系统不会自动续投或保座。

### 怎么算 21 点

每局重新洗六副完整的牌。A 算 1 点或 11 点，J、Q、K 各算 10 点。**起手两张牌分别是 A 和一张 10 点牌**，就是自然二十一点，优先于普通 21 点。庄家软 17 停牌，按美式规则先检查是否拿到自然二十一点。全桌完成决策之前，底牌保持隐藏。

每个座位每秒最多处理一次操作。同一批要牌按轮换后的座位顺序发牌。

落座阶段即可保存本局随机承诺；底牌和未来牌序只在服务端保存。全桌完成决策并提交结果后可核验种子与洗牌抽样，详见[随机验证说明](game-randomness.md)。

- **要牌**会补一张牌，超过 21 点就爆牌。
- **停牌**会结束这一手的操作。
- **加倍**要再付一份基础投入。补一张牌后自动停牌。
- **分牌**也要再付一份基础投入。两张牌点值相同才能拆成两手，每局最多分一次。普通分牌后可加倍。分 A 后每手只补一张，随即停牌。分出来的 21 点算普通 21 点。

余额不够加倍或分牌时，手牌保持原样。一人一局最多投入四份基础金额。没有保险、投降、五龙或旁注。

### 投入和到账

新安装的站点默认关闭游戏。基础投入默认为 1,000～50,000，每档相差 1,000，初选 5,000。默认快捷金额是 1,000、5,000、10,000、50,000。管理员可调整限额和步长，设置 0～8 个符合限额和步长的不同快捷金额。留空就隐藏快捷按钮。手机和桌面都按三行三列显示座位。

五项新人任务各奖励一次，分别是完成一局 1,000、赢一手 2,000、爆牌 3,000、达到 21 点 4,000、拿到自然二十一点 5,000。自然二十一点获胜可以同时满足完成、获胜、21 点和自然四项。分牌后得到的 21 点只算普通 21 点。系统取消不发奖。新人奖励不计入利润榜。

每手牌先算应返总额。输牌为零，平局返本金，普通胜局返本金的 2 倍，自然二十一点获胜返本金的 2.5 倍。再分别扣除平台、低保池和疯四池费用，默认各 1%，每项向下取整到毫积分。扣完三项后，剩下的金额（含返还的本金）全部以通用积分到账。输牌不另收费。

| 单手基础投入 1,000 | 通用积分到账 | 两个钱包合计变化 |
| --- | ---: | ---: |
| 失败 | 0 | −1,000 |
| 平局 | 970 | −30 |
| 普通获胜 | 1,940 | +940 |
| 自然二十一点获胜 | 2,425 | +1,425 |

平局也要扣费。按上表，投入 1,000 后打平，实收 970，净少 30。默认规则下，长期预期收益为负。

### 断线、退票和记录

牌序由安全随机洗牌决定，不根据玩家输赢调整。旁观者可看公开牌局。在座玩家可发送限频的预设表情，没有自由聊天。页面展示发牌、点数、爆牌及到账变化，减少动态模式保留全部数值。

断线或关页不会暂停牌局。未完成的手牌到时自动停牌。

| 情况 | 怎样处理 |
| --- | --- |
| 服务重启 | 取消未结算的整桌，按付款来源退回所有投入，不抽水。候补离队并原路退款。已结算的结果保留 |
| 维护或关闭游戏 | 候补和未发牌的席位退款。已经发牌的牌局继续 |
| 账号被封禁 | 已发牌的席位自动停牌 |
| 删号 | 移除身份后继续结算，不影响其他人。无法入账的款项按币种计入相应的外部账户 |

你可以在页面查最近 30 天的记录。之后仅管理员能查匿名牌局资料。个人导出包含自己的排队、付款和牌局记录，隐藏他人的支付来源、身份以及尚未揭示的庄家底牌。

音效默认关闭，当前浏览器会记住你的选择。发牌、翻牌、加倍、分牌、自然二十一点和爆牌各有音效，页面进入后台时暂停。

管理员历史页可下载单个 ZIP，内含 NDJSON 数据及完成清单。匿名下载同时包含长期档案和近期资料的匿名版本，移除账号、原桌号、绝对时间及付款来源。

## English

**Pick a stake, then join the queue.** A shortcut only selects the amount.
Joining reserves the stake, taking game credits first and general credits for
the rest. The stake and three fee rates are fixed at that point. Leaving before
the deal refunds the original wallets. After the deal there is no refund for leaving.

### How long is a round?

A single table seats up to nine players and starts with one. Rounds start at
0 and 30 seconds past each server minute. An early finish extends the result
display without changing the next start. Empty rounds leave no records.

| Phase | Time | What you can do |
| --- | --- | --- |
| Seating | 5 seconds | Save the commitment or leave for a refund. |
| Decisions | 20 seconds | Play alongside the other seats. Unfinished hands stand at the deadline. |
| Results | At least 5 seconds | Check each hand and its payout. Join the queue again to play another round. |

The server seats the first nine accepted entries in order. Up to 4,096 more
can wait. Leaving during seating frees the seat for the next player.
Waiters keep their place across rounds and can leave for a refund at any time.
Retries and extra tabs preserve position. Seats and stakes never renew automatically.

### What counts as blackjack?

Every round shuffles six complete decks. Aces count as 1 or 11 and face cards as 10. The dealer stands on soft 17 and peeks for natural blackjack. The hole card stays hidden until decisions finish. A natural is an ace and a ten-value card in your first two cards. It beats an ordinary 21. Each seat can act once per second. When several seats draw together, their order rotates.

Save the random commitment during seating. The hole card and undealt shoe stay server-side until decisions end and the result commits. The revealed seed and shuffle draws can then be checked using the [verification guide](game-randomness.md).

- **Hit** to draw one more card. Going over 21 busts the hand.
- **Stand** to finish the hand.
- **Double** to add one base stake and draw one final card.
- **Split** two cards with equal values into separate hands for one more base stake. You can split once. You can double after an ordinary split. Split aces draw one card each and stand. A 21 after a split counts as an ordinary 21.

If you cannot fund a double or split, your hand stays as it was. The maximum
stake across both hands is four base stakes. There is no insurance, surrender,
five-card bonus or side bet.

### Stakes and payouts

Fresh installations start with the game disabled. Defaults range from 1,000 to
50,000 in steps of 1,000, with 5,000 selected. Administrators can change
these values and set up to eight distinct shortcut amounts within the range
and step. The defaults are 1,000, 5,000, 10,000 and 50,000. An empty array
hides the shortcuts. Seating uses a 3×3 grid on phones and desktops.

Once-only newcomer awards are 1,000 for completion, 2,000 for a first winning hand, 3,000 for a first bust, 4,000 for a first 21 and 5,000 for a first natural. A natural can qualify for completion, win, 21 and natural together. A split 21 does not qualify as a natural. System cancellations do not award credits, and rewards do not enter profit rankings.

Gross returns per hand are zero for a loss, one stake for a push, two for a win and 2.5 for a winning natural. Platform, welfare and Thursday fees default to 1% each, independently rounded down to integer milli-credits. The complete net return, including principal, is general credits. For a stake of 1,000 at the default rates, even a push costs 30 credits.

| Outcome | General credits received | Net change in total credits |
| --- | ---: | ---: |
| Loss | 0 | −1,000 |
| Push | 970 | −30 |
| Win | 1,940 | +940 |
| Winning natural | 2,425 | +1,425 |

There is no extra fee on a zero return. Expected long-term returns are
negative under the default rules. Shuffling is independent of past results.

### Disconnections, refunds and records

Spectators see public cards. Seated players can send rate-limited preset emotes. Free chat is unavailable. Dealing, scores, busts and payouts have motion feedback, with all values preserved in reduced-motion mode.

Disconnecting does not pause play. Restart cancels an unsettled table and refunds all original assets without fees, clears and refunds waiting entries and never rolls back committed results. Maintenance or closure refunds waiters and undealt seats while dealt tables finish. Banned seats stand automatically. Deleted identities are detached without cancelling others, and unavailable payouts go to the appropriate external asset account.

Personal history remains available for 30 days, followed by administrator-only anonymous game facts. Account export includes the user's safe queue, payment and game records without other players' identities, funding sources or hidden dealer cards. The game has a dedicated cover and dealing, reveal, double, split, natural and bust effects. Sound starts off, remembers this browser's choice and pauses in the background.

Administrators download one ZIP containing NDJSON records and a completion
manifest. Anonymous downloads combine archived facts with recent records
stripped of accounts, original table IDs, absolute times and payment sources.
`GET /admin/api/games/blackjack/history/download?dataset=recent|anonymous`
uses the administrator session and streams ten tables per read. One download
per game may run at a time, for at most one hour, with a 30-second stalled-write
limit. Restart interrupted downloads. Existing paged JSON exports are unchanged.
