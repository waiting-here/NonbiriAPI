import { afterEach, expect, test, vi } from 'vitest';
import { createElement, StrictMode } from 'react';
import { cleanup, render } from '@testing-library/react';
import { NativeLake } from './NativeLake';
import { mountLake, type LakeBridge } from './native.mjs';
import html from './native.html?raw';
import { catalog, initialProfile, RULES_ID, start, step } from './rules';
import type { ControllerSnapshot } from './controller';
import type { CastResult } from './api';
import { nativeEnglish } from './native-language';

function fixture(language: 'zh' | 'en' = 'zh') {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  const profile = initialProfile();
  const bridge: LakeBridge = {
    language,
    translate: nativeEnglish,
    profile: () => profile,
    revision: () => '1',
    snapshot: () => ({ result: null, status: 'readonly', error: null }),
    projection: () => null,
    held: vi.fn(),
    tick: vi.fn(),
    act: vi.fn(async () => undefined),
    start: vi.fn(),
    resume: vi.fn(),
    pause: vi.fn(),
    checkSaved: vi.fn(),
    exit: vi.fn(),
    notice: null,
    blocked: () => false,
    busy: () => false,
    readonly: () => false,
    text: (key) => String(key),
  };
  const game = mountLake(root, bridge);
  return { root, profile, bridge, game };
}
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
test.each(['zh', 'en'] as const)(
  'collection reward follows caught records and permanent claims (%s)',
  async (language) => {
    const { root, profile, bridge, game } = fixture(language);
    bridge.claimCollection = vi.fn(async (location) => {
      profile.collectionClaims = { [location]: 1800000000 };
    });
    (root.querySelector('#catalogButton') as HTMLButtonElement).click();
    let button = root.querySelector('.catalog-reward button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    for (const fish of catalog.FISH_TYPES.filter((fish) => fish.location === 'lake')) {
      profile.records[fish.kind] = {
        caught: '1',
        maxLength: fish.length[0],
        bestQuality: 0,
        perfectCount: '0',
      };
    }
    bridge.revision = () => '2';
    game.refresh();
    button = root.querySelector('.catalog-reward button') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(root.querySelector('.catalog-reward')?.textContent).toContain(
      language === 'en'
        ? '50 donation credit + 100,000 game credits'
        : '50 捐赠回馈＋100,000 游戏悠哉积分',
    );
    button.click();
    await vi.waitFor(() => expect(bridge.claimCollection).toHaveBeenCalledWith('lake'));
    game.refresh();
    button = root.querySelector('.catalog-reward button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe(language === 'en' ? 'Claimed' : '已领取');
    expect(profile.coins).toBe('0');
    game.dispose();
  },
);
test('original journal exposes complete equipment presets and sends account actions', () => {
  const { root, bridge, game, profile } = fixture();
  (root.querySelector('#shopButton') as HTMLButtonElement).click();
  expect(root.querySelector('#shopModal')?.hasAttribute('hidden')).toBe(false);
  const presets = [...root.querySelectorAll('#shopItems strong')].filter((e) =>
    e.textContent?.startsWith('方案 '),
  );
  expect(presets).toHaveLength(3);
  const save = [...root.querySelectorAll('#shopItems button')].find(
    (e) => e.textContent === '保存当前',
  ) as HTMLButtonElement;
  save.click();
  expect(bridge.act).toHaveBeenCalledWith({ action: 'save_gear_loadout', index: 0 });
  expect(profile.savedLoadouts).toEqual([null, null, null]);
  game.dispose();
});
test('casting uses the server and original navigation opens every journal', () => {
  const { root, bridge, game } = fixture();
  (root.querySelector('#startButton') as HTMLButtonElement).click();
  expect(bridge.start).toHaveBeenCalledOnce();
  for (const [button, modal] of [
    ['basket', 'basket'],
    ['catalog', 'catalog'],
    ['skill', 'skill'],
    ['contracts', 'contracts'],
    ['location', 'location'],
    ['settings', 'settings'],
  ]) {
    (root.querySelector('#' + button + 'Button') as HTMLButtonElement).click();
    expect(root.querySelector('#' + modal + 'Modal')?.hasAttribute('hidden')).toBe(false);
    (root.querySelector('#' + modal + 'Close') as HTMLButtonElement).click();
  }
  game.dispose();
});

test('original shop, catalog, skills, locations and contracts have English output', () => {
  const { root, game } = fixture('en');
  for (const [button, body] of [
    ['shop', 'shopItems'],
    ['catalog', 'catalogItems'],
    ['skill', 'skillChoices'],
    ['location', 'locationItems'],
    ['contracts', 'contractsItems'],
  ]) {
    (root.querySelector('#' + button + 'Button') as HTMLButtonElement).click();
    const content = root.querySelector('#' + body)?.textContent ?? '';
    expect(content.match(/[一-鿿]+/g)).toBeNull();
  }
  game.dispose();
});

test('StrictMode mount, disposal and remount leave one server action per click', () => {
  const { root, bridge, game } = fixture();
  game.dispose();
  root.remove();
  const view = render(createElement(StrictMode, null, createElement(NativeLake, { bridge })));
  (view.container.querySelector('#startButton') as HTMLButtonElement).click();
  expect(bridge.start).toHaveBeenCalledOnce();
});

test('an English to Chinese remount restores static original copy and replaces listeners', () => {
  const { root, bridge, game } = fixture('en');
  game.dispose();
  root.remove();
  const view = render(createElement(NativeLake, { bridge }));
  expect(view.container.querySelector('#settingsTitle')?.textContent).toBe(
    'Sound and saved progress',
  );
  const previousStart = view.container.querySelector('#startButton');
  const chinese = { ...bridge, language: 'zh' as const, start: vi.fn() };
  view.rerender(createElement(NativeLake, { bridge: chinese }));
  expect(view.container.querySelector('#settingsTitle')?.textContent).toBe('音效与存档');
  expect(previousStart?.isConnected).toBe(false);
  (view.container.querySelector('#startButton') as HTMLButtonElement).click();
  expect(chinese.start).toHaveBeenCalledOnce();
  expect(bridge.start).not.toHaveBeenCalled();
});

function castFixture(profile: ReturnType<typeof initialProfile>, encounter: 'debris' | 'fish') {
  const prediction = start(profile, () => 0, 1);
  const waiting = structuredClone(prediction.cast);
  for (let tick = 0; tick < 240; tick++) step(prediction.profile, prediction.cast, false);
  const cast: CastResult['cast'] = {
    id: 'lnc_AAAAAAAAAAAAAAAAAAAAAA',
    rules_id: RULES_ID,
    generation: '1',
    revision: '1',
    ack_tick: encounter === 'debris' ? waiting.tick : prediction.cast.tick,
    phase: encounter === 'debris' ? 'waiting' : 'playing',
    paused: false,
    readonly: false,
    state: encounter === 'debris' ? waiting : structuredClone(prediction.cast),
    profile_revision: '1',
  };
  const result: CastResult = {
    cast,
    profile: {
      readonly: false,
      revision: '1',
      rules_id: RULES_ID,
      profile,
      cast,
      wallet: { general_milli: '0', game_milli: '0' },
      settings: {
        revision: '1',
        enabled: true,
        exchanges: {
          coins_to_general: { enabled: false, source_amount: '', target_amount: '' },
          general_to_coins: { enabled: false, source_amount: '', target_amount: '' },
          coins_to_game: { enabled: false, source_amount: '', target_amount: '' },
          game_to_coins: { enabled: false, source_amount: '', target_amount: '' },
        },
      },
    },
  };
  return { prediction, result };
}

test.each([true, false])(
  'a pause covers the old save control without reclaiming another window (focus %s)',
  (focused) => {
    const { root, profile, bridge, game } = fixture();
    const save = document.createElement('button');
    save.className = 'lake-platform-controls';
    document.body.append(save);
    save.focus();
    const { prediction, result } = castFixture(profile, 'fish');
    result.cast.paused = true;
    bridge.projection = () => prediction;
    bridge.snapshot = () => ({ status: 'paused', result, error: null });
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(focused);
    try {
      game.refresh();
      const heading = root.querySelector('#overlayTitle');
      expect(focused ? heading : save).toHaveFocus();
      hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      expect(heading).toHaveFocus();
      const resume = root.querySelector<HTMLButtonElement>('#overlayButton')!;
      resume.focus();
      game.refresh();
      window.dispatchEvent(new Event('focus'));
      expect(resume).toHaveFocus();
      expect(bridge.checkSaved).not.toHaveBeenCalled();
      expect(bridge.resume).not.toHaveBeenCalled();
    } finally {
      hasFocus.mockRestore();
      game.dispose();
    }
  },
);

test('the cast notice wraps between words without changing the saved progress message', () => {
  const { root, profile, bridge, game } = fixture();
  const { prediction, result } = castFixture(profile, 'fish');
  result.cast.paused = true;
  bridge.projection = () => prediction;
  bridge.snapshot = () => ({ status: 'paused', result, error: null });
  const message = '已暂停，进度已保存。';
  bridge.text = (key) => (key === 'pausedSaved' ? message : String(key));
  const body = root.querySelector('#overlayText')!;
  game.refresh();
  expect(body.textContent).toBe(message);
  expect(body.querySelector('wbr')).not.toBeNull();
  const saved = body.firstChild;
  game.refresh();
  expect(body.firstChild).toBe(saved);
  bridge.notice = { message: '请查看最新进度，再接续。' };
  game.refresh();
  expect(body.textContent).toBe(bridge.notice.message);
  expect(body.querySelector('wbr')).not.toBeNull();
  expect(body.innerHTML).not.toContain('接<wbr>续');
  bridge.notice = { message: '这根竿正在进行中，本页只能查看。在这里接续后，其他页面将停止操控。' };
  game.refresh();
  expect(body.textContent).toBe(bridge.notice.message);
  expect(body.innerHTML).toContain('进行中');
  expect(body.innerHTML).toContain('页面');
  bridge.notice = null;
  game.refresh();
  expect(body.textContent).toBe(message);
  expect(bridge.resume).not.toHaveBeenCalled();
  game.dispose();
});

test('the pause dialog keeps reads and exit reachable without transferring control', () => {
  const { root, profile, bridge, game } = fixture();
  const { prediction, result } = castFixture(profile, 'fish');
  result.cast.paused = result.cast.readonly = true;
  bridge.projection = () => prediction;
  bridge.snapshot = () => ({ status: 'partial', result, error: null });
  bridge.blocked = () => true;
  game.refresh();
  const button = (name: string) => root.querySelector<HTMLButtonElement>('#overlay' + name)!;
  expect(root.querySelector('#overlayText')).toHaveTextContent('partialSave');
  const tab = (shiftKey = false) =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }),
    );
  tab();
  expect(button('Button')).toHaveFocus();
  tab(true);
  expect(button('Exit')).toHaveFocus();
  tab();
  expect(button('Button')).toHaveFocus();
  button('Check').click();
  expect(bridge.checkSaved).toHaveBeenCalledOnce();
  button('Exit').click();
  expect(bridge.exit).toHaveBeenCalledOnce();
  expect(bridge.resume).not.toHaveBeenCalled();
  expect(bridge.start).not.toHaveBeenCalled();
  game.dispose();
});

