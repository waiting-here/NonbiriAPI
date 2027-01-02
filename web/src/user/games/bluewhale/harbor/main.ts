import { hasOwn } from '../../../../shared/utils/hasOwn';
import { forgetSavedVoyage, voyageProgressKey } from '../savedVoyage';
import {
  course,
  districtOf,
  districts,
  tidePeriod,
  challengePanel,
  challengeChoices,
  challengePageFor,
  challengePageRows,
  challengePageTabs,
  challengeRule,
  maxChallenge,
  tideCycle,
  unlocked,
  tiered,
} from './challenge';
import { awardTitles, checkpointOptions, entryTerms, escapeText } from './departure';
import { honors, renderHonors } from './honors';
import { deepNote } from './deep';
import { enemyGuide, enemyDetails } from './guide';
import { viewport } from './viewport';
import * as engine from 'littlejsengine';
import {
  cards,
  cardIds,
  cargoIds,
  cargoItems,
  clamp,
  clockText,
  elapsedSeconds,
  secondsLeft,
  tenthsLeft,
  contractDefs,
  enemies,
  bosses,
  type EnemyId,
  bossRushTips,
  strongWait,
  scoreStep,
  scoreHealth,
  modes,
  isBoss,
  type BossId,
  type Mode,
} from './content';
import type { Point } from './camera';
import type { BoardTarget, HarborFrame, HarborWindow, Voyage } from '../platform';
import { loadReplay, RecordedRun, type ReplayBody } from './replay';
import { type Run, choiceInfo, trialBuilds, type BuildId, type Choice } from './run';
import { techPage } from './tech';
import { loadArt, paint } from './art';
import { rememberPose } from './motion';
import { writeHarborHint } from './statusText';
import { defaultVolume, HarborAudio, type VolumeLevels } from './audio';
import type { HarborTrack } from './music';

const $ = (id: string) => document.getElementById(id)!;
const show = (id: string, on: boolean) => {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
};
function readout(id: string, value: string) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}
type Preferences = VolumeLevels & {
  mode: Mode;
  levels: Partial<Record<Mode, number>>;
  sound: boolean;
  low: boolean;
  detailedRules: boolean;
};
const saveKey = 'bluewhale.overflow-harbor.v1';
const host = () => (window.frameElement as HarborFrame | null)?.harborHost;
let session: Voyage | undefined,
  recorded: RecordedRun | undefined,
  starting = false;
const lifetime = new AbortController();
let lastCheckpoint = 0;
let checkpointRetryAt = 0;

// Keep the displayed quote across WASM loading, standard return and retries.
type Ticket = { mode: Mode; challenge: number; price: string };
let entryTicket: Ticket | undefined;
let repeatTicket: Ticket | undefined;
let checkpointTicket: Ticket | undefined;
let checkpoint: Voyage | undefined;
let standardBody: ReplayBody | undefined;
let checkpointFlight: Promise<Voyage> | undefined;
let segment = 0;
let writing = false;
function savedProgress(id: string): ReplayBody | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(voyageProgressKey) ?? 'null');
    return saved?.id === id && (saved.segment ?? 0) === segment ? saved.body : undefined;
  } catch {
    return undefined;
  }
}
function saveProgress(force = false) {
  if (
    !session ||
    session.status !== 'playing' ||
    !recorded ||
    screen !== 'sailing' ||
    terminalRecorded
  )
    return;
  const now = recorded.run.time;
  lastCheckpoint = now;
  if (!force && now < checkpointRetryAt) return;
  try {
    sessionStorage.setItem(
      voyageProgressKey,
      JSON.stringify({ id: session.id, segment, body: recorded.body() }),
    );
    checkpointRetryAt = 0;
  } catch {
    checkpointRetryAt = now + 30;
  }
}
function named(error: unknown, name: string) {
  return !!error && typeof error === 'object' && 'name' in error && error.name === name;
}
function reason(error: unknown) {
  if (named(error, 'GameRulesChanged')) return '航行规则已更新，请刷新页面后再试。';
  return error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : '请检查连接后重试。';
}
function read(): Preferences {
  const result: Preferences = {
    mode: 'express',
    levels: {},
    sound: true,
    musicVolume: defaultVolume,
    effectsVolume: defaultVolume,
    detailedRules: false,
    low: matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(saveKey) ?? 'null');
    if (!saved) return result;
    if (hasOwn(modes, saved.mode)) result.mode = course(saved.mode);
    for (const key of ['express', 'voyage'] as const) {
      if (Number.isInteger(saved.levels?.[key]))
        result.levels[key] = clamp(saved.levels[key], 0, maxChallenge);
    }
    for (const k of ['sound', 'low', 'detailedRules'] as const)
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
// A settings change must not overwrite a newer level or volume in another tab.
function persist(key: keyof Preferences) {
  try {
    const saved = read();
    if (key === 'levels') saved.levels[prefs.mode] = prefs.levels[prefs.mode];
    else Object.assign(saved, { [key]: prefs[key] });
    localStorage.setItem(saveKey, JSON.stringify(saved));
  } catch {
    /* Session records remain available. */
  }
}
type Screen = 'home' | 'sailing' | 'finish';
type Panel =
  | 'none'
  | 'checkpoint'
  | 'challenge'
  | 'modifiers'
  | 'guide'
  | 'manual'
  | 'loadout'
  | 'pick'
  | 'intermission'
  | 'pause'
  | 'leave'
  | 'tree';
let challengePage = 0;
let displayedClosure: string | undefined;
let primaryMode: Mode = 'express';
let extraMode: 'bossrush' | 'escort' = 'bossrush';
const returnLabels = {
  none: '返回港口',
  manual: '回到航行手册',
  loadout: '回到出港点兵',
  pause: '回到暂停菜单',
  pick: '回到选卡',
  intermission: '回到战间整备',
} as const;
let referenceParent: keyof typeof returnLabels = 'manual';
let manualOpener: HTMLElement | null = null;
let leaveParent: 'pause' | 'intermission' = 'pause';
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
  loadFailed = false,
  terminalRecorded = false;
let lastHud = -100,
  lastDashReady = false,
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
window.addEventListener('resize', () => {
  updateSurface();
  if (
    suspended ||
    requestedPortrait ||
    panel !== 'none' ||
    document.querySelector('.honor-view[open]')
  )
    viewport.reveal();
});
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(updateSurface).observe($('sea'));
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
    viewport.active &&
    panel === 'none' &&
    !viewport.portrait &&
    !suspended &&
    !document.hidden &&
    run?.phase === 'play'
  );
}
function clearStick() {
  const pointer = activePointer;
  activePointer = null;
  joyX = joyY = 0;
  if (pointer !== null && $('touchpad').hasPointerCapture(pointer))
    $('touchpad').releasePointerCapture(pointer);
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
  updateHud(true);
}
function currentTrack(): HarborTrack {
  if (screen === 'sailing' && run) return run.hasBoss ? 'accelerated' : 'battle';
  if (screen === 'finish') {
    // A dive can end in defeat after the standard voyage has already been won.
    if (run?.phase === 'won') return 'win';
    if (run?.phase === 'lost') return 'draw';
  }
  return 'lobby';
}
function syncSound() {
  const audible = prefs.sound && !document.hidden && !viewport.portrait && !suspended;
  audio.present(currentTrack(), screen === 'sailing' && panel !== 'none', audible, prefs);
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

function level(mode: Mode) {
  return Math.min(prefs.levels[mode] ?? 0, unlocked(mode, host()?.requests.state.progress));
}
function activeVoyage() {
  const current = host()?.requests.latest;
  return current?.status === 'playing' ? current : undefined;
}
function selectedMode() {
  const intent = host()?.requests.pending;
  return activeVoyage()?.mode ?? (intent?.action === 'start' ? intent.mode : prefs.mode);
}
function slot(mode: Mode) {
  return host()?.requests.state.sealed?.find((item) => course(item.mode) === course(mode));
}
function homeControls() {
  const platform = host();
  const active = activeVoyage();
  const intent = platform?.requests.pending;
  const mode = course(selectedMode());
  const selected =
    active?.challenge ?? (intent?.action === 'start' ? intent.challenge : level(mode)) ?? 0;
  const fixed = !!active || !!intent || starting;
  const extra = mode === 'bossrush' || mode === 'escort';
  if (extra) extraMode = mode;
  else primaryMode = mode;
  $('more').setAttribute('aria-pressed', String(extra));
  $('more').setAttribute('aria-expanded', String(extra));
  show('extra-modes', extra);
  $('dive-hint').setAttribute('aria-hidden', String(mode !== 'voyage'));
  show('challenge', !extra);

  readout('challenge-value', 'A' + selected);
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
    el.setAttribute('aria-pressed', String(el.dataset.mode === mode));
    el.disabled = fixed;
  }
  for (const id of ['more', 'challenge']) ($(id) as HTMLButtonElement).disabled = fixed;
  const start = $('start') as HTMLButtonElement;
  const saved = slot(mode);
  start.disabled =
    !loadFailed && (!ready || starting || !(active || intent || platform?.open || saved));
  start.textContent = loadFailed
    ? '重新载入游戏资源'
    : starting
      ? '准备中…'
      : intent
        ? intent.action === 'start'
          ? '重试出航'
          : '重试上次操作'
        : active
          ? '返回本航次'
          : saved
            ? '出航 · 有存档'
            : platform?.open
              ? '出航'
              : '暂未开放';
  if (!platform) return;
  const recovered = platform.requests.state.pending_closure;
  if (
    screen === 'home' &&
    recovered &&
    recovered.id !== displayedClosure &&
    !$('record').textContent
  ) {
    displayedClosure = recovered.id;
    readout('record', receipt(recovered));
  }
  entryTicket = { mode, challenge: selected, price: platform.config.price };
  if (intent?.action === 'start') {
    const price =
      intent.expectedPrice === undefined ? '' : ' · 原票价 ' + intent.expectedPrice + ' 积分';
    readout('terms', '上次买票还没收到结果' + price + '\n重试会查原来那张票，不会重复扣款。');
  } else readout('terms', entryTerms(mode, selected, platform, active, saved));
  const progress = platform.requests.state.progress;
  renderHonors($('honors'), progress?.badges ?? [], {
    claimed: progress?.claimed_badges ?? [],
    claim: platform.open ? platform.claimBadge : undefined,
    onOpen: viewport.reveal,
  });
  platform.notifySound(prefs.sound);
}
// The station may receive new progress or a replacement save while a sheet is open.
function checkpointChoices(saved: Voyage) {
  const platform = host()!;
  const mode = course(saved.mode);
  const challenge = checkpointTicket?.challenge ?? level(mode);
  checkpointTicket = { mode, challenge, price: platform.config.price };
  return checkpointOptions(saved, checkpointTicket.challenge, platform);
}
function staleCheckpoint(saved: Voyage) {
  const current = slot(saved.mode);
  if (!activeVoyage() && current?.id === saved.id && current.segment === saved.segment)
    return false;
  for (const button of $('sheet').querySelectorAll<HTMLButtonElement>(
    '[data-action="continue-save"],[data-action="discard-save"]',
  ))
    button.disabled = true;
  readout('checkpoint-status', '其他窗口已经更新了这份存档。请回到港口查看当前航次。');
  return true;
}
function refreshHarbor() {
  if (screen === 'finish' && repeatTicket) refreshRepeatTicket();
  if (screen !== 'home') return;
  homeControls();
  if (starting || writing) return;
  if (panel === 'checkpoint' && checkpoint && !staleCheckpoint(checkpoint)) {
    const previous = document.activeElement?.getAttribute('data-action');
    const choices = $('ticket-options');
    choices.innerHTML = checkpointChoices(checkpoint);
    if (previous)
      choices
        .querySelector<HTMLButtonElement>('[data-action="' + previous + '"]')
        ?.focus({ preventScroll: true });
  }
  if (panel !== 'challenge') return;
  if (activeVoyage() || host()?.requests.pending) {
    displayPanel('none');
    readout('record', '已有航次待处理，请先回到本航次。');
    return;
  }
  const list = $('challenge-items');
  const focused = document.activeElement?.getAttribute('data-level');
  const selected = level(prefs.mode);
  readout('challenge-current', '已选 A' + selected);
  list.innerHTML = challengeChoices(
    prefs.mode,
    selected,
    host()!,
    challengePage,
    prefs.detailedRules,
  );
  if (focused)
    list
      .querySelector<HTMLButtonElement>('[data-level="' + focused + '"]')
      ?.focus({ preventScroll: true });
}
function openHome() {
  resetView();
  repeatTicket = undefined;
  screen = 'home';
  panel = 'none';
  recorded = undefined;
  run = undefined;
  session = undefined;
  checkpoint = undefined;
  standardBody = undefined;
  checkpointFlight = undefined;
  host()?.notifyPhase?.('home');
  $('home').inert = false;
  manualOpener = null;
  show('home', true);
  show('hud', false);
  show('shade', false);
  show('finish', false);
  $('record').textContent = '';
  homeControls();
  syncClock();
}
function updatedElsewhere(error: unknown) {
  if (!named(error, 'VoyageChanged')) return false;
  const platform = host()!;
  const changed = platform.requests.latest ?? platform.requests.state.sealed?.[0] ?? session;
  if (changed) platform.refresh(changed);
  openHome();
  readout('record', reason(error));
  return true;
}
function requestDeparture(ticket?: Ticket) {
  if (!ready || !ticket || starting || writing) return;
  if (viewport.portrait) {
    requestedPortrait = true;
    showViewState();
    return;
  }
  if (!activeVoyage() && !host()?.requests.pending) {
    const saved = slot(ticket.mode);
    if (saved) {
      if (screen === 'finish') openHome();
      checkpoint = saved;
      checkpointTicket = ticket;
      displayPanel('checkpoint');
      return;
    }
  }
  void begin(ticket);
}

