// The seal art is self-contained so it also works in the offline file:// build.
export const honors = [
  {
    id: 'express_a10',
    mode: 'express',
    challenge: 10,
    name: '破晓流星',
    goal: '急速航次 · 通关 A10',
    line: '第一声汽笛还没停，港口已经只剩一道金光。',
    light: '#fff99a',
    tone: '#ffab22',
    shade: '#b4340b',
  },
  {
    id: 'express_a20',
    mode: 'express',
    challenge: 20,
    name: '一矢穿潮',
    goal: '急速航次 · 通关 A20',
    line: '发令旗还在风里打转，鲸尾的白线已经划到了终点。',
    light: '#ffe6ba',
    tone: '#ff7851',
    shade: '#922744',
  },
  {
    id: 'voyage_a10',
    mode: 'voyage',
    challenge: 10,
    name: '四海定星',
    goal: '标准航次 · 通关 A10',
    line: '四班灯火，万顷深蓝。你是溢出港永不偏航的北极星。',
    light: '#c2ffff',
    tone: '#19e6f7',
    shade: '#1251bc',
  },
  {
    id: 'voyage_a20',
    mode: 'voyage',
    challenge: 20,
    name: '四海长明',
    goal: '标准航次 · 通关 A20',
    line: '第四班交了钥匙。你点亮的灯塔，还在给后面的船指路。',
    light: '#daffe4',
    tone: '#65e5a0',
    shade: '#136069',
  },
  {
    id: 'bossrush_10',
    mode: 'bossrush',
    progress: 10,
    name: '十王尽黯',
    goal: '首领连战 · 一局击破全部十王',
    line: '十张加班申请齐齐作废。今夜的王座，只留一席。',
    light: '#fbe2ff',
    tone: '#c57aff',
    shade: '#6b1abb',
  },
  {
    id: 'escort_3',
    mode: 'escort',
    progress: 3,
    name: '万家归航',
    goal: '护航救援 · 三批全部获救并抵港',
    line: '三声回笛，三盏归灯。今夜的点名册上，一个也没少。',
    light: '#fff6c6',
    tone: '#ff7869',
    shade: '#c31c50',
  },
] as const;
export type Honor = (typeof honors)[number];
function seal(h: Honor, large = false) {
  const id = 'medal-' + h.id + (large ? '-view' : '');
  const gold = 'url(#' + id + '-gold)',
    gem = 'url(#' + id + '-gem)',
    glass = 'url(#' + id + '-glass)';
  const symbol = {
    express_a10: `<path d="M50 24 31 55h14l-4 21 26-34H52l8-18z" fill="${gold}" stroke="#fffbd3" stroke-width="2.4"/><path d="M49 35 38 51h13l-5 14 15-19H48z" fill="#fffbd1"/>`,
    express_a20: `<path d="M28 60q5 1 9-3 5 7 11 5M34 67q5 1 10-3 6 7 13 4" fill="none" stroke="#ffd9af" stroke-width="2.8" stroke-linecap="round"/>
      <g transform="rotate(-38 50 48)"><path d="M23 42h12m-14 6h10" fill="none" stroke="#fff0b8" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M29 45h25l-3-9 23 12-23 12 3-9H29l5-3Z" fill="${gold}" stroke="#ffebc4" stroke-width="1.8" stroke-linejoin="round"/><path d="m42 47 22 1-23 1z" fill="#fffce6"/></g>`,
    voyage_a10: `<path d="m50 19 6 21 19 10-19 7-6 20-6-20-19-7 19-10Z" fill="#6df4ff" opacity=".55"/><g fill="none" stroke="${gold}" stroke-width="5" stroke-linecap="round"><circle cx="50" cy="34" r="6"/><path d="M50 40v27M39 45h22M32 54q2 9 18 15 16-6 18-15"/></g><path d="m28 58 3-10 9 6zm44 0-3-10-9 6z" fill="${gold}"/>`,
    voyage_a20: `<path d="m25 32 17 6v3l-18-5zm-2 16 19-5v3l-18 7zm52-16-17 6v3l18-5zm2 16-19-5v3l18 7z" fill="#dbffd1"/>
      <path d="m39 36 11-10 11 10zM44 37h12v10H44z" fill="${gold}" stroke="#fff6c6" stroke-width="1.4"/>
      <path d="M47 38h6v7h-6z" fill="#fffddd"/><path d="M43 48h14l4 18H39z" fill="#d7fae7" stroke="#123d46" stroke-width="1.5"/>
      <path d="m42 54 16-4 1 5-18 5z" fill="#168478"/><path d="M39 47h22M36 67h28" fill="none" stroke="${gold}" stroke-width="3.6" stroke-linecap="round"/>`,
    bossrush_10: `<path fill="${gold}" stroke="#fff6bb" stroke-width="1.6" d="m28 32 14 8 8-14 8 14 14-8-7 17H35zM35 52h9l6 7 6-7h9L55 63l7 9h-9l-3-4-3 4h-9l7-9z"/><path fill="#8b1abf" d="m50 35 4 6-4 5-4-5z"/>`,
    escort_3: `<circle cx="50" cy="51" r="20" fill="none" stroke="#fff3dd" stroke-width="6"/><circle cx="50" cy="51" r="20" fill="none" stroke="#ff5841" stroke-width="6" stroke-dasharray="15.7 15.7" transform="rotate(23 50 51)"/><path fill="${gold}" stroke="#fff" stroke-width="1.5" d="M50 64C23 46 44 37 50 46 56 37 77 46 50 64Z"/>`,
  }[h.id];
  const wing =
    h.mode === 'express'
      ? 'M35 44 3 26l5 16 14 4-12-1 6 10 9 1-5 3 11 6Z'
      : h.mode === 'voyage'
        ? 'M36 39 16 19l3 23-14 7 14 8-3 22 20-15Z'
        : h.mode === 'bossrush'
          ? 'M34 39 8 18l4 26 8-6-5 24 12 6Z'
          : 'M29 44 5 32q-1 13 14 18l-10-1q3 9 15 10l-8 3 14 4Z';
  const flourish = `<path d="${wing}" fill="${gold}" stroke="#643914" stroke-width="1.5"/><path fill="${gem}" d="m13 36 15 7-3 7Z"/><path fill="${gold}" d="M50 89Q16 80 15 59q7 0 12 11l-1-8 9 10-6 2Q39 83 50 82Z"/>`;
  return `<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="${id}-gold" x1=".15" x2=".8" y2="1"><stop stop-color="#ffce53"/><stop offset=".2" stop-color="#ffffdc"/><stop offset=".38" stop-color="#ffbf32"/><stop offset=".56" stop-color="#be5b11"/><stop offset=".78" stop-color="#ffec91"/><stop offset="1" stop-color="#f09611"/></linearGradient>
      <linearGradient id="${id}-gem" x1="0" y1="0" x2=".35" y2="1"><stop stop-color="${h.light}"/><stop offset=".42" stop-color="${h.tone}"/><stop offset=".74" stop-color="${h.shade}"/><stop offset="1" stop-color="${h.tone}"/></linearGradient>
      <radialGradient id="${id}-glass" cy=".7"><stop stop-color="${h.tone}"/><stop offset=".55" stop-color="${h.shade}"/><stop offset="1" stop-color="#08132f"/></radialGradient>
    </defs>
    <path fill="${gem}" stroke="${gold}" stroke-width="2" d="m30 62-9 29 14-5 7 9 8-23 8 23 7-9 14 5-9-29Z"/>
    ${flourish}<g transform="translate(100) scale(-1 1)">${flourish}</g>
    <path d="M50 4 60 16 78 20 80 36 90 49 80 64 74 75 60 78 50 94 40 78 26 75 20 64 10 49 20 36 22 20 40 16Z" fill="${gem}" stroke="${gold}" stroke-width="3"/>
    <circle cx="50" cy="49" r="32" fill="#482003" stroke="${gold}" stroke-width="5"/>
    <circle cx="50" cy="49" r="28" fill="${glass}" stroke="${h.light}" stroke-width="1.4"/>
    <path fill="white" opacity=".14" d="M24 52a26 26 0 0 1 50-13L27 60Z"/>
    ${symbol}
    <path d="m50 4 7 11-7 7-7-7zm0 71 6 6-6 10-6-10z" fill="${gem}" stroke="${gold}" stroke-width="2.5"/>
    <path fill="white" d="m28 14 2 7 8 2-8 2-2 8-2-8-8-2 8-2zm45 40 1.5 6 6 1.5-6 1.5-1.5 6-1.5-6-6-1.5 6-1.5Z"/>
    ${'challenge' in h && h.challenge === 20 ? '<path d="M36 71h28l-3 8H39z" fill="#2d2330" stroke="#f4d88a" stroke-width="1.2"/><path d="m44 73 4 4m0-4-4 4m8-4 4 4m0-4-4 4" fill="none" stroke="#fff2bd" stroke-width="1.5" stroke-linecap="round"/>' : ''}
    ${h.mode === 'escort' ? '<path fill="#fffad5" d="m35 17 2 4 5 1-4 3 1 5-4-3-5 3 1-5-4-3 5-1zm30 0 2 4 5 1-4 3 1 5-4-3-5 3 1-5-4-3 5-1Z"/>' : ''}
  </svg>`;
}
export interface HonorRewards {
  claimed: readonly string[];
  claim?: (id: Honor['id']) => Promise<'credited' | 'already'>;
  onOpen?: () => void;
}

