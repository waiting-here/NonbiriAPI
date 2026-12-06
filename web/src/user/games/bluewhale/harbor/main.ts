import { viewport } from './viewport';
import * as engine from 'littlejsengine';
import {
  cards,
  cardIds,
  cargoIds,
  cargoItems,
  clamp,
  clockText,
  contractDefs,
  enemies,
  bosses,
  elites,
  deckhands,
  eliteAt,
  watchSeconds,
  modes,
  type Mode,
} from './content';
import type { Point } from './camera';
import type { HarborFrame, HarborWindow, Voyage } from '../platform';
import { loadReplay, RecordedRun, type ReplayBody } from './replay';
import { type Run, choiceInfo, type Choice } from './run';
import { techPage } from './tech';
import { loadArt, paint } from './art';
import { rememberPose } from './motion';
import { defaultVolume, HarborAudio, type VolumeLevels } from './audio';

const $ = (id: string) => document.getElementById(id)!;
const show = (id: string, on: boolean) => {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
};
function readout(id: string, value: string) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}
type Preferences = VolumeLevels & { mode: Mode; sound: boolean; low: boolean };
const saveKey = 'bluewhale.overflow-harbor.v1';
const host = () => (window.frameElement as HarborFrame | null)?.harborHost;
let session: Voyage | undefined,
  recorded: RecordedRun | undefined,
  starting = false;
const lifetime = new AbortController();
let lastCheckpoint = 0;
let checkpointRetryAt = 0;
const progressKey = 'nb.bluewhale.voyage';
function savedProgress(id: string): ReplayBody | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(progressKey) ?? 'null');
    return saved?.id === id ? saved.body : undefined;
  } catch {
    return undefined;
  }
}
function saveProgress(force = false) {
  if (!session || !recorded || screen !== 'sailing' || terminalRecorded) return;
  const now = recorded.run.time;
  lastCheckpoint = now;
  if (!force && now < checkpointRetryAt) return;
  try {
    sessionStorage.setItem(progressKey, JSON.stringify({ id: session.id, body: recorded.body() }));
    checkpointRetryAt = 0;
  } catch {
    checkpointRetryAt = now + 30;
  }
}
function reason(error: unknown) {
  return error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : '请检查连接后重试。';
}
function read(): Preferences {
  const result: Preferences = {
    mode: 'express',
    sound: true,
    musicVolume: defaultVolume,
    effectsVolume: defaultVolume,
    low: matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(saveKey) ?? 'null');
    if (!saved) return result;
    if (saved.mode === 'express' || saved.mode === 'voyage') result.mode = saved.mode;
    for (const k of ['sound', 'low'] as const)
      if (typeof saved[k] === 'boolean') result[k] = saved[k];
    for (const k of ['musicVolume', 'effectsVolume'] as const)
      if (Number.isFinite(saved[k])) result[k] = clamp(Math.round(saved[k]), 0, 100);
  } catch {
    /* Private browsing and older saves can still start a new voyage. */
  }
  return result;
}
const prefs = read(),
  audio = new HarborAudio();
function persist() {
  try {
    localStorage.setItem(saveKey, JSON.stringify(prefs));
  } catch {
    /* Session records remain available. */
  }
}
type Screen = 'home' | 'sailing' | 'finish';
type Panel = 'none' | 'manual' | 'pick' | 'pause' | 'leave' | 'tree';
let treeParent: 'manual' | 'pick' | 'pause' = 'manual';
let shelf = 'weapons';
const fixedStep = 1 / 60;
let remainder = 0,
  renderAlpha = 1;
let screen: Screen = 'home',
  panel: Panel = 'none',
  run: Run | undefined,
  started = false,
  activeClock = false,
  ready = false,
  terminalRecorded = false;
let lastHud = -100,
  activePointer: number | null = null,
  originX = 0,
  originY = 0,
  joyX = 0,
  joyY = 0;