async function begin(ticket: Ticket, prior?: Voyage, replace = false) {
  const platform = host();
  if (!ready || starting || !platform || writing) return;
  if (viewport.portrait) {
    requestedPortrait = true;
    showViewState();
    return;
  }
  viewport.enter();
  let recoveredFrom: string | undefined;
  const launchBounds = { width: window.parent.innerWidth, height: window.parent.innerHeight };
  suspended = false;
  starting = true;
  homeControls();
  $('record').textContent = '';
  audio.unlock();
  try {
    await loadReplay();
    if (lifetime.signal.aborted) return;
    if (!viewport.active || viewport.portrait || suspended || document.hidden) {
      resetView();
      requestedPortrait = viewport.portrait;
      showViewState();
      return;
    }
    if (prior && staleCheckpoint(prior)) {
      resetView();
      return;
    }
    if (replace && prior && !host()?.open) {
      resetView();
      displayPanel('checkpoint', false);
      readout('checkpoint-status', '暂时不能新开航次。你可以继续原来的存档。');
      return;
    }
    const op = platform.requests.pending;
    if (op && op.action !== 'start') {
      const v = await platform.requests.retry(op);
      platform.refresh(v);
      if (v.status !== 'playing') {
        openHome();
        readout('record', receipt(v));
        return;
      }
    }
    if (!viewport.active || lifetime.signal.aborted) return;
    const preview = replace ? undefined : prior;
    session =
      preview ??
      (await platform.requests.start(
        ticket.mode,
        ticket.challenge,
        ticket.price,
        replace ? prior : undefined,
      ));
    if (lifetime.signal.aborted) return;
    if (!preview) platform.refresh(session);
    if (session.status !== 'playing' && session.status !== 'sealed') {
      const result = session;
      openHome();
      readout('record', receipt(result));
      return;
    }
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (lifetime.signal.aborted) return;
    updateSurface();
    prefs.mode = course(session.mode);
    segment = session.segment ?? 0;
    standardBody = undefined;
    checkpointFlight = undefined;
    recorded = undefined;
    const saved = preview ? undefined : savedProgress(session.id);
    const size = viewport.active && !viewport.portrait ? bounds : launchBounds;
    if (saved) {
      try {
        recorded = await RecordedRun.restore(
          session.mode,
          session.seed,
          saved,
          lifetime.signal,
          session,
        );
      } catch (error) {
        if (lifetime.signal.aborted) throw error;
      }
    }
    if (!recorded) {
      recorded = new RecordedRun(session.mode, session.seed, size.width, size.height, session);
      if (saved)
        recoveredFrom = session.sealed_snapshot
          ? '读不到本机进度，已回到上次存档点。'
          : '读不到本机进度，已从这一航次的起点重新出发。';
    } else recorded.resize(size.width, size.height);
    lastCheckpoint = recorded.run.time;
    checkpointRetryAt = 0;
    run = recorded.run;
  } catch (error) {
    if (updatedElsewhere(error)) return;
    if (named(error, 'TicketPriceIncreased')) {
      openHome();
      readout('record', '门票已涨价，本次没有扣费。请确认新票价后再决定是否出航。');
      return;
    }
    if (replace && platform.requests.pending?.action === 'start') {
      openHome();
      readout('record', '还没查到新票的结果。请重试，仍查同一张票。');
      return;
    }
    resetView();
    if (panel === 'checkpoint') readout('checkpoint-status', '未能处理存档。' + reason(error));
    else readout(screen === 'finish' ? 'receipt' : 'record', '出航未完成。' + reason(error));
    return;
  } finally {
    starting = false;
    if (panel === 'checkpoint' && screen === 'home') refreshHarbor();
    else homeControls();
  }
  checkpoint = undefined;
  audio.reset();
  if (viewport.active && !document.hidden) audio.cue('choose');
  spaceHeld = false;
  remainder = 0;
  renderAlpha = 1;
  rememberPose(run);
  terminalRecorded = false;
  // Only an explicit resume may reactivate an interrupted, paid launch.
  // Keep any pending loadout or upgrade choice behind the resume prompt.
  suspended = !viewport.active;
  screen = 'sailing';
  panel = 'none';
  platform.notifyPhase?.('sailing');
  clearInput();
  show('finish', false);
  show('home', false);
  show('shade', false);
  show('hud', true);
  if (recoveredFrom) run.message(recoveredFrom, 5);
  else if (run.time > 0 || run.phase !== 'play') run.bannerTime = 0;
  else if (run.mode === 'escort')
    run.message('护送迷彩艇沿三座航标接人。见红线就冲刺截停！破盾后 5 秒内再撞就沉！', 4.6);
  else if (viewport.mobile) run.message('左手拖动走位，右手点冲刺。穿过红圈，白嫖大招能量！');
  else
    run.message('WASD、方向键或鼠标左键拖动走位，空格冲刺。\n冲过敌招红圈，擦弹白嫖大招能量！', 5);
  updateHud(true);

  if (run.phase === 'loadout' || run.phase === 'intermission' || run.phase === 'pick')
    displayPanel(run.phase, !suspended);
  else if (run.phase !== 'play') {
    finish();
    return;
  } else syncClock();
  orient();
  if (!suspended && panel === 'none') $('pause').focus({ preventScroll: true });
}
function crystalGuide() {
  const grades = ['一', '二', '三', '四', '五', '六'];
  const rows = grades
    .map(
      (grade, i) =>
        '<li><i aria-hidden="true" style="--chip-x:' +
        Math.max(0, i - 1) * 25 +
        '%"></i><span>' +
        grade +
        '档 · ' +
        (i + 1) +
        ' 经验</span></li>',
    )
    .join('');
  return (
    '<section class="chip-guide"><h3>经验晶片</h3><p>敌人的档位决定每枚晶片值多少经验。一堆可以有多枚，精英和首领掉得更多。</p><ul>' +
    rows +
    '</ul></section>'
  );
}
function voyageRules(mode: Mode | undefined, level: number, page: number, backLabel: string) {
  const current = mode && tiered(mode) ? level : undefined;
  const status = mode
    ? modes[mode].title + ' · ' + (current === undefined ? '本航次不使用进阶' : '本局 A' + current)
    : '急速、标准与无尽深潜';
  const rows = challengePageRows(page, prefs.detailedRules, (i, rule) => {
    const highlight = i === current ? ' aria-current="step"' : '';
    const note =
      current === undefined
        ? ''
        : i === 4 && current >= 9
          ? '（本局由 A9 三人值班取代）'
          : i === 10 && current >= 20
            ? '（本局按 A20 磨损加剧结算）'
            : i === 14 && current >= 19
              ? '（本局按 A19 全员老手的档位出场）'
              : '';
    return (
      '<li' +
      highlight +
      '><b>A' +
      i +
      '</b><span><span data-rule-level="' +
      i +
      '">' +
      rule +
      '</span>' +
      note +
      '</span></li>'
    );
  });
  return (
    '<div class="challenge-heading rules-heading"><div><h2 id="sheet-title">进阶词条</h2><p>' +
    status +
    '</p></div>' +
    uiButton(backLabel, 'back') +
    '</div><p class="explain">每级保留此前的词条。急速与标准各自选级，续潜沿用本局等级。</p>' +
    challengePageTabs(page, 'voyage-rule-items', prefs.detailedRules) +
    '<ol class="voyage-rules" id="voyage-rule-items">' +
    rows +
    '</ol>'
  );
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
function buildSummary(id: BuildId) {
  const counts = new Map<keyof typeof cards, number>();
  for (const k of trialBuilds[id].starter) counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts.entries()].map(([k, n]) => cards[k].name + ' ' + n).join(' · ');
}
function bossPreviewHtml(bossId: BossId, roundNum: number, deep: boolean) {
  const b = bosses[bossId];
  return (
    '<div class="boss-preview"><img src="/assets/bluewhale/' +
    bossId +
    '.webp" alt=""><div><div class="boss-preview-head"><small>' +
    (roundNum === 1 ? '首战挂牌 · 第 1 / 10 战' : '下位登台 · 第 ' + roundNum + ' / 10 战') +
    '</small><b>' +
    escapeText(b.name) +
    '</b></div><p>拆招口诀：' +
    escapeText(bossRushTips[bossId]) +
    '</p>' +
    (deep ? '<p class="deep-warn">⚡ 深水五档变招：' + escapeText(deepNote(bossId)) + '</p>' : '') +
    '</div></div>'
  );
}
function displayPanel(kind: Panel, focus = true) {
  const previousPanel = panel;
  const changed = panel !== kind;
  if (changed && kind === 'challenge') {
    const selected = level(prefs.mode);
    const next = unlocked(prefs.mode, host()?.requests.state.progress);
    // Show a newly unlocked A6, A11 or A16 without changing the ticket selection.
    challengePage = challengePageFor(selected + 1 === next ? next : selected);
  }
  if (changed && kind === 'modifiers') challengePage = challengePageFor(run?.challenge ?? 0);
  if (changed && kind === 'pause') updateHud(true);
  if (
    changed &&
    previousPanel !== 'modifiers' &&
    previousPanel !== 'guide' &&
    (kind === 'pick' || kind === 'pause' || kind === 'intermission')
  )
    saveProgress();
  if (
    (kind === 'tree' || kind === 'modifiers' || kind === 'guide') &&
    (panel === 'none' ||
      panel === 'manual' ||
      panel === 'loadout' ||
      panel === 'pick' ||
      panel === 'intermission' ||
      panel === 'pause')
  )
    referenceParent = panel;
  if (kind === 'leave' && (panel === 'pause' || panel === 'intermission')) leaveParent = panel;
  panel = kind;
  $('home').inert = kind !== 'none';
  show('shade', kind !== 'none');
  syncClock();
  const sheet = $('sheet');
  sheet.dataset.panel = kind;
  if (kind === 'none') {
    if (screen === 'sailing') $('pause').focus({ preventScroll: true });
    else if (screen === 'finish') $('finish-rank').focus({ preventScroll: true });
    else if (previousPanel === 'challenge') $('challenge').focus();
    else if (previousPanel === 'checkpoint') $('start').focus();
    else if (previousPanel === 'manual' && manualOpener?.isConnected) manualOpener.focus();
    else if (previousPanel === 'manual' && !$('help').hidden) $('help').focus();
    else $('foes').focus();
    manualOpener = null;
    return;
  }
  let html = '';
  if (kind === 'checkpoint' && checkpoint) {
    html =
      '<h2 id="sheet-title">继续上次的航次？</h2><div id="ticket-options">' +
      checkpointChoices(checkpoint) +
      '</div><div class="actions">' +
      uiButton('返回港口', 'shelve') +
      '</div><p id="checkpoint-status" role="status"></p>';
  } else if (kind === 'challenge') {
    html =
      challengePanel(prefs.mode, level(prefs.mode), host()!, challengePage, prefs.detailedRules) +
      '<div class="actions">' +
      uiButton('返回港口', 'close') +
      '</div>';
  } else if (kind === 'modifiers')
    html = voyageRules(
      run?.mode,
      run?.challenge ?? 0,
      challengePage,
      returnLabels[referenceParent],
    );
  else if (kind === 'guide') html = enemyGuide(returnLabels[referenceParent], run);
  else if (kind === 'tree') html = techPage(shelf, returnLabels[referenceParent], run);
  else if (kind === 'manual') {
    html =
      '<h2 id="sheet-title">航行手册</h2>' +
      '<div class="actions">' +
      uiButton('进阶词条 · A0–A' + maxChallenge, 'modifiers') +
      uiButton('敌情图鉴', 'guide') +
      '</div>' +
      options() +
      crystalGuide() +
      `<div class="guide"><p><b>走位与自动开火</b><br>WASD 或方向键八向移动，也可在战场任意位置按住鼠标左键拖动虚拟摇杆；触屏直接用手指拖动。喷筒自动索敌，靠近晶片升级。</p><p><b>穿浪冲刺 · 错峰擦弹</b><br>空格（手机点右下角冲刺）沿朝向穿浪并避伤。<b>冲刺穿过亮起的敌招预警可触发「错峰擦弹」</b>：返还 1 秒冷却并狂攒 <code>&lt;think&gt;</code> 深度思考槽，满槽开启 6 秒刀刀暴击超算！攻击敌人时，只有打进强敌本体才加算力。</p><p><b>夜班抽签排期</b><br>急速一班，标准四班。每班先等 ${strongWait} 秒迎来精英，击破后再过 ${strongWait} 秒迎战首领。暂停、选卡和整备时停表。Esc 或 P 暂停。</p><p><b>夜班绩效</b><br>每攒满 ${fmt(scoreStep)} 实战分，生命上限 +${scoreHealth}，同时回 ${scoreHealth} 点血。暂停可看进度，接着深潜还能继续攒。结算加分不计入。</p><p><b>升级存档与无尽深潜</b><br>升级选卡时可联网保存并退出，下次点出航可免费续玩。每段最多一小时，想继续记得提前存档。标准四班通关可带着整套装备继续无尽深潜，共用一个存档位，成绩分榜。急速与标准各自从 A0 逐级解锁至 A${maxChallenge}。</p><p><b>首次达标和港口殊荣</b><br>各进阶首次通关、无尽首次清完第五班精英、连战击破首王、护航首次救回至少一批并抵港，各领一次通用积分。标准与无尽可在一局中分别领取。选卡保存退出、标准通关或结算时自动核验。急速和标准各有 A10、A20 两枚徽章，连战和护航各有一枚。点港口带红点的徽章，手动领取 10 捐赠回馈。每枚限领一次，不另发积分。</p><p><b>首领连战 · 十王轮战</b><br>出港任选一套 Lv.12 成型流派，十位首领随机登场，杂兵不断从四周赶来，战间继承生命！每战前预告下一位拆招口诀，战间在「强化舰装（连升 2 级解锁紫卡觉醒）」与「船坞抢修（回 45% 生命）」间二选一。</p><p><b>护航救援 · 限时停靠</b><br>护送橙白救援艇沿 3 座航标驶向内湾码头：每站 28 秒停靠窗口内守满 18 秒救起遇险者并加固 15% 船血；见红线就冲刺拦船，击破截击精英或踩紧急修船单恢复 20% 船血，至少救回 1 批随船抵港获胜！</p><p><b>迷彩护盾</b><br>护盾能顶住 5 只敌人贴身，还会慢慢修船。拉开距离的敌人可能发现救援艇，蓄力 3.8 秒后撞碎护盾。过载 5 秒内全员追船，再中一撞立刻沉没。</p></div>` +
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
  } else if (kind === 'loadout' && run) {
    const r = run;
    const firstBoss = r.nextBoss ?? 'boss';
    const builds: readonly BuildId[] = ['salvo', 'circuit', 'wake'];
    html =
      '<h2 id="sheet-title">首领连战 · 出港点兵</h2><p class="explain">十位夜班恶霸全员洗牌车轮战，杂兵还会从四周赶来！挑一套 Lv.12 成型流派直接迎敌（数字键 1 / 2 / 3 秒选）：</p>' +
      bossPreviewHtml(firstBoss, 1, false) +
      '<div class="cards">' +
      builds
        .map((id, i) => {
          const b = trialBuilds[id];
          const cls = id === 'wake' ? 'dash-card' : id === 'circuit' ? 'rare' : '';
          const hpNote = id === 'wake' ? ' · 110 HP' : ' · 80 HP';
          return (
            '<button class="card ' +
            cls +
            '" data-build="' +
            id +
            '"><span class="glyph" aria-hidden="true">' +
            b.glyph +
            '</span><span class="card-kind">' +
            b.tag +
            ' · Lv.12' +
            hpNote +
            '</span><b>' +
            b.title +
            '</b><span class="detail">' +
            buildSummary(id) +
            '。「' +
            b.quip +
            '」</span><small>' +
            (i + 1) +
            '</small></button>'
          );
        })
        .join('') +
      '</div><div class="pick-tech">' +
      uiButton('科技树', 'tree') +
      uiButton('保留本航次并回港', 'abort-loadout') +
      '</div>';
  } else if (kind === 'intermission' && run) {
    const r = run;
    const upcoming = r.nextBoss ?? 'boss';
    const roundNum = r.bossesDown + 1;
    const willBeDeep = r.difficulty >= 52;
    const healAmt = Math.round(r.maxHp * 0.45);
    html =
      '<h2 id="sheet-title">第 ' +
      r.bossesDown +
      ' 战告捷 · 战间整备</h2><p class="explain">当前船况 HP ' +
      r.hp +
      '/' +
      r.maxHp +
      '　·　Lv.' +
      r.level +
      '　·　生命跨战继承，盯着下一位恶霸二选一（数字键 1 / 2 秒选）：</p>' +
      bossPreviewHtml(upcoming, roundNum, willBeDeep) +
      '<div class="cards two-up">' +
      '<button class="card rare" data-rest="upgrade"><span class="glyph" aria-hidden="true">✧</span>' +
      '<span class="card-kind">强化舰装 · 连升 2 级</span><b>连开两轮三选一改装</b>' +
      '<span class="detail">等级推进 Lv.' +
      r.level +
      ' → Lv.' +
      (r.level + 2) +
      '，逐步解锁高阶紫卡觉醒！「半夜谷电管够，再焊两块神装把火力顶穿表盘！」</span><small>1</small></button>' +
      '<button class="card dash-card" data-rest="repair"><span class="glyph" aria-hidden="true">✚</span>' +
      '<span class="card-kind">船坞抢修 · 恢复 45% 生命</span><b>当场恢复 ' +
      healAmt +
      ' 点生命</b>' +
      '<span class="detail">生命回至 ' +
      Math.min(r.maxHp, r.hp + healAmt) +
      '/' +
      r.maxHp +
      ' 并补满穿浪冲刺充能。「趁他们换班，给我焊两块钢板！」</span><small>2</small></button>' +
      '</div><div class="pick-tech">' +
      uiButton('科技树', 'tree') +
      uiButton('结束本局', 'leave') +
      '</div>';
  } else if (kind === 'pause') {
    html =
      '<h2 id="sheet-title">航行暂停</h2><p class="explain">' +
      modes[run?.mode ?? prefs.mode].title +
      '　' +
      clockText(run?.time ?? 0) +
      '　·　切出去回个消息？按 Esc 或 P 随时续上。</p>' +
      (run
        ? `<p class="explain">实战 ${fmt(run.score)} 分 · 再攒 ${fmt(scoreStep - (run.score % scoreStep))} 分，生命和上限 +${scoreHealth}</p>`
        : '') +
      options() +
      '<div class="actions">' +
      uiButton('继续航行', 'close', 'gold') +
      uiButton('进阶词条', 'modifiers') +
      uiButton('敌情图鉴', 'guide') +
      uiButton('科技树', 'tree') +
      uiButton('结束本局', 'leave') +
      '</div>';
  } else if (kind === 'leave') {
    html =
      '<h2 id="sheet-title">这就收工啦？</h2><p class="explain">' +
      '现在返航将结算本局，门票不退。已达成的战绩和奖励保留。' +
      '想下次接着玩，可在升级选卡时保存。' +
      '</p><div class="actions">' +
      uiButton('继续航行', 'cancel-leave', 'gold') +
      uiButton('现在返航', 'retire') +
      '</div>';
  } else if (kind === 'pick' && run) {
    const r = run;
    const rushStep =
      r.mode === 'bossrush' ? '　·　战间连升（第 ' + (2 - r.pendingUpgrades) + '/2 轮选卡）' : '';
    html =
      '<h2 id="sheet-title">选择一项神装增幅</h2><p class="explain">Lv.' +
      r.level +
      rushStep +
      (recorded?.atLimit
        ? '　·　本段已满一小时，保存后可从这手牌继续。'
        : recorded?.saveSoon
          ? '　·　本段已满 50 分钟。满一小时将自动返航，想继续请提前保存。'
          : '　·　挑一张当场涨战力（数字键 1 / 2 / 3 秒选）') +
      '</p><div class="cards">' +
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
            '</span><span class="card-kind">' +
            c.tag +
            ' · ' +
            (id in cards ? (rank ? 'Lv.' + (rank + 1) : '首次装配') : '即时生效') +
            '</span><b>' +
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
      uiButton('进阶词条', 'modifiers') +
      uiButton('科技树', 'tree') +
      (session?.status === 'sealed'
        ? uiButton('保留存档并回港', 'shelve')
        : uiButton('保存并退出', 'seal')) +
      (recorded?.atLimit ? uiButton('结束本局', 'retire') : '') +
      '</div><p id="seal-status" role="status"></p>';
  }
  sheet.innerHTML = html;
  if (screen === 'sailing') {
    // Long reference pages keep both ways out in the sticky header.
    const exit = uiButton(exitViewLabel(), 'exit-view');
    const header = sheet.querySelector('.rules-heading');
    if (header) header.insertAdjacentHTML('beforeend', exit);
    else sheet.insertAdjacentHTML('beforeend', '<div class="actions">' + exit + '</div>');
  }
  if (kind === 'pick' && recorded?.atLimit) {
    for (const card of sheet.querySelectorAll<HTMLButtonElement>('[data-pick]'))
      card.disabled = true;
  }
  if (changed) {
    sheet.scrollTop = 0;
    viewport.reveal();
  }
  if (
    (previousPanel === 'modifiers' || previousPanel === 'guide') &&
    kind === referenceParent &&
    focus
  ) {
    sheet.querySelector<HTMLButtonElement>('[data-action="' + previousPanel + '"]')?.focus();
    return;
  }
  if (kind === 'challenge' && focus) {
    const selected = sheet.querySelector<HTMLButtonElement>('[data-level][aria-pressed="true"]');
    (selected ?? sheet.querySelector<HTMLButtonElement>('[data-level]:enabled'))?.focus();
    return;
  }
  if (focus && !viewport.portrait) {
    const noPreselect =
      kind === 'modifiers' ||
      kind === 'guide' ||
      kind === 'checkpoint' ||
      kind === 'pick' ||
      kind === 'loadout' ||
      kind === 'intermission';
    const primary = noPreselect
      ? sheet.querySelector<HTMLElement>('h2')
      : (sheet.querySelector<HTMLButtonElement>('.gold,.card') ??
        sheet.querySelector<HTMLButtonElement>('button'));
    if (noPreselect && primary) primary.tabIndex = -1;
    primary?.focus({ preventScroll: true });
  }
}

