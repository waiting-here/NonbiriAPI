package adminapi

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game/fishing"
	"github.com/waiting-here/NonbiriAPI/internal/language"
)

type localizedCatalogText = language.Bilingual

type siteConfigCatalogEntry struct {
	Key               string                `json:"key"`
	Group             string                `json:"group"`
	ValueType         string                `json:"type"`
	Title             localizedCatalogText  `json:"title"`
	Description       localizedCatalogText  `json:"description"`
	Unit              *localizedCatalogText `json:"unit"`
	Nullable          bool                  `json:"nullable"`
	NullWritable      bool                  `json:"null_writable"`
	RawDefault        any                   `json:"raw_default"`
	EffectiveFallback any                   `json:"effective_fallback"`
	Minimum           any                   `json:"minimum"`
	Maximum           any                   `json:"maximum"`
	Step              any                   `json:"step"`
	AllowedValues     []string              `json:"allowed_values"`
	ZeroSemantics     localizedCatalogText  `json:"zero_semantics"`
	NullSemantics     localizedCatalogText  `json:"null_semantics"`
	EmptySemantics    localizedCatalogText  `json:"empty_semantics"`
	IndependentGates  []string              `json:"independent_gates"`
	WriteEndpoint     string                `json:"write_endpoint"`
}

type catalogMetadata struct {
	group       string
	title       localizedCatalogText
	description localizedCatalogText
	unit        localizedCatalogText
	gates       []string
}

func catalogText(zh, en string) localizedCatalogText {
	return localizedCatalogText{Zh: zh, En: en}
}

var (
	unitNone    = catalogText("无", "none")
	unitCount   = catalogText("个", "count")
	unitRPM     = catalogText("每分钟请求数", "requests/minute")
	unitSecond  = catalogText("秒", "seconds")
	unitMinute  = catalogText("分钟", "minutes")
	unitMilli   = catalogText("积分", "credits")
	unitToken   = catalogText("Token", "tokens")
	unitPercent = catalogText("百分比", "percent")
	unitBP      = catalogText("基点", "basis points")
	unitTimes   = catalogText("倍", "multiplier")
)

