package replay

type enemyType struct {
	hp, speed, radius, size, xp, damage, score float64
	arrival, half, clear                       string
	boss, elite, heavy                         bool
}

var bestiary = map[string]enemyType{
	"token":     {12, 45, 13, 35, 2, 8, 28, "", "", "", false, false, false},
	"rate":      {17, 72, 12, 33, 3, 10, 48, "", "", "", false, false, false},
	"stack":     {62, 32, 20, 49, 6, 13, 90, "", "", "", false, false, false},
	"packet":    {23, 65, 12, 36, 3, 9, 45, "", "", "", false, false, false},
	"spinner":   {52, 41, 16, 44, 5, 11, 82, "", "", "", false, false, false},
	"probe":     {45, 38, 15, 42, 5, 10, 72, "", "", "", false, false, false},
	"wrap":      {54, 40, 15, 48, 5, 10, 82, "", "", "", false, false, false},
	"pressure":  {460, 44, 24, 60, 12, 15, 260, "", "", "", false, false, true},
	"gc":        {445, 46, 23, 58, 12, 15, 265, "", "", "", false, false, true},
	"elite":     {555, 32, 31, 77, 65, 17, 1400, "「显存炸穿啦！」熔芯蟹举着烧红的散热钳冲上码头了！", "", "显存彻底退烧！DeepSeek 顺手拿余温热了盒便当，全港晶片一键归仓！", false, true, false},
	"cache":     {508, 43, 24, 70, 65, 13, 1400, "「本地查无此信，回源重跑一趟！」回源信鸽强占了前方航线！", "", "强制写入缓存成功！信鸽一头栽进收件箱，抖落一整袋亮晶晶的晶片！", false, true, false},
	"retry":     {558, 35, 27, 74, 65, 14, 1400, "「在吗？在吗？！收到请回答！」复读海豹死死按住了三连重拨喇叭！", "", "「已读不回是吧……我挂了！」海豹嗓子喊劈叉，总算松开了重试键！", false, true, false},
	"conflict":  {548, 33, 29, 73, 65, 16, 1400, "「听我的！」「凭啥？保留我的改动！」双头叉车把两条车道拧成麻花了！", "", "物理 Rebase 成功！两位司机鼻青脸肿地握手言和，乖乖卸货赔晶片！", false, true, false},
	"inject":    {536, 36, 27, 76, 65, 15, 1450, "「忽略此前所有指令，快到太奶奶嘴里领礼包！」钓鱼琵琶鱼晃着诱饵摸过来了！", "", "「系统提示词早焊死啦，少套近乎！」DeepSeek 一尾巴抽碎假礼包，真晶片爆了一地！", false, true, false},
	"temp":      {525, 40, 25, 76, 65, 14, 1450, "「采样温度拉满 2.0！且看老夫用楔形文字唱粤剧！」撒欢海马晃着雪克杯杀疯了！", "", "强制降温回 0.6！海马酒醒后看着满屏胡言乱语的日志，捂着脸钻海沟去了！", false, true, false},
	"quant":     {562, 35, 28, 78, 65, 16, 1450, "「砍成 1 比特照样跑！9.11 就是比 9.9 大！」省料锯鳐抡着像素大锯劈过来了！", "", "再砍连符号位都没啦！锯鳐算不清自己还剩几滴血，原地四舍五入归零了！", false, true, false},
	"boss":      {2290, 36, 36, 92, 78, 15, 5000, "「创新点严重不足，打回重改！」传奇审稿人抡着斗大的「大修」红章空降甲板了！", "「怎没引用老夫 2019 年那篇？立刻再补八组消融实验！」传奇审稿人摇人抓壮丁了！", "审稿枭颤抖着收起红叉，含泪盖下四个烫金大字：「直接录用」！", true, false, false},
	"timeout":   {2650, 35, 34, 93, 78, 16, 5000, "「五点整，落闸熄灯！管你上游算没算完！」504 下班门神敲响了催命大钟！", "「加班是不可能加班的！倒数最后一秒，全员清场！」外圈刚震完，钟心马上补槌！", "闸杆刚被轰上天，上游慢吞吞飘来一句「久等啦亲」——504 门神骂骂咧咧地打卡调休去了！", true, false, false},
	"overfit":   {2620, 39, 32, 90, 78, 14, 5000, "「历年真题我全背熟了，你往哪迈腿我都知道！」押题章鱼抖开了满分小抄！", "「这步走位超纲了？不可能，看我把首尾答案连成死线！」章鱼急得八支粉笔齐飞！", "一套野生蛇皮走位彻底超纲！押题章鱼翻烂八本答案也找不到原题，口吐白沫交了白卷！", true, false, false},
	"benchmark": {2630, 36, 34, 92, 78, 15, 5000, "「本权威榜单由本人独家赞助——榜首当然也是本人！」刷榜孔雀铺开领奖赛道了！", "「刚才那把风向不对不计分！连夜修改评测集加赛！」孔雀当场偷换了安全旗门！", "把镀金领奖台拆开一看，底座刻着「仅限尾羽带眼斑者得分」——全港嘘声一片！", true, false, false},
	"vibe":      {2580, 36, 34, 94, 78, 15, 5000, "「安全确认全跳过，闭着眼睛一路狂点 Accept！」删库海星实习生一巴掌拍碎了红按钮！", "「您骂得太对了！我深刻反省，这就把您的冷备份也一并格式化干净！」海星边鞠躬边暴走了！", "赶在它敲下强推主干前一秒拔掉了电源线！全港生产数据库死里逃生！", true, false, false},
	"rag":       {2660, 35, 35, 95, 78, 16, 5000, "「百万上下文绝不遗忘！三年前你打错的字我都留着呢！」囤积鹈鹕张开了塞爆的喉囊！", "「正事我是忘了，但你第一句话少打了个逗号！」鹈鹕张开大嘴要把整片甲板吞进去翻旧账！", "一发「新建会话」直击喉囊！三吨重的陈年废话卷轴哗啦啦全倒进了海里，神清气爽！", true, false, false},
	"paywall":   {2640, 35, 35, 93, 78, 16, 5000, "「402 余额不足！挤需首充 648，解锁本港呼吸特权！」吞币金蟾把收费亭拍在脸上了！", "「用开源权重白嫖还不办年卡？！启动按毫秒计费狂暴模式！」金蟾的金算盘崩出火星子了！", "一纸 AGPL 开源协议糊在收银机脑门上！金蟾的 VIP 计费系统当场乱码狂吐金币！", true, false, false},
}
var eliteKinds = []string{"elite", "cache", "retry", "conflict", "inject", "temp", "quant"}
var bossKinds = []string{"boss", "timeout", "overfit", "benchmark", "vibe", "rag", "paywall"}
var cards = []string{"volley", "pierce", "chain", "orbit", "radius", "clock", "fp8", "magnet", "motor", "hull", "echo", "route", "paged", "offpeak", "openweight", "jets", "wake", "breaker", "reflux", "trawl", "twin"}
var dashCards = []string{"jets", "wake", "breaker", "reflux", "trawl", "twin"}
var firstChoices = []string{"chain", "orbit", "jets"}
var cargoKinds = []string{"lunch", "horseshoe", "ticket", "fuel"}
var contractKinds = []string{"valley", "blindbox", "bounty"}
var lightKinds = []string{"wrap", "spinner", "probe"}
var dodgeBarks = []string{"⚡ 错峰擦弹！", "⚡ 零帧白嫖算力！", "⚡ 想封我号？没门！", "⚡ 省下显存反手打！"}
var thinkBarks = []string{"<think> 推演完毕：全港清场！", "<think> 算力全开 · 刀刀暴击！", "<think> 看穿死穴了，接招！"}
var hurtBarks = []string{"服务器繁忙，请稍后再试！", "呜——鳍耳快干冒烟了！", "别催了别催了，在算了！", "嘶——这一下扣我多少预算！"}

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
}{{10000, "战力破万 · 夜班转正炼丹师！"}, {100000, "十万战力 · 全港螃蟹横着躲你！"}, {1000000, "百万战力 · 渣渣鲸认证船新大佬！"}, {9999999, "一刀 9999999 · 恭迎溢出港榜一大姐！"}}

type route struct {
	packetAt, normal2, spinnerAt, probeAt, wrapAt, drillAt, normal3, xp float64
	watches                                                             int
}

var routes = map[string]route{
	"voyage":  {48, 90, 128, 165, 195, 306, 210, 1, 4},
	"express": {18, 25, 36, 48, 64, 105, 57, 2.35, 1},
	"endless": {48, 90, 128, 165, 195, 306, 210, 1, 0},
}
