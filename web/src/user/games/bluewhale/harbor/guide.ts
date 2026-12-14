import { bosses, deckhands, elites, enemies, isMajor, type EnemyId } from './content';
import { deepMoves } from './deep';
import { grade } from './marks';
import type { Run } from './run';
import { moves, afterHalf, deepLate } from './guide-notes';

const groups = [
  ['精英', elites],
  ['首领', bosses],
  ['杂兵', deckhands],
] as const;
const bands = ['一、二档', '三、四档', '五档', '六档'];
const sleeves = ['无标', '一杠', '双杠', '三杠'];

export function enemyGuide(back: string, run?: Run) {
  const selected = run?.leadFoe ?? run?.mailFish ?? run?.foes[0];
  const kind = selected?.kind ?? 'elite';
  const options = groups.map(([title, roster]) => {
    const rows = Object.entries(roster).map(
      ([id, data]) =>
        `<option value="${id}" ${id === kind ? 'selected' : ''}>${data.name}${id === 'packet' ? ' / 邮袋飞鱼' : ''}</option>`,
    );
    return `<optgroup label="${title}">${rows.join('')}</optgroup>`;
  });
  return `<div class="challenge-heading rules-heading">
      <h2 id="sheet-title">敌情图鉴</h2>
      <button class="ghost" data-action="back">${back}</button>
    </div>
    <label class="foe-chooser">选择对手<select id="foe-select">${options.join('')}</select></label>
    <div id="foe-guide">${enemyDetails(kind, run)}</div>`;
}

export function enemyDetails(kind: EnemyId, run?: Run) {
  const foe =
    kind === 'packet' && run?.mailFish
      ? run.mailFish
      : run?.foes.find((f) => f.kind === kind && f.hp > 0);
  const tier = foe?.tuning.tier;
  const data = enemies[kind];
  const major = isMajor(kind);
  const rows = moves[kind].map((tip, i) => {
    const current = tier && grade(tier) === i ? ' aria-current="true"' : '';
    const suffix = major ? '' : ' · ' + sleeves[i];
    return `<div${current}><dt>${bands[i]}${suffix}</dt><dd>${tip}</dd></div>`;
  });
  const notes = [];
  if ('breakWindow' in data) notes.push(['拆招', data.breakWindow]);
  if (afterHalf[kind]) notes.push(['半血后', afterHalf[kind]]);
  if (major) {
    const [move, tip, extra] = deepMoves[kind];
    notes.push([
      '每第三招 · ' + move,
      '五档起，' + tip + '六档时，' + extra + (deepLate[kind] ? '半血后，' + deepLate[kind] : ''),
    ]);
  }
  if (major || kind === 'rate' || kind === 'packet' || kind === 'pressure') {
    notes.push([
      '护航撞船',
      '拉开距离后可能锁定救援艇。趁 3.8 秒的红线没填满，冲刺截停。破盾后的 5 秒里再撞一次就会沉船。',
    ]);
  }
  return `<div class="foe-summary">
      <img src="/assets/bluewhale/${kind}.webp" alt="">
      <div><h3>${data.name}${tier ? '<small>在场 · ' + tier + ' 档</small>' : ''}</h3>
      <p>${data.guide}</p></div>
    </div>
    <p class="foe-meme">${data.meme}</p>
    <dl class="foe-moves">${rows.join('')}</dl>
    ${notes.map(([title, text]) => `<p class="foe-note"><b>${title}</b> ${text}</p>`).join('')}
    <p class="foe-lore">${data.lore}</p>`;
}
