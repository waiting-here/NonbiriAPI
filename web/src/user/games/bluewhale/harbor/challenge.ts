import type { HarborHost, HarborProgress, Voyage } from '../platform';
import { hatchRadius, positionEpsilon, world, modes, type Mode } from './content';
import type { Point } from './camera';
import { maxBlueWhaleChallenge as maxChallenge } from '@shared/games/bluewhale';
import { mailCapacity, mailPerTier } from './mail';

export const districts = ['左上', '右上', '左下', '右下'];
export const tidePeriod = 30,
  tideWarning = 5;
export const tideCycle = (time: number) => Math.floor((time + 1e-7) / tidePeriod);

// The four deck paintings share their centre and the hatch rim with the collision test.
export const axisOffset = (delta: number) => (Math.abs(delta) <= positionEpsilon ? 0 : delta);
export const insideHatch = (x: number, y: number) =>
  x * x + y * y <= (hatchRadius + positionEpsilon) ** 2;
export function districtOf(p: Point) {
  const x = axisOffset(p.x - world.width / 2),
    y = axisOffset(p.y - world.height / 2);
  if (insideHatch(x, y)) return -1;
  return Number(x >= 0) + 2 * Number(y >= 0);
}

export const challenges: readonly string[] = [
  '初次出海，照常值班。',
  '全员赶班，敌人移速 +6%。',
  '加厚船板，敌人初始生命 +10%。',
  '提前交班，所有敌人出招和连段计时加快 10%，亮灯后的预警时间不变。',
  '双人值班，精英战和首领战各来两位不同的对手。',
  '红区轮换，开航时一个随机象限变红，此后每 30 秒换区，提前 5 秒亮黄灯。红区每秒扣 2 点生命，敌人每秒恢复 0.25% 生命。冲刺可避伤，中央圆台不受红区伤害。',
  '顺流追击，敌人移速再加 12%，共 +18%。',
  '双层船板，敌人初始生命再加 20%，共 +30%。',
  '半血护盾，精英和首领首次半血时把已损生命变成盾。首领带盾进红区会回盾。破盾者狂暴 12 秒，移速再加 12%，出招和连段计时再加快 50%。',
  '三人值班，精英战和首领战各来三位不同的对手。',
  '船体磨损，每损失 1 点生命，生命上限也减少 0.1 点。',
  '换潮收缆，换区前 3 秒在小鲸脚下落锚，最后 1 秒主动冲刺可断缆。留缆会沿直线闪避回锚，不耗冲刺次数。途中免伤、照常拾取，擦弹和冲刺改装都能触发。',
  '圆台开锅，换区时中央圆台排汽 5 秒。小鲸在蒸汽中每累计 0.25 秒扣 1 点生命，离开或冲刺时暂停累计，与红区分开计时。敌人每秒损失自身最大生命的 0.5%，有盾先扣盾。',
  '货不等鲸，便当、磁铁、汽水和船票落地 18 秒后消失，最后 3 秒闪烁。经验晶片不受影响。',
  '熟手早班，敌人升一档。标准四班依次为二、三、四、五档，急速为二档。首班敌人掉的晶片每枚值 2 经验。无尽最高升到六档。',
  '破盾起浪，精英或首领的任意护盾破碎时，原地预警 1.2 秒后放出一道环浪。普通浪和强化浪每道只判定一次，基础伤害都是 16 点。冲刺穿浪可擦弹避伤。其余存活且有盾的强敌闪盾 5 秒。闪盾承受双倍伤害，溢出部分照常扣血。普通浪宽 24，2.4 秒扩到半径 600。打碎闪盾改放宽 30 的强化浪，3 秒扩到半径 750，其余有盾强敌重新闪盾 5 秒。浪只推无盾杂兵，速度为每秒 250 单位。普通浪推 100，强化浪推 150。推动期间每 0.1 秒恢复最大生命的 20%。撞到场边就停下，剩余时间转为硬直，期间不再回血。',
  '加派人手，追加援兵的目标在场数随进度提高，最多增加 6 个名额，最高 58。常规名额达到 120 个时停止补杂兵，精英和首领也计入。A17 邮袋飞鱼单独计数。标准和无尽的首领战按普通间隔补怪，急速首领战用普通间隔的 1.1 倍。深水强敌不再延长间隔，每轮追加数量仍随深度减少。',
  `顺手牵羊，每 25 秒单独派出一条邮袋飞鱼，同场最多一条。以同级普通飞鱼为准，它带 120% 的生命和 30% 的护盾出场，移速快 40%。红区能补未碎的盾，破盾后生命最多回到普通飞鱼的 150%。它入镜后先捡最近、尚未被吸走的杂兵晶片。一档能装 ${mailCapacity(1)} 枚，每升一档多装 ${mailPerTier} 枚，六档能装 ${mailCapacity(6)} 枚。装满或无货时原地上传 4 秒后逃走。破盾、冲刺或回缆擦过都会引它追击，也能打断上传。追击时头顶冒出红色怒筋，比同级普通飞鱼快 60%，只顺路捡晶片。击破才掉货。`,
  '同伴接盾，精英或首领阵亡时，其余存活强敌把护盾补到各自已损生命值，满血的同伴不加盾。同一招先结算全部阵亡，再给幸存者补盾。护盾被打碎的强敌重新狂暴 12 秒。',
  '全员老手，敌人再升一档。标准四班依次为三、四、五、六档，急速为三档。首班敌人掉的晶片每枚值 3 经验。无尽达到六档后，敌人耐久仍随班次和小鲸等级增长。',
  '磨损加剧，每损失 1 点生命，生命上限也减少 0.2 点。',
];
// Both views use the same opening phrase.
const briefRules = [
  '照常值班。',
  '敌人游得更快。',
  '敌人更耐打。',
  '敌人出招更勤。',
  '精英战和首领战各来两位。',
  '红区定时换位，小鲸掉血，敌人回血。',
  '敌人游得更快了。',
  '敌人又多了一层耐久。',
  '强敌首次半血时起盾，破盾后狂暴。',
  '精英战和首领战各来三位。',
  '小鲸掉血时，生命上限也会下降。',
  '换区时滑回锚点，及时冲刺可断缆。',
  '换区时中央圆台喷汽，敌我都会受伤。',
  '补给久放会消失，晶片会留下。',
  '敌人提早升档，晶片也更值钱。',
  '强敌破盾起浪，同伴的盾变脆。冲刺穿浪能避伤。',
  '援兵更多，强敌在场也照常刷怪。',
  '飞鱼带盾偷晶片。破盾或用冲刺、回缆擦过，它就会追你，击破才掉货。',
  '强敌阵亡会给受伤的同伴补盾。',
  '敌人再升一档，晶片面值随之提高。',
  '小鲸掉血时损失更多生命上限。',
] as const;
export function challengeRule(level: number, detailed: boolean) {
  const text = challenges[level];
  return detailed ? text : text.slice(0, text.indexOf('，') + 1) + briefRules[level];
}
export { maxChallenge };
export function course(mode: Mode) {
  return mode === 'endless' ? 'voyage' : mode;
}
export const tiered = (mode: Mode) => mode !== 'escort' && mode !== 'bossrush';
export function unlocked(mode: Mode, progress?: HarborProgress) {
  if (!tiered(mode)) return 0;
  return Math.min(maxChallenge, 1 + Math.max(-1, ...(progress?.clears?.[course(mode)] ?? [])));
}
export function reward(mode: Mode, level: number, platform: HarborHost, active?: Voyage) {
  if (platform.requests.state.progress?.clears?.[mode]?.includes(level)) return '已领取';
  const tier = [17, 14, 11, 8, 4, 1].find((start) => level >= start);
  const key = mode + '_first_clear_reward' + (tier ? '_a' + tier : '');
  const amount = active
    ? mode === 'endless'
      ? active.endless_first_clear_reward
      : active.first_clear_reward
    : platform.config[key as keyof typeof platform.config];
  return typeof amount === 'string'
    ? amount.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + ' 通用积分'
    : '待确认';
}

