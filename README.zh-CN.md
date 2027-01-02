# NonbiriAPI

[English](README.md) · [首次部署](docs/first-run-setup.md) · [升级旧站](docs/database-upgrades.md) · [HTTP 接口](docs/api-contract.md) · [寻求帮助](SUPPORT.md)

NonbiriAPI 是可自行部署的 AI 网关。社区成员可以用一个地址调用不同来源的 AI 模型。你可以接入自己的服务，也可以用大家分享的公益模型，或把部分额度捐给社区。以后想换服务商，修改模型的来源就行，客户端仍然用原来的名字。站点管理人员可以审核捐赠、设置积分价格，按请求 ID 排查一次调用。

这里介绍的是 **v1.6.3** 的源码。你访问的站点可能还在用其他版本，差异见[版本记录](CHANGELOG.md)。

> **内容提示**　公开仓库含仅供成年人的美术资源。用户站和管理站默认隐藏这部分内容。部署或分发前请先了解[美术开关](docs/gacha.md#artwork-availability)。

## 在客户端里使用

已经拿到站点地址的话，用 Discord 登录用户站即可，无需安装本项目。

1. 打开「API 接入」，点「创建密钥」。完整密钥只显示一次，请当场保存。更换后，所有客户端里的旧密钥会立即失效。
2. 选一个模型。用公益模型时，先到「公益」看使用条件、价格和最低输入长度。用自己的服务时，先[接入服务商](#接入服务商)。
3. 在客户端里选「OpenAI 兼容」，对照「API 接入」填写下面三项。

| 客户端里的字段 | 填什么 |
| --- | --- |
| API 地址（Base URL） | 用户站显示的地址，例如 `https://api.example.com/v1`。如果客户端会自动加 `/v1`，填到域名即可。 |
| API 密钥 | 刚才保存的**本站 API 密钥**。接口文档里叫 `CallerKey`。服务商发的密钥只填在「我的服务」里。 |
| 模型名 | 连同前缀一起复制。选中模型还能查看它支持哪些接口。 |

**先试连接，不花积分。** 展开「检查 API 接入」，复制本站的 `curl` 命令读取 `GET /v1/models`。如果返回 HTTP 200 但 `data` 为空，说明密钥能用，账号暂时没有可调用的模型。如果能看到模型，提问却失败了，打开「记录 → 调用记录」，按请求 ID [查找失败原因](docs/api-contract.md#request-failure-observations)。实际调用模型可能产生费用。

**试用某个接口。** 在「公益」选好接口，点「接入与预检」。同一个模型可能还能做向量化，聊天却暂时没有来源。先看自己能否使用，再核对聊天的最低输入长度。切换接口后，示例正文和调试命令都会跟着变。打开调试页不会自动开始调试。

如果依靠固定种子或指定的采样值来复现实验，请留意模型是否允许[自动忽略不支持的可选参数](docs/request-admission.md#optional-sampling-parameters)。实际略过了哪些参数，可以在调用记录里查看。

### 接入服务商

打开「我的服务 → 服务」，填入服务商给的 API 地址和密钥。默认协议是 OpenAI 兼容，其他协议按需选择。点「添加并获取模型」，勾选要用的模型并保存。服务已经保存但没拿到列表时，可以在原服务里重试，也可以手动添加模型。

假设客户端已经在用 `my/chat`。第二家服务也有 `chat` 时，可以单独取名 `my/chat-2`，两个名字各用各的来源。希望两家都能接到 `my/chat` 的请求时，再选「接到已有模型」。保存前可以核对服务、密钥标识和上游模型名。

想分享额度，可以从密钥发起捐赠，选择范围和限额。更换服务商密钥后，自用会改用新密钥。已通过审核的捐赠保留原来的密钥版本。如果不想再分享旧密钥，请撤回授权，或提交新密钥并等候审核通过。详见[服务、模型列表与捐赠](docs/service-connections.md)。

## 配置与部署

一个 Go 进程提供两套内嵌的 React 站点，分别使用独立主机名，共用一个本地 SQLite 数据库。生产环境面向 Linux/amd64，Windows 可用于开发和构建验证。

| 你准备做什么 | 从哪里开始 |
| --- | --- |
| 搭建新站 | [准备两个主机名、Discord 应用和主密钥](docs/first-run-setup.md)。把[环境文件](admin.env.example)放在仓库外，首次启动前不要创建空数据库文件。 |
| 安装程序 | [从源码构建](#构建与开发)，再[配置服务和 HTTPS 反向代理](docs/deployment.md)。忘记加 `-tags dist` 会看到开发占位页。 |
| 开放注册 | 新站默认处于维护状态，注册和公共功能都关闭。先设置 [Discord 进入条件](docs/discord-access.md)、确认本站条款并演练恢复。只在登录时核验无需机器人。 |
| 升级旧站 | [核对来源版本](docs/database-upgrades.md)，用一致的备份演练。停服并保存完整的恢复材料后，结构和标记完全匹配的 v1.6.2 可直接切换程序。更早的受支持版本需先手动运行[离线升级脚本](scripts/migrations/v1.6.2/README.md)。 |

**从 v1.6.0 或更早版本升级会清空「饲养大肥鱼」的关卡、期次、游玩进度和排行。** 请在旧站停服前导出要保留的关卡，停服后做好完整备份。升级会隐藏该活动、撤销排期，并为已扣票且尚在游玩或核验的挑战退票。已结算的收支、解锁费用和账务凭据保留。详见[升级和恢复说明](docs/database-upgrades.md#fat-fish-data-loss-in-schema-65)。

v1.6.3 直接创建或打开带有 `v1.6.2` 标记的 **schema 66** 数据库。离线工具可以从 v1.3.10 至 v1.6.1 的正式版升级。从 v1.6.1 升级会保留游戏资料，为请求日志建立索引。新旧模型的可选参数自动忽略开关默认关闭。更早的受支持版本先用 v1.3.12 的工具中转。账号导出格式为 44。请配套保管数据库及其 SQLite 辅助文件、主密钥、配置和程序。升级只能向前进行。切换前先核对部署工具规定的[恢复条件](docs/database-upgrades.md#recovery-after-an-interruption)。部署一旦提交，或已开始尝试重新开放，就要保留现有数据库和后续写入，不能用旧快照覆盖。

## 构建与开发

准备 Go **1.26.11**、Node.js **22.23.4+**（22.x）、**24.22.1+**（24.x）或 **26.12.1+**（26.x）、npm **12.0.1** 和 Bash（Windows 用 Git Bash）。在仓库根目录执行以下命令。

```sh
npm --prefix web ci
npm --prefix web run build
CGO_ENABLED=0 go build -buildvcs=true -tags dist -trimpath -o nonbiriapi .
```

构建出的程序已包含两套网站，部署时无需另外安装 Node.js 或 C 运行时。[贡献指南](CONTRIBUTING.md)介绍本地检查、浏览器测试和 CI。

## 架构

| 从一次请求看 | 代码入口 |
| --- | --- |
| 启动、恢复与请求分发 | `main.go`、`internal/app/`、`internal/db/` |
| 连接服务商、访问上游 | `internal/connector/`、`internal/forward/`、`internal/egress/` |
| 结算积分、导出或删除账号数据 | `internal/ledger/`、`internal/lifecycle/` |
| 审阅管理助手提议的操作 | `internal/aiagent/`、`internal/agentrequest/` |
| 查找站点页面与共用控件 | `web/src/user/`、`web/src/admin/`、`web/src/shared/` |

共用控件采用 React Aria Components 和原生 HTML。游戏画布和图表独立绘制，读屏支持有一定限制。

## 可选游戏与美术资源

「鲸鱼湾小筑」支持领养、喂养、装扮和跨账号串门。串门时可以看见正在用餐或帮工的客鲸。屋主可以雇佣自愿帮工的客鲸，玩家可通过来往获得社交奖励。小鲸币和海螺碎片可用于站内奖励，也可由获授权的管理人员调整。游戏和独立兑出开关默认关闭。管理员可调整小鲸自动出门时先找邻居的概率和最多查看的户数。[鲸鱼湾小筑](docs/api-contract.md#whale-haven)

《竞标对决》《回合制对战小游戏（测试）》和《AI 昆特牌》各提供一款可免费挑战的内置陪玩。服务持续运行时可以关页后继续，结束后可从自己的席位逐步复盘。服务重启会取消未完局、清退候场。鲸鱼湾的串门、工资与离线生产仍按原有时间结算。[游戏陪玩](docs/ai-players.md)

《贪玩蓝鲸（测试）》有急速航次、标准航次、无尽深潜、首领连战和护航救援五种玩法。标准通关可用同一张门票续潜，升级选卡时能保存退出。急速和标准分别解锁 A0～A20，无尽沿用标准进阶。每种玩法各有一张排行榜，可查近 7 天、近 30 天和总榜。首次达标奖励共 65 份。另有六枚荣誉徽章，每枚可领 10 捐赠回馈，不增加通用或游戏积分。点开带红点的徽章，查看详情后手动领取。以前解锁的也能补领。

游戏默认关闭，管理员可设置门票（默认 100 悠哉积分）、五项基础奖励和六档共十八项分段奖励。[玩法与结算](docs/api-contract.md#blue-whale-test)

《真·抽卡模拟器》新增[十套羊年春节 SP](docs/gacha.md#year-of-the-sheep)。每位角色各有一张全年龄卡和一张 R-18 卡。每张卡自成一套，获得后即可解锁对应插画和一套能随明暗模式切换的动态装扮。十个奖池模板均未排期，不会自动开池。分层美术和「明天你好」「琥珀誓章」等装扮的制作说明见[美术指南](docs/gacha-art.md)。

五位原创角色 ChatGPT、Claude、DeepSeek、Gemini 和 GLM 均设定为年满 18 周岁的成年女性。常规版和 Q 版是同一角色的不同画风，年龄设定相同。

公开源码包含仅供成年人的裸露美术及其衍生资源，涉及五套 R-18 春节 SP 和两套限定 SSR。「糖夜迷藏」有 ChatGPT、Claude 两张卡，含透明服装。「安可谢礼」有 Gemini、GLM、DeepSeek 三张卡。这两套 SSR 均不赠送专属整站装扮。

用户站和管理站默认禁用 [R-18 美术](docs/gacha.md#artwork-availability)，管理员可以启用。禁用时，缩略图、封面、插画、动画图层和装扮等均使用占位图或安全背景，收藏、抽卡结果和已保存偏好都会保留。

## 技术文档

| 你想做什么 | 文档 |
| --- | --- |
| 接入模型 | [HTTP 契约](docs/api-contract.md)、[协议与接口对照](docs/direct-inference.md)、[消息格式](docs/content-protocols.md)、[请求检查顺序](docs/request-admission.md) |
| 配置请求转发 | [Gateway 模型设置](docs/gateway-model-controls.md)、[会话请求头](docs/charity-session-headers.md)、[Cloudflare 出站](docs/cloudflare-egress.md) |
| 运营公益模型 | [绑定捐赠密钥](docs/charity-bindings.md)、[定价与用量](docs/charity-context-pricing.md)、[折扣](docs/charity-discounts.md)、[自动暂停与恢复](docs/api-contract.md#413-smart-donated-key-backoff) |
| 委派管理工作 | [协管权限](docs/steward-permissions.md)、[协管自动化](docs/steward-automation.md)、[管理操作记录](docs/api-contract.md#79-management-operation-history) |
| 启用实验性管理助手 | [访问与审批](docs/api-contract.md#78-experimental-ai-assistant)、[预置](docs/ai-agent-presets.md)、[ChatGPT](docs/chatgpt-agent.md)、[Codex](docs/codex-agent.md) |
| 看运营数据 | [有多少人在用、低活跃清理执行了多少次、积分流向哪里](docs/activity-and-credits.md) |
| 管理平台积分 | [公益留存与销毁、两种积分互转和活动专款](docs/activity-and-credits.md#manage-platform-credits) |
| 维护站点 | [配置参考](docs/configuration.md)、[数据库访问](docs/database-access.md)、[性能验证](docs/performance-validation.md)、[数据留存与删除](docs/data-lifecycle-checklist.md) |
| 开发游戏 | [游戏模块](docs/game-modules.md)、[随机性](docs/game-randomness.md)、[对战](docs/duel-games.md)、[游戏陪玩](docs/ai-players.md) |
| 查阅玩法 | [二十一点](docs/blackjack.md)、[稳稳地接住你](docs/steady-catch.md)、[AI 昆特牌](docs/ai-gwent.md)、[垂钓手记](docs/lake-notes.md)、[大肥鱼编辑器](docs/fatfish-editor.md) |
| 开展活动 | [真·抽卡模拟器](docs/gacha.md)、[美术资源](docs/gacha-art.md)、[签到](docs/attendance.md)、[活动周期](docs/limited-activities.md)、[绘本活动](docs/image-activity.md)、[奖励](docs/rewards.md) |
| 准备发布 | [发布检查](docs/release-checklist.md)、[仓库设置](docs/github-settings.md) |

## 隐私与许可

活跃统计保留最近 400 个站点日的参与记录。你可以导出自己在哪天用过哪些功能。删号后，系统解除这些记录与你账号的关联，保留当时的人数。

实例运营者按本站实际做法维护隐私政策和服务条款。上游服务商有各自的数据留存政策，即使设置了 `store:false`，也可能保留数据。受限错误诊断可能包含上游回显的内容。发现漏洞请[私下报告](SECURITY.md)。

代码采用 [AGPL-3.0](LICENSE)。署名见 [NOTICE](NOTICE)、[前端声明](web/THIRD_PARTY_NOTICES.md)和[音频署名](web/src/shared/assets/game-audio/NOTICE.md)。