const keys = new Set<string>();
let spaceHeld = false;
let bounds = $('sea').getBoundingClientRect();
function updateSurface() {
  bounds = $('sea').getBoundingClientRect();
  engine.setCanvasPixelRatio(clamp(window.devicePixelRatio || 1, 1, 2));
  if (recorded && screen === 'sailing' && viewport.active && !viewport.portrait)
    recorded.resize(bounds.width, bounds.height);
}
window.addEventListener('resize', updateSurface);
new ResizeObserver(updateSurface).observe($('sea'));
let suspended = false;
let requestedPortrait = false;
const movement = new Map<string, readonly ['x' | 'y', number]>([
  ['KeyW', ['y', -1]],
  ['ArrowUp', ['y', -1]],
  ['KeyS', ['y', 1]],
  ['ArrowDown', ['y', 1]],
  ['KeyA', ['x', -1]],
  ['ArrowLeft', ['x', -1]],
  ['KeyD', ['x', 1]],
  ['ArrowRight', ['x', 1]],
]);
const fmt = (n: number) => Math.round(n).toLocaleString('zh-CN');
function canPlay() {
  return (
    screen === 'sailing' &&
    panel === 'none' &&
    !viewport.portrait &&
    !suspended &&
    !document.hidden &&
    run?.phase === 'play'
  );
}
function clearStick() {
  if (activePointer !== null && $('touchpad').hasPointerCapture(activePointer))
    $('touchpad').releasePointerCapture(activePointer);
  joyX = joyY = 0;
  activePointer = null;
  show('stick', false);
  $('stick-hint').style.visibility = '';
}
function clearInput() {
  keys.clear();
  clearStick();
}
function movementInput(): Point {
  if (!keys.size) return { x: joyX, y: joyY };
  const axes = { x: 0, y: 0 };
  // Set preserves press order, so a new opposite key turns immediately on its axis.
  for (const code of keys) {
    const binding = movement.get(code);
    if (binding) axes[binding[0]] = binding[1];
  }
  return axes;
}
function triggerDash() {
  if (!run || !canPlay() || !recorded?.dash(movementInput())) return;
  audio.unlock();
  lastHud = -100;
  updateHud();
}
function syncSound() {
  const sailing = screen === 'sailing' ? run : undefined;
  const track = sailing ? (sailing.hasBoss ? 'accelerated' : 'battle') : 'lobby';
  const audible = prefs.sound && !document.hidden && !viewport.portrait && !suspended;
  audio.present(track, !!sailing && panel !== 'none', audible, prefs);
}
function syncClock() {
  syncSound();
  const allowed = !!canPlay();
  if (!allowed) clearInput();
  show('touchpad', allowed);
  if (!ready || allowed === activeClock) return;
  if (!allowed && run) {
    remainder = 0;
    renderAlpha = 1;
    rememberPose(run);
  }
  activeClock = allowed;
  engine.setEngineManualStep(!allowed);
}
function homeControls() {
  const platform = host();
  const latest = platform?.requests.latest;
  const active = latest?.status === 'playing' ? latest : undefined;
  const intent = platform?.requests.pending;
  const recovering = intent && intent.action !== 'start' && active?.id === intent.id;
  const mode = active?.mode ?? (intent?.action === 'start' ? intent.mode : prefs.mode);
  document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((el) => {
    el.setAttribute('aria-pressed', String(el.dataset.mode === mode));
    el.disabled = !!active || !!intent || starting;
  });
  const start = $('start') as HTMLButtonElement;
  const config = platform?.config;
  start.disabled = !ready || starting || !(active || platform?.open || intent?.action === 'start');
  start.textContent = starting
    ? '正在准备航次…'
    : recovering
      ? '重试上次结算'
      : active
        ? '返回本航次'
        : intent?.action === 'start'
          ? '重试出航'
          : platform?.open
            ? '出航'
            : '暂未开放';
  if (config) {
    const reward =
      active?.first_clear_reward ??
      (mode === 'express' ? config.express_first_clear_reward : config.voyage_first_clear_reward);
    const cleared = mode === 'express' ? config.express_first_cleared : config.voyage_first_cleared;
    readout(
      'terms',
      (active ? '本航次已购票' : '每局 ' + config.price + ' 积分') +
        ' · ' +
        (cleared ? '本模式已首通' : '首次通关奖励 ' + reward + ' 通用积分') +
        ' · 没有常规积分奖励',
    );
  }
  host()?.notifySound(prefs.sound);
}
function openHome() {
  resetView();
  screen = 'home';
  panel = 'none';
  recorded = undefined;
  run = undefined;
  host()?.notifyPhase?.('home');
  show('home', true);
  show('hud', false);
  show('shade', false);
  show('finish', false);
  homeControls();
  syncClock();
}
async function begin() {
  const platform = host();
  if (!ready || starting || !platform) return;
  const intent = platform.requests.pending;
  if (
    intent &&
    intent.action !== 'start' &&
    platform.requests.latest?.id === intent.id &&
    platform.requests.latest.status === 'playing'
  ) {
    starting = true;
    platform.notifyPhase?.('settling');
    homeControls();
    try {
      const result = await platform.requests.finish(
        intent.id,
        intent.body,
        intent.action === 'abandon',
      );
      platform.refresh(result);
      $('record').textContent = receipt(result);
    } catch (error) {
      $('record').textContent = '结算未完成。' + reason(error);
    } finally {
      starting = false;
      platform.notifyPhase?.('home');
      homeControls();
    }
    return;
  }
  if (viewport.portrait) {
    requestedPortrait = true;
    showViewState();
    return;
  }
  viewport.enter();
  const launchBounds = { width: window.parent.innerWidth, height: window.parent.innerHeight };
  suspended = false;
  starting = true;
  homeControls();
  $('record').textContent = '';
  audio.unlock();
  try {
    // Assets and rules must be ready before a ticket can be charged.
    await loadReplay();
    if (lifetime.signal.aborted) return;
    if (viewport.portrait || suspended || document.hidden) {
      resetView();
      requestedPortrait = viewport.portrait;
      showViewState();
      return;
    }
    session = await platform.requests.start(prefs.mode);
    platform.refresh(session);
    if (session.status !== 'playing') {
      resetView();
      $('record').textContent = receipt(session);
      return;
    }
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    updateSurface();
    prefs.mode = session.mode;
    const saved = savedProgress(session.id);
    let restored = false;
    if (saved) {
      try {
        recorded = await RecordedRun.restore(session.mode, session.seed, saved, lifetime.signal);
        restored = true;
      } catch (error) {
        if (lifetime.signal.aborted) throw error;
      }
    }
    const size = viewport.active && !viewport.portrait ? bounds : launchBounds;
    if (!restored || !recorded)
      recorded = new RecordedRun(session.mode, session.seed, size.width, size.height);
    else recorded.resize(size.width, size.height);
    lastCheckpoint = recorded.run.time;
    checkpointRetryAt = 0;
    run = recorded.run;
  } catch (error) {
    resetView();
    $(screen === 'finish' ? 'receipt' : 'record').textContent = '出航未完成。' + reason(error);
    return;
  } finally {
    starting = false;
    homeControls();
  }
  audio.reset();
  audio.cue('choose');
  spaceHeld = false;
  remainder = 0;
  renderAlpha = 1;
  rememberPose(run);
  terminalRecorded = false;
  screen = 'sailing';
  panel = 'none';
  platform.notifyPhase?.('sailing');
  clearInput();
  show('finish', false);
  show('home', false);
  show('shade', false);
  show('hud', true);
  if (viewport.mobile) run.message('左手拖动走位，右手点冲刺穿红圈白嫖算力！');
  else
    run.message(
      'WASD 或方向键走位，空格沿移动方向冲刺（穿红圈可触发错峰擦弹！）\n也可在战场任意位置按住鼠标左键，拖动虚拟摇杆走位',
      5,
    );
  lastHud = -100;
  updateHud();
  if (run.phase === 'pick') displayPanel('pick');
  else syncClock();
  orient();
  if (!suspended && panel === 'none') $('pause').focus({ preventScroll: true });
}
function uiButton(label: string, action: string, cls = 'ghost') {
  return '<button class="' + cls + '" data-action="' + action + '">' + label + '</button>';
}
function volumeControl(key: keyof VolumeLevels, label: string) {
  const value = prefs[key];
  return `<div class="volume-control"><label for="${key}">${label}</label>
    <output for="${key}" id="${key}-value" aria-hidden="true">${value}%</output>
    <input type="range" id="${key}" name="${key}" min="0" max="100" step="1"
      value="${value}" aria-valuetext="${value}%"></div>`;
}
function options() {
  return (
    '<div class="settings"><div class="volume-mix">' +
    volumeControl('musicVolume', '背景音乐') +
    volumeControl('effectsVolume', '音效') +
    '</div><div class="setting-switches"><button class="ghost" data-action="audio" aria-pressed="' +
    prefs.sound +
    '">声音 ' +
    (prefs.sound ? '开' : '关') +
    '</button><button class="ghost" data-action="effects" aria-pressed="' +
    prefs.low +
    '">低特效 ' +
    (prefs.low ? '开' : '关') +
    '</button></div></div>'
  );
}
function displayPanel(kind: Panel, focus = true) {
  const changed = panel !== kind;
  if (changed && (kind === 'pause' || kind === 'pick')) saveProgress();
  if (kind === 'tree' && (panel === 'manual' || panel === 'pick' || panel === 'pause'))
    treeParent = panel;
  panel = kind;
  show('shade', kind !== 'none');
  syncClock();
  const sheet = $('sheet');
  sheet.dataset.panel = kind;
  if (kind === 'none') {
    if (screen === 'sailing') $('pause').focus({ preventScroll: true });
    else if (screen === 'home') $('help').focus();
    return;
  }
  let html = '';
  if (kind === 'tree')
    html = techPage(
      shelf,
      { manual: '回到航行手册', pause: '回到暂停菜单', pick: '回到选卡' }[treeParent],
      run,
    );
  else if (kind === 'manual') {
    html =
      '<h2 id="sheet-title">航行手册</h2>' +
      options() +
      `<div class="guide"><p><b>走位与自动开火</b><br>WASD 或方向键八向移动，也可在战场任意位置按住鼠标左键拖动虚拟摇杆；触屏直接用手指拖动。喷筒自动索敌，靠近晶片升级。等级越高，晚班从同一侧涌上来的杂兵越多，把它们引成一串再收。</p><p><b>穿浪冲刺 · 错峰擦弹</b><br>空格（手机点右下角冲刺）沿朝向穿浪并避伤。<b>冲刺穿过亮起的敌招预警可触发「错峰擦弹」</b>：返还 1 秒冷却并狂攒 <code>&lt;think&gt;</code> 深度思考槽，满槽开启 6 秒刀刀暴击超算！</p><p><b>码头加急工单</b><br>甲板定时刷出「错峰谷电桩」「神秘 648 货柜」与「加急清淤单」，顺着边缘箭头在 19 秒内进圈攒满 2.8 秒即可领走补给！选卡按 1、2、3，Esc 或 P 暂停。</p><p><b>夜班抽签排期</b><br>每班 ${clockText(watchSeconds)}，${clockText(eliteAt)} 出精英，班末出首领。7 大精英与 7 大首领每局随机抽签：标准四班连战，急速一班速通，收尾首领决定专属结局！每局最多航行 60 分钟，暂停和选卡时停表。</p></div>` +
      `<details class="foe-guide"><summary>敌情手册 · ${Object.keys(elites).length} 精英、${Object.keys(bosses).length} 首领与 ${Object.keys(deckhands).length} 杂兵</summary>` +
      '<p>标准第三班起，精英和首领会追招。杂兵里留意两道金杠的袖标，那是会补一手的夜班熟手！标准 5:06、急速 1:45 起轮班。戴袖标的重装盾龟只值标准第四班。</p>' +
      [elites, bosses, deckhands]
        .map(
          (group, i) =>
            '<h3>' +
            ['精英', '首领', '港区杂兵'][i] +
            '（' +
            Object.keys(group).length +
            ' 种）' +
            '</h3><ul>' +
            Object.entries(group)
              .map(
                ([id, data]) =>
                  `<li><img src="/assets/bluewhale/${id}.webp" alt=""><div><b>${data.name}</b><p class="foe-lore">「${data.lore}」</p><p>${data.guide}</p></div></li>`,
              )
              .join('') +
            '</ul>',
        )
        .join('') +
      '</details>' +
      '<div class="loot-guide">' +
      cargoIds
        .map(
          (k) =>
            '<div><img alt="" src="/assets/bluewhale/' +
            k +
            '.webp"><span><b>' +
            cargoItems[k].name +
            '</b><small>' +
            cargoItems[k].effect +
            '</small></span></div>',
        )
        .join('') +
      '</div>' +
      '<div class="actions">' +
      uiButton('返回港口', 'close', 'gold') +
      uiButton('科技树', 'tree') +
      '</div>';
  } else if (kind === 'pause') {
    html =
      '<h2 id="sheet-title">航行暂停</h2><p class="explain">' +
      modes[prefs.mode].title +
      '　' +
      clockText(run?.time ?? 0) +
      '　·　摸鱼喘口气，按 Esc 或 P 继续干活</p>' +
      options() +
      '<div class="actions">' +
      uiButton('继续航行', 'close', 'gold') +
      uiButton('科技树', 'tree') +
      uiButton('结束本局', 'leave') +
      '</div>';
  } else if (kind === 'leave') {
    html =
      '<h2 id="sheet-title">提前打卡下班？</h2><p class="explain">提前返航会结束本局，门票已扣，本局没有首通奖励。</p><div class="actions">' +
      uiButton('继续航行', 'close', 'gold') +
      uiButton('现在返航', 'retire') +
      '</div>';
  } else if (kind === 'pick' && run) {
    const r = run;
    html =
      '<h2 id="sheet-title">选择一项神装增幅</h2><p class="explain">Lv.' +
      r.level +
      '　·　挑一张当场涨战力（数字键 1 / 2 / 3 秒选）</p><div class="cards">' +
      r.choices
        .map((id, i) => {
          const c = choiceInfo(id),
            rank = id in cards ? r.ranks[id as keyof typeof cards] : 0;
          return (
            '<button class="card ' +
            (c.tag === '稀有' ? 'rare' : c.tag === '冲刺' ? 'dash-card' : '') +
            '" data-pick="' +
            id +
            '"><span class="glyph" aria-hidden="true">' +
            c.glyph +
            '</span><small>' +
            c.tag +
            '　/　' +
            (id in cards ? (rank ? 'Lv.' + (rank + 1) : '首次装配') : '即时生效') +
            '</small><b>' +
            c.name +
            '</b><span class="detail">' +
            c.detail +
            '</span><small>' +
            (i + 1) +
            '</small></button>'
          );
        })
        .join('') +
      '</div><div class="pick-tech">' +
      uiButton('科技树', 'tree') +
      '</div>';
  }
  if (screen === 'sailing')
    html += '<div class="actions">' + uiButton(exitViewLabel(), 'exit-view') + '</div>';
  sheet.innerHTML = html;
  if (changed) sheet.scrollTop = 0;
  if (focus && !viewport.portrait) {
    const primary =
      kind === 'pick'
        ? sheet.querySelector<HTMLElement>('#sheet-title, h2')
        : (sheet.querySelector<HTMLButtonElement>('.gold,.card') ??
          sheet.querySelector<HTMLButtonElement>('button'));
    if (primary && kind === 'pick') primary.tabIndex = -1;
    primary?.focus({ preventScroll: true });
  }
}
function takeCard(id: Choice) {
  if (suspended || panel !== 'pick' || !run || viewport.portrait) return;
  recorded?.pick(id);
  saveProgress();
  audio.unlock();
  audio.cue('choose');
  lastHud = -100;
  updateHud();
  displayPanel(run.phase === 'pick' ? 'pick' : 'none');
}
function finish(retired = false) {
  if (!run || terminalRecorded) return;
  terminalRecorded = true;
  const r = run,
    won = r.phase === 'won';
  resetView();
  screen = 'finish';
  panel = 'none';
  host()?.notifyPhase?.('settling');
  show('hud', false);
  show('shade', false);
  show('finish', true);
  syncClock();
  audio.cue(won ? 'win' : 'lose');
  const winner = r.winner && bosses[r.winner];
  const timedReturn = r.phase === 'returned';
  $('finish-title').textContent = winner
    ? winner.ending
    : retired
      ? '提前返航'
      : timedReturn
        ? '准点收工'
        : '航行中断';
  $('finish-copy').textContent = winner
    ? winner.victory
    : timedReturn
      ? '航行满 60 分钟，已按当前得分返航。'
      : retired
        ? 'DeepSeek 啪地合上排班簿：「准点收工，省下的算力留给半夜五折谷电！剩下的堵港件下把再清！」'
        : '救生艇把鳍耳冒白烟的 DeepSeek 捞回了干坞。她倒干工靴里的海水，挂出免战牌：「咳……服务器繁忙，请稍后再试！下把开局先炫两盒热便当！」';
  $('finish-stats').innerHTML =
    '<span>' +
    (won ? '通关用时' : '存活') +
    '<b>' +
    clockText(r.time) +
    '</b></span><span>击破<b>' +
    r.kills +
    '</b></span>' +
    (r.dodges ? '<span>擦弹<b>' + r.dodges + '</b></span>' : '') +
    '<span>战力<b>' +
    fmt(r.power) +
    '</b></span>';
  const build = cardIds
    .filter((k) => r.ranks[k] > 0)
    .sort((a, b) => r.ranks[b] - r.ranks[a])
    .slice(0, 3);
  $('finish-build').textContent = build.length
    ? '本局神装构筑　' + build.map((k) => cards[k].name + ' ' + r.ranks[k]).join(' · ')
    : '白板裸装出航　Token 弹幕';
  $('again').hidden = true;
  $('forfeit').hidden = true;
  $('homeward').hidden = true;
  void settle(retired);
}
function receipt(v: Voyage) {
  return (
    (v.status === 'completed'
      ? '通关'
      : v.status === 'sealed'
        ? '已封存'
        : v.status === 'abandoned' || v.status === 'returned'
          ? '已返航'
          : v.status === 'cancelled'
            ? '航次已取消'
            : '航行中断') +
    (typeof v.elapsed_seconds === 'number' &&
    (v.elapsed_seconds > 0 || v.status === 'completed')
      ? ' · 用时 ' + clockText(v.elapsed_seconds)
      : '') +
    ' · 得分 ' +
    fmt(v.score) +
    ' · 门票 ' +
    v.payment.general +
    ' 通用积分、' +
    v.payment.game +
    ' 游戏积分 · ' +
    (v.first_clear ? '首通奖励 ' + v.reward + ' 通用积分' : '本局无积分奖励')
  );
}
async function settle(retired: boolean) {
  const platform = host();
  if (!session || !platform || !recorded) return;
  $('receipt').textContent = '正在结算航次…';
  show('retry', false);
  try {
    const result = await platform.requests.finish(session.id, recorded.body(retired));
    platform.refresh(result);
    platform.notifyPhase?.('home');
    try {
      sessionStorage.removeItem(progressKey);
    } catch {
      /* Storage unavailable. */
    }
    $('receipt').textContent = receipt(result);
    if (result.status !== 'completed' && run?.phase === 'won')
      $('finish-title').textContent = '航次已结算';
    $('again').textContent = '再开一局 · ' + platform.config.price + ' 积分';
    show('again', platform.open);
    show('homeward', true);
    $('homeward').focus({ preventScroll: true });
  } catch (error) {
    $('receipt').textContent = '结算未完成。' + reason(error);
    show('retry', true);
    show('homeward', true);
    const invalid = error && typeof error === 'object' && 'status' in error && error.status === 400;
    if (invalid) {
      $('forfeit').hidden = false;
      $('forfeit').onclick = async () => {
        try {
          const result = await platform.requests.finish(session!.id, {}, true);
          platform.refresh(result);
          openHome();
          $('record').textContent = receipt(result);
        } catch (retryError) {
          $('receipt').textContent = reason(retryError);
        }
      };
    }
    $('retry').onclick = () => void settle(retired);
    $('retry').focus({ preventScroll: true });
  }
}
function updateHud() {
  const r = run;
  if (!r || r.time - lastHud < 0.095) return;
  lastHud = r.time;
  readout('timer', clockText(r.time));
  readout('sector', r.stage);
  readout('health', Math.ceil(r.hp) + '/' + r.maxHp);
  $('hp-fill').style.transform = 'scaleX(' + r.hp / r.maxHp + ')';
  readout('lv', 'Lv.' + r.level);
  readout('xp-count', r.xp + '/' + r.needed);
  $('xp-fill').style.transform = 'scaleX(' + Math.min(1, r.xp / r.needed) + ')';
  const thinking = r.thinkLeft > 0;
  $('think-box').classList.toggle('active', thinking);
  $('think-fill').style.transform =
    'scaleX(' +
    (thinking ? clamp(r.thinkLeft / (6 + 1.8 * r.ranks.offpeak), 0, 1) : r.thinkMeter / 100) +
    ')';
  readout(
    'think-state',
    thinking ? '超算 ' + Math.ceil(r.thinkLeft) + 's' : Math.floor(r.thinkMeter) + '%',
  );
  readout('power', fmt(r.power));
  readout('kills', String(r.kills));
  const ready = r.dashCharges > 0;
  if ($('dash').getAttribute('aria-disabled') !== String(!ready))
    $('dash').setAttribute('aria-disabled', String(!ready));
  $('dash').classList.toggle('charging', !ready);
  const charge = r.maxCharges > 1 ? ' ' + r.dashCharges + '/' + r.maxCharges : '';
  readout(
    'dash-readout',
    ready ? (viewport.mobile ? '就绪' : '空格') + charge : r.dashRecharge.toFixed(1) + ' 秒',
  );
  $('dash').style.setProperty(
    '--charge',
    String(r.dashCharges === r.maxCharges ? 1 : 1 - r.dashRecharge / r.dashCooldown),
  );
  const notice = r.lootTime > 0 ? r.lootNotice : '';
  if ($('cargo-notice').textContent !== notice) $('cargo-notice').textContent = notice;
  show('overdrive', r.overdrive > 0);
  if (r.overdrive > 0) readout('overdrive', '超频汽水 ⚡ ' + Math.ceil(r.overdrive) + ' 秒');
  show('contract-status', !!r.contract);
  if (r.contract) {
    const c = r.contract;
    const remain = Math.max(0, c.goal - c.hold);
    readout(
      'contract-status',
      contractDefs[c.kind].title +
        ' · 剩 ' +
        Math.ceil(c.ttl) +
        ' 秒' +
        (c.hold > 0.05 ? ' · 还需 ' + remain.toFixed(1) + ' 秒' : ' · 进圈接单'),
    );
  }
  const strong = r.leadFoe;
  show('enemy-bar', !!strong);
  if (strong) {
    const extra = r.majors.length - 1;
    readout('enemy-label', enemies[strong.kind].name + (extra ? '　另有 ' + extra + ' 强敌' : ''));
    $('enemy-fill').style.transform = 'scaleX(' + strong.hp / strong.maxHp + ')';
  }
  const announcement = r.bannerTime > 0 ? r.banner : '';
  if ($('announce').textContent !== announcement) $('announce').textContent = announcement;
}
function tick() {
  if (!canPlay() || !run) return;
  remainder += Math.min(engine.timeDelta, 0.05);
  const input = movementInput();
  while (remainder + 1e-8 >= fixedStep && run.phase === 'play') {
    rememberPose(run);
    recorded?.step(input);
    remainder = Math.max(0, remainder - fixedStep);
  }
  if (run.time - lastCheckpoint >= 3) saveProgress();
  renderAlpha = clamp(remainder / fixedStep, 0, 1);
  for (const s of run.sounds) audio.cue(s);
  run.sounds.clear();
  if (run.phase !== 'play') lastHud = -100;
  updateHud();
  if (run.phase === 'pick') displayPanel('pick');
  else if (run.phase !== 'play') finish();
  else syncSound();
}
function showViewState() {
  if (!viewport.portrait) requestedPortrait = false;
  const sailing = screen === 'sailing';
  const blocked = requestedPortrait || (sailing && suspended);
  show('landscape-hint', viewport.portrait);
  $('app').inert = blocked;
  show('rotate', blocked);
  if (!blocked) return;
  $('view-title').textContent = viewport.portrait ? '请横屏出航' : '航行已暂停';
  $('view-message').textContent = sailing
    ? viewport.portrait
      ? '本次航行已暂停。横握手机后可继续。'
      : '时钟已停止。准备好后，继续本次航行。'
    : '请将手机横过来，再点出航。';
  show('resume-view', sailing && !viewport.portrait);
  show('dismiss-rotate', !sailing);
}
function resetView() {
  suspended = false;
  requestedPortrait = false;
  viewport.leave();
  show('rotate', false);
  $('app').inert = false;
}
function suspendView() {
  if (!viewport.active) return;
  suspended = true;
  spaceHeld = false;
  clearInput();
  saveProgress();
  viewport.leave();
  showViewState();
  syncClock();
  if (!$('resume-view').hidden) $('resume-view').focus({ preventScroll: true });
}
function orient() {
  if (viewport.active && (viewport.portrait || document.hidden)) suspendView();
  showViewState();
  updateSurface();
  syncClock();
}
function toggleOption(button: HTMLButtonElement) {
  const key = button.dataset.action === 'audio' ? 'sound' : 'low';
  prefs[key] = !prefs[key];
  host()?.notifySound(prefs.sound);
  if (key === 'sound') {
    syncSound();
    if (prefs.sound) {
      audio.unlock();
      audio.cue('choose');
    }
  }
  persist();
  button.textContent = (key === 'sound' ? '声音 ' : '低特效 ') + (prefs[key] ? '开' : '关');
  button.setAttribute('aria-pressed', String(prefs[key]));
}
function changeVolume(e: Event) {
  const slider = e.target;
  if (!(slider instanceof HTMLInputElement)) return;
  const key = slider.name;
  if (key !== 'musicVolume' && key !== 'effectsVolume') return;
  const value = slider.valueAsNumber;
  if (prefs[key] !== value) {
    prefs[key] = value;
    readout(key + '-value', value + '%');
    slider.setAttribute('aria-valuetext', value + '%');
    syncSound();
    audio.unlock();
    persist();
  }
  if (e.type === 'change' && key === 'effectsVolume') audio.cue('choose');
}
$('sheet').addEventListener('input', changeVolume);
$('sheet').addEventListener('change', changeVolume);
$('sheet').addEventListener('click', (e) => {
  if (viewport.portrait && screen === 'sailing') return;
  const b = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!b) return;
  if (panel === 'tree' && b.dataset.shelf) {
    shelf = b.dataset.shelf;
    displayPanel('tree', false);
    $('sheet').scrollTop = 0;
    $('sheet')
      .querySelector<HTMLElement>('[data-shelf][aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    return;
  }
  if (b.dataset.pick) {
    takeCard(b.dataset.pick as Choice);
    return;
  }
  switch (b.dataset.action) {
    case 'exit-view':
      suspendView();
      break;
    case 'tree':
      displayPanel('tree');
      break;
    case 'back':
      displayPanel(treeParent);
      break;
    case 'close':
      audio.unlock();
      displayPanel('none');
      break;
    case 'audio':
    case 'effects':
      toggleOption(b);
      break;
    case 'leave':
      displayPanel('leave');
      break;
    case 'retire':
      finish(true);
      break;
  }
});
document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) =>
  b.addEventListener('click', () => {
    prefs.mode = b.dataset.mode as Mode;
    persist();
    homeControls();
  }),
);
$('start').addEventListener('click', begin);
$('again').addEventListener('click', begin);
$('homeward').addEventListener('click', () => {
  openHome();
  $('start').focus();
});
$('help').addEventListener('click', () => displayPanel('manual'));
// Cancel the compatibility click before changing the view under the lifted thumb.
function hudButton(id: string, action: () => void) {
  const button = $(id);
  button.addEventListener(
    'touchend',
    (event) => {
      event.preventDefault();
      if (
        Array.from(event.changedTouches).some(
          (touch) =>
            document.elementFromPoint(touch.clientX, touch.clientY)?.closest('button') === button,
        )
      )
        action();
    },
    { passive: false },
  );
  button.addEventListener('click', action);
}
hudButton('pause', () => displayPanel('pause'));
hudButton('exit-view', suspendView);
$('resume-view').addEventListener('click', () => {
  if (screen !== 'sailing' || viewport.portrait || document.hidden) return;
  viewport.enter();
  suspended = false;
  showViewState();
  updateSurface();
  audio.unlock();
  if (panel === 'none') {
    syncClock();
    $('pause').focus({ preventScroll: true });
  } else displayPanel(panel);
});
$('dismiss-rotate').addEventListener('click', () => {
  requestedPortrait = false;
  showViewState();
  $(screen === 'finish' ? 'again' : 'start').focus({ preventScroll: true });
});
function exitViewLabel() {
  return viewport.native ? '退出全屏' : '退出战场视图';
}
const fullBtn = $('fullscreen') as HTMLButtonElement;
fullBtn.hidden = !viewport.canFullscreen || viewport.mobile;
fullBtn.addEventListener('click', () => {
  void viewport.toggleNative().catch(() => {
    fullBtn.textContent = '全屏不可用';
  });
});
viewport.listen(orient, suspendView, () => {
  fullBtn.textContent = viewport.native ? '退出全屏' : '全屏';
  $('exit-view').textContent = exitViewLabel();
  const sheetExit = $('sheet').querySelector('[data-action="exit-view"]');
  if (sheetExit) sheetExit.textContent = exitViewLabel();
});
const isSpace = (e: KeyboardEvent) => e.code === 'Space' || e.key === ' ';
document.addEventListener('keydown', (e) => {
  if (suspended || requestedPortrait || viewport.portrait || e.ctrlKey || e.metaKey || e.altKey)
    return;
  if (
    isSpace(e) &&
    screen === 'sailing' &&
    (panel === 'none' || panel === 'pause' || panel === 'pick' || spaceHeld)
  ) {
    e.preventDefault();
    if (!e.repeat && !spaceHeld && canPlay()) triggerDash();
    spaceHeld = true;
    return;
  }
  if (panel !== 'none' && e.key === 'Tab') {
    const list = Array.from(
      $('sheet').querySelectorAll<HTMLElement>('summary, button, select, input'),
    ).filter((el) => el.getClientRects().length && !el.matches(':disabled'));
    const last = list[list.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!list.length) return;
    if (!active || !list.includes(active)) {
      e.preventDefault();
      (e.shiftKey ? last : list[0])?.focus();
    } else if (e.shiftKey && active === list[0]) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      list[0]?.focus();
    }
    return;
  }
  if (!e.repeat && (e.code === 'Escape' || e.code === 'KeyP')) {
    if (screen === 'sailing' && panel === 'none') {
      e.preventDefault();
      displayPanel('pause');
    } else if (panel === 'tree') {
      e.preventDefault();
      displayPanel(treeParent);
    } else if (panel === 'pause' || panel === 'manual' || panel === 'leave') {
      e.preventDefault();
      displayPanel('none');
    }
    return;
  }
  if (panel === 'pick' && !e.repeat && /^[123]$/.test(e.key)) {
    const id = run?.choices[Number(e.key) - 1];
    if (id) {
      e.preventDefault();
      takeCard(id);
    }
    return;
  }
  if (canPlay() && movement.has(e.code)) {
    e.preventDefault();
    keys.add(e.code);
  }
});
document.addEventListener('keyup', (e) => {
  if (isSpace(e) && (spaceHeld || panel === 'pick')) {
    e.preventDefault();
    spaceHeld = false;
  }
  keys.delete(e.code);
});
window.addEventListener('blur', () => {
  spaceHeld = false;
  clearInput();
  if (viewport.mobile && screen === 'sailing') suspendView();
  else if (canPlay()) displayPanel('pause', false);
});
document.addEventListener('visibilitychange', orient);
// Click covers touch activation on iOS. A keyboard-only visit can unlock the lobby as well.
for (const event of ['click', 'keydown'])
  document.addEventListener(event, () => audio.unlock(), { capture: true });