test('holding Enter cannot repeat a cast, a progress read or the next overlay action', () => {
  const { root, profile, bridge, game } = fixture();
  const { prediction, result } = castFixture(profile, 'fish');
  const press = (node: Element, repeat: boolean) =>
    node.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }),
    );
  const start = root.querySelector('#startButton')!;
  expect(press(start, false)).toBe(true);
  expect(press(start, true)).toBe(false);
  bridge.projection = () => prediction;
  bridge.snapshot = () => ({ status: 'conflict', result, error: null });
  game.refresh();
  const main = root.querySelector<HTMLButtonElement>('#overlayButton')!;
  expect(main).toHaveTextContent('checkSaved');
  expect(press(main, false)).toBe(true);
  main.click();
  expect(bridge.resume).toHaveBeenCalledOnce();
  bridge.snapshot = () => ({ status: 'readonly', result, error: null });
  game.refresh();
  expect(main).toHaveTextContent('takeOver');
  expect(press(main, true)).toBe(false);
  expect(press(root.querySelector('#overlayCheck')!, true)).toBe(false);
  expect(press(main, false)).toBe(true);
  main.click();
  expect(bridge.resume).toHaveBeenCalledTimes(2);
  game.dispose();
});

test.each(['pointer', 'space'])('a %s press on check cannot turn into a resume', (kind) => {
  const { root, profile, bridge, game } = fixture();
  const { prediction, result } = castFixture(profile, 'fish');
  bridge.projection = () => prediction;
  bridge.snapshot = () => ({ status: 'conflict', result, error: null });
  game.refresh();
  const main = root.querySelector<HTMLButtonElement>('#overlayButton')!;
  expect(main).toHaveTextContent('checkSaved');
  const pointer = kind === 'pointer';
  main.dispatchEvent(
    pointer
      ? new PointerEvent('pointerdown', { bubbles: true })
      : new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }),
  );
  bridge.snapshot = () => ({ status: 'paused', result, error: null });
  game.refresh();
  expect(main).toHaveTextContent('resume');
  main.dispatchEvent(new MouseEvent('click', { detail: pointer ? 1 : 0, bubbles: true }));
  expect(bridge.resume).not.toHaveBeenCalled();
  main.click();
  expect(bridge.resume).toHaveBeenCalledOnce();
  game.dispose();
});