// catalogMetadataByKey is the compile-time semantic source for every exact
// site-config key. Runtime alert_prefs_* rows use a separate bounded generic
// descriptor because their suffixes are data, not new configuration types.
var catalogMetadataByKey = map[string]catalogMetadata{
	KeyArtworkR18Disabled:            {"activities", catalogText("禁用 R-18 内置美术素材", "Disable R-18 built-in artwork"), catalogText("默认开启。开启后，R-18 卡牌、封面、插画和装扮显示替代图，不能新选为背景或封面；收藏、抽卡结果和已保存偏好保留。", "On by default. R-18 cards, covers, illustrations and appearances use a safe substitute and cannot be newly selected as a background or cover. Collections, draw results and saved preferences are preserved."), unitNone, nil},
	KeyGatewayUserAttributionEnabled: {"connector", catalogText("发送 Gateway 费用归因标签", "Send Gateway cost attribution"), catalogText("默认不发送。开启后，Gateway 聊天和向量请求携带可关联同一用户的伪名，仅供网关费用归因。", "Off by default. When enabled, Gateway chat and embedding requests carry a pseudonym that links requests from the same user for gateway cost attribution."), unitNone, nil},
	KeyNonStreamKeepaliveEnabled:     {"connector", catalogText("非流式 JSON 保活", "Keep non-streaming JSON requests alive"), catalogText("默认关闭。开启后，已受理的非流式 JSON 请求会定期发送空白。首次保活后 HTTP 状态为 200，后续错误写入 JSON；客户端须读取错误内容并设置足够长的总超时。音频接口不适用。", "Off by default. Accepted non-streaming JSON requests periodically send whitespace. After the first keepalive, HTTP status stays 200 and later errors are returned in JSON. Clients must inspect errors and allow enough total request time. Audio routes are excluded."), unitNone, nil},
	KeyNonStreamKeepaliveInterval:    {"connector", catalogText("非流式保活间隔", "Non-streaming keepalive interval"), catalogText("首次及后续保活的等待时间，默认 60 秒，范围 5–120 秒。首次保活前仍返回真实 HTTP 错误状态。间隔须低于代理的空闲超时，并留出网络延迟余量；120 秒余量较小。保存后对新受理请求生效。", "Delay before the first and each later keepalive: 60 seconds by default, from 5 to 120. Errors before the first keepalive retain their HTTP status. Keep this below the proxy idle timeout with room for network delays; 120 seconds leaves little margin. Changes apply to newly accepted requests."), catalogText("秒", "seconds"), []string{KeyNonStreamKeepaliveEnabled}},
	KeySiteName:                      {"identity", catalogText("站点名称", "Site name"), catalogText("显示在用户站和管理站的页头及浏览器标签页。", "Appears in the header and browser tab of both sites."), unitNone, nil},
	KeySiteLogoURL:                   {"identity", catalogText("站点标志地址", "Site logo URL"), catalogText("使用来自其他网站的公开 HTTPS 图片。", "Use a public HTTPS image hosted on another site."), unitNone, nil},
	KeyLegalPrivacyOverrideZh:        {"legal", catalogText("隐私政策覆盖（中文）", "Privacy override (Chinese)"), catalogText("覆盖内置中文隐私政策，保留段落与制表符。", "Custom text for the built-in Chinese privacy policy."), unitNone, nil},
	KeyLegalPrivacyOverrideEn:        {"legal", catalogText("隐私政策覆盖（英文）", "Privacy override (English)"), catalogText("覆盖内置英文隐私政策，保留段落与制表符。", "Custom text for the built-in English privacy policy."), unitNone, nil},
	KeyLegalTermsOverrideZh:          {"legal", catalogText("服务条款覆盖（中文）", "Terms override (Chinese)"), catalogText("覆盖内置中文服务条款，保留段落与制表符。", "Custom text for the built-in Chinese terms."), unitNone, nil},
	KeyLegalTermsOverrideEn:          {"legal", catalogText("服务条款覆盖（英文）", "Terms override (English)"), catalogText("覆盖内置英文服务条款，保留段落与制表符。", "Custom text for the built-in English terms."), unitNone, nil},
	KeyLegalAuthoritativeLocale:      {"legal", catalogText("法律文本权威语言", "Authoritative legal language"), catalogText("声明中英文文本发生冲突时优先采用的语言。", "Declares which language prevails if the legal versions conflict."), unitNone, nil},

	KeyDefaultEndpointLimit:           {"limits", catalogText("默认端点上限", "Default endpoint limit"), catalogText("用户未单独配置时可创建的端点数量；不是显式用户值的上限。", "Endpoint count used when a user has no override; it is not a cap on explicit user values."), unitCount, nil},
	KeyDefaultEndpointKeyLimit:        {"limits", catalogText("默认端点密钥上限", "Default endpoint-key limit"), catalogText("每个端点可保存的物理密钥数量上限。", "Maximum physical keys stored for one endpoint."), unitCount, nil},
	KeyDefaultModelLimit:              {"limits", catalogText("默认个人模型上限", "Default personal-model limit"), catalogText("每个用户可创建的个人逻辑模型数量上限。", "Maximum personal logical models a user may create."), unitCount, nil},
	KeyDefaultBindingLimit:            {"limits", catalogText("默认模型绑定上限", "Default binding limit"), catalogText("每个个人逻辑模型可配置的上游绑定数量上限。", "Maximum upstream bindings for one personal logical model."), unitCount, nil},
	KeyDefaultConcurrencyPerUser:      {"limits", catalogText("单用户重型并发默认值", "Default heavy concurrency per user"), catalogText("同一用户的聊天、图像、音频等重型个人与公益请求共用此上限，初始为 5；用户覆盖值优先。保存后对新请求生效，不中断在途请求。", "Shared by one user's heavy personal and charity requests, including chat, images and audio; initially 5. User overrides take precedence. Changes apply to new requests without interrupting active requests."), unitCount, []string{KeyDefaultLightConcurrencyPerUser, KeyDefaultPerEndpointConc, KeyEgressGlobalConc}},
	KeyDefaultLightConcurrencyPerUser: {"limits", catalogText("单用户轻型并发默认值", "Default light concurrency per user"), catalogText("同一用户的向量、重排、SystemOne 和决策个人与公益请求共用此上限，初始为 15；用户覆盖值优先。保存后对新请求生效，不中断在途请求。", "Shared by one user's personal and charity embeddings, rerank, SystemOne and decisions; initially 15. User overrides take precedence. Changes apply to new requests without interrupting active requests."), unitCount, []string{KeyDefaultConcurrencyPerUser, KeyDefaultPerEndpointConc, KeyEgressGlobalConc}},
	KeyDefaultRPMPerUser:              {"limits", catalogText("单用户每分钟重型公益请求上限", "Heavy charity requests per minute per user"), catalogText("聊天、图像、音频等重型公益请求单独计数；用户覆盖值优先。", "Counts heavy charity requests, including chat, image and audio calls. User overrides take precedence."), unitRPM, []string{KeyDefaultLightRPMPerUser, KeyGlobalRPMPerUser, KeyGlobalRPM}},
	KeyDefaultLightRPMPerUser:         {"limits", catalogText("单用户每分钟轻型公益请求上限", "Light charity requests per minute per user"), catalogText("向量、重排、SystemOne 和决策公益请求单独计数，默认 30；用户覆盖值优先。", "Counts charity embeddings, rerank, SystemOne and decisions separately, default 30. User overrides take precedence."), unitRPM, []string{KeyDefaultRPMPerUser, KeyGlobalRPMPerUser, KeyGlobalRPM}},
	KeyGlobalRPMPerUser:               {"limits", catalogText("单用户每分钟全局请求上限", "Global requests per minute per user"), catalogText("同一用户全部轻型、重型个人与公益请求的合计上限，默认 60；用户覆盖值优先。", "Combined limit for all light and heavy personal and charity requests from one user, default 60. User overrides take precedence."), unitRPM, []string{KeyDefaultRPMPerUser, KeyDefaultLightRPMPerUser, KeyGlobalRPM}},
	KeyGlobalRPM:                      {"limits", catalogText("全站每分钟请求上限", "Site-wide requests per minute"), catalogText("所有用户的模型调用共同使用此上限。", "Request limit shared by model calls from all users."), unitRPM, []string{KeyDefaultRPMPerUser, KeyGlobalRPMPerUser}},
	KeyModelRequestBodyLimitMiB:       {"limits", catalogText("模型调用请求体上限", "Model request body limit"), catalogText("自用与公益聊天、向量请求的最大正文，默认 10 MiB。保存后对新请求生效；1 MiB = 1,048,576 字节。反向代理可能设置更低的上限。", "Maximum body for personal and charity chat and embedding calls, default 10 MiB. Changes apply to new requests; 1 MiB = 1,048,576 bytes. A reverse proxy may impose a lower limit."), catalogText("MiB", "MiB"), nil},
	KeyDefaultPerEndpointConc:         {"limits", catalogText("默认端点并发", "Default endpoint concurrency"), catalogText("同一个上游地址同时处理的请求数；全站并发上限也同时生效。", "Requests that one upstream URL may handle at the same time. The site-wide concurrency limit also applies."), unitCount, []string{KeyEgressGlobalConc}},
	KeyEgressGlobalConc:               {"limits", catalogText("全站出站并发", "Global egress concurrency"), catalogText("所有上游服务同时处理的请求总数。", "Total requests that all upstream services may handle at the same time."), unitCount, []string{KeyDefaultPerEndpointConc}},

	KeyDiscordAccessRules:              {"access", catalogText("Discord 准入条件", "Discord access rules"), catalogText("设置加入哪些服务器、持有哪些身份组可以访问本站。", "Choose which server memberships and roles grant access."), unitNone, nil},
	KeyDiscordRegisteredUserGateExempt: {"access", catalogText("已注册用户免核验", "Exempt registered users"), catalogText("开启后，已注册且未封禁的用户可免于服务器和身份组核验。个人设置优先。启用持续核验时，下一次访问生效。", "Lets registered, unbanned users sign in without server or role checks. Individual settings take priority. Continuous checks apply on the next access."), unitNone, nil},
	KeyOAuthStartRateLimit:             {"access", catalogText("OAuth 启动次数", "OAuth start limit"), catalogText("一个客户端 IP 在窗口内可启动的 OAuth 流程次数。", "OAuth flows one client IP may start within the window."), unitCount, nil},
	KeyOAuthStartRateWindowSecs:        {"access", catalogText("OAuth 启动窗口", "OAuth start window"), catalogText("OAuth 启动次数的统计窗口。", "Counting window for OAuth starts."), unitSecond, nil},
	KeyOAuthStartRatePenaltySecs:       {"access", catalogText("OAuth 启动处罚时长", "OAuth start penalty"), catalogText("超过登录启动次数上限后，该客户端 IP 暂时不能再次发起登录的时长。", "How long a client IP must wait before starting another sign-in after exceeding the limit."), unitSecond, nil},
	KeyMaintenanceMode:                 {"access", catalogText("维护模式", "Maintenance mode"), catalogText("阻止普通业务入口并展示维护状态。", "Blocks regular business entry points and exposes maintenance state."), unitNone, nil},
	KeyMFARequiredLevel1:               {"access", catalogText("Lv1 必须使用验证器", "Require authenticator for Lv1"), catalogText("该等级账号须绑定验证器并验证后才能使用网页账号功能。", "Accounts at this level must enroll and verify an authenticator before using browser account features."), unitNone, nil},
	KeyMFARequiredLevel2:               {"access", catalogText("Lv2 必须使用验证器", "Require authenticator for Lv2"), catalogText("该等级账号须绑定验证器并验证后才能使用网页账号功能。", "Accounts at this level must enroll and verify an authenticator before using browser account features."), unitNone, nil},
	KeyMFARequiredLevel3:               {"access", catalogText("Lv3 必须使用验证器", "Require authenticator for Lv3"), catalogText("该等级账号须绑定验证器并验证后才能使用网页账号功能。", "Accounts at this level must enroll and verify an authenticator before using browser account features."), unitNone, nil},
	KeyMFARequiredLevel4:               {"access", catalogText("Lv4 必须使用验证器", "Require authenticator for Lv4"), catalogText("该等级账号须绑定验证器并验证后才能使用网页账号功能。", "Accounts at this level must enroll and verify an authenticator before using browser account features."), unitNone, nil},
	KeyMFARequiredLevel5:               {"access", catalogText("Lv5 必须使用验证器", "Require authenticator for Lv5"), catalogText("该等级账号须绑定验证器并验证后才能使用网页账号功能。", "Accounts at this level must enroll and verify an authenticator before using browser account features."), unitNone, nil},
	KeyMFARequiredLevel6:               {"access", catalogText("Lv6 必须使用验证器", "Require authenticator for Lv6"), catalogText("该等级账号须绑定验证器并验证后才能使用网页账号功能。", "Accounts at this level must enroll and verify an authenticator before using browser account features."), unitNone, nil},
	KeyRegistrationOpen:                {"access", catalogText("开放注册", "Registration open"), catalogText("控制新的 Discord 身份是否可以创建账号。", "Controls whether a new Discord identity may create an account."), unitNone, nil},
	KeySiteTimezoneOffsetMinutes:       {"economy", catalogText("站点时区偏移", "Site timezone offset"), catalogText("签到与按日活跃使用的 UTC 有符号分钟偏移；产生数据后不可修改。", "Signed minutes from UTC used by check-in and daily activity; immutable after data exists."), unitMinute, nil},

	KeyLevelThreshold2Milli:         {"economy", catalogText("Lv2 自动晋级阈值", "Lv2 auto-promotion threshold"), catalogText("累计捐赠者回馈达到此数值后自动晋级。", "Auto-promotes after cumulative donor reward reaches this amount."), unitMilli, []string{KeyLevelThreshold3Milli, KeyLevelThreshold4Milli}},
	KeyLevelThreshold3Milli:         {"economy", catalogText("Lv3 自动晋级阈值", "Lv3 auto-promotion threshold"), catalogText("累计捐赠者回馈达到此数值后自动晋级。", "Auto-promotes after cumulative donor reward reaches this amount."), unitMilli, []string{KeyLevelThreshold2Milli, KeyLevelThreshold4Milli}},
	KeyLevelThreshold4Milli:         {"economy", catalogText("Lv4 自动晋级阈值", "Lv4 auto-promotion threshold"), catalogText("累计捐赠者回馈达到此数值后自动晋级。", "Auto-promotes after cumulative donor reward reaches this amount."), unitMilli, []string{KeyLevelThreshold2Milli, KeyLevelThreshold3Milli}},
	KeyCheckinMode:                  {"economy", catalogText("签到模式", "Check-in mode"), catalogText("控制签到关闭、全部开放或仅 Lv3 及以上开放。", "Selects disabled, open-to-all, or level-3-and-above check-in."), unitNone, []string{KeySiteTimezoneOffsetMinutes}},
	KeyCheckinMutuallyExclusive:     {"economy", catalogText("每日签到二选一", "Choose one daily check-in"), catalogText("开启后，按站点时区每人每天只能领取通用或游戏积分签到中的一种；各自开关仍有效，已发奖励不追回。", "When enabled, each person can claim either general or game credits once per site day. Each check-in keeps its own availability setting; existing rewards are retained."), unitNone, nil},
	KeyCheckinAwardMinMilli:         {"economy", catalogText("签到奖励下限", "Minimum check-in award"), catalogText("签到随机奖励的最小金额，包含此金额。", "Smallest possible random check-in award, including this amount."), unitMilli, []string{KeyCheckinAwardMaxMilli}},
	KeyCheckinAwardMaxMilli:         {"economy", catalogText("签到奖励上限", "Maximum check-in award"), catalogText("签到随机奖励的最大金额，包含此金额。", "Largest possible random check-in award, including this amount."), unitMilli, []string{KeyCheckinAwardMinMilli}},
	KeyCreditsCapMilli:              {"economy", catalogText("签到积分门槛", "Check-in credit threshold"), catalogText("可用积分达到该值后拒绝新的签到，不截断已准入奖励。", "Refuses new check-ins once spendable credits reach this value; admitted awards are not truncated."), unitMilli, nil},
	KeyGameCheckinMode:              {"economy", catalogText("游戏积分签到模式", "Game-credit check-in mode"), catalogText("独立控制游戏积分签到的开放等级。", "Controls eligibility for the independent game-credit check-in."), unitNone, []string{KeySiteTimezoneOffsetMinutes}},
	KeyGameCheckinAwardMinMilli:     {"economy", catalogText("游戏签到奖励下限", "Minimum game check-in award"), catalogText("游戏积分签到随机奖励的下限。", "Inclusive minimum game-credit check-in award."), unitMilli, []string{KeyGameCheckinAwardMaxMilli}},
	KeyGameCheckinAwardMaxMilli:     {"economy", catalogText("游戏签到奖励上限", "Maximum game check-in award"), catalogText("游戏积分签到随机奖励的上限。", "Inclusive maximum game-credit check-in award."), unitMilli, []string{KeyGameCheckinAwardMinMilli}},
	KeyGameCreditsCapMilli:          {"economy", catalogText("游戏签到余额门槛", "Game check-in balance threshold"), catalogText("只看游戏钱包；达到门槛后不能签到，零表示不设门槛。", "Uses only the game wallet; reaching the threshold prevents check-in. Zero removes the threshold."), unitMilli, nil},
	KeyGameFishingRakePlatform:      {"games", catalogText("垂钓平台抽成", "Fishing platform cut"), catalogText("从每次渔获收入中收取的平台费用；100 基点为 1%，三项费用合计须低于 100%。", "Platform fee from each catch. 100 basis points is 1%; the three fees must total less than 100%."), unitBP, []string{KeyGameFishingRakeWelfare, KeyGameFishingRakeThursday}},
	KeyGameFishingRakeWelfare:       {"games", catalogText("垂钓福利池抽成", "Fishing welfare-pool cut"), catalogText("从每次渔获收入划入福利池的比例；100 基点为 1%。", "Share of each catch allocated to the welfare pool. 100 basis points is 1%."), unitBP, []string{KeyGameFishingRakePlatform, KeyGameFishingRakeThursday}},
	KeyGameFishingRakeThursday:      {"games", catalogText("垂钓周四池抽成", "Fishing Thursday-pool cut"), catalogText("从每次渔获收入划入周四池的比例；100 基点为 1%。", "Share of each catch allocated to the Thursday pool. 100 basis points is 1%."), unitBP, []string{KeyGameFishingRakePlatform, KeyGameFishingRakeWelfare}},
	KeyGameFishingBlueFishChanceBPS: {"games", catalogText("蓝色大肥鱼概率", "Blue fat fish chance"), catalogText("传奇鱼变为蓝色大肥鱼的概率；100 基点为 1%，与奶蟹概率合计不超过 100%，只影响新垂钓批次。", "Chance of a blue fat fish among legendary catches. 100 basis points is 1%; combined with milk crab, at most 100%. Applies to new batches."), unitBP, []string{KeyGameFishingMilkCrabChanceBPS}},
	KeyGameFishingMilkCrabChanceBPS: {"games", catalogText("奶蟹概率", "Milk crab chance"), catalogText("传奇鱼变为奶蟹的概率；100 基点为 1%，与蓝色大肥鱼概率合计不超过 100%，只影响新垂钓批次。", "Chance of a milk crab among legendary catches. 100 basis points is 1%; combined with blue fat fish, at most 100%. Applies to new batches."), unitBP, []string{KeyGameFishingBlueFishChanceBPS}},

	KeyCharityEnabled:           {"charity", catalogText("公益资源总开关", "Charity master switch"), catalogText("控制公益资源发现与调用是否开放。", "Controls whether charity discovery and calls are available."), unitNone, nil},
	KeyDonationAcceptEnabled:    {"charity", catalogText("接受公益捐赠", "Donation intake"), catalogText("只控制新捐赠提交，不影响既有资源管理。", "Controls new donation submissions only; existing resources remain manageable."), unitNone, nil},
	KeyCharityDonationNoticeZh:  {"charity", catalogText("捐赠说明（中文）", "Donation notice (Chinese)"), catalogText("显示在用户提交捐赠的位置；留空使用内置中文说明。", "Shown where users submit donations; empty uses the built-in Chinese notice."), unitNone, nil},
	KeyCharityDonationNoticeEn:  {"charity", catalogText("捐赠说明（英文）", "Donation notice (English)"), catalogText("显示在用户提交捐赠的位置；留空使用内置英文说明。", "Shown where users submit donations; empty uses the built-in English notice."), unitNone, nil},
	KeyCharityTokenReserveMilli: {"charity", catalogText("公益 Token 默认预留积分", "Default charity token credit reserve"), catalogText("按 Token 计价的公益模型未设置独立预留积分时，调用前使用此金额。", "Amount reserved before a per-token charity call when the model has no custom credit reserve."), unitMilli, []string{"charity_model_pricing"}},

	KeyRPMBanThreshold:                  {"abuse", catalogText("公益 RPM 自动封禁阈值", "Charity RPM auto-ban threshold"), catalogText("仅统计公益请求超过站点对单用户的 RPM 限额；自用请求、站点总量及密钥共享限额不计入。窗口内达到该次数后自动封禁。", "Counts only charity requests denied by the site's per-user RPM limit. Personal requests, site-wide limits, and shared key limits are excluded. Bans the account at this count within the window."), unitCount, nil},
	KeyRPMBanWindowSeconds:              {"abuse", catalogText("RPM 违规窗口", "RPM violation window"), catalogText("统计单用户 RPM 拒绝的滚动窗口。", "Rolling window used to count per-user RPM denials."), unitSecond, nil},
	KeyRPMBanDurationSeconds:            {"abuse", catalogText("RPM 自动封禁时长", "RPM auto-ban duration"), catalogText("RPM 自动封禁生效的时长。", "Duration of an RPM-triggered automatic ban."), unitSecond, nil},
	KeyRedemptionBanThreshold:           {"abuse", catalogText("兑换码自动封禁阈值", "Redemption auto-ban threshold"), catalogText("无效或已领取的兑换码直接计数。有效码因时间、开关、名额或资格被拒时，同一账号同一码在窗口内首次免计，后续新提交计数。达到阈值后封禁；网络重试不重复计数。", "Counts invalid or already-claimed codes. For a valid code refused by its time, availability, quota or eligibility, the first refusal per account and code within the window is exempt; later new submissions count. Bans at the threshold. Network retries do not count twice."), unitCount, nil},
	KeyRedemptionBanWindowSeconds:       {"abuse", catalogText("兑换码违规窗口", "Redemption violation window"), catalogText("统计兑换码违规的滚动窗口，也是同一码首次业务拒绝的宽限期限。", "Rolling window for redemption violations and the first-refusal exemption for each code."), unitSecond, nil},
	KeyRedemptionBanDurationSeconds:     {"abuse", catalogText("兑换码自动封禁时长", "Redemption auto-ban duration"), catalogText("兑换码违规达到阈值后的封禁时长。", "Ban duration after redemption violations reach the threshold."), unitSecond, nil},
	KeyCharityMinChars:                  {"abuse", catalogText("公益请求最少字符", "Minimum charity request characters"), catalogText("公益调用内容需达到的最少字符数。", "Minimum number of characters required for a charity call."), catalogText("字符", "characters"), nil},
	KeyCharityViolationDeductMilli:      {"abuse", catalogText("公益违规扣分", "Charity violation deduction"), catalogText("每次公益请求内容过短时扣除的积分金额。", "Amount deducted from available credits for each charity request that is too short."), unitMilli, nil},
	KeyCharityViolationBanSeconds:       {"abuse", catalogText("公益单次违规封禁", "Single charity-violation ban"), catalogText("一次公益内容违规可触发的封禁时长。", "Ban duration optionally triggered by one charity content violation."), unitSecond, nil},
	KeyCharityViolationWindowSeconds:    {"abuse", catalogText("公益违规统计窗口", "Charity violation window"), catalogText("累计公益内容违规次数的滚动窗口。", "Rolling window used to count charity content violations."), unitSecond, nil},
	KeyCharityViolationBanThreshold:     {"abuse", catalogText("公益累计违规阈值", "Charity violation threshold"), catalogText("窗口内达到该违规次数后触发累计处罚。", "Violation count in the window that triggers the cumulative penalty."), unitCount, nil},
	KeyCharityViolationWindowBanSeconds: {"abuse", catalogText("公益累计违规封禁", "Cumulative charity-violation ban"), catalogText("达到累计违规阈值后的封禁时长。", "Ban duration applied after the cumulative violation threshold."), unitSecond, nil},
	KeyCharitySuspendWindowSeconds:      {"abuse", catalogText("公益拒绝统计窗口", "Charity denial window"), catalogText("累计公益资源拒绝事件的滚动窗口。", "Rolling window used to count charity resource denials."), unitSecond, nil},
	KeyCharitySuspendThreshold:          {"abuse", catalogText("公益暂停阈值", "Charity suspension threshold"), catalogText("窗口内达到该拒绝次数后暂停用户公益资格。", "Denial count that suspends a user's charity eligibility."), unitCount, nil},
	KeyCharitySuspendDurationSeconds:    {"abuse", catalogText("公益暂停时长", "Charity suspension duration"), catalogText("公益资格自动暂停的时长。", "Duration of an automatic charity eligibility suspension."), unitSecond, nil},

	KeyAnthropicDefaultMaxTokens: {"connector", catalogText("Anthropic 默认最大输出 Token", "Default Anthropic max output tokens"), catalogText("调用方未指定输出上限时使用。调用方可以指定更大的值。", "Used when the caller omits an output limit. Callers may specify a higher value."), unitToken, nil},

	KeyGamesEnabled:                {"games", catalogText("小游戏总开关", "Games master switch"), catalogText("控制是否允许开始新的小游戏局。", "Controls whether new game rounds may start."), unitNone, nil},
	KeyGameFishingEnabled:          {"games", catalogText("池塘垂钓开关", "Pond fishing switch"), catalogText("控制是否允许开始新的垂钓局。", "Controls whether new fishing rounds may start."), unitNone, nil},
	KeyGameFishingBaitWormPrice:    {"games", catalogText("蚯蚓鱼饵价格", "Worm bait price"), catalogText("使用蚯蚓鱼饵单次抛竿的价格。", "Price for one cast using worm bait."), unitMilli, nil},
	KeyGameFishingBaitLurePrice:    {"games", catalogText("拟饵价格", "Lure bait price"), catalogText("使用拟饵单次抛竿的价格。", "Price for one cast using a lure."), unitMilli, nil},
	KeyGameFishingBaitPremiumPrice: {"games", catalogText("高级鱼饵价格", "Premium bait price"), catalogText("使用高级鱼饵单次抛竿的价格。", "Price for one cast using premium bait."), unitMilli, nil},
	KeyGameFishingRTP:              {"games", catalogText("普通鱼饵目标返还率", "Standard bait target return"), catalogText("蚯蚓与拟饵长期平均返还的比例；须与鱼饵价格和宝物倍率一起形成可用组合。", "Target average return for worm and lure over time. Bait prices and treasure multipliers must form a workable combination."), unitPercent, nil},
	KeyGameFishingRTPPremium:       {"games", catalogText("高级鱼饵目标返还率", "Premium bait target return"), catalogText("高级鱼饵长期平均返还的比例；须与鱼饵价格和宝物倍率一起形成可用组合。", "Target average return for premium bait over time. Bait prices and treasure multipliers must form a workable combination."), unitPercent, nil},
	KeyGameFishingTreasureBottle:   {"games", catalogText("漂流瓶宝物倍率", "Bottle treasure multiplier"), catalogText("钓到漂流瓶时按门票计算的整数倍率。", "Integer entry-price multiplier paid for a bottle treasure."), unitTimes, nil},
	KeyGameFishingTreasureClover:   {"games", catalogText("四叶草宝物倍率", "Clover treasure multiplier"), catalogText("钓到四叶草时按门票计算的整数倍率。", "Integer entry-price multiplier paid for a clover treasure."), unitTimes, nil},
	KeyGameFishingTreasureShell:    {"games", catalogText("贝壳宝物倍率", "Shell treasure multiplier"), catalogText("钓到贝壳时按门票计算的整数倍率。", "Integer entry-price multiplier paid for a shell treasure."), unitTimes, nil},
}