const pad = $('touchpad');
$('dash').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  triggerDash();
});
$('dash').addEventListener('click', (e) => {
  if (e.detail === 0) triggerDash();
});
function moveStick(e: PointerEvent) {
  if (e.pointerId !== activePointer) return;
  const dx = e.clientX - originX,
    dy = e.clientY - originY,
    len = Math.hypot(dx, dy),
    factor = Math.max(34, len);
  joyX = dx / factor;
  joyY = dy / factor;
  const knob = $('stick').firstElementChild as HTMLElement;
  knob.style.transform = 'translate(' + joyX * 27 + 'px,' + joyY * 27 + 'px)';
}
pad.addEventListener('pointerdown', (e) => {
  if (!canPlay() || activePointer !== null || e.button !== 0) return;
  e.preventDefault();
  audio.unlock();
  activePointer = e.pointerId;
  originX = e.clientX;
  originY = e.clientY;
  pad.setPointerCapture(e.pointerId);
  $('stick').style.left = originX + 'px';
  $('stick').style.top = originY + 'px';
  show('stick', true);
  $('stick-hint').style.visibility = 'hidden';
  moveStick(e);
});
pad.addEventListener('pointermove', moveStick);
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
  pad.addEventListener(event, (e) => {
    if ((e as PointerEvent).pointerId === activePointer) clearStick();
  });
