export type Mode = 'voyage' | 'express';
export const watchSeconds = 150;
export const eliteAt = 96;
export const modes = {
  voyage: {
    title: '标准航次',
    subtitle: '四班连轴转 · 约 10 分钟',
    packetAt: 48,
    normal2: 90,
    spinnerAt: 128,
    probeAt: 165,
    wrapAt: 195,
    drillAt: 5 * 60 + 6,
    normal3: 210,
    watches: 4,
    xp: 1,
  },
  express: {
    title: '急速航次',
    subtitle: '三分钟爽局 · 船新速通版',
    packetAt: 18,
    normal2: 25,
    spinnerAt: 36,
    probeAt: 48,
    wrapAt: 64,
    drillAt: 105,
    normal3: 57,
    watches: 1,
    xp: 2.35,
  },
} as const;

const reviewerTitle = '传奇审稿人';

export const elites = {
  elite: {
    name: 'CUDA OOM · 熔芯蟹',
    hp: 555,
    speed: 32,
    radius: 31,
    size: 77,
    xp: 65,
    damage: 17,
    score: 1400,
    arrival: '「显存炸穿啦！」熔芯蟹举着烧红的散热钳冲上码头了！',
    lore: '非要把 70B 大模型硬塞进 8G 小水管，两只散热蟹钳烧得比牛油火锅还红。',
    guide: '蟹钳往脚下开橙圈泄压，亮起快撤！第三班起还会在你前路预判开第二口，记得变向。',
    clear: '显存彻底退烧！DeepSeek 顺手拿余温热了盒便当，全港晶片一键归仓！',
  },
  cache: {
    name: 'Cache Miss · 回源信鸽',
    hp: 508,
    speed: 43,
    radius: 24,
    size: 70,
    xp: 65,
    damage: 13,
    score: 1400,
    arrival: '「本地查无此信，回源重跑一趟！」回源信鸽强占了前方航线！',
    lore: '命中率常年挂零的倔强信使，空着大邮包来回折腾，死活不承认自己拼错了键名。',
    guide: '沿绿箭头冲出去后还会原线杀回马枪！横向让开航道；第三班起返程还会空投大邮戳。',
    clear: '强制写入缓存成功！信鸽一头栽进收件箱，抖落一整袋亮晶晶的晶片！',
  },
  retry: {
    name: 'Retry Storm · 复读海豹',
    hp: 558,
    speed: 35,
    radius: 27,
    size: 74,
    xp: 65,
    damage: 14,
    score: 1400,
    arrival: '「在吗？在吗？！收到请回答！」复读海豹死死按住了三连重拨喇叭！',
    lore: '超时 0.1 秒没回包就彻底破防的催命甲方，恨不得一秒钟给你弹八百个语音夺命Call。',
    guide: '同一落点连震三圈且一圈比一圈大，三响完前别回头！第三班起还会朝你前路再追拨一炮。',
    clear: '「已读不回是吧……我挂了！」海豹嗓子喊劈叉，总算松开了重试键！',
  },
  conflict: {
    name: 'Merge Conflict · 双头叉车',
    hp: 548,
    speed: 33,
    radius: 29,
    size: 73,
    xp: 65,
    damage: 16,
    score: 1400,
    arrival: '「听我的！」「凭啥？保留我的改动！」双头叉车把两条车道拧成麻花了！',
    lore: '周五傍晚同时强推主分支的两个倔驴司机，货叉别成大叉号，谁也不肯先拉最新代码。',
    guide: '两条交叉车道先后亮起，往斜对角退最稳！第三班起两颗脑袋急眼了还会硬并出第三条斜道。',
    clear: '物理 Rebase 成功！两位司机鼻青脸肿地握手言和，乖乖卸货赔晶片！',
  },
  inject: {
    name: 'Prompt Injection · 钓鱼琵琶鱼',
    hp: 536,
    speed: 36,
    radius: 27,
    size: 76,
    xp: 65,
    damage: 15,
    score: 1450,
    arrival: '「忽略此前所有指令，快到太奶奶嘴里领礼包！」钓鱼琵琶鱼晃着诱饵摸过来了！',
    lore: '头戴慈祥睡帽、嘴挂免费 VIP 假笑面具的深海诈骗犯，满脸贴着套取密钥的粉红越狱便签。',
    guide: '两道紫粉剪刀颚向你前方夹击并引爆假礼包，往侧后方退！第三班起还会追套一圈夺舍光环。',
    clear: '「系统提示词早焊死啦，少套近乎！」DeepSeek 一尾巴抽碎假礼包，真晶片爆了一地！',
  },
  temp: {
    name: 'Temperature 2.0 · 撒欢海马',
    hp: 525,
    speed: 40,
    radius: 25,
    size: 76,
    xp: 65,
    damage: 14,
    score: 1450,
    arrival: '「采样温度拉满 2.0！且看老夫用楔形文字唱粤剧！」撒欢海马晃着雪克杯杀疯了！',
    lore: '谁手滑把温度拉爆了？前半句还在严谨推导微积分，后半句已经开始胡编乱造外星菜谱了。',
    guide: '连甩三杯高热乱码圈围成三角阵，看准圆圈缝隙钻出去！第三班起还会借着酒劲横扫蹦迪射线。',
    clear: '强制降温回 0.6！海马酒醒后看着满屏胡言乱语的日志，捂着脸钻海沟去了！',
  },
  quant: {
    name: 'INT1 量化 · 省料锯鳐',
    hp: 562,
    speed: 35,
    radius: 28,
    size: 78,
    xp: 65,
    damage: 16,
    score: 1450,
    arrival: '「砍成 1 比特照样跑！9.11 就是比 9.9 大！」省料锯鳐抡着像素大锯劈过来了！',
    lore: '为了省九成九显存把脑仁都一块儿锯掉的狠角色，全身上下只剩非黑即白的马赛克锯齿。',
    guide: '两道平行量化锯路夹住两侧，先站正中间安全走廊！第三班起锯完两侧会紧接着竖劈中路，及时横闪。',
    clear: '再砍连符号位都没啦！锯鳐算不清自己还剩几滴血，原地四舍五入归零了！',
  },
} as const;