func init() {
	addDuelCatalogMetadata()
	addBlackjackCatalogMetadata()
	addPermanentGameCatalogMetadata()
	addLoanCatalogMetadata()
	add := func(key, group, titleZh, titleEn, descriptionZh, descriptionEn string, unit localizedCatalogText, gates ...string) {
		catalogMetadataByKey[key] = catalogMetadata{
			group: group, title: catalogText(titleZh, titleEn),
			description: catalogText(descriptionZh, descriptionEn), unit: unit,
			gates: append([]string(nil), gates...),
		}
	}
	add(KeyAnnouncementEpoch, "announcements", "公告缓存标识", "Announcement cache identifier", "安装时自动生成，用于区分公告缓存；无需修改。", "Generated automatically on installation to distinguish announcement caches. No editing is needed.", unitNone)
	add(KeyRequestErrorBodyBudgetMiB, "limits", "错误原文容量上限", "Raw error storage budget", "错误原文的全站容量上限；达到上限后继续处理请求并保存安全摘要。", "Site-wide raw error budget; requests continue with safe summaries when full.", catalogText("MiB", "MiB"))
	add(KeyRequestHeaderBudgetMiB, "limits", "请求与响应头容量上限", "Request and response header budget", "请求与响应头的全站保存容量；达到上限后请求继续，日志会注明未保存。", "Site-wide storage budget for request and response headers. Requests continue when full; logs indicate headers were not saved.", catalogText("MiB", "MiB"))
	for level, key := range []string{KeyLevelDisplayName1, KeyLevelDisplayName2, KeyLevelDisplayName3, KeyLevelDisplayName4, KeyLevelDisplayName5, KeyLevelDisplayName6} {
		label := strconv.Itoa(level + 1)
		add(key, "economy", "等级 "+label+" 显示名", "Level "+label+" display name", "覆盖该等级的纯文本显示名；留空使用内置名称。", "Plain-text display override for this level; empty uses the built-in name.", unitNone)
	}
	add(KeyActivitiesEnabled, "activities", "活动总开关", "Activities master switch", "控制是否允许开始新的活动操作。", "Controls whether new activity operations may start.", unitNone, KeySiteTimezoneOffsetMinutes)
	add(KeyActivityWelfareEnabled, "activities", "福利活动开关", "Welfare activity switch", "控制每日福利领取；开启时要求阈值和上限完整。", "Controls daily welfare claims; enabling requires complete threshold and cap values.", unitNone, KeyActivitiesEnabled, KeySiteTimezoneOffsetMinutes, KeyActivityWelfareThreshold, KeyActivityWelfareCap)
	add(KeyActivityWelfareThreshold, "activities", "福利余额阈值", "Welfare balance threshold", "可用积分低于该值时才可能领取福利。", "Welfare may be claimed only while spendable credits are below this value.", unitMilli, KeyActivityWelfareEnabled)
	add(KeyActivityWelfareCap, "activities", "福利单次上限", "Welfare award cap", "单次低保领取的金额上限；设为零时无法领取。", "Maximum amount for one welfare claim; zero prevents claims.", unitMilli, KeyActivityWelfareEnabled)
	add(KeyActivityThursdayEnabled, "activities", "星期四活动开关", "Thursday activity switch", "控制疯狂星期四新投入；开启要求完整的下一期配置。", "Controls new Thursday contributions; enabling requires a complete next-period configuration.", unitNone, KeyActivitiesEnabled, KeySiteTimezoneOffsetMinutes, "thursday_next_period")

	add(KeyGameLinkLinkEnabled, "games", "连连看总开关", "LinkLink master switch", "控制是否允许开始新的连连看对局。", "Controls whether new LinkLink sessions may start.", unitNone, KeyGamesEnabled)
	for _, spec := range []struct {
		name, enabled, price string
	}{
		{"6×8", KeyGameLinkLink6x8Enabled, KeyGameLinkLink6x8Price},
		{"8×8", KeyGameLinkLink8x8Enabled, KeyGameLinkLink8x8Price},
		{"10×10", KeyGameLinkLink10x10Enabled, KeyGameLinkLink10x10Price},
	} {
		add(spec.enabled, "games", "连连看 "+spec.name+" 开关", "LinkLink "+spec.name+" switch", "控制该棋盘规格的新对局。", "Controls new sessions for this board specification.", unitNone, KeyGamesEnabled, KeyGameLinkLinkEnabled, spec.price)
		add(spec.price, "games", "连连看 "+spec.name+" 价格", "LinkLink "+spec.name+" price", "该棋盘规格每局的入场价格。", "Entry price for this board size.", unitMilli, spec.enabled)
	}

	add(KeyGameRPSEnabled, "games", "三人猜拳总开关", "Three-player RPS master switch", "控制是否允许进入新的三人猜拳队列。", "Controls whether players may enter new three-player RPS queues.", unitNone, KeyGamesEnabled)
	modes := []struct{ key, zh, en string }{{"quick", "快速", "Quick"}, {"standard", "标准", "Standard"}, {"deathmatch", "生死斗", "Deathmatch"}}
	cuts := []struct{ key, zh, en string }{{"platform", "平台", "platform"}, {"welfare", "福利池", "welfare-pool"}, {"thursday", "星期四池", "Thursday-pool"}}
	for _, mode := range modes {
		prefix := "game_rps_" + mode.key + "_"
		enabled := prefix + "enabled"
		base := prefix + "b_milli"
		add(enabled, "games", mode.zh+"猜拳开关", mode.en+" RPS switch", "控制该模式的新排队。", "Controls new queue entries for this mode.", unitNone, KeyGamesEnabled, KeyGameRPSEnabled, base, "rps_central_health")
		add(base, "games", mode.zh+"猜拳基础 B", mode.en+" RPS base B", "该模式使用的基础积分，玩家入场后保持不变。", "Base amount for this mode, fixed once a player joins.", unitMilli, enabled)
		for _, cut := range cuts {
			key := prefix + cut.key + "_bp"
			add(key, "games", mode.zh+"猜拳"+cut.zh+"抽成", mode.en+" RPS "+cut.en+" cut", "该模式收取的费用比例；100 基点为 1%，三项费用合计须低于 100%。", "Fee share in this mode. 100 basis points is 1%; the three fees must total less than 100%.", unitBP, enabled, prefix+"platform_bp", prefix+"welfare_bp", prefix+"thursday_bp")
		}
		for _, timer := range []struct {
			key, zh, en string
		}{{"queue_seconds", "排队时限", "queue deadline"}, {"gesture_seconds", "出招时限", "gesture deadline"}, {"dealer_seconds", "庄家时限", "dealer deadline"}, {"follower_seconds", "闲家时限", "follower deadline"}} {
			key := prefix + timer.key
			add(key, "games", mode.zh+"猜拳"+timer.zh, mode.en+" RPS "+timer.en, "该模式排队或操作的等待时限；开始后保持原时限。", "Time allowed for this mode's queue or action. The original duration is kept once started.", unitSecond, enabled)
		}
	}
	add(KeyReportPendingTTLSeconds, "reports", "待受理举报时限", "Pending report TTL", "待受理举报在过期前保留的秒数。", "Seconds a pending report remains before expiry.", unitSecond)
}