async function init() {
  if (started) return;
  started = true;
  homeControls();
  orient();
  audio.unlock(false);
  const start = $('start') as HTMLButtonElement;
  start.disabled = true;
  start.setAttribute('aria-busy', 'true');
  engine.setGLEnable(false);
  engine.setCanvasPixelated(false);
  engine.setEngineVariableStep(true);
  updateSurface();
  engine.setShowSplashScreen(false);
  engine.setGamepadsEnable(false);
  engine.setTouchInputEnable(false);
  engine.setInputPreventDefault(false);
  engine.setSoundEnable(false);
  engine.setEngineManualStep(true);
  try {
    await engine.engineInit(
      loadArt,
      tick,
      () => {},
      () => {},
      () => {
        if (run) paint(engine.mainCanvas, engine.mainContext, run, prefs.low, renderAlpha);
      },
      [],
      $('sea'),
    );
    ready = true;
    homeControls();
    start.removeAttribute('aria-busy');
  } catch {
    start.textContent = '重新载入游戏资源';
    start.disabled = false;
    start.onclick = () => location.reload();
    start.removeAttribute('aria-busy');
  }
}
window.addEventListener(
  'pagehide',
  () => {
    saveProgress(true);
    lifetime.abort();
    audio.dispose();
  },
  { once: true },
);
if (window.frameElement) {
  (window as HarborWindow).harborControls = {
    update: () => {
      if (screen === 'home') homeControls();
    },
    rules: () => displayPanel('manual'),
    sound: () => {
      prefs.sound = !prefs.sound;
      if (prefs.sound) audio.unlock();
      persist();
      syncSound();
      host()?.notifySound(prefs.sound);
      if (panel === 'manual' || panel === 'pause') displayPanel(panel);
    },
  };
  void init();
} else {
  location.replace('/games/bluewhale');
}