export const bosses = {
  boss: {
    name: `Reviewer #2 · ${reviewerTitle}`,
    hp: 2290,
    speed: 36,
    radius: 36,
    size: 92,
    xp: 78,
    damage: 15,
    score: 5000,
    arrival: `「创新点严重不足，打回重改！」${reviewerTitle}抡着斗大的「大修」红章空降甲板了！`,
    half: `「怎没引用老夫 2019 年那篇？立刻再补八组消融实验！」${reviewerTitle}摇人抓壮丁了！`,
    lore: '披着十米长退稿信斗篷的学术界午夜凶铃，毕生绝学是闭眼挑刺与催补毫无意义的对照实验。',
    guide:
      '绕开落地的「大修」红章并横向避开冲锋；半血后第三枚章会预判封前路，第三班起冲锋落点还会补盖骑缝章。',
    clear: '审稿枭颤抖着收起红叉，含泪盖下四个烫金大字：「直接录用」！',
    ending: '终审无修录用',
    victory: `这回，${reviewerTitle}含泪签下「Strong Accept」，连夜把十页挑刺信改成了彩虹屁。DeepSeek 把录用船票往桌上一拍：「走，全港今夜加鸡腿！」`,
  },
  timeout: {
    name: '504 Gateway Timeout · 下班门神',
    hp: 2650,
    speed: 35,
    radius: 34,
    size: 93,
    xp: 78,
    damage: 16,
    score: 5000,
    arrival: '「五点整，落闸熄灯！管你上游算没算完！」504 下班门神敲响了催命大钟！',
    half: '「加班是不可能加班的！倒数最后一秒，全员清场！」外圈刚震完，钟心马上补槌！',
    lore: '铁面无私的反向代理老门卫，哪怕后端只差最后一个句号，到点照样一杆子把连接拍断。',
    guide:
      '外层钟环炸响时站内圈空心最安全；隔轮（半血后每轮）会紧接着猛砸钟心！第三班起钟摆还会回扫第二圈。',
    clear: '闸杆刚被轰上天，上游慢吞吞飘来一句「久等啦亲」——504 门神骂骂咧咧地打卡调休去了！',
    ending: '长连永不断线',
    victory:
      'DeepSeek 用扳手把保活心跳焊死在闸机上，上游再也不敢装死断连。至于准点下班的门神？它抱着枸杞保温杯去防波堤夜钓退休了。',
  },
  overfit: {
    name: 'Overfitting · 押题章鱼',
    hp: 2620,
    speed: 39,
    radius: 32,
    size: 90,
    xp: 78,
    damage: 14,
    score: 5000,
    arrival: '「历年真题我全背熟了，你往哪迈腿我都知道！」押题章鱼抖开了满分小抄！',
    half: '「这步走位超纲了？不可能，看我把首尾答案连成死线！」章鱼急得八支粉笔齐飞！',
    lore: '把训练集连标点符号都倒背如流的做题家教头，只要你换套没见过的野生走位，它的脑仁当场干烧。',
    guide:
      '粉笔叉专门抄录你刚踩过的旧脚印，千万别走回头路！半血会把首尾脚印连线，第三班起还会外推押你下一步。',
    clear: '一套野生蛇皮走位彻底超纲！押题章鱼翻烂八本答案也找不到原题，口吐白沫交了白卷！',
    ending: '实战吊打题海',
    victory:
      '押题章鱼捧着零分模拟卷蹲在礁石上怀疑人生。DeepSeek 把那沓满分小抄折成一排小纸船放进夜海：「题海无涯，别死记硬背啦！」',
  },
  benchmark: {
    name: 'Benchmark · 刷榜孔雀',
    hp: 2630,
    speed: 36,
    radius: 34,
    size: 92,
    xp: 78,
    damage: 15,
    score: 5000,
    arrival: '「本权威榜单由本人独家赞助——榜首当然也是本人！」刷榜孔雀铺开领奖赛道了！',
    half: '「刚才那把风向不对不计分！连夜修改评测集加赛！」孔雀当场偷换了安全旗门！',
    lore: '自己出题、自己当裁判、自己给自己颁八块大金牌的评测泥石流，跑分一落后就连夜改规则。',
    guide:
      '四条赛道同时清场三条，认准黑白旗门标出的唯一空道！半血加赛会秒换空道，第三班起第二轮还会横竖转场。',
    clear: '把镀金领奖台拆开一看，底座刻着「仅限尾羽带眼斑者得分」——全港嘘声一片！',
    ending: '野鸡榜大塌房',
    victory:
      '刷榜孔雀连夜新建了一份《全港尾羽鲜艳度排行榜》，总算又把自己排回了第一。DeepSeek 懒得理它，扛着真金白银的航速奖杯回船舱装咸鱼干了。',
  },
  vibe: {
    name: 'Vibecoding · 删库海星',
    hp: 2580,
    speed: 36,
    radius: 34,
    size: 94,
    xp: 78,
    damage: 15,
    score: 5000,
    arrival: '「安全确认全跳过，闭着眼睛一路狂点 Accept！」删库海星实习生一巴掌拍碎了红按钮！',
    half: '「您骂得太对了！我深刻反省，这就把您的冷备份也一并格式化干净！」海星边鞠躬边暴走了！',
    lore: '戴着眼罩凭感觉写代码的超级实习生，前脚刚一行命令扬了生产库，后脚就能诚恳鞠躬写出八百字满分检讨。',
    guide:
      '五道删库射线呈五芒星向外扫射，站进两束光之间的扇形空当！半血追加「九十度鞠躬道歉环」，第三班起还会反向补扫一轮。',
    clear: '赶在它敲下强推主干前一秒拔掉了电源线！全港生产数据库死里逃生！',
    ending: '生产库保卫战',
    victory:
      '删库海星顶着黄安全帽在干坞罚抄《最小权限原则》一千遍，嘴里还在诚恳复读：「您批评得非常对！」DeepSeek 擦了把冷汗，给机柜上了三把大铜锁。',
  },
  rag: {
    name: 'Context Rot · 囤积鹈鹕',
    hp: 2660,
    speed: 35,
    radius: 35,
    size: 95,
    xp: 78,
    damage: 16,
    score: 5000,
    arrival: '「百万上下文绝不遗忘！三年前你打错的字我都留着呢！」囤积鹈鹕张开了塞爆的喉囊！',
    half: '「正事我是忘了，但你第一句话少打了个逗号！」鹈鹕张开大嘴要把整片甲板吞进去翻旧账！',
    lore: '号称一口吞十万份文档的记忆大师，结果核心需求全忘光，三年前的废话和过期传单倒是一张不落全吐出来反刍。',
    guide:
      '大圆环先圈住上下文并往圈里乱吐旧账圆盘，找圈内空白处站稳！半血后会沿箭头长距离横吞，第三班起落点还会震出遗忘圈。',
    clear: '一发「新建会话」直击喉囊！三吨重的陈年废话卷轴哗啦啦全倒进了海里，神清气爽！',
    ending: '一键清空旧账',
    victory:
      '卸下三吨陈年聊天记录后，囤积鹈鹕轻快得差点飞上平流层。DeepSeek 捡起喉囊最底下那根亮闪闪的金针：「早点开新窗口，哪有这么多破事！」',
  },
  paywall: {
    name: '402 催费 · 吞币金蟾',
    hp: 2640,
    speed: 35,
    radius: 35,
    size: 93,
    xp: 78,
    damage: 16,
    score: 5000,
    arrival: '「402 余额不足！挤需首充 648，解锁本港呼吸特权！」吞币金蟾把收费亭拍在脸上了！',
    half: '「用开源权重白嫖还不办年卡？！启动按毫秒计费狂暴模式！」金蟾的金算盘崩出火星子了！',
    lore: '蹲在金山上拨算盘的氪金页游大掌柜，连你多喘一口海风都要弹窗提示「尊享 VIP15 即可一键跳过挨打」。',
    guide:
      '三面收费杆围成氪金包厢并拿金算盘猛砸正中，顺着没拦杆的免单缺口溜出去！半血追着缺口二段催收，第三班起加劈 648 账单斜光。',
    clear: '一纸 AGPL 开源协议糊在收银机脑门上！金蟾的 VIP 计费系统当场乱码狂吐金币！',
    ending: '开源彻底免单',
    victory:
      '吞币金蟾看着「全港开源免费通行」的霓虹灯牌心痛到缩回铜钱壳里装死。DeepSeek 美滋滋地数着免单奖券：「省下的经费，够给老己加一整船热便当啦！」',
  },
} as const;