test('checking saved progress leaves focus on the pause heading, not the next action', () => {
  const { root, profile, bridge, game } = fixture();
  const { prediction, result } = castFixture(profile, 'fish');
  bridge.projection = () => prediction;
  bridge.snapshot = () => ({ status: 'conflict', result, error: null });
  const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  try {
    game.refresh();
    const main = root.querySelector<HTMLButtonElement>('#overlayButton')!;
    main.focus();
    const card = root.querySelector('.overlay-card')!;
    card.scrollTop = 125;
    bridge.busy = () => true;
    bridge.snapshot = () => ({ status: 'checking', result, error: null });
    game.refresh();
    expect(main).toBeDisabled();
    expect(root.querySelector('#overlayTitle')).toHaveFocus();
    expect(card.scrollTop).toBe(0);
    bridge.busy = () => false;
    bridge.snapshot = () => ({ status: 'paused', result, error: null });
    game.refresh();
    expect(main).toBeEnabled();
    expect(root.querySelector('#overlayTitle')).toHaveFocus();
    expect(bridge.resume).not.toHaveBeenCalled();
  } finally {
    focused.mockRestore();
    game.dispose();
  }
});

test('only the track and reel own Space, and moving focus releases the keyboard independently', () => {
  const { root, profile, bridge, game } = fixture();
  const { prediction, result } = castFixture(profile, 'fish');
  bridge.snapshot = () => ({ result, status: 'running', error: null });
  bridge.projection = () => prediction;
  let time = performance.now();
  const draw = () => {
    time += 40;
    vi.mocked(requestAnimationFrame).mock.lastCall![0](time);
  };
  draw();
  const track = root.querySelector<HTMLElement>('#track')!;
  const reel = root.querySelector<HTMLElement>('#holdButton')!;
  const pause = document.createElement('button');
  document.body.append(pause);
  const key = (type: string, repeat = false) =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent(type, { code: 'Space', key: ' ', repeat, bubbles: true, cancelable: true }),
    );
  pause.focus();
  expect(key('keydown')).toBe(true);
  draw();
  expect(bridge.held).toHaveBeenLastCalledWith(false);
  expect(key('keyup')).toBe(true);
  for (const target of [track, reel]) {
    target.focus();
    expect(key('keydown')).toBe(false);
    draw();
    expect(bridge.held).toHaveBeenLastCalledWith(true);
    pause.focus();
    draw();
    expect(bridge.held).toHaveBeenLastCalledWith(false);
    expect(key('keyup')).toBe(true);
    target.focus();
    key('keydown', true);
    draw();
    expect(bridge.held).toHaveBeenLastCalledWith(false);
    key('keyup');
  }
  reel.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 3, bubbles: true }));
  track.focus();
  key('keydown');
  pause.focus();
  key('keyup');
  draw();
  expect(bridge.held).toHaveBeenLastCalledWith(true);
  window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 3 }));
  draw();
  expect(bridge.held).toHaveBeenLastCalledWith(false);
  game.dispose();
});