function platformPendingSeal() {
  if (host()?.requests.pending?.action !== 'seal') return false;
  readout('seal-status', '存档结果待确认，请重试保存。');
  return true;
}
async function takeCard(id: Choice) {
  if (
    writing ||
    recorded?.atLimit ||
    suspended ||
    panel !== 'pick' ||
    !run ||
    !session ||
    !recorded ||
    viewport.portrait ||
    !run.choices.includes(id)
  )
    return;
  const platform = host()!;
  if (platformPendingSeal()) return;
  if (session.status === 'sealed') {
    writing = true;
    readout('seal-status', '正在恢复航次…');
    try {
      const v = await platform.requests.submit(session, 'resume');
      platform.refresh(v);
      if (v.status !== 'playing') {
        openHome();
        readout('record', receipt(v));
        return;
      }
      session = v;
      segment = v.segment ?? segment + 1;
    } catch (error) {
      if (updatedElsewhere(error)) return;
      readout('seal-status', '暂时无法续航，请重新选卡。' + reason(error));
      return;
    } finally {
      writing = false;
    }
  }
  recorded.pick(id);
  saveProgress(true);
  audio.unlock();
  audio.cue('choose');
  updateHud(true);
  displayPanel(run.phase === 'pick' ? 'pick' : 'none');
}
function takeBuild(id: BuildId) {
  if (suspended || panel !== 'loadout' || !run || viewport.portrait) return;
  if (!recorded?.build(id)) return;
  saveProgress(true);
  audio.unlock();
  audio.cue('choose');
  updateHud(true);
  displayPanel('none');
}
function takeRest(option: 'upgrade' | 'repair') {
  if (suspended || panel !== 'intermission' || !run || viewport.portrait) return;
  if (!recorded?.intermission(option)) return;
  saveProgress(true);
  audio.unlock();
  audio.cue('choose');
  updateHud(true);
  displayPanel(run.phase === 'pick' ? 'pick' : 'none');
}

