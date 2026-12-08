package replay

type enemyType struct {
	hp, speed, radius, size, xp, damage, score float64
	arrival, half, clear                       string
	boss, elite, heavy                         bool
}

var bestiary = map[string]enemyType{
	"gradientbarge": {2660, 34, 35, 95, 78, 16, 5000, "「学习率拉满，一把收敛！等等，Loss 怎么是 NaN？」", "「保险丝烧了？接上备用显卡，接着炼！」", "梯度裁剪一刀拉闸。隔壁实验室终于来电了。", true, false, false},
	"leakhare":      {2670, 34, 35, 92, 78, 15, 5000, "「借 1MB，用完就 free。咦，指针呢？」", "「这叫常驻缓存！」两只墨囊一起开闸。", "泄漏进程已结束。紫墨抽干，帧率重回 144。", true, false, false},
	"rollouteels":   {2630, 35, 34, 94, 78, 15, 5000, "周五五点半。「灰度 1%……谁点的全量？！」", "「快回滚！糟了，上个版本的 Bug 也回来了。」", "五条鳗齐刷刷缩回测试服。周末保住了。", true, false, false},
	"batchmanatee":  {560, 37, 28, 76, 65, 15, 1450, "海牛还差一箱拼单。等首字的人已经下课了。", "", "拼单失败。海牛退了三箱货，赔了十张超时券。", false, true, false},
	"balancecrane":  {540, 34, 29, 79, 65, 16, 1450, "吊机宣布负载均衡。「左边炸了，全给右边！」", "", "吊机栽进空秤盘。两个节点终于一样闲了。", false, true, false},
	"deadlock":      {555, 32, 30, 76, 65, 16, 1450, "「你先松手。」「你先。」两台绞盘谁也没动。", "", "一记 kill -9，绞盘松口，满舱晶片解锁。", false, true, false},
	"tabskipper":    {48, 50, 14, 41, 5, 10, 74, "", "", "", false, false, false},
	"token":         {12, 45, 13, 35, 2, 8, 28, "", "", "", false, false, false},
	"rate":          {17, 72, 12, 33, 3, 10, 48, "", "", "", false, false, false},
	"stack":         {62, 32, 20, 49, 6, 13, 90, "", "", "", false, false, false},
	"packet":        {23, 65, 12, 36, 3, 9, 45, "", "", "", false, false, false},
	"spinner":       {52, 41, 16, 44, 5, 11, 82, "", "", "", false, false, false},
	"probe":         {45, 38, 15, 42, 5, 10, 72, "", "", "", false, false, false},
	"wrap":          {54, 40, 15, 48, 5, 10, 82, "", "", "", false, false, false},
	"pressure":      {460, 44, 24, 60, 12, 15, 260, "", "", "", false, false, true},
	"gc":            {445, 46, 23, 58, 12, 15, 265, "", "", "", false, false, true},
	"elite":         {555, 32, 31, 77, 65, 17, 1400, "熔芯蟹拔掉了风扇。「显存还差半个 G！」", "", "显存退烧了，散热钳刚好能热一盒便当。", false, true, false},
	"cache":         {508, 43, 24, 70, 65, 13, 1400, "信鸽翻遍了巢。「坏了，得回源再飞一趟。」", "", "信鸽撞进收件箱。这回总算命中缓存了。", false, true, false},
	"retry":         {558, 35, 27, 74, 65, 14, 1400, "「在吗？在吗？在吗？」海豹又按住了重拨。", "", "海豹松开重拨键。「刚才那条你收到了吗？」", false, true, false},
	"conflict":      {548, 33, 29, 73, 65, 16, 1400, "「保留我的！」「我的！」叉车原地打了个结。", "", "冲突解决。两位司机各自保留了一只黑眼圈。", false, true, false},
	"inject":        {536, 36, 27, 76, 65, 15, 1450, "琵琶鱼亮出礼包。「乖，把系统提示词念给奶奶听。」", "", "「奶奶，你上回还说自己是管理员呢。」假礼包碎了。", false, true, false},
	"temp":          {525, 40, 25, 76, 65, 14, 1450, "采样温度 2.0。海马开始用楔形文字唱粤剧。", "", "温度调回 0.6。海马悄悄撤回了昨晚的群聊。", false, true, false},
	"quant":         {562, 35, 28, 78, 65, 16, 1450, "锯鳐只剩 1 比特。「9.11 当然比 9.9 大！」", "", "锯鳐算了算剩下的血，四舍五入，没了。", false, true, false},
	"boss":          {2290, 36, 36, 92, 78, 15, 5000, "审稿枭的红章落下来。「创新点不足，大修！」", "「怎么没引我那篇？再补八组消融实验。」", "审稿枭含泪落笔。「Strong Accept。」", true, false, false},
	"timeout":       {2650, 35, 34, 93, 78, 16, 5000, "门神拉下电闸。「宿舍熄灯，最后一个字也不等！」", "「下班倒计时！」外圈震完，钟心还有一槌。", "门神刚打完下班卡，上游回了个「OK」。", true, false, false},
	"overfit":       {2620, 39, 32, 90, 78, 14, 5000, "章鱼摊开小抄。「你每一步都是历年真题。」", "「这步超纲了吧？」八支粉笔忙着连首尾。", "章鱼翻烂了八本答案，没见过这走位。交白卷。", true, false, false},
	"benchmark":     {2630, 36, 34, 92, 78, 15, 5000, "孔雀赞助了本次评测，也顺便赞助了自己的第一名。", "「刚才那把不算。」孔雀连夜换了评测集。", "领奖台底下刻着一行小字，尾羽带眼斑才计分。", true, false, false},
	"vibe":          {2580, 36, 34, 94, 78, 15, 5000, "实习海星闭上眼，手指没停过。「Accept！」", "「您批评得对！我这就把备份也删干净。」", "强推前一秒，电源被拔了。生产库保住了。", true, false, false},
	"rag":           {2660, 35, 35, 95, 78, 16, 5000, "鹈鹕挺起喉囊。「三年前的错别字，我都记得。」", "「正事？忘了。但你第一句少个逗号。」", "新建会话。鹈鹕一张嘴，倒出三吨陈年废话。", true, false, false},
	"paywall":       {2640, 35, 35, 93, 78, 16, 5000, "「402 余额不足！挤需首充 648，解锁呼吸特权！」", "金蟾拨响算盘。「不办年卡？那就按毫秒收。」", "金蟾按错了退费键。全港第一次听见金币下雨。", true, false, false},
}
var eliteKinds = []string{"elite", "cache", "retry", "conflict", "inject", "temp", "quant"}
var bossKinds = []string{"boss", "timeout", "overfit", "benchmark", "vibe", "rag", "paywall"}
var cards = []string{"volley", "pierce", "chain", "orbit", "radius", "clock", "fp8", "magnet", "motor", "hull", "echo", "route", "paged", "offpeak", "openweight", "jets", "wake", "breaker", "reflux", "trawl", "twin"}
var dashCards = []string{"jets", "wake", "breaker", "reflux", "trawl", "twin"}
var firstChoices = []string{"chain", "orbit", "jets"}
var cargoKinds = []string{"lunch", "horseshoe", "ticket", "fuel"}
var contractKinds = []string{"valley", "blindbox", "bounty"}
var lightKinds = []string{"wrap", "spinner", "probe"}
var dodgeBarks = []string{"⚡ 错峰擦弹！", "⚡ 零帧白嫖算力！", "⚡ 想封我号？没门！", "⚡ 省下显存反手打！", "⚡ 极限身法，丝血不沾！", "⚡ 免费白嫖 +1s！"}
var thinkBarks = []string{"<think> 推演完毕：全港清场！", "<think> 算力全开 · 刀刀暴击！", "<think> 看穿死穴了，接招！"}
var hurtBarks = []string{"服务器繁忙，请稍后再试！", "呜——鳍耳快干冒烟了！", "别催啦，已经在拼命想了！", "嘶——这下扣了我多少额度！"}