func catalogValueType(kind valueKind) string {
	switch kind {
	case kindText:
		return "string"
	case kindLocale, kindLocaleOpt, kindEnum:
		return "enum"
	case kindInt, kindOptionalInt, kindTimezoneOffset:
		return "integer"
	case kindBool:
		return "boolean"
	case kindMultilineText:
		return "text"
	case kindAmount, kindOptionalAmount:
		return "amount"
	case kindOpaqueID:
		return "string"
	default:
		panic("unknown site configuration catalog kind")
	}
}

func catalogDefaults(key string, spec keySpec) (raw, effective, minimum, maximum any, nullable bool) {
	switch spec.kind {
	case kindOptionalInt:
		return nil, spec.def, spec.min, spec.max, true
	case kindTimezoneOffset:
		return nil, nil, -720, 840, true
	case kindOptionalAmount:
		return nil, nil, formatAdminWireAmount(1), formatAdminWireAmount(db.MaxMoneyMilli), true
	case kindAmount:
		if key == KeyActivityLoanA {
			return typedSiteConfigValue(key, ""), typedSiteConfigValue(key, ""), "0.001", "0.999", false
		}
		if key == KeyActivityLoanB {
			return typedSiteConfigValue(key, ""), typedSiteConfigValue(key, ""), "1.001", formatAdminWireAmount(db.MaxMoneyMilli), false
		}
		if isBlackjackAmountKey(key) {
			return typedSiteConfigValue(key, ""), typedSiteConfigValue(key, ""), formatAdminWireAmount(1), blackjackAmountMaximum(), false
		}
		minimum = formatAdminWireAmount(0)
		if isFishingBaitPriceKey(key) || isDuelTicketKey(key) {
			minimum = formatAdminWireAmount(fishing.MinimumBaitPriceMilli)
		}
		return typedSiteConfigValue(key, ""), typedSiteConfigValue(key, ""), minimum, formatAdminWireAmount(db.MaxMoneyMilli), false
	case kindInt:
		return spec.def, spec.def, spec.min, spec.max, false
	case kindBool:
		fallback := spec.def != 0
		rawDefault := fallback
		// Generation 2 deliberately starts fail-closed while preserving the
		// inherited effective fallback used when a row is absent. Keep the two
		// catalog fields distinct.
		switch key {
		case KeyMaintenanceMode:
			rawDefault = true
		case KeyRegistrationOpen:
			rawDefault = false
		}
		return rawDefault, fallback, nil, nil, false
	case kindText:
		effective := any("")
		if spec.defStr != "" {
			effective = spec.defStr
		}
		maximum := spec.max
		if spec.maxRunes > 0 {
			maximum = spec.maxRunes
		}
		if key == KeyLevelDisplayName5 {
			return spec.defStr, effective, 0, maximum, false
		}
		return "", effective, 0, maximum, false
	case kindMultilineText:
		return "", "", 0, spec.max, false
	case kindLocale:
		return "", "", nil, nil, false
	case kindLocaleOpt:
		return "", "", nil, nil, false
	case kindEnum:
		return spec.defStr, spec.defStr, nil, nil, false
	case kindOpaqueID:
		return nil, nil, nil, nil, false
	default:
		return nil, nil, nil, nil, false
	}
}