test.each(['fish', 'debris'] as const)(
  'a lost %s terminal save exposes retry instead of an endless saving overlay',
  (encounter) => {
    const { root, bridge, game, profile } = fixture();
    if (encounter === 'debris')
      profile.records.lake_carp = {
        caught: '1',
        maxLength: 30,
        bestQuality: 0,
        perfectCount: '0',
      };
    const { prediction, result } = castFixture(profile, encounter);
    if (encounter === 'fish') prediction.cast.phase = 'failed';
    else {
      expect(prediction.cast.result?.debris).toBeTruthy();
      expect(prediction.cast.fish).toBeUndefined();
    }
    const drawFrame = () => {
      const schedule = vi.mocked(requestAnimationFrame);
      const next = schedule.mock.lastCall![0];
      schedule.mockClear();
      next(performance.now() + 20);
      expect(schedule).toHaveBeenCalledOnce();
    };
    let snapshot: ControllerSnapshot = { result, status: 'saving', error: null };
    bridge.snapshot = () => snapshot;
    bridge.projection = () => prediction;
    bridge.blocked = () => true;
    drawFrame();
    const button = root.querySelector<HTMLButtonElement>('#overlayButton')!;
    expect(root.querySelector('#overlayTitle')).toHaveTextContent('confirming');
    expect(button).toBeDisabled();

    snapshot = { result, status: 'unknown', error: new Error('response lost') };
    drawFrame();
    expect(root.querySelector('#overlayTitle')).not.toHaveTextContent('confirming');
    expect(root.querySelector('#overlayText')).toHaveTextContent('saveUnknown');
    expect(button).toHaveTextContent('retry');
    expect(button).toBeEnabled();
    button.click();
    expect(bridge.resume).toHaveBeenCalledOnce();
    expect(bridge.start).not.toHaveBeenCalled();

    if (encounter === 'debris') {
      // Once confirmed, the same mounted game must render the authoritative
      // debris result and allow another cast without refreshing the page.
      const confirmed: CastResult = {
        cast: {
          ...result.cast,
          phase: 'success',
          ack_tick: prediction.cast.tick,
          state: structuredClone(prediction.cast),
          profile_revision: '2',
        },
        profile: { ...result.profile, revision: '2', profile: prediction.profile },
      };
      confirmed.profile.cast = confirmed.cast;
      bridge.profile = () => confirmed.profile.profile;
      bridge.revision = () => '2';
      snapshot = { result: confirmed, status: 'terminal', error: null };
      bridge.blocked = () => false;
      drawFrame();
      expect(root.querySelector('#overlayTitle')).toHaveTextContent('捞起一份杂物');
      expect(button).toBeEnabled();
      const recover = vi.fn();
      bridge.notice = { message: 'read failed', recovery: { label: 'reload', run: recover } };
      bridge.blocked = () => true;
      drawFrame();
      const retry = root.querySelector<HTMLButtonElement>('#overlayRecovery')!;
      expect(button).not.toBeVisible();
      expect(root.querySelector('#overlayNotice')).toHaveTextContent('read failed');
      expect(retry).toBeVisible();
      retry.click();
      expect(recover).toHaveBeenCalledOnce();
      expect(bridge.start).not.toHaveBeenCalled();
      // Do not apply a pointer press to a different recovery operation.
      retry.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      bridge.notice = { message: 'unconfirmed', recovery: { label: 'retry', run: recover } };
      drawFrame();
      retry.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
      expect(recover).toHaveBeenCalledOnce();
      bridge.notice = null;
      bridge.blocked = () => false;
      drawFrame();
      expect(retry).not.toBeVisible();
      expect(button).toBeVisible();
      button.click();
      expect(bridge.start).toHaveBeenCalledOnce();
    }
    game.dispose();
  },
);