// Keep the seal and the open dialog mounted when a background refresh or
// another tab reports a claim. Only the controls and their labels change.
function createShelf(host: HTMLElement) {
  const doc = host.ownerDocument;
  let unlocked: readonly string[] = [];
  let rewards: HonorRewards = { claimed: [] };
  const pending = new Set<string>();
  const confirmed = new Set<string>();
  let updateDialog: (() => void) | undefined;
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', '港口殊荣');
  host.innerHTML = '<div class="honor-label" aria-hidden="true">港口殊荣</div>';
  const seals = honors.map((honor) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'honor';
    button.style.setProperty('--shine', honor.tone);
    button.setAttribute('aria-haspopup', 'dialog');
    button.innerHTML = `<span class="honor-art">${seal(honor)}<i aria-hidden="true"></i></span><span>${honor.name}</span>`;
    button.addEventListener('click', () => inspect(honor, button));
    host.append(button);
    return { honor, button };
  });

  function update() {
    for (const { honor, button } of seals) {
      const earned = unlocked.includes(honor.id);
      const due = earned && !confirmed.has(honor.id);
      button.classList.toggle('is-earned', earned);
      button.classList.toggle('is-unclaimed', due);
      const state = !earned ? '未获得' : due ? '已获得，回馈待领取' : '已获得，回馈已领取';
      button.setAttribute('aria-label', [honor.name, state, honor.goal].join('，'));
      button.title = due ? honor.goal + ' · 领取 10 捐赠回馈' : honor.goal;
    }
    updateDialog?.();
  }

  function inspect(h: Honor, opener: HTMLButtonElement) {
    if (updateDialog) return;
    const dialog = doc.createElement('dialog');
    dialog.className = 'honor-view';
    dialog.style.setProperty('--shine', h.tone);
    dialog.setAttribute('aria-labelledby', 'honor-title');
    dialog.innerHTML = `<div class="honor-art">${seal(h, true)}</div>
      <div class="honor-copy"><small></small>
      <h2 id="honor-title">${h.name}</h2><strong>${h.goal}</strong>
      <p>${h.line.replace(/[^，。]+[，。]?/g, '<span>$&</span>')}</p>
      <div class="honor-reward">
        <div role="status" aria-live="polite"></div>
        <button type="button" class="honor-claim"></button>
      </div>
      <button class="ghost" type="button" autofocus>回到港口</button></div>`;
    const heading = dialog.querySelector('small')!;
    const claim = dialog.querySelector<HTMLButtonElement>('.honor-claim')!;
    const close = dialog.querySelector<HTMLButtonElement>('.ghost')!;
    const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
    let message = '';
    let credited = false;
    const display = () => {
      const earned = unlocked.includes(h.id);
      const claimed = confirmed.has(h.id);
      const busy = pending.has(h.id);
      heading.textContent = earned ? '已获殊荣' : '尚未获得 · 徽章预览';
      const award = '10 捐赠回馈';
      const label = '领取';
      const active = earned && !claimed && !!rewards.claim;
      if (!active && doc.activeElement === claim) close.focus({ preventScroll: true });
      claim.hidden = !active;
      claim.disabled = busy;
      claim.textContent = busy ? '正在领取…' : message ? '重试领取' : label + ' ' + award;
      status.classList.toggle('is-confirmed', claimed);
      status.textContent = !earned
        ? '解锁后可' + label + ' ' + award
        : claimed
          ? credited
            ? '+10 捐赠回馈 · 已入账'
            : '已领取 ' + award
          : !rewards.claim
            ? '回馈已保留，港口开放后可领取。'
            : message;
    };
    updateDialog = display;
    claim.addEventListener('click', async () => {
      if (!rewards.claim || !unlocked.includes(h.id) || confirmed.has(h.id) || pending.has(h.id))
        return;
      pending.add(h.id);
      message = '';
      display();
      try {
        const result = await rewards.claim(h.id);
        credited = result === 'credited';
        confirmed.add(h.id);
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        message =
          code === 'feature_disabled' || code === 'maintenance'
            ? '港口暂时关闭，稍后再来领取。'
            : code === 'forbidden' || code === 'unauthorized'
              ? '当前账号暂时无法领取，请检查登录和账号状态。'
              : code === 'conflict'
                ? '港口还没确认这枚徽章，请刷新后再查看。'
                : '还没收到领取结果。可以重试，同一枚只发一次。';
      } finally {
        pending.delete(h.id);
        update();
      }
    });
    dialog.addEventListener('keydown', (e) => e.stopPropagation());
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener(
      'close',
      () => {
        updateDialog = undefined;
        dialog.remove();
        if (opener.isConnected) opener.focus({ preventScroll: true });
      },
      { once: true },
    );
    display();
    host.append(dialog);
    dialog.showModal();
    rewards.onOpen?.();
  }

  return (badges: readonly string[], latest: HonorRewards) => {
    unlocked = badges;
    rewards = latest;
    for (const id of latest.claimed) confirmed.add(id);
    update();
  };
}

const shelves = new WeakMap<HTMLElement, ReturnType<typeof createShelf>>();

export function renderHonors(host: HTMLElement, badges: readonly string[], rewards: HonorRewards) {
  let render = shelves.get(host);
  if (!render) {
    render = createShelf(host);
    shelves.set(host, render);
  }
  render(badges, rewards);
}