async function writeSegment(action: 'seal' | 'finish' | 'abandon', body: object) {
  const platform = host()!;
  const result = await platform.requests.submit(
    session!,
    action,
    body,
    standardBody,
    checkpointFlight,
  );
  platform.refresh(result);
  return result;
}
async function seal() {
  if (writing || session?.status !== 'playing' || !recorded || run?.phase !== 'pick') return;
  writing = true;
  readout('seal-status', '正在保存…');
  try {
    const result = await writeSegment('seal', recorded.body());
    openHome();
    readout('record', receipt(result));
  } catch (error) {
    if (updatedElsewhere(error)) return;
    readout('seal-status', '存档待核验，请联网后重试保存。' + reason(error));
  } finally {
    writing = false;
  }
}
function finish(retired = false) {
  if (!run || terminalRecorded) return;
  terminalRecorded = true;
  const r = run,
    won = r.phase === 'won';

  repeatTicket = undefined;
  host()?.notifyPhase?.('settling');
  for (const id of ['again', 'retry', 'forfeit', 'homeward', 'first-clear', 'finish-rank'])
    show(id, false);
  $('finish').scrollTop = 0;
  show('dive', r.canDive);
  $('again').className = r.canDive ? 'ghost' : 'gold';
  $('last-words').replaceChildren(
    ...r.voices.map((v) => {
      const line = document.createElement('div');
      line.textContent = enemies[v.kind].name.split(' · ').pop() + '　' + v.text;
      return line;
    }),
  );
  if (!r.canDive) resetView();
  screen = 'finish';
  panel = 'none';
  show('hud', false);
  show('shade', false);
  show('finish', true);
  syncClock();
  audio.cue(won ? 'win' : 'lose');
  const winner = r.winner && bosses[r.winner];
  let title: string;
  let copy: string;
  if (r.phase === 'returned') {
    title = '准点收工';
    copy =
      '交班铃响了。港务长从你手里抽走打卡机，喊道「不许把明天的班也上了！」这一趟按当前进度结算。';
  } else if (r.mode === 'bossrush') {
    if (won) {
      title = '十王全灭 · 今晚免交周报';
      copy =
        '十位首领排队交检讨。审稿枭刚写下「建议大修」，DeepSeek 就把纸推了回去：「这次换你改。今晚截稿哦。」';
    } else if (retired) {
      title = `连战收工 · 已斩 ${r.bossesDown}/10`;
      copy = `DeepSeek 在交班簿上写下「已处理 ${r.bossesDown} 位」。想了想，偷偷把下一班的值班人也填成了自己。`;
    } else {
      title = `惜败第 ${Math.min(10, r.bossesDown + 1)} 战`;
      copy = `DeepSeek 把湿透的围巾往白板上一搭：「打到第 ${r.bossesDown + 1} 位才发现，配装抄错行了。再来！」`;
    }
  } else if (r.mode === 'escort' && r.escort) {
    const e = r.escort;
    if (won && e.rescued >= 3) {
      title = '全员生还 · 金牌护航王';
      copy =
        '三批人都在甲板上，端着热鱼汤给你鼓掌。DeepSeek 数了第三遍，才把对讲机递给你。「报个平安吧。还有，锦旗上记得写咱俩的名字。」';
    } else if (won) {
      title = `护航抵港 · 救回 ${e.rescued}/3 批`;
      copy = `救回 ${e.rescued} 批。有人上岸前把热便当塞进你手里。DeepSeek 把剩下的航标圈在海图上。「吃完再去一趟？我陪你。」`;
    } else if (retired) {
      title = '护航提前返航';
      copy = `DeepSeek 把救援艇先引回避风锚地（已接应 ${e.rescued}/3 批）：「风浪正急，先整备好喷筒和热便当再出港救人！」`;
    } else if (e.failReason === 'empty') {
      title = '空船靠岸 · 白跑一趟';
      copy =
        '码头问救了几位。DeepSeek 回头看了看空荡荡的甲板。「船是到了，人还在等……下趟在跳板那儿守满 18 秒！」';
    } else if (e.failReason === 'sunk') {
      title = '救援艇抛锚搁浅';
      copy =
        '拖船把你们拽回浅滩，船舷活像被啃过的饼干。DeepSeek 抄起粉笔。「下趟红线一亮就冲刺截停。有修船圈，记得去踩！」';
    } else {
      title = '护航中断 · 护卫落水';
      copy =
        '救援艇抛下第一个救生圈，捞上来的是护卫。DeepSeek 把工靴里的海水往外倒。「这段能不能从航行记录里剪掉？」';
    }
  } else {
    title = winner ? winner.ending : retired ? '提前返航' : '航行中断';
    copy = winner
      ? winner.victory
      : retired
        ? 'DeepSeek 把「提前返航」填进值班簿，理由一栏写着「趁食堂还有鸡腿」。末尾画了两双筷子。'
        : '救生艇把你俩捞回码头。DeepSeek 摘下滴水的耳机。「刚才那波……」你们异口同声地说「服务器繁忙，请稍后再试。」';
  }
  $('finish-title').textContent = title;
  $('finish-copy').textContent = copy;
  $('finish-story').scrollTop = 0;
  const modeExtra =
    r.mode === 'bossrush'
      ? '<span>讨伐首领<b>' + r.bossesDown + '/10</b></span>'
      : r.mode === 'escort' && r.escort
        ? '<span>获救批次<b>' +
          r.escort.rescued +
          '/3</b></span><span>船体耐久<b>' +
          Math.ceil(r.escort.boat.hp) +
          '/' +
          r.escort.boat.maxHp +
          '</b></span>'
        : '';
  $('finish-stats').innerHTML =
    '<span>得分<b>' +
    fmt(r.resultScore) +
    '</b></span>' +
    modeExtra +
    '<span>存活<b>' +
    clockText(r.time) +
    '</b></span><span>击破<b>' +
    r.kills +
    '</b></span>' +
    (r.dodges ? '<span>擦弹<b>' + r.dodges + '</b></span>' : '') +
    '<span>战力<b>' +
    r.powerText +
    '</b></span>';
  const build = cardIds
    .filter((k) => r.ranks[k] > 0)
    .sort((a, b) => r.ranks[b] - r.ranks[a])
    .slice(0, 3);
  $('finish-build').textContent = build.length
    ? '本局神装构筑　' + build.map((k) => cards[k].name + ' ' + r.ranks[k]).join(' · ')
    : '白板裸装出航　Token 弹幕';

  $('finish-title').focus({ preventScroll: true });
  if (r.canDive) {
    void checkpointStandard();
  } else void settle(retired);
}
function duration(centis: number) {
  return clockText(Math.floor(centis / 100)) + '.' + String(centis % 100).padStart(2, '0');
}
function receipt(v: Voyage) {
  const cleared = v.status === 'playing' && v.standard ? v.standard : v;
  const label = {
    playing: '标准通关',
    completed: '通关',
    sealed: '已保存',
    returned: '已返航',
    abandoned: '已返航',
    cancelled:
      modes[v.mode].title + (tiered(v.mode) ? ' A' + (v.challenge ?? 0) : '') + ' · 航次已取消',
    failed: '航行中断',
  }[v.status];
  const split = v.payment.general + ' 通用积分、' + v.payment.game + ' 游戏积分';
  let fee = '门票 ' + split;
  if (v.closure_reason === 'rules_changed' && v.status === 'returned') {
    return (
      '航行规则已更新。无尽深潜已按最后确认的进度返航 · ' +
      duration(v.elapsed_centis ?? (v.elapsed_seconds ?? 0) * 100) +
      ' · ' +
      fmt(v.score) +
      ' 分。' +
      (v.standard ? ' 标准四班通关成绩保留。' : '')
    );
  }
  if (v.closure_reason === 'rules_changed' && v.status === 'cancelled') {
    const free = v.payment.game === '0' && v.payment.general === '0';
    fee = '航行规则已更新。' + (free ? '免费门票，无需退款。' : '已退还门票 ' + split);
  }
  const award = cleared.first_clear
    ? awardTitles[cleared === v.standard ? 'voyage' : v.mode] +
      '奖励 ' +
      cleared.reward +
      ' 通用积分'
    : v.standard?.first_clear
      ? '本段未新增奖励'
      : '本局无积分奖励';
  const earlier =
    v.standard && v.status !== 'playing' && v.standard.first_clear
      ? '\n标准首通 ' + v.standard.reward + ' 通用积分已保留'
      : '';
  return (
    label +
    ' · ' +
    duration(cleared.elapsed_centis ?? (cleared.elapsed_seconds ?? 0) * 100) +
    ' · ' +
    fmt(cleared.score) +
    ' 分\n' +
    fee +
    ' · ' +
    award +
    earlier
  );
}
function recordStanding(v: Voyage) {
  const r = run;
  if (!r) return;
  const standard = r.mode === 'voyage' && v.standard;
  const mark = standard ? undefined : v.mark;
  const mode = r.mode;
  const challenge = tiered(mode) ? r.challenge : undefined;
  const target: BoardTarget = { mode, challenge, window: 'all' };
  let goal = '';
  if (mode === 'bossrush')
    goal =
      r.bossesDown < 10 ? '下一目标 · 击破第 ' + (r.bossesDown + 1) + ' 王' : '挑战更快的十王全灭';
  else if (mode === 'escort')
    goal =
      r.phase !== 'won'
        ? '护送至少一批抵港'
        : (r.escort?.rescued ?? 0) < 3
          ? '下一目标 · 救回三批'
          : '挑战更少过载和船损';
  else if (mode === 'endless') {
    const p = mark?.progress ?? 8;
    goal = '下一目标 · 第 ' + (Math.floor(p / 2) + 1) + ' 班' + (p % 2 ? '首领' : '精英') + '全灭';
  } else
    goal =
      r.phase !== 'won'
        ? '通关后参加排名'
        : r.challenge < maxChallenge
          ? '下一目标 · A' + (r.challenge + 1)
          : '挑战更快通关';
  const best = (standard || v).personal_best;
  const label = best ? '刷新个人纪录' : mark || standard ? '个人纪录未刷新' : '本次未入榜';
  const stats = mark
    ? (mode === 'endless'
        ? (mark.progress % 2
            ? '第 ' + Math.ceil(mark.progress / 2) + ' 班精英已清'
            : '已通 ' + mark.progress / 2 + ' 班') + ' · '
        : mode === 'bossrush'
          ? mark.progress + ' 王 · '
          : mode === 'escort'
            ? mark.overloads + ' 次过载 · 船损 ' + (mark.loss_tenths / 10).toFixed(1) + ' · '
            : '') +
      duration(mark.elapsed_centis) +
      ' · ' +
      fmt(mark.score) +
      ' 分 · '
    : '';
  const button = $('finish-rank');
  const render = (rank?: string) => {
    button.textContent =
      (challenge === undefined ? '' : 'A' + challenge + ' · ') +
      stats +
      label +
      (rank ? ' · ' + (tiered(mode) ? '同级' : '个人') + '总榜第 ' + rank + ' 名' : '') +
      ' · ' +
      goal +
      '　›';
  };
  button.onclick = () => openBoard(target);
  render();
  show('finish-rank', true);
  if (mark || standard)
    void host()
      ?.standing(target)
      .then((rank) => {
        if (screen === 'finish' && run === r && run.mode === mode) render(rank);
      })
      .catch(() => {});
}