func isFishingBaitPriceKey(key string) bool {
	switch key {
	case KeyGameFishingBaitWormPrice, KeyGameFishingBaitLurePrice, KeyGameFishingBaitPremiumPrice:
		return true
	default:
		return false
	}
}

func catalogTextPtr(zh, en string) *localizedCatalogText {
	value := catalogText(zh, en)
	return &value
}

func catalogSemantics(key string, spec keySpec) (zero *localizedCatalogText, nullValue localizedCatalogText, empty *localizedCatalogText) {
	zero = catalogTextPtr("此项不能设为 0，请填写允许范围内的数值。", "Zero is not allowed. Enter a value within the permitted range.")
	nullValue = catalogText("未配置时使用默认设置。", "Uses the default setting until configured.")
	empty = catalogTextPtr("请填写此项，不能留空。", "Enter a value; this setting cannot be left empty.")
	switch spec.kind {
	case kindText, kindMultilineText, kindLocale, kindLocaleOpt, kindEnum, kindOpaqueID:
		zero = nil
		if spec.allowEmpty {
			empty = catalogTextPtr("保存为空文本。", "Saves an empty string.")
		}
	case kindBool:
		zero = nil // Each switch below describes the effect of turning it off.
		empty = catalogTextPtr("请选择开启或关闭。", "Choose on or off.")
	}

	switch key {
	case KeyDefaultEndpointLimit:
		zero = catalogTextPtr("将未单独配置的用户默认端点数设为 0。", "Sets the default endpoint count to zero for users without an override.")
	case KeyOAuthStartRateLimit:
		zero = catalogTextPtr("不限制登录启动次数；反向代理仍可设置自己的限制。", "Applies no sign-in start limit. A reverse proxy may still impose its own limit.")
	case KeyOAuthStartRatePenaltySecs:
		zero = catalogTextPtr("超限当次仍拒绝，但不再附加持续处罚时间。", "The triggering over-limit attempt is still denied, but no continuing penalty interval is added.")
	case KeyMaintenanceMode:
		zero = catalogTextPtr("关闭维护模式，普通入口不再因该开关被拦截。", "Turns maintenance mode off, so this switch no longer blocks regular entry points.")
	case KeyRegistrationOpen:
		zero = catalogTextPtr("关闭新账号注册。", "Closes new-account registration.")
	case KeyMFARequiredLevel1, KeyMFARequiredLevel2, KeyMFARequiredLevel3, KeyMFARequiredLevel4, KeyMFARequiredLevel5, KeyMFARequiredLevel6:
		zero = catalogTextPtr("该等级可自愿绑定验证器，已绑定的仍然有效。", "Enrollment is optional at this level. Existing authenticators stay active.")
	case KeyDiscordRegisteredUserGateExempt:
		zero = catalogTextPtr("已注册用户也要核验服务器和身份组，个人豁免仍然有效。", "Registered users also need to meet the server and role rules unless individually exempt.")
	case KeyArtworkR18Disabled:
		zero = catalogTextPtr("站点允许显示 R-18 内置美术，已保存的背景和封面也可能恢复显示。", "The site allows built-in R-18 artwork, including previously selected backgrounds and covers.")
	case KeyNonStreamKeepaliveEnabled:
		zero = catalogTextPtr("等待非流式 JSON 响应时不发送保活空白。", "Sends no keepalive whitespace while waiting for a non-streaming JSON response.")
	case KeyGatewayUserAttributionEnabled:
		zero = catalogTextPtr("不发送 Gateway 费用归因标签。", "Does not send a Gateway cost attribution tag.")
	case KeyCheckinMutuallyExclusive:
		zero = catalogTextPtr("两种签到恢复各自独立的每日资格，已领过的同种签到仍不能重复。", "Restores independent daily eligibility for each check-in; an already claimed type cannot be claimed again.")
	case KeySiteTimezoneOffsetMinutes:
		zero = catalogTextPtr("显式设为 UTC+00:00，不同于未配置。", "Explicitly selects UTC+00:00, distinct from being unconfigured.")
		nullValue = catalogText("尚未设置站点时区；设置后不能清空。", "The site timezone is not configured. Once set, it cannot be cleared.")
	case KeyLevelThreshold2Milli, KeyLevelThreshold3Milli, KeyLevelThreshold4Milli:
		zero = catalogTextPtr("关闭该等级的自动晋级阈值。", "Disables automatic promotion at this level.")
	case KeyCheckinAwardMinMilli, KeyGameCheckinAwardMinMilli:
		zero = catalogTextPtr("允许奖励从 0 积分开始；下限不能大于上限。", "Allows awards starting at 0 credits. The minimum cannot exceed the maximum.")
	case KeyCheckinAwardMaxMilli, KeyGameCheckinAwardMaxMilli:
		zero = catalogTextPtr("下限也为 0 时，每次奖励为 0 积分。", "Awards 0 credits each time when the minimum is also 0.")
	case KeyCreditsCapMilli, KeyGameCreditsCapMilli:
		zero = catalogTextPtr("关闭签到积分门槛。", "Disables the check-in credit threshold.")
	case KeyCharityEnabled:
		zero = catalogTextPtr("关闭公益资源发现与调用。", "Closes charity-resource discovery and calls.")
	case KeyDonationAcceptEnabled:
		zero = catalogTextPtr("停止接收新捐赠，不删除已有资源。", "Stops new donation intake without deleting existing resources.")
	case KeyCharityTokenReserveMilli:
		zero = catalogTextPtr("预留积分须大于 0。", "The credit reserve must be greater than 0.")
		nullValue = catalogText("尚未设置默认预留积分；按 Token 计价的模型须单独设置预留积分才能调用。设置后不能清空。", "No default reserve is configured. Per-token models need a custom reserve before they can be called. Once set, this default cannot be cleared.")
	case KeyAnthropicDefaultMaxTokens:
		zero = nil
		nullValue = catalogText("未设置时使用 65536 Token。", "Uses 65536 tokens when not configured.")
		empty = catalogTextPtr("移除自定义设置后恢复为 65536 Token。", "Remove the override to restore the default of 65536 tokens.")
	case KeyGamesEnabled:
		zero = catalogTextPtr("关闭小游戏总开关，不允许开始新局。", "Turns off the games master switch and prevents new rounds.")
	case KeyGameFishingEnabled:
		zero = catalogTextPtr("关闭池塘垂钓，不允许开始新垂钓局。", "Turns off pond fishing and prevents new fishing rounds.")
	case KeyGameFishingBaitWormPrice, KeyGameFishingBaitLurePrice, KeyGameFishingBaitPremiumPrice:
		zero = catalogTextPtr("鱼饵价格至少为 0.001 积分。", "Bait prices must be at least 0.001 credits.")
	case KeyGameFishingRakePlatform, KeyGameFishingRakeWelfare, KeyGameFishingRakeThursday:
		zero = catalogTextPtr("该项不抽成。", "No cut for this destination.")
	case KeyGameFishingBlueFishChanceBPS:
		zero = catalogTextPtr("关闭新垂钓批次的蓝色大肥鱼彩蛋。", "Disables blue fat fish for newly accepted fishing batches.")
	case KeyGameFishingMilkCrabChanceBPS:
		zero = catalogTextPtr("关闭新垂钓批次的奶蟹彩蛋。", "Disables milk crab for newly accepted fishing batches.")
	case KeyGameFishingRTP, KeyGameFishingRTPPremium:
		zero = catalogTextPtr("可填写 0%；鱼饵价格与宝物倍率仍须形成可用组合。", "0% is allowed, but bait prices and treasure multipliers must still form a workable combination.")
	case KeyAnnouncementEpoch:
		zero = nil
		nullValue = catalogText("安装时自动生成，不可删除。", "Generated on installation and cannot be deleted.")
		empty = catalogTextPtr("此标识由系统维护，不能清空。", "This identifier is managed automatically and cannot be cleared.")
	case KeyActivityWelfareThreshold, KeyActivityWelfareCap:
		zero = catalogTextPtr("关闭状态可保留 0；开启福利活动前两项都必须为正数。", "Zero may be stored while disabled; both values must be positive before welfare is enabled.")
	case KeyGameLinkLink6x8Price, KeyGameLinkLink8x8Price, KeyGameLinkLink10x10Price:
		zero = catalogTextPtr("价格为 0 时不能开启此棋盘规格；开启前须填写正数价格。", "This board size cannot be enabled at a price of 0. Enter a positive price before enabling it.")
	case KeyGameRPSQuickB, KeyGameRPSStandardB, KeyGameRPSDeathmatchB:
		zero = catalogTextPtr("基础金额为 0 时不能开启此模式；开启前须填写正数金额。", "This mode cannot be enabled with a base amount of 0. Enter a positive amount before enabling it.")
	case KeyActivitiesEnabled, KeyActivityWelfareEnabled, KeyActivityThursdayEnabled, KeyActivityLoanEnabled,
		KeyGameLinkLinkEnabled, KeyGameLinkLink6x8Enabled, KeyGameLinkLink8x8Enabled, KeyGameLinkLink10x10Enabled,
		KeyGameRPSEnabled, KeyGameRPSQuickEnabled, KeyGameRPSStandardEnabled, KeyGameRPSDeathmatchEnabled:
		zero = catalogTextPtr("关闭对应功能，不改变已经接受的在途工作。", "Disables the feature without changing already accepted work.")
	case KeyRPMBanThreshold:
		zero = catalogTextPtr("关闭由单用户 RPM 拒绝触发的自动封禁。", "Disables automatic bans triggered by per-user RPM denials.")
	case KeyRedemptionBanThreshold:
		zero = catalogTextPtr("关闭兑换码违规计数和自动封禁。", "Disables redemption violation counting and automatic bans.")
	case KeyCharityMinChars:
		zero = catalogTextPtr("不要求公益请求达到最小字符数。", "Applies no minimum-character requirement to charity requests.")
	case KeyCharityViolationDeductMilli:
		zero = catalogTextPtr("公益内容违规不扣减可用积分。", "Deducts no spendable credits for a charity-content violation.")
	case KeyCharityViolationBanSeconds:
		zero = catalogTextPtr("单次公益内容违规不触发立即封禁。", "Applies no immediate ban for one charity-content violation.")
	case KeyCharityViolationBanThreshold:
		zero = catalogTextPtr("关闭公益违规窗口的累计封禁触发。", "Disables the cumulative charity-violation ban trigger.")
	case KeyCharityViolationWindowBanSeconds:
		zero = catalogTextPtr("累计违规达阈值时不施加窗口封禁时长。", "Applies no window-ban duration when the violation threshold is reached.")
	case KeyCharitySuspendThreshold:
		zero = catalogTextPtr("关闭公益资格自动暂停触发。", "Disables automatic charity-eligibility suspension.")
	case KeyCharitySuspendDurationSeconds:
		zero = catalogTextPtr("达到公益暂停阈值时不施加暂停时长。", "Applies no suspension duration when the charity threshold is reached.")
	}

	switch key {
	case KeySiteName:
		empty = catalogTextPtr("留空后，两站都显示 NonbiriAPI。", "Leave blank to show NonbiriAPI on both sites.")
	case KeySiteLogoURL:
		empty = catalogTextPtr("留空使用内置标志。", "Leave blank to use the built-in logo.")
	case KeyDiscordAccessRules:
		empty = catalogTextPtr("未配置时，注册和未豁免用户的登录暂停。", "An empty rule prevents registration and sign-in without an exemption.")
	case KeyLegalPrivacyOverrideZh, KeyLegalPrivacyOverrideEn, KeyLegalTermsOverrideZh, KeyLegalTermsOverrideEn:
		empty = catalogTextPtr("恢复使用对应语言的内置法律模板。", "Restores the corresponding built-in legal template.")
	case KeyCharityDonationNoticeZh, KeyCharityDonationNoticeEn:
		empty = catalogTextPtr("恢复使用对应语言的内置捐赠说明。", "Restores the corresponding built-in donation notice.")
	case KeyLegalAuthoritativeLocale:
		empty = catalogTextPtr("不指定中英文法律文本冲突时优先采用的语言。", "Does not select a preferred language when the legal versions conflict.")
	case KeyLevelDisplayName1, KeyLevelDisplayName2, KeyLevelDisplayName3, KeyLevelDisplayName4, KeyLevelDisplayName5, KeyLevelDisplayName6:
		empty = catalogTextPtr("使用对应等级的内置显示名。", "Uses the built-in display name for this level.")
	}
	if strings.HasSuffix(key, "_bp") {
		zero = catalogTextPtr("该项不收费用；三项合计须低于 100%（10000 基点）。", "No fee for this destination. The three fees must total less than 100% (10000 basis points).")
	}
	if isDuelTicketKey(key) {
		zero = catalogTextPtr("入场价格至少为 0.001 积分。", "Entry prices must be at least 0.001 credits.")
	}
	if isBlackjackAmountKey(key) {
		zero = catalogTextPtr("投入及步长必须为正数。", "Stakes and step must be positive.")
	}
	if meaning := permanentGameZeroSemantics(key); meaning != nil {
		zero = meaning
	}
	if key == "game_blackjack_enabled" {
		zero = catalogTextPtr("停止新入队并退还候补及未发牌席位，已发牌的局完成结算。", "Stops new entries and refunds waiting and undealt seats; dealt tables finish.")
	}
	if isDuelKey(key) && strings.HasSuffix(key, "_enabled") {
		zero = catalogTextPtr("停止新的排队，已经开始的对局继续。", "Stops new queues. Games already in progress continue.")
	}
	if strings.HasPrefix(key, alertPrefsPrefix) {
		empty = catalogTextPtr("不保存此项告警偏好内容。", "Stores no content for this alert preference.")
	}
	return zero, nullValue, empty
}