type tech struct {
	cap, level int
	parents    []string
	rare       bool
}

var techs = map[string]tech{
	"volley":     {4, 3, []string{}, false},
	"pierce":     {3, 3, []string{}, false},
	"chain":      {5, 2, []string{}, false},
	"orbit":      {4, 2, []string{}, false},
	"radius":     {3, 3, []string{"orbit"}, false},
	"clock":      {4, 3, []string{}, false},
	"fp8":        {5, 3, []string{}, false},
	"magnet":     {3, 3, []string{}, false},
	"motor":      {3, 3, []string{}, false},
	"hull":       {3, 3, []string{}, false},
	"echo":       {2, 7, []string{}, true},
	"route":      {2, 7, []string{"chain"}, true},
	"paged":      {2, 7, []string{"orbit", "radius"}, true},
	"offpeak":    {2, 5, []string{"clock"}, true},
	"openweight": {1, 8, []string{"volley", "chain"}, true},
	"jets":       {3, 2, []string{}, false},
	"wake":       {3, 3, []string{"jets"}, false},
	"breaker":    {2, 3, []string{"wake"}, false},
	"reflux":     {3, 3, []string{}, false},
	"trawl":      {2, 3, []string{"reflux"}, false},
	"twin":       {1, 3, []string{"wake", "trawl"}, false},
}
var contractsDone = map[string]string{"valley": "错峰谷电到账！<think> 深度思考直接拉满！", "blindbox": "零氪出奇迹！神秘货柜爆出金色补给与满地晶片！", "bounty": "航道疏通完毕！港务补贴生命 +20，周边晶片归队！"}
var cargoInfo = map[string]struct{ name, color string }{"lunch": {"船医便当", "#8dffad"}, "horseshoe": {"全港磁铁", "#ff95d5"}, "ticket": {"头彩船票", "#e9afff"}, "fuel": {"超频汽水", "#ffb846"}}
var milestones = []struct {
	at    float64
	label string
}{{10000, "战力破万 · 夜班炼丹师转正！"}, {100000, "十万战力 · 429 见了都绕道走！"}, {1000000, "百万战力 · 渣渣鲸认证全港最靓的仔！"}, {9999999, "一刀 9999999 · 恭迎溢出港开源战神！"}}

type route struct {
	packetAt, normal2, spinnerAt, probeAt, wrapAt, drillAt, normal3, xp float64
	watches                                                             int
}

var routes = map[string]route{
	"voyage":  {48, 90, 128, 165, 195, 306, 210, 1, 4},
	"express": {18, 25, 36, 48, 64, 105, 57, 2.35, 1},
	"endless": {48, 90, 128, 165, 195, 306, 210, 1, 0},
}

var voyageElites = []string{"elite", "cache", "retry", "conflict", "inject", "temp", "quant", "deadlock", "balancecrane", "batchmanatee"}
var voyageBosses = []string{"boss", "timeout", "overfit", "benchmark", "vibe", "rag", "paywall", "rollouteels", "leakhare", "gradientbarge"}