function refreshRepeatTicket() {
  if (!run) return;
  const platform = host()!;
  const mode = course(run.mode);
  const challenge = tiered(mode) ? run.challenge : 0;
  repeatTicket = { mode, challenge, price: platform.config.price };
  const label =
    run.mode === 'endless'
      ? '从标准 A' + challenge + ' 重开'
      : tiered(mode)
        ? '再开 A' + challenge
        : '再开一局';
  readout('again', label + ' · ' + repeatTicket.price + ' 积分');
  show('again', platform.open);
}
function report(v: Voyage) {
  // A confirmed standard clear may stay here until the player chooses to dive.
  host()?.notifyPhase?.('result');
  readout('receipt', receipt(v));
  const level = run?.challenge ?? 0;
  const clear = run?.mode === 'voyage' && v.standard ? v.standard : v;
  if (clear.first_clear && run && (run.mode === 'voyage' || run.mode === 'express')) {
    const badge = honors.find(
      (h) =>
        'challenge' in h &&
        h.mode === run?.mode &&
        h.challenge === level &&
        v.progress?.badges?.includes(h.id) &&
        !v.progress.claimed_badges?.includes(h.id),
    );
    readout(
      'first-clear',
      'A' +
        level +
        ' 首通！' +
        (level === maxChallenge ? '终极挑战全通！' : '已解锁 A' + (level + 1)) +
        (badge ? ' · 获得「' + badge.name + '」，回港点徽章领回馈' : ''),
    );
    show('first-clear', true);
  } else if (v.mark && (v.mode === 'bossrush' || v.mode === 'escort')) {
    const badge = honors.find(
      (h) =>
        'progress' in h &&
        h.mode === v.mode &&
        h.progress === v.mark?.progress &&
        v.progress?.badges.includes(h.id) &&
        !v.progress.claimed_badges?.includes(h.id),
    );
    if (badge) {
      readout('first-clear', '「' + badge.name + '」已点亮，回港点徽章领回馈');
      show('first-clear', true);
    }
  }
  recordStanding(v);
  refreshRepeatTicket();
  show('homeward', true);
}
async function checkpointStandard() {
  const platform = host()!;
  if (!session || !recorded || checkpointFlight || writing) return;
  show('retry', false);
  if (session.standard) {
    report(session);
    return;
  }
  standardBody ??= recorded.body();
  readout('receipt', '标准通关待核验，可直接续潜。');
  const current = run;
  try {
    checkpointFlight = platform.requests.submit(session, 'checkpoint', standardBody);
    const v = await checkpointFlight;
    if (current !== run) return;
    session = v;
    standardBody = undefined;
    if (v.closure_reason === 'rules_changed') {
      platform.refresh(v);
      forgetSavedVoyage(v.id);
      openHome();
      readout('record', receipt(v));
      return;
    }
    if (current === run && run?.canDive && screen === 'finish') {
      platform.refresh(v);
      report(v);
      if (v.status !== 'playing') show('dive', false);
    }
  } catch (error) {
    if (updatedElsewhere(error)) return;
    if (current !== run || !run?.canDive || screen !== 'finish') return;
    readout('receipt', '标准通关待核验，可离线续潜。联网后补交。' + reason(error));
    show('retry', true);
    show('homeward', true);
    $('retry').onclick = () => void checkpointStandard();
  } finally {
    checkpointFlight = undefined;
  }
}
async function endStandard(again?: Ticket) {
  if (writing || checkpointFlight || !session) return;
  repeatTicket = undefined;
  host()?.notifyPhase?.('settling');
  writing = true;
  for (const id of ['retry', 'again', 'dive', 'homeward']) show(id, false);
  readout('receipt', '正在返航…');
  try {
    await writeSegment('abandon', {});
    openHome();
    writing = false;
    if (again) requestDeparture(again);
    else $('start').focus();
  } catch (error) {
    if (updatedElsewhere(error)) return;
    readout('receipt', '返航待确认，请联网后重试。' + reason(error));
    show('retry', true);
    $('retry').onclick = () => void endStandard(again);
  } finally {
    writing = false;
  }
}
async function settle(retired: boolean, abandon = false) {
  if (writing || !session || !recorded) return;
  writing = true;
  readout('receipt', '战果待核验，正在结算航次…');
  for (const id of ['retry', 'forfeit', 'homeward']) show(id, false);
  try {
    const result = await writeSegment(
      abandon ? 'abandon' : 'finish',
      abandon ? {} : recorded.body(retired),
    );
    forgetSavedVoyage(result.id);
    report(result);
    if (result.status !== 'completed' && run?.phase === 'won')
      readout('finish-title', '航次已结算');
  } catch (error) {
    if (updatedElsewhere(error)) return;
    readout('receipt', '战果待核验，结算未完成。请联网后重试。' + reason(error));
    if (error && typeof error === 'object' && 'status' in error && error.status === 400) {
      show('forfeit', true);
      $('forfeit').onclick = () => void settle(retired, true);
    }
    show('retry', true);
    show('homeward', true);
    $('retry').onclick = () => void settle(retired, abandon);
  } finally {
    writing = false;
  }
}
function openBoard(target: BoardTarget) {
  resetView();
  host()?.notifyPhase?.(screen === 'finish' ? 'result' : 'home');
  host()?.openBoard(target);
}
// A shield or frenzy counter changes the available space even when the viewport stays put.
// Observe both widths so a resize, a font change or a shorter status can restore the full name.
const rivalNames =
  typeof ResizeObserver === 'undefined'
    ? undefined
    : new ResizeObserver((entries) => {
        const labels = new Set(entries.map(({ target }) => target.closest('b')!));
        for (const label of labels) {
          const full = label.firstElementChild!;
          label.classList.toggle(
            'compact',
            full.getBoundingClientRect().width > label.getBoundingClientRect().width,
          );
        }
      });