func catalogStep(spec keySpec) any {
	switch spec.kind {
	case kindTimezoneOffset:
		return 30
	case kindInt, kindOptionalInt:
		return 1
	case kindAmount, kindOptionalAmount:
		return formatAdminWireAmount(1)
	default:
		return nil
	}
}

func siteConfigCatalogEntryFor(key string, spec keySpec, metadata catalogMetadata) siteConfigCatalogEntry {
	raw, effective, minimum, maximum, nullable := catalogDefaults(key, spec)
	zero, nullValue, empty := catalogSemantics(key, spec)
	writeEndpoint := "/admin/api/site-config/" + key
	if isGameConfigKey(key) {
		writeEndpoint = "/admin/api/games/config"
	} else if isActivityConfigKey(key) {
		writeEndpoint = "/admin/api/activities/config"
	} else if key == KeyMaintenanceMode || isReadOnlyConfigKey(key) {
		writeEndpoint = ""
	}
	gates := append([]string{}, metadata.gates...)
	if isGameConfigKey(key) {
		gates = append(gates, "complete_game_config_snapshot")
	} else if isActivityConfigKey(key) {
		gates = append(gates, "complete_activity_config_snapshot")
	}
	allowed := append([]string{}, spec.allowed...)
	if spec.kind == kindLocale {
		allowed = []string{"zh", "en"}
	} else if spec.kind == kindLocaleOpt {
		allowed = []string{"", "zh", "en"}
	}
	zeroValue := catalogText("不适用于此字段。", "Not applicable to this field.")
	if zero != nil {
		zeroValue = *zero
	}
	emptyValue := catalogText("此项不适用留空操作。", "Leaving empty does not apply to this setting.")
	if empty != nil {
		emptyValue = *empty
	}
	var unit *localizedCatalogText
	switch {
	case metadata.unit != unitNone:
		value := metadata.unit
		unit = &value
	case spec.maxRunes > 0:
		unit = catalogTextPtr("字符", "characters")
	case spec.kind == kindText || spec.kind == kindMultilineText:
		unit = catalogTextPtr("UTF-8 字节", "UTF-8 bytes")
	}
	return siteConfigCatalogEntry{
		Key: key, Group: metadata.group, ValueType: catalogValueType(spec.kind),
		Title: metadata.title, Description: metadata.description, Unit: unit,
		Nullable: nullable, NullWritable: key == KeyAnthropicDefaultMaxTokens,
		RawDefault: raw, EffectiveFallback: effective,
		Minimum: minimum, Maximum: maximum, Step: catalogStep(spec), AllowedValues: allowed,
		ZeroSemantics: zeroValue, NullSemantics: nullValue, EmptySemantics: emptyValue,
		IndependentGates: gates,
		WriteEndpoint:    writeEndpoint,
	}
}