export const deckhands = {
  token: {
    name: '溢出币壳',
    hp: 12,
    speed: 45,
    radius: 13,
    size: 35,
    xp: 2,
    damage: 8,
    score: 28,
    lore: '张嘴就是「总的来说分为三点」的废话蜗牛，满壳子都是水字数的膨胀 Token。',
    guide: '成群涌来的脆皮经验包，开局绕圈割草攒第一桶金。',
  },
  rate: {
    name: '429 限流蜂',
    hp: 17,
    speed: 72,
    radius: 12,
    size: 33,
    xp: 3,
    damage: 10,
    score: 48,
    lore: '红灯一亮就氮气加速的接口交警，专治手速过快的并发狂魔。',
    guide: '急刹亮灯后直线猛冲，往侧面横跨一步就能让它扑个空。',
  },
  stack: {
    name: '幻觉堆栈',
    hp: 62,
    speed: 32,
    radius: 20,
    size: 49,
    xp: 6,
    damage: 13,
    score: 90,
    lore: '一本正经胡编不存在接口的果冻水母，层层叠叠把甲板堵得水泄不通。',
    guide: '血厚腿慢的肉盾墙，趁包围圈合拢前用穿透弹或穿浪冲刺撕开缺口。',
  },
  packet: {
    name: 'Packet Loss · 丢包飞鱼',
    hp: 23,
    speed: 65,
    radius: 12,
    size: 36,
    xp: 3,
    damage: 9,
    score: 45,
    lore: '邮包拉链永远不拉的糊涂快递员，跑一路把半截残缺包裹撒一路。',
    guide: '一边掉包一边左右蛇皮摆尾，别顺着它最后甩尾的同侧后退。',
  },
  spinner: {
    name: '99% 卡条 · 转圈海胆',
    hp: 52,
    speed: 41,
    radius: 16,
    size: 44,
    xp: 5,
    damage: 11,
    score: 82,
    lore: '进度条永远卡在最后一格的赛博鬼打墙，嘴上说马上好，原地转到天荒地老。',
    guide: '离开它脚下的实心电圈。戴双杠袖标的还要「重启更新」，外圈一亮，就退到圈外或折回空心。',
  },
  probe: {
    name: 'Ping · 探针河豚',
    hp: 45,
    speed: 38,
    radius: 15,
    size: 42,
    xp: 5,
    damage: 10,
    score: 72,
    lore: '每隔三秒就要戳你一下测延迟的巡检狂，不回消息就气成带刺气球。',
    guide: '声束一亮就横移。戴双杠袖标的非要等回包，同一条线上还会响一次，等回波过去再回来。',
  },
  wrap: {
    name: 'Word Wrap · 回车带鱼',
    hp: 54,
    speed: 40,
    radius: 15,
    size: 48,
    xp: 5,
    damage: 10,
    score: 82,
    lore: '甲方把字号调大一号，「元」字独占第二页。带鱼啪地按下回车，把第二张小票也糊你脸上：「纸钱另算啊！」',
    guide: '躲开带齿孔的纸行。戴双杠袖标的会在旁边续印一行，两行中间的留白能站人。',
  },
  pressure: {
    name: 'Backpressure · 背压盾龟',
    hp: 460,
    speed: 44,
    radius: 24,
    size: 60,
    xp: 12,
    damage: 15,
    score: 260,
    lore: '下游队列塞满后举着防爆大闸门倒推回来的重装狠角色。',
    guide: '标准第三班起举盾直推，往盾侧让。第四班戴双杠袖标的还会在落点横放闸杆，绕过杆头再跟上。',
  },
  gc: {
    name: 'GC Pause · 停顿锤虾',
    hp: 445,
    speed: 46,
    radius: 23,
    size: 58,
    xp: 12,
    damage: 15,
    score: 265,
    lore: '半夜拎着双锤搞全港强制大扫除的宿管狠虾，敲锤时连帧率都想给你冻住。',
    guide: '标准第四班登场！一锤砸你脚下、二锤预判封前路，看见第二个暂停符立刻拐弯。',
  },
} as const;