const levelsPerPage = 5;
// Page one also includes A0, the voyage without modifiers.
export const challengePageFor = (level: number) =>
  Math.max(0, Math.ceil(level / levelsPerPage) - 1);
const challengePages = Array.from({ length: challengePageFor(maxChallenge) + 1 }, (_, i) => ({
  start: i === 0 ? 0 : i * levelsPerPage + 1,
  end: Math.min((i + 1) * levelsPerPage, maxChallenge),
}));
export function ruleDetailControl(detailed: boolean, listId: string) {
  return `<label class="rule-detail"><input type="checkbox" data-rule-detail aria-controls="${listId}" ${detailed ? 'checked' : ''}> 详版词条</label>`;
}
export function challengePageTabs(page: number, listId: string, detailed: boolean) {
  const tabs = challengePages.map(
    ({ start, end }, i) =>
      `<button class="ghost" data-challenge-page="${i}" aria-pressed="${i === page}" aria-controls="${listId}">A${start}–A${end}</button>`,
  );
  return `<div class="rule-nav"><div class="board-tabs challenge-tabs" role="group" aria-label="进阶区间">${tabs.join('')}</div>${ruleDetailControl(detailed, listId)}</div>`;
}
export function challengePageRows(
  page: number,
  detailed: boolean,
  render: (level: number, rule: string) => string,
) {
  const { start, end } = challengePages[page];
  return Array.from({ length: end - start + 1 }, (_, i) =>
    render(start + i, challengeRule(start + i, detailed)),
  ).join('');
}

export function challengeChoices(
  mode: Mode,
  selected: number,
  platform: HarborHost,
  page: number,
  detailed: boolean,
) {
  const { progress } = platform.requests.state;
  const limit = unlocked(mode, progress);
  return challengePageRows(page, detailed, (i, rule) => {
    const locked = i > limit;
    const status = locked ? '未解锁' : progress?.clears?.[mode]?.includes(i) ? '已首通' : '可挑战';
    const rewards =
      '<span>首通 ' +
      reward(mode, i, platform) +
      '</span>' +
      (mode === 'voyage' ? '<span>深潜 ' + reward('endless', i, platform) + '</span>' : '');
    return `<button data-level="${i}" aria-pressed="${i === selected}" ${locked ? 'disabled' : ''}>
      <b>A${i}</b><span><span data-rule-level="${i}">${rule}</span>
      <span class="award-band">${rewards}</span></span>
      <small>${status}</small></button>`;
  });
}
export function challengePanel(
  mode: Mode,
  selected: number,
  platform: HarborHost,
  page = challengePageFor(selected),
  detailed = false,
) {
  const hint =
    mode === 'voyage' ? '无尽深潜沿用本次等级，清完第五班精英可另领奖励。' : '急速与标准分开解锁。';
  const rows = challengeChoices(mode, selected, platform, page, detailed);
  return `<div class="challenge-heading"><h2 id="sheet-title">终极挑战 · ${modes[mode].title}</h2><span id="challenge-current">已选 A${selected}</span></div>
    <p class="explain">每级保留之前的挑战，首通解锁下一级。${hint}</p>
    ${challengePageTabs(page, 'challenge-items', detailed)}
    <div class="challenge-list" id="challenge-items">${rows}</div>`;
}