func dynamicAlertCatalogEntry(key string) siteConfigCatalogEntry {
	spec := keySpec{kind: kindText, max: maxAlertPrefsBytes, allowEmpty: true}
	metadata := catalogMetadata{
		group:       "alerts",
		title:       catalogText("告警偏好", "Alert preference"),
		description: catalogText("此项保存的告警偏好设置。", "Saved alert preferences for this setting."),
		unit:        unitNone,
	}
	return siteConfigCatalogEntryFor(key, spec, metadata)
}

func buildSiteConfigCatalog(stored map[string]string) ([]siteConfigCatalogEntry, error) {
	entries := make([]siteConfigCatalogEntry, 0, len(knownSiteConfig)+len(stored))
	for key, spec := range knownSiteConfig {
		metadata, ok := catalogMetadataByKey[key]
		if !ok || strings.TrimSpace(metadata.title.Zh) == "" || strings.TrimSpace(metadata.title.En) == "" ||
			strings.TrimSpace(metadata.description.Zh) == "" || strings.TrimSpace(metadata.description.En) == "" ||
			strings.TrimSpace(metadata.unit.Zh) == "" || strings.TrimSpace(metadata.unit.En) == "" {
			return nil, fmt.Errorf("site configuration catalog is incomplete")
		}
		entries = append(entries, siteConfigCatalogEntryFor(key, spec, metadata))
	}
	for key := range stored {
		if knownSiteConfigKey(key) && strings.HasPrefix(key, alertPrefsPrefix) {
			if _, exact := knownSiteConfig[key]; !exact {
				entries = append(entries, dynamicAlertCatalogEntry(key))
			}
		}
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Group != entries[j].Group {
			return entries[i].Group < entries[j].Group
		}
		return entries[i].Key < entries[j].Key
	})
	return entries, nil
}