function updateMajors(r: Run) {
  const bar = $('enemy-bar');
  const slots = r.rivalSlots;
  show('enemy-bar', !!slots.length);
  const actors = slots.map((f) => f.id + '-' + f.kind).join(',');
  if (bar.dataset.actors !== actors) {
    rivalNames?.disconnect();
    bar.dataset.actors = actors;
    bar.innerHTML = slots
      .map(
        (f) =>
          '<div class="rival ' +
          (isBoss(f.kind) ? 'boss' : 'elite') +
          '"><img alt="" src="/assets/bluewhale/' +
          f.kind +
          '.webp"><div class="rival-info"><div><b><span>' +
          escapeText(enemies[f.kind].name) +
          '</span><span aria-hidden="true">' +
          escapeText(enemies[f.kind].name.split(' · ').pop()!) +
          '</span></b><small></small></div><div class="rival-life"><i></i><em></em></div></div></div>',
      )
      .join('');
    for (const label of bar.querySelectorAll('b')) {
      if (!rivalNames) {
        label.classList.add('compact');
        continue;
      }
      rivalNames.observe(label);
      rivalNames.observe(label.firstElementChild!);
    }
  }
  const majors = r.majors;
  slots.forEach(({ id }, index) => {
    const row = bar.children[index] as HTMLElement;
    const f = majors.find((foe) => foe.id === id);
    const hp = f ? f.hp / f.maxHp : 0;
    const shield = f?.shield ? f.shield / f.maxHp : 0;
    row.style.setProperty('--life', 100 * hp + '%');
    row.style.setProperty('--ward', 100 * shield + '%');
    const flashing = shield > 0 && (f?.flashShieldLeft ?? 0) > 0;
    const wardLabel = flashing ? ' +闪盾' : shield > 0 ? ' +盾' : '';
    row.classList.toggle('raging', !!f?.frenzy);
    row.classList.toggle('flash-shield', flashing);
    row.classList.toggle('defeated', !f);
    row.querySelector('small')!.textContent = !f
      ? '已击破'
      : f.frenzy
        ? '狂暴 ' + secondsLeft(f.frenzy) + 's' + wardLabel
        : Math.ceil(hp * 100) + '%' + wardLabel;
  });
  const voices = $('voices');
  const line = r.voices[0];
  const lines = line ? enemies[line.kind].name.split(' · ').pop() + '　' + line.text : '';
  if (voices.textContent !== lines) voices.textContent = lines;
}
function updateTide(r: Run) {
  const active = r.dangerZone,
    next = r.warningZone;
  show('tide', active >= 0 || next >= 0);
  if (active < 0 && next < 0) return;
  const here = districtOf(r.player);
  $('tide').classList.toggle('warning', next >= 0);
  const venting = r.venting > 0;
  const onSteam = venting && here === -1;
  $('tide').classList.toggle('inside', (here === active && active >= 0) || onSteam);
  const cells = $('tide').querySelectorAll('i');
  cells.forEach((el, i) => {
    el.classList.toggle('flooded', i === active);
    el.classList.toggle('incoming', i === next);
    el.classList.toggle('here', i === here);
  });
  const seconds = Math.max(1, secondsLeft((tideCycle(r.time) + 1) * tidePeriod - r.time));
  const now = active < 0 ? '' : districts[active] + (here === active ? ' · 快撤' : '危险');
  const soon = next < 0 ? '' : districts[next] + ' ' + seconds + ' 秒后变红';
  let cable = '';
  if (r.cablePull) cable = '收缆中';
  else if (r.challenge >= 11 && next >= 0) {
    if (r.cableCut) cable = '已断缆';
    else if (r.canCutCable) cable = r.canDash ? '现在冲刺断缆！' : '断缆窗口 · 冲刺未就绪';
    else if (r.anchor) cable = '已落锚 · 等最后 1 秒';
    else cable = '换区前 3 秒落锚';
  }
  const steam = venting
    ? '中央排汽 ' + secondsLeft(r.venting) + ' 秒' + (onSteam ? ' · 快撤' : '')
    : r.challenge >= 12 && next >= 0
      ? '换区时中央排汽'
      : '';
  writeHarborHint($('tide-now'), now);
  writeHarborHint($('tide-soon'), soon);
  writeHarborHint($('tide-anchor'), cable);
  writeHarborHint($('tide-steam'), steam);
}
function updateHud(force = false) {
  const r = run;
  if (!r) return;
  if (
    !force &&
    r.time - lastHud < 0.095 &&
    lastDashReady === r.canDash &&
    elapsedSeconds(lastHud) === elapsedSeconds(r.time)
  )
    return;
  lastHud = r.time;
  lastDashReady = r.canDash;
  readout('timer', clockText(r.time));
  readout('sector', (r.challenge ? 'A' + r.challenge + ' · ' : '') + r.stage);
  const rewarded = r.time < r.scoreReward.until;
  readout('pilot-name', rewarded ? '上限 +' + r.scoreReward.gain : 'DeepSeek');
  $('pilot-name').classList.toggle('rewarded', rewarded);
  readout('health', r.hp + '/' + r.maxHp);
  $('health').classList.toggle('wear', r.challenge >= 10);
  $('hp-fill').style.transform = 'scaleX(' + r.hp / r.maxHp + ')';
  readout('lv', 'Lv.' + r.level);
  if (r.mode === 'bossrush') {
    readout('xp-count', r.bossesDown + '/10 王');
    $('xp-fill').style.transform = 'scaleX(' + Math.min(1, r.bossesDown / 10) + ')';
  } else {
    readout('xp-count', r.xp + '/' + r.needed);
    $('xp-fill').style.transform = 'scaleX(' + Math.min(1, r.xp / r.needed) + ')';
  }
  show('ink-box', r.hasInk);
  $('ink-fill').style.transform = 'scaleX(' + r.inkLoad / 100 + ')';
  if (r.hasInk) {
    const state = r.inkStatus;
    $('ink-box').classList.toggle('full', state === '掉血');
    readout('ink-state', state + ' ' + Math.ceil(r.inkLoad) + '%');
  }
  updateTide(r);
  show('escort-bar', !!r.escort);
  if (r.escort) {
    const e = r.escort;
    const threat = e.threats[0];
    const alert = !!threat || e.boat.overload > 0;
    readout(
      'shield-state',
      e.boat.overload > 0
        ? '过载 ' + tenthsLeft(e.boat.overload) + 's'
        : '护盾 ' + Math.ceil(e.boat.shield) + '/' + e.boat.maxShield,
    );
    $('shield-fill').style.transform = 'scaleX(' + e.boat.shield / e.boat.maxShield + ')';
    $('escort-bar').classList.toggle('alert', alert);
    readout('escort-rescued', '已救 ' + e.rescued + '/3 批');
    readout('escort-hp', '船血 ' + Math.ceil(e.boat.hp) + '/' + e.boat.maxHp);
    $('escort-fill').style.transform = 'scaleX(' + clamp(e.boat.hp / e.boat.maxHp, 0, 1) + ')';
    const note =
      e.boat.overload > 0
        ? threat
          ? '再撞就沉！截停 ' + tenthsLeft(threat.left) + 's'
          : '迷彩失效！全员追船'
        : threat
          ? '⚠ 撞船预警 ' + tenthsLeft(threat.left) + 's · 快冲刺截停！'
          : e.phase === 'docking'
            ? e.boat.disruptLeft > 0
              ? '⚠ 跳板受阻 ' +
                tenthsLeft(e.boat.disruptLeft) +
                's · 窗口剩 ' +
                secondsLeft(e.windowLeft) +
                's'
              : '停靠接人 ' +
                e.boarded.toFixed(1) +
                '/18s · 窗口剩 ' +
                secondsLeft(e.windowLeft) +
                's'
            : '驶向' + (e.leg < 3 ? e.beacons[e.leg].name : e.pier.name);
    readout('escort-note', note);
  }
  const thinking = r.thinkLeft > 0;
  $('think-box').classList.toggle('active', thinking);
  $('think-fill').style.transform =
    'scaleX(' +
    (thinking ? clamp(r.thinkLeft / (6 + 1.8 * r.ranks.offpeak), 0, 1) : r.thinkMeter / 100) +
    ')';
  readout(
    'think-state',
    thinking ? '超算 ' + secondsLeft(r.thinkLeft) + 's' : Math.floor(r.thinkMeter) + '%',
  );
  readout('power', r.powerText);
  readout('score', fmt(r.score));
  readout('kills', String(r.kills));
  const ready = r.canDash;
  if ($('dash').getAttribute('aria-disabled') !== String(!ready))
    $('dash').setAttribute('aria-disabled', String(!ready));
  $('dash').classList.toggle('charging', !ready);
  const charge = r.maxCharges > 1 ? ' ' + r.dashCharges + '/' + r.maxCharges : '';
  readout(
    'dash-readout',
    r.cablePull
      ? '收缆中'
      : r.dashLeft > 0
        ? '冲刺中'
        : ready
          ? (viewport.mobile ? '就绪' : '空格') + charge
          : tenthsLeft(r.dashRecharge) + ' 秒',
  );
  $('dash').style.setProperty(
    '--charge',
    String(r.dashCharges === r.maxCharges ? 1 : 1 - r.dashRecharge / r.dashCooldown),
  );
  const notice = r.lootTime > 0 ? r.lootNotice : '';
  writeHarborHint($('cargo-notice'), notice);
  show('overdrive', r.overdrive > 0);
  if (r.overdrive > 0) readout('overdrive', '超频汽水 ⚡ ' + secondsLeft(r.overdrive) + ' 秒');
  show('contract-status', !!r.contract);
  if (r.contract) {
    const c = r.contract;
    const remain = Math.max(0, c.goal - c.hold);
    writeHarborHint(
      $('contract-status'),
      contractDefs[c.kind].title +
        ' · 剩 ' +
        secondsLeft(c.ttl) +
        ' 秒' +
        (c.hold > 0.05 ? ' · 还需 ' + tenthsLeft(remain) + ' 秒' : ' · 进圈接单'),
    );
  }
  updateMajors(r);
  const announcement = r.bannerTime > 0 && !r.voices.length ? r.banner : '';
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
  updateHud(run.phase !== 'play');
  if (run.phase === 'pick' || run.phase === 'loadout' || run.phase === 'intermission')
    displayPanel(run.phase);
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
  const canResume = sailing && !viewport.portrait;
  const offerFullscreen = canResume && viewport.mobile && viewport.canFullscreen;
  $('view-message').textContent = !sailing
    ? '请横握设备，再点出航。'
    : viewport.portrait
      ? '本次航行已暂停。横握设备后可继续。'
      : offerFullscreen
        ? '如果全屏后又暂停，请选「在网页内继续」。'
        : '时钟已停止。准备好后，继续本次航行。';
  $('resume-view').textContent = offerFullscreen ? '在网页内继续' : '继续本次航行';
  show('resume-view', canResume);
  show('resume-fullscreen', offerFullscreen);
  show('dismiss-rotate', !sailing);
  if (!document.hidden) viewport.reveal();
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
  if (screen !== 'sailing') {
    resetView();
    return;
  }
  suspended = true;
  spaceHeld = false;
  clearInput();
  viewport.leave();
  showViewState();
  syncClock();
  if (document.hasFocus() && !$('resume-view').hidden)
    $('resume-view').focus({ preventScroll: true });
}
function orient() {
  fullBtn.hidden = !viewport.canFullscreen || viewport.mobile;
  if (
    viewport.active &&
    (starting || screen === 'sailing') &&
    (viewport.portrait || document.hidden)
  )
    suspendView();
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
  persist(key);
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
    persist(key);
  }
  if (e.type === 'change' && key === 'effectsVolume') audio.cue('choose');
}
$('sheet').addEventListener('input', changeVolume);
$('sheet').addEventListener('change', changeVolume);
$('sheet').addEventListener('change', (e) => {
  if (e.target instanceof HTMLSelectElement && e.target.id === 'foe-select') {
    const selected = e.target.value;
    const kind = (Object.keys(enemies) as EnemyId[]).find((id) => id === selected);
    if (kind) $('foe-guide').innerHTML = enemyDetails(kind, run);
    return;
  }
  if (!(e.target instanceof HTMLInputElement) || !e.target.hasAttribute('data-rule-detail')) return;
  prefs.detailedRules = e.target.checked;
  persist('detailedRules');
  for (const el of $('sheet').querySelectorAll<HTMLElement>('[data-rule-level]'))
    el.textContent = challengeRule(Number(el.dataset.ruleLevel), prefs.detailedRules);
});
$('sheet').addEventListener('click', (e) => {
  if (viewport.portrait && screen === 'sailing') return;
  const b = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!b || writing || starting) return;
  if (panel === 'tree' && b.dataset.shelf) {
    shelf = b.dataset.shelf;
    displayPanel('tree', false);
    $('sheet').scrollTop = 0;
    $('sheet')
      .querySelector<HTMLElement>('[data-shelf][aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    return;
  }
  if (b.dataset.build) {
    takeBuild(b.dataset.build as BuildId);
    return;
  }
  if (b.dataset.rest) {
    takeRest(b.dataset.rest as 'upgrade' | 'repair');
    return;
  }

  if ((panel === 'challenge' || panel === 'modifiers') && b.dataset.challengePage !== undefined) {
    challengePage = Number(b.dataset.challengePage);
    displayPanel(panel, false);
    $('sheet')
      .querySelector<HTMLButtonElement>('[data-challenge-page][aria-pressed="true"]')
      ?.focus();
    return;
  }
  if (panel === 'challenge' && b.dataset.level !== undefined && !b.disabled) {
    prefs.levels[prefs.mode] = Number(b.dataset.level);
    persist('levels');
    homeControls();
    displayPanel('none');
    return;
  }
  if (b.dataset.pick) {
    void takeCard(b.dataset.pick as Choice);
    return;
  }
  switch (b.dataset.action) {
    case 'abort-loadout':
    case 'shelve':
      openHome();
      $('start').focus();
      break;
    case 'cancel-leave':
      audio.unlock();
      displayPanel(
        leaveParent === 'intermission' && run?.phase === 'intermission' ? 'intermission' : 'none',
      );
      break;
    case 'continue-save':
    case 'discard-save':
      if (checkpoint && checkpointTicket)
        void begin(checkpointTicket, checkpoint, b.dataset.action === 'discard-save');
      break;
    case 'seal':
      void seal();
      break;
    case 'exit-view':
      suspendView();
      break;
    case 'guide':
    case 'modifiers':
    case 'tree':
      displayPanel(b.dataset.action);
      break;
    case 'back':
      displayPanel(referenceParent);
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
      if (platformPendingSeal()) break;
      finish(true);
      break;
  }
});
function selectMode(mode: Mode) {
  prefs.mode = mode;
  persist('mode');
  homeControls();
}
document
  .querySelectorAll<HTMLButtonElement>('[data-mode]')
  .forEach((b) => b.addEventListener('click', () => selectMode(b.dataset.mode as Mode)));