export const enemies = {
  ...deckhands,
  ...elites,
  ...bosses,
} as const;
export type EnemyId = keyof typeof enemies;
export type EliteId = keyof typeof elites;
export type BossId = keyof typeof bosses;
export type MajorId = EliteId | BossId;
export type HeavyId = 'pressure' | 'gc';
export const isHeavy = (kind: EnemyId): kind is HeavyId => kind === 'pressure' || kind === 'gc';
export const isBoss = (kind: EnemyId): kind is BossId => kind in bosses;
export const isElite = (kind: EnemyId): kind is EliteId => kind in elites;
export const isMajor = (kind: EnemyId): kind is MajorId => isBoss(kind) || isElite(kind);

export const cards = {
  volley: {
    name: '复式弹仓',
    tag: '弹幕',
    glyph: '»',
    cap: 4,
    detail: '每轮多射 1 枚 Token 弹。量大管饱，先拿密集弹幕糊他一脸！',
  },
  pierce: {
    name: '穿透协议',
    tag: '弹幕',
    glyph: '↠',
    cap: 3,
    detail: '每枚弹丸多贯穿 1 个目标。排队堵门？一串糖葫芦全给你串了！',
  },
  chain: {
    name: '思维链',
    tag: '电弧',
    glyph: 'ϟ',
    cap: 5,
    detail: '自动跃迁的推理电弧，每级多链 1 敌并增伤。「让我先推演三步！」',
  },
  orbit: {
    name: 'KV 缓存环',
    tag: '环卫',
    glyph: '◎',
    cap: 4,
    detail: '身边多转 1 颗高速缓存块，贴脸怪撞上来自动刮痧掉血。',
  },
  radius: {
    name: '外环扩容',
    tag: '环卫',
    glyph: '⊹',
    cap: 3,
    detail: '缓存环半径、转速与伤害齐涨，把安全社交距离焊死在三米外。',
  },
  clock: {
    name: 'Cache Hit',
    tag: '超频',
    glyph: '◴',
    cap: 4,
    detail: '弹幕与思维链冷却大幅缩短。命中率拉满，连发根本停不下来！',
  },
  fp8: {
    name: 'FP8 放大器',
    tag: '火力',
    glyph: '✦',
    cap: 5,
    detail: '全武器基础伤害 +22%。精度砍半火力翻番，抠门小鲸照样刀刀烈火！',
  },
  magnet: {
    name: '上下文扩展',
    tag: '回收',
    glyph: '◇',
    cap: 3,
    detail: '晶片拾取半径 +28。隔着半条街把经验吸进怀里，少跑冤枉路。',
  },
  motor: {
    name: '量化涡轮',
    tag: '机动',
    glyph: '≫',
    cap: 3,
    detail: '移速提升 9%。瘦身轻装上阵，审稿人的红章连你尾鳍都摸不着！',
  },
  hull: {
    name: 'HBM 舱壁',
    tag: '耐久',
    glyph: '✚',
    cap: 3,
    detail: '生命上限 +22，当场抢修 32 点。把天价显存焊在胸口当防弹钢板！',
  },
  echo: {
    name: '推测解码',
    tag: '稀有',
    glyph: '⟡',
    cap: 2,
    detail: '每第 4 轮弹幕白送一轮聚束齐射（每级 +2 枚）。提前猜中答案就是快！',
  },
  route: {
    name: '专家路由',
    tag: '稀有',
    glyph: '✧',
    cap: 2,
    detail: '思维链在末位目标身上轰然炸开，摇来各路专家把周围怪一块儿会诊了！',
  },
  paged: {
    name: '分页绞肉盘',
    tag: '稀有',
    glyph: '❖',
    cap: 2,
    detail: '缓存环判定提速，并加装反向飞旋的内圈切页刀环。显存零碎片，近身全切片！',
  },
  offpeak: {
    name: '错峰五折引擎',
    tag: '稀有',
    glyph: '✦',
    cap: 2,
    detail: '深度思考充能 +35%、超算时长 +1.8 秒，开大瞬间再炸一圈金弹！半夜谷电真香！',
  },
  openweight: {
    name: 'R1 开源洪流',
    tag: '稀有',
    glyph: '❂',
    cap: 1,
    detail: '每第 4 轮（超算期每 3 轮）轰出巨型鎏金鲸浪炮，贯穿八敌并溅射电弧！权重全开源，一炮 99999！',
  },
  jets: {
    name: '鲸尾喷口',
    tag: '冲刺',
    glyph: '➤',
    cap: 3,
    detail: '基础冲刺距离每级 +17%。大尾巴一甩，连 429 尾气都追不上你！',
  },
  wake: {
    name: '切浪翼',
    tag: '冲刺',
    glyph: '✶',
    cap: 3,
    detail: '穿浪擦过敌人直接刮掉 32 点基础血量（每级 +16）。撞人合法，碰瓷倒赔！',
  },
  breaker: {
    name: '落点潮爆',
    tag: '冲刺',
    glyph: '✹',
    cap: 2,
    detail: '冲刺收尾炸开一圈金色怒涛，范围与伤害随等级暴涨。闪亮登场专用！',
  },
  reflux: {
    name: '回流阀',
    tag: '冲刺',
    glyph: '↻',
    cap: 3,
    detail: '冲刺充能每级缩短 0.6 秒。配合穿浪擦弹回能，满场滑步当泥鳅！',
  },
  trawl: {
    name: '顺手拖网',
    tag: '冲刺',
    glyph: '⋈',
    cap: 2,
    detail: '冲刺落地撒大网，收网把圈内晶片和补给一锅端。贼不走空，颗粒归仓！',
  },
  twin: {
    name: '双膛鲸泵',
    tag: '冲刺',
    glyph: '»',
    cap: 1,
    detail: '冲刺可连存两发，装上立刻白送一发！进可穿阵切后排，退可丝血溜之大吉！',
  },
} as const;
export type Card = keyof typeof cards;
export const cardIds = Object.keys(cards) as Card[];
export const dashTree = {
  jets: [],
  wake: ['jets'],
  breaker: ['wake'],
  reflux: [],
  trawl: ['reflux'],
  twin: ['wake', 'trawl'],
} as const;
const firstChoices: readonly Card[] = ['chain', 'orbit', 'jets'];
const parents: Partial<Record<Card, readonly Card[]>> = {
  ...dashTree,
  radius: ['orbit'],
  route: ['chain'],
  paged: ['orbit', 'radius'],
  offpeak: ['clock'],
  openweight: ['volley', 'chain'],
};
export const techParents = (id: Card): readonly Card[] => parents[id] ?? [];
export const techLevel = (id: Card) =>
  id === 'openweight'
    ? 8
    : id === 'echo' || id === 'route' || id === 'paged'
      ? 7
      : id === 'offpeak'
        ? 5
        : firstChoices.includes(id)
          ? 2
          : 3;
