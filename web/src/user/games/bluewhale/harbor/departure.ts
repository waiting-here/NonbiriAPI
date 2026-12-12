import type { HarborHost, Voyage } from '../platform';
import { course, reward, tiered } from './challenge';
import { clockText, modes, type Mode } from './content';

export const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const awardTitles: Record<Mode, string> = {
  express: '急速首通',
  voyage: '标准首通',
  endless: '首次深潜达标',
  bossrush: '首王击破',
  escort: '首次救援成功',
};

function voyageName(mode: Mode, challenge: number) {
  return modes[mode].title + (tiered(mode) ? ' A' + challenge : '');
}
function bonuses(mode: Mode, selected: number, platform: HarborHost, ticket?: Voyage) {
  const primary = awardTitles[mode] + ' ' + reward(mode, selected, platform, ticket);
  if (mode !== 'voyage') return primary;
  return (
    primary + ' · ' + awardTitles.endless + ' ' + reward('endless', selected, platform, ticket)
  );
}

// A sealed dive shares the standard slot. Its ticket and the proposed restart
// can have different modes, challenges and rewards even at the same time.
export function entryTerms(
  mode: Mode,
  selected: number,
  platform: HarborHost,
  active?: Voyage,
  saved?: Voyage,
) {
  if (active)
    return (
      '本航次已购票 · 没有常规积分奖励\n' +
      bonuses(active.mode, active.challenge ?? 0, platform, active)
    );
  const price = platform.config.price + ' 积分';
  const fresh = bonuses(mode, selected, platform);
  if (!saved) return '每局 ' + price + ' · 没有常规积分奖励\n' + fresh;
  const previous = voyageName(saved.mode, saved.challenge ?? 0) + ' 可免费续玩';
  if (!platform.open)
    return (
      previous +
      ' · 暂停新开\n存档奖励 · ' +
      bonuses(saved.mode, saved.challenge ?? 0, platform, saved)
    );
  const level = tiered(mode) ? ' A' + selected : '';
  return previous + ' · 重开 ' + price + ' · 无常规奖励\n新开' + level + ' · ' + fresh;
}

export function checkpointOptions(saved: Voyage, selected: number, platform: HarborHost) {
  const oldLevel = saved.challenge ?? 0;
  const nextMode = course(saved.mode);
  const keep = `<section class="ticket-option">
      <div>
        <h3>${voyageName(saved.mode, oldLevel)} · 免费续玩</h3>
        <p>${clockText(saved.elapsed_seconds ?? 0)} · ${Math.round(saved.score).toLocaleString('zh-CN')} 分 · 选卡后消耗这个存档点</p>
        <p class="ticket-reward">本局已锁定 · ${bonuses(saved.mode, oldLevel, platform, saved)}</p>
      </div>
      <button class="gold" data-action="continue-save">继续上次选卡</button>
    </section>`;
  if (!platform.open) return keep;
  return (
    keep +
    `<section class="ticket-option">
      <div>
        <h3>新开${voyageName(nextMode, selected)} · 门票 ${escapeText(platform.config.price)} 积分</h3>
        <p>买到新票，旧存档就按阵亡结算，不能再续玩。买票失败会保留旧存档。</p>
        <p class="ticket-reward">${bonuses(nextMode, selected, platform)}</p>
      </div>
      <button class="ghost" data-action="discard-save">购票并替换存档</button>
    </section>`
  );
}
