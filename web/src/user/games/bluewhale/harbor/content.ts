import { deckhands, elites, bosses } from './roster';
export { deckhands, elites, bosses };
export type Mode = 'voyage' | 'express' | 'endless' | 'bossrush' | 'escort';
export const hullHealth = 30,
  hullRepair = 40;
export const strongWait = 75;
export const scoreStep = 20_000,
  scoreHealth = 3;
export const hatchRadius = 148;
export const positionEpsilon = 1e-8;
export const modes = {
  voyage: { title: '标准航次' },
  express: { title: '急速航次' },
  endless: { title: '无尽深潜' },
  bossrush: { title: '首领连战' },
  escort: { title: '护航救援' },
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
export type DeckhandId = keyof typeof deckhands;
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
    detail: '每轮多喷 1 枚 Token 弹。质量先放一边，长度管够。',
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
    detail: '推理电弧自动弹射，每级多电 1 只怪并增伤。动手前的八百字推演已折叠。',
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
    detail: '大幅缩短弹幕与思维链冷却。上道题刚算过，直接抄答案。',
  },
  fp8: {
    name: 'FP8 放大器',
    tag: '火力',
    glyph: '✦',
    cap: 5,
    detail: '全武器基础伤害 +22%。跑都跑起来了，谁还盯着那点量化误差？',
  },
  magnet: {
    name: '上下文扩展',
    tag: '回收',
    glyph: '◇',
    cap: 3,
    detail: '每级扩大半径！晶片拾取 +28，KV 缓存环 +6，落点潮爆 +20，顺手拖网 +12。',
  },
  motor: {
    name: '量化涡轮',
    tag: '机动',
    glyph: '≫',
    cap: 3,
    detail: '移速 +9%。模型一瘦身，审稿枭的红章连尾鳍都摸不着。',
  },
  hull: {
    name: 'HBM 舱壁',
    tag: '耐久',
    glyph: '✚',
    cap: 4,
    detail: `生命上限 +${hullHealth}，当场抢修 ${hullRepair} 点。把天价显存焊在胸口当防弹钢板！`,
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
    detail:
      '深度思考充能 +35%，超算延长 1.8 秒，启动时再炸一圈金弹。凌晨两点，五折算力越用越精神。',
  },
  openweight: {
    name: 'R1 开源洪流',
    tag: '稀有',
    glyph: '❂',
    cap: 1,
    detail:
      '每 4 轮轰出一发鲸浪炮，贯穿 8 个目标并溅射电弧。超算时每 3 轮一发。权重公开，后坐力自理。',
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
    detail: '冲刺落地撒网，把圈内晶片和补给全兜走。来都来了。',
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
export type DashCard = keyof typeof dashTree;
export const dashCards = Object.keys(dashTree) as DashCard[];
export const firstChoices: Card[] = ['chain', 'orbit', 'jets'];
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
    effect: '回 26 血，满血就挂闲鱼换 150 分。「等下，鱼排让我先咬两口！」',
  },
  horseshoe: {
    name: '全港磁铁',
    color: '#ff95d5',
    effect: '一键吸光全港散落的晶片。今晚终于能独占整间机房了。',
  },
  ticket: {
    name: '头彩船票',
    color: '#e9afff',
    effect: '当场入账 650 分。刮开涂层，离榜一又近了一点。',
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
    hint: '站稳 2.8 秒，白嫖 648 货柜里的金色补给和晶片。',
    done: '零氪出奇迹！神秘货柜爆出金色补给与满地晶片！',
  },
  bounty: {
    title: '加急清淤单',
    color: '#ff9e7d',
    hint: '站桩 2.8 秒疏通航道：震退周身杂兵、抢修 +20 生命并吸拢晶片！',
    done: '航道疏通完毕！港务补贴生命 +20，周边晶片归队！',
  },
  shiprepair: {
    title: '紧急修船单',
    color: '#7ef7b8',
    hint: '站桩 2.6 秒焊补船壳：为救援艇恢复 20% 最大耐久并震退周身杂兵！',
    done: '船壳抢修完毕！救援艇耐久 +20%，随船焊工顺手给你热了口汤！',
  },
} as const;
export type ContractKind = keyof typeof contractDefs;
export const bossRushTips: Record<BossId, string> = {
  boss: '横移躲开「大修」红章与冲锋，半血防它第三枚章预判封路！',
  timeout: '外环亮时钻进内圈空心，半血刚震完外圈立刻撤出钟心！',
  overfit: '一直往前换新路走，绝不踩旧脚印，半血绕开首尾连线！',
  benchmark: '认准黑白旗门标出的唯一空道，半血加赛紧跟新旗门换道！',
  vibe: '站进五芒星射线间的扇形空当，半血留意脚下扩开的鞠躬环！',
  rag: '在大圆环里找没圆盘的空地站稳，半血横向闪开长距离吞噬！',
  paywall: '顺着没拦收费杆的免单缺口溜出去，半血出圈后别在门口停步！',
  rollouteels: '沿还没亮起的暗格绕行，擦过收旗指挥鳗脚下可吹哨断招！',
  leakhare: '海兔一路漏墨，挨一招就涨半槽！冲到干地甩墨，踩唯一的排水泵清场！',
  gradientbarge: '等表针锁线立刻横闪，把放电线引上避雷桩能让它跳闸停机！',
};

export const trawlTiming = { duration: 0.76, open: 0.23, reel: 0.29 } as const;
export const cargoIds = Object.keys(cargoItems) as CargoId[];
export const world = { width: 3000, height: 1960 };
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
// Keep the HUD aligned with events after accumulating fractional simulation ticks.
export const secondsLeft = (s: number) => Math.max(0, Math.ceil(s - 1e-7));
export const tenthsLeft = (s: number) => (Math.max(0, Math.ceil((s - 1e-7) * 10)) / 10).toFixed(1);
export const elapsedSeconds = (s: number) => Math.floor(s + 1e-7);
export function clockText(s: number) {
  const elapsed = elapsedSeconds(s);
  return (
    String(Math.floor(elapsed / 60)).padStart(2, '0') + ':' + String(elapsed % 60).padStart(2, '0')
  );
}
