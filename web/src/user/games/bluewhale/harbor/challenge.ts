import type { HarborHost, HarborProgress, Voyage } from '../platform';
import { hatchRadius, world, modes, type Mode } from './content';
import type { Point } from './camera';
export const districts = ['左上', '右上', '左下', '右下'];
export const tidePeriod = 60,
  tideWarning = 5;
export const tideMinute = (time: number) => Math.floor((time + 1e-7) / tidePeriod);

// The four deck paintings share their centre and the hatch rim with the collision test.
export function districtOf(p: Point) {
  const x = p.x - world.width / 2,
    y = p.y - world.height / 2;
  if (x * x + y * y <= hatchRadius * hatchRadius) return -1;
  return Number(x >= 0) + 2 * Number(y >= 0);
}

export const challenges = [
  '初次出海，照常值班。',
  '全员赶班，敌人移速 +6%。',
  '加厚船板，敌人初始生命 +10%。',
  '提前交班，所有敌人出招和连段计时加快 10%，亮灯后的预警时间不变。',
  '双人值班，精英战和首领战各来两位不同的对手。',
  '危险区，每分钟从另外三个象限中随机选一个，提前 5 秒亮黄灯。红区每秒扣 2 点生命，敌人每秒恢复 0.25% 生命。冲刺可避伤，中央圆台安全。',
  '顺流追击，敌人移速再加 12%，共 +18%。',
  '双层船板，敌人初始生命再加 20%，共 +30%。',
  '半血护盾，精英和首领首次半血时把已损生命变成盾。首领带盾进红区会回盾。破盾者狂暴 12 秒，移速再加 12%，出招和连段计时再加快 50%。',
  '三人值班，精英战和首领战各来三位不同的对手。',
  '船体磨损，每损失 1 点生命，生命上限也减少 0.1 点。',
] as const;
export const maxChallenge = challenges.length - 1;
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
  const key =
    mode +
    '_first_clear_reward' +
    (level >= 8 ? '_a8' : level >= 4 ? '_a4' : level >= 1 ? '_a1' : '');
  const amount = active
    ? mode === 'endless'
      ? active.endless_first_clear_reward
      : active.first_clear_reward
    : platform.config[key as keyof typeof platform.config];
  return typeof amount === 'string'
    ? amount.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + ' 通用积分'
    : '待确认';
}
export function challengePanel(mode: Mode, selected: number, platform: HarborHost) {
  const limit = unlocked(mode, platform.requests.state.progress);
  return (
    '<div class="challenge-heading"><h2 id="sheet-title">终极挑战 · ' +
    modes[mode].title +
    '</h2></div><p class="explain">每级保留之前的挑战，首通解锁下一级。' +
    (mode === 'voyage'
      ? '无尽深潜沿用本次等级，清完第五班精英可另领奖励。'
      : '急速与标准分开解锁。') +
    '</p><div class="challenge-list">' +
    challenges
      .map((line, i) => {
        const locked = i > limit;
        return (
          '<button data-level="' +
          i +
          '" aria-pressed="' +
          (i === selected) +
          '" ' +
          (locked ? 'disabled' : '') +
          '><b>A' +
          i +
          '</b><span>' +
          line +
          '</span><small>' +
          (locked ? '<span>未解锁</span>' : '') +
          '<span>首通 ' +
          reward(mode, i, platform) +
          '</span>' +
          (mode === 'voyage' ? '<span>深潜 ' + reward('endless', i, platform) + '</span>' : '') +
          '</small></button>'
        );
      })
      .join('') +
    '</div>'
  );
}
