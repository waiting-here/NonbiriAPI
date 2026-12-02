import { cards, cardIds, techAvailable, techLevel, techParents, type Card } from './content';
import { supplies, type Run } from './run';

interface Branch {
  title: string;
  cards: Card[];
}
const sections: Record<string, { name: string; branches: Branch[] }> = {
  weapons: {
    name: '武器',
    branches: [
      { title: 'Token 弹幕 · 开局自带', cards: ['volley', 'pierce', 'echo'] },
      { title: '思维链与双修觉醒', cards: ['chain', 'route', 'openweight'] },
      { title: 'KV 缓存环', cards: ['orbit', 'radius', 'paged'] },
    ],
  },
  vessel: {
    name: '舰装',
    branches: [
      { title: '火力与错峰超频', cards: ['fp8', 'clock', 'offpeak'] },
      { title: '机动与后勤', cards: ['motor', 'magnet', 'hull'] },
    ],
  },
  dash: {
    name: '冲刺',
    branches: [
      { title: '破阵航线', cards: ['jets', 'wake', 'breaker'] },
      { title: '回收航线', cards: ['reflux', 'trawl'] },
      { title: '双线合流', cards: ['twin'] },
    ],
  },
};

export function techPage(section: string, back: string, run?: Run) {
  const selected = sections[section] ?? sections.weapons;
  const level = run ? run.level + (run.phase === 'pick' ? 0 : 1) : 0;
  const tabs = Object.entries(sections)
    .map(
      ([id, s]) =>
        '<button data-shelf="' +
        id +
        '" aria-pressed="' +
        (s === selected) +
        '">' +
        s.name +
        '</button>',
    )
    .join('');
  function card(id: Card, branch: Branch) {
    const c = cards[id],
      rank = run?.ranks[id] ?? 0,
      parents = techParents(id),
      unlock = techLevel(id);
    const open = techAvailable(id, run?.ranks ?? {}, level);
    const offered = run?.phase === 'pick' && run.choices.includes(id);
    const state = offered
      ? '本次候选'
      : rank === c.cap
        ? '已满级'
        : rank
          ? '已装配'
          : !run
            ? ''
            : open
              ? '可抽取'
              : '待解锁';
    const gate = [
      ...(parents.length && unlock === 3 ? [] : ['Lv.' + unlock]),
      ...parents.map((p) => cards[p].name + ' Ⅰ'),
    ].join(' ＋ ');
    return (
      '<li data-tech="' +
      id +
      '" class="' +
      (offered ? 'offered' : rank ? 'fitted' : open ? 'open' : '') +
      (parents.some((p) => branch.cards.includes(p)) ? ' linked' : '') +
      '">' +
      '<i aria-hidden="true">' +
      c.glyph +
      '</i><div><div class="tech-name"><b>' +
      c.name +
      '</b><small>' +
      (state ? state + ' · ' : '') +
      (run ? rank + '/' + c.cap : '上限 ' + c.cap) +
      '</small></div><p>' +
      c.detail +
      '</p><span class="tech-gate">' +
      '解锁 ' +
      gate +
      '</span></div></li>'
    );
  }
  const branches = selected.branches
    .map(
      (b) =>
        '<section><h3>' +
        b.title +
        '</h3><ul>' +
        b.cards.map((id) => card(id, b)).join('') +
        '</ul></section>',
    )
    .join('');
  const supplyShelf =
    section === 'vessel'
      ? '<section class="supply-shelf"><h3>夜班兜底补给</h3><p>可选改装不足三项时自动顶上，绝不空手而归。</p><dl>' +
        Object.values(supplies)
          .map((c) => '<div><dt>' + c.name + '</dt><dd>' + c.detail + '</dd></div>')
          .join('') +
        '</dl></section>'
      : '';
  return (
    '<div class="tech-head"><div><h2 id="sheet-title">科技树</h2><p>' +
    (run ? '本航次 Lv.' + run.level : '船新航前预览') +
    ' · ' +
    cardIds.length +
    ' 项神装改装</p></div><button class="ghost" data-action="back">' +
    back +
    '</button></div>' +
    '<nav class="tech-tabs" aria-label="科技分类">' +
    tabs +
    '</nav>' +
    (section === 'dash'
      ? '<p class="tech-base">穿浪冲刺开局自带 · 基础充能 4.2 秒 · 穿过红圈可触发「错峰擦弹」回能并攒 &lt;think&gt; 超算！</p>'
      : '') +
    '<div class="tech-grid">' +
    branches +
    '</div>' +
    supplyShelf
  );
}