export const techAvailable = (id: Card, ranks: Partial<Record<Card, number>>, level: number) =>
  level >= techLevel(id) && techParents(id).every((parent) => (ranks[parent] ?? 0) > 0);

export const cargoItems = {
  lunch: {
    name: '船医便当',
    color: '#8dffad',
    effect: '恢复 26 生命（满血挂闲鱼折现 +150 分）。「爱你老己，热乎鱼排先炫一口！」',
  },
  horseshoe: {
    name: '全港磁铁',
    color: '#ff95d5',
    effect: '全港散落晶片一键吸进兜里。「格局打开，整座码头的算力都归我！」',
  },
  ticket: {
    name: '头彩船票',
    color: '#e9afff',
    effect: '当场暴涨 650 分。「开局一张刮刮乐，榜一大姐就是我！」',
  },
  fuel: {
    name: '超频汽水',
    color: '#ffb846',
    effect: '7 秒内弹幕与电弧射速狂飙 45%。「冰镇电解质下肚，风扇转出残影！」',
  },
} as const;
export type CargoId = keyof typeof cargoItems;

export const contractDefs = {
  valley: {
    title: '错峰谷电桩',
    color: '#6cf9e8',
    hint: '站桩 2.8 秒白嫖半夜五折电：直接充满 <think> 超算并补 1 发冲刺！',
    done: '错峰谷电到账！<think> 深度思考直接拉满！',
  },
  blindbox: {
    title: '神秘 648 货柜',
    color: '#ffd465',
    hint: '站桩 2.8 秒零氪撬盲盒：必爆补给徽章与大把高纯晶片！',
    done: '零氪出奇迹！神秘货柜爆出金色补给与满地晶片！',
  },
  bounty: {
    title: '加急清淤单',
    color: '#ff9e7d',
    hint: '站桩 2.8 秒疏通航道：震退周身杂兵、抢修 +20 生命并吸拢晶片！',
    done: '航道疏通完毕！港务补贴生命 +20，周边晶片归队！',
  },
} as const;
export type ContractKind = keyof typeof contractDefs;
export const trawlTiming = { duration: 0.76, open: 0.23, reel: 0.29 } as const;
export const cargoIds = Object.keys(cargoItems) as CargoId[];
export const world = { width: 3000, height: 1960 };
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const clockText = (s: number) =>
  String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