$('more').addEventListener('click', () =>
  selectMode(prefs.mode === extraMode ? primaryMode : extraMode),
);
$('start').addEventListener('click', () => {
  if (!started) void init();
  else if (loadFailed) location.reload();
  else requestDeparture(entryTicket);
});

$('challenge').addEventListener('click', () => displayPanel('challenge'));
$('ranks').addEventListener('click', () => openBoard({ mode: selectedMode() }));
$('again').addEventListener('click', () => {
  if (!repeatTicket || writing || starting) return;
  if (run?.canDive) void endStandard(repeatTicket);
  else requestDeparture(repeatTicket);
});
$('homeward').addEventListener('click', () => {
  if (run?.canDive) void endStandard();
  else {
    openHome();
    $('start').focus();
  }
});
$('foes').addEventListener('click', () => displayPanel('guide'));
$('help').addEventListener('click', () => displayPanel('manual'));
$('dive').addEventListener('click', () => {
  if (writing || screen !== 'finish' || !run?.canDive || !session || !recorded) return;
  if (viewport.portrait) {
    requestedPortrait = true;
    showViewState();
    return;
  }
  if (!recorded.dive()) return;
  repeatTicket = undefined;
  segment = (session.segment ?? 0) + (session.standard ? 0 : 1);
  host()?.notifyPhase?.('sailing');
  if (!viewport.active) viewport.enter();
  suspended = false;
  audio.unlock();
  audio.cue('choose');
  terminalRecorded = false;
  screen = 'sailing';
  show('finish', false);
  show('hud', true);
  clearInput();
  spaceHeld = false;
  remainder = 0;
  rememberPose(run);
  updateHud(true);

  orient();
  saveProgress(true);
  $('pause').focus({ preventScroll: true });
});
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
function resumeView(mode: 'auto' | 'page') {
  if (!suspended || screen !== 'sailing' || viewport.portrait || document.hidden) return;
  suspended = false;
  viewport.enter(mode);
  if (!viewport.active) return;
  showViewState();
  updateSurface();
  audio.unlock();
  if (panel === 'none') {
    syncClock();
    $('pause').focus({ preventScroll: true });
  } else displayPanel(panel);
}
// Re-entering native fullscreen can itself cause another loss of focus.
$('resume-view').addEventListener('click', () => resumeView('page'));
$('resume-fullscreen').addEventListener('click', () => resumeView('auto'));
$('dismiss-rotate').addEventListener('click', () => {
  requestedPortrait = false;
  showViewState();
  $(screen === 'finish' ? 'finish-title' : 'start').focus({ preventScroll: true });
});
function exitViewLabel() {
  return viewport.native ? '退出全屏' : '退出战场视图';
}
const fullBtn = $('fullscreen') as HTMLButtonElement;
fullBtn.addEventListener('click', () => {
  void viewport.toggleNative().catch(() => {
    fullBtn.textContent = '全屏不可用';
  });
});
viewport.listen(
  orient,
  suspendView,
  () => {
    fullBtn.textContent = viewport.native ? '退出全屏' : '全屏';
    show('help', viewport.native);
    if (suspended && !document.hidden) viewport.reveal();
    $('exit-view').textContent = exitViewLabel();
    const sheetExit = $('sheet').querySelector('[data-action="exit-view"]');
    if (sheetExit) sheetExit.textContent = exitViewLabel();
  },
  canPlay,
);
const isSpace = (e: KeyboardEvent) => e.code === 'Space' || e.key === ' ';
document.addEventListener('keydown', (e) => {
  if (screen === 'finish' && isSpace(e)) {
    e.preventDefault();
    return;
  }
  if (
    suspended ||
    requestedPortrait ||
    (viewport.portrait && screen === 'sailing') ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return;
  if (
    isSpace(e) &&
    screen === 'sailing' &&
    (panel === 'none' ||
      spaceHeld ||
      ((panel === 'pause' || panel === 'pick' || panel === 'loadout' || panel === 'intermission') &&
        !(
          document.activeElement instanceof HTMLButtonElement &&
          $('sheet').contains(document.activeElement)
        )))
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
  if (starting || writing) return;
  if (!e.repeat && (e.code === 'Escape' || e.code === 'KeyP')) {
    if (screen === 'sailing' && panel === 'none') {
      e.preventDefault();
      displayPanel('pause');
    } else if (panel === 'tree' || panel === 'modifiers' || panel === 'guide') {
      e.preventDefault();
      displayPanel(referenceParent);
    } else if (panel === 'leave') {
      e.preventDefault();
      displayPanel(
        leaveParent === 'intermission' && run?.phase === 'intermission' ? 'intermission' : 'none',
      );
    } else if (panel === 'checkpoint') {
      e.preventDefault();
      openHome();
      $('start').focus();
    } else if (panel === 'pause' || panel === 'manual' || panel === 'challenge') {
      e.preventDefault();
      displayPanel('none');
    }
    return;
  }
  if (panel === 'loadout' && !e.repeat && /^[123]$/.test(e.key)) {
    const id = (['salvo', 'circuit', 'wake'] as const)[Number(e.key) - 1];
    if (id) {
      e.preventDefault();
      takeBuild(id);
    }
    return;
  }
  if (panel === 'intermission' && !e.repeat && /^[12]$/.test(e.key)) {
    const option = (['upgrade', 'repair'] as const)[Number(e.key) - 1];
    if (option) {
      e.preventDefault();
      takeRest(option);
    }
    return;
  }
  if (panel === 'pick' && !e.repeat && /^[123]$/.test(e.key)) {
    const id = run?.choices[Number(e.key) - 1];
    if (id) {
      e.preventDefault();
      void takeCard(id);
    }
    return;
  }
  if (canPlay() && movement.has(e.code)) {
    e.preventDefault();
    keys.add(e.code);
  }
});
document.addEventListener('keyup', (e) => {
  if (
    isSpace(e) &&
    (screen === 'finish' ||
      spaceHeld ||
      panel === 'pick' ||
      panel === 'loadout' ||
      panel === 'intermission')
  ) {
    e.preventDefault();
    spaceHeld = false;
  }
  keys.delete(e.code);
});
window.addEventListener('blur', () => {
  spaceHeld = false;
  clearInput();
  // Releasing the view cancels a launch before purchase. Once sent, the
  // original request still completes, with its voyage waiting for resume.
  if (starting || (viewport.mobile && screen === 'sailing')) suspendView();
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
  loadFailed = false;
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
  // Load artwork before the engine installs its canvas and event handlers.
  // Retrying a missing file keeps the current mode and never buys a ticket.
  try {
    await loadArt();
  } catch {
    started = false;
    loadFailed = true;
    homeControls();
    start.removeAttribute('aria-busy');
    return;
  }
  try {
    await engine.engineInit(
      () => {},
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
    loadFailed = true;
    homeControls();
    start.removeAttribute('aria-busy');
  }
}
window.addEventListener('pagehide', (event) => {
  saveProgress(true);
  if (event.persisted) {
    // BFCache restores this same document, with its controller and audio still in use.
    if (screen === 'sailing') suspendView();
    else viewport.leave();
    return;
  }
  lifetime.abort();
  audio.dispose();
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  orient();
  refreshHarbor();
});
if (window.frameElement) {
  (window as HarborWindow).harborControls = {
    update: refreshHarbor,
    mode: () => run?.mode ?? selectedMode(),
    rules: (opener) => {
      if (screen === 'home' && !starting) {
        manualOpener = opener;
        displayPanel('manual');
      }
    },
    sound: () => {
      prefs.sound = !prefs.sound;
      if (prefs.sound) audio.unlock();
      persist('sound');
      syncSound();
      host()?.notifySound(prefs.sound);
      if (panel === 'manual' || panel === 'pause') displayPanel(panel);
    },
  };
  void init();
} else {
  location.replace('/games/bluewhale');
}
