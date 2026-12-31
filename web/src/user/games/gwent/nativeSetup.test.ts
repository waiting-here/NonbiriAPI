import { beforeEach, expect, it, vi } from 'vitest';
import frameHTML from '../../../../public/assets/gwent/interface/index.html?raw';
import cards from '../../../../public/assets/gwent/interface/src/cards/cards.json';
import { installNativeDialog } from '../../../../test/unit/nativeDialog';
const decksPath = '../../../../public/assets/gwent/interface/src/cards/decks.js';
const editorPath = '../../../../public/assets/gwent/interface/src/ui/deck-editor.js';
const setupPath = '../../../../public/assets/gwent/interface/setup.js';
const { DeckStore } = await import(decksPath);
const { DeckEditor } = await import(editorPath);
const { PlatformSetup } = await import(setupPath);
installNativeDialog();
beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(frameHTML, 'text/html').body.innerHTML;
  for (const id of ['player-faction', 'opponent-faction']) {
    const select = document.getElementById(id) as HTMLSelectElement;
    for (const faction of ['openai', 'deepseek', 'claude', 'gemini'])
      select.append(new Option(faction, faction));
    select.value = id === 'player-faction' ? 'openai' : 'deepseek';
  }
});
it('only offers a working exit before the card interface starts', () => {
  expect(document.getElementById('platform-back')).toHaveAttribute('href', '/games');
  expect(document.querySelector('.setup-op')).not.toBeVisible();
  for (const button of document.querySelectorAll(
    '.topnav button, .setup-me button, .setup-me select, .setup-actions button',
  ))
    expect(button).toBeDisabled();
});
it('keeps keyboard focus on a visible quantity when a deck control disappears', () => {
  const decks = new DeckStore(cards, localStorage);
  const arena = { catalog: cards, decks, view: { modalOpen: false } };
  const editor = new DeckEditor(arena, document.getElementById('player-faction'));
  const open = document.getElementById('edit-deck') as HTMLButtonElement;
  open.disabled = false;
  const original = structuredClone(decks.profile('openai').deck);
  open.click();
  const counts = Array.from(document.querySelectorAll<HTMLElement>('#deck-grid .deck-count'));
  const first = counts.find((group) => group.querySelector('span')?.textContent === '1 / 1')!;
  const [minus, plus] = first.querySelectorAll('button');
  minus.focus();
  minus.click();
  expect(minus).toBeDisabled();
  expect(first).toHaveFocus();
  expect(first).toHaveAccessibleName(/数量.*0 \/ 1/);
  plus.focus();
  plus.click();
  expect(first).toHaveFocus();
  expect(first).toHaveAccessibleName(/数量.*1 \/ 1/);
  const repeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, cancelable: true });
  minus.dispatchEvent(repeat);
  expect(repeat.defaultPrevented).toBe(true);

  document.getElementById('deck-selected')!.click();
  const visible = () => counts.filter((group) => !group.closest('[hidden]'));
  const before = visible();
  const index = before.indexOf(first);
  minus.focus();
  minus.click();
  expect(visible()).toHaveLength(before.length - 1);
  expect(before[index + 1] ?? before[index - 1]).toHaveFocus();

  const only = visible().find((group) => group.querySelector('span')?.textContent === '1 / 1')!;
  const query = document.getElementById('deck-query') as HTMLInputElement;
  query.value = only.closest<HTMLElement>('[data-deck-card]')!.dataset.deckCard!;
  query.dispatchEvent(new Event('input'));
  expect(visible()).toEqual([only]);
  const remove = only.querySelector('button')!;
  remove.focus();
  remove.click();
  expect(visible()).toHaveLength(0);
  expect(query).toHaveFocus();
  document.getElementById('deck-cancel')!.click();
  expect(open).toHaveFocus();
  expect(editor.draft).toBeNull();
  expect(decks.profile('openai').deck).toEqual(original);
});
it('keeps the complete label for native deck selections after filtering and reset', () => {
  const decks = new DeckStore(cards, localStorage);
  const arena = { catalog: cards, decks, view: { modalOpen: false } };
  const editor = new DeckEditor(arena, document.getElementById('player-faction'));
  const selected = (id: string) => {
    const select = document.getElementById(id) as HTMLSelectElement;
    const label = select.nextElementSibling!;
    expect(label).toHaveAttribute('aria-hidden', 'true');
    expect(label.textContent).toBe(select.selectedOptions[0].label);
    expect(select.parentElement!.querySelectorAll('select')).toHaveLength(1);
    return select;
  };
  editor.updateSummary();
  selected('player-faction');
  selected('player-deck');
  editor.open();
  const leader = selected('deck-leader-select');
  const initial = leader.value;
  leader.selectedIndex = 2;
  leader.dispatchEvent(new Event('change'));
  selected('deck-leader-select');
  expect(leader.value).not.toBe(initial);
  const kind = selected('deck-kind');
  kind.value = 'frontier';
  kind.dispatchEvent(new Event('change'));
  selected('deck-kind');
  expect(kind.nextElementSibling).toHaveTextContent('旗舰与核心单位');
  editor.close();
  editor.open();
  expect(selected('deck-leader-select').value).toBe(initial);
  expect(selected('deck-kind').value).toBe('all');
  expect(leader.closest('.deck-select')!.parentElement).not.toHaveClass('deck-select');
});

it('leaves an unsaved deck open when the player finishes reading its leader skill', () => {
  const decks = new DeckStore(cards, localStorage);
  const arena = { catalog: cards, decks, view: { modalOpen: false } };
  const editor = new DeckEditor(arena, document.getElementById('player-faction'));
  editor.open();
  const field = document.getElementById('deck-name') as HTMLInputElement;
  field.value = 'draft';
  const help = document.querySelector<HTMLButtonElement>('#deck-leader .deck-help')!;
  const picker = document.querySelector<HTMLSelectElement>('#deck-leader-select')!;
  expect(picker.labels?.[0]).toHaveTextContent('领袖方案');
  expect(help.closest('label')).toBeNull();
  help.click();
  const dialog = document.getElementById('arena-help')!;
  expect(dialog).toHaveAttribute('open');
  expect(dialog).toHaveTextContent('主动技能占用一次行动');
  dialog.querySelector('button')!.click();
  expect(dialog).not.toHaveAttribute('open');
  expect(document.getElementById('deck-editor')).toHaveAttribute('open');
  expect(field.value).toBe('draft');
  editor.close();
});

it('uses the selected deck for player matching and free companion starts', () => {
  const decks = new DeckStore(cards, localStorage);
  const arena = { catalog: cards, decks, view: { modalOpen: false } };
  const editor = new DeckEditor(arena, document.getElementById('player-faction'));
  const host = { send: vi.fn() };
  const setup = new PlatformSetup(arena, editor, host);
  const snapshot = {
    config: {
      available: true,
      modes: {
        standard: {
          enabled: true,
          available: true,
          ticket: '3',
          termsHash: 'pvp',
          rates: { platform: 100, welfare: 200, thursday: 0 },
        },
      },
    },
    accepting: true,
    blocked: false,
    availableCredits: '30',
    home: { current: null, queue: null },
  };
  setup.update(snapshot);
  const render = vi.spyOn(setup, 'render');
  editor.updateSummary();
  expect(render).toHaveBeenCalledOnce();
  document.getElementById('launch-play')!.click();
  expect(host.send).toHaveBeenLastCalledWith({
    type: 'queue',
    mode: 'standard',
    termsHash: 'pvp',
    deck: decks.profile('openai').deck,
  });
  document.getElementById('companion-entry')!.click();
  expect(host.send).toHaveBeenLastCalledWith({ type: 'companion-entry' });
  setup.update({ ...snapshot, companion: true });
  document.getElementById('launch-play')!.click();
  expect(host.send).toHaveBeenLastCalledWith({
    type: 'companion-start',
    deck: decks.profile('openai').deck,
  });
  expect(document.getElementById('platform-terms')!.textContent).toContain('免费');
  setup.update({ ...snapshot, home: { queue: { id: 'queue' }, current: null } });
  expect((document.getElementById('player-faction') as HTMLSelectElement).disabled).toBe(true);
  document.querySelector<HTMLButtonElement>('.match-panel .ghost-button')!.click();
  expect(host.send).toHaveBeenLastCalledWith({ type: 'cancel' });
});

it('boots the native deck editor and card rules without the retired browser engine', async () => {
  // The native HTML loads a standalone ES module; exercise its normal boot with JSON card data.
  const bootPath = '../../../../public/assets/gwent/interface/src/main.js';
  const { boot } = await import(bootPath);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(cards)),
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }));
  const { setup, arena } = await boot(localStorage, { send: vi.fn() });
  setup.update({ companion: true, config: { modes: {} }, home: { current: null, queue: null } });
  expect(document.getElementById('launch-play')).toBeEnabled();
  const hero = document.querySelector('#hero-preview .arena-card');
  expect(hero).toBeTruthy();
  document.getElementById('view-rules')!.click();
  expect(document.querySelector('.rules-guide')).toHaveTextContent('检查点恢复');
  arena.view.closeDialog();
});

it('boots and changes faction and sound when the storage getter is blocked', async () => {
  const original = Object.getOwnPropertyDescriptor(window, 'localStorage')!;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('Blocked', 'SecurityError');
    },
  });
  try {
    const bootPath = '../../../../public/assets/gwent/interface/src/main.js';
    const storagePath = '../../../../public/assets/gwent/interface/storage.js';
    const { boot } = await import(bootPath);
    const { deckStorage } = await import(storagePath);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(cards)),
    );
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }));
    const { setup } = await boot(deckStorage('blocked'), { send: vi.fn() });
    expect(document.getElementById('launch-play')).toBeDisabled();
    setup.update({ companion: true, config: { modes: {} }, home: { current: null, queue: null } });
    const faction = document.getElementById('player-faction') as HTMLSelectElement;
    faction.value = 'deepseek';
    faction.dispatchEvent(new Event('change'));
    expect(document.documentElement.dataset.faction).toBe('deepseek');
    const sound = document.getElementById('arena-sound')!;
    const before = sound.textContent;
    sound.click();
    expect(sound.textContent).not.toBe(before);
    sound.click();
    expect(sound.textContent).toBe(before);
    expect(document.getElementById('launch-play')).toBeEnabled();
  } finally {
    Object.defineProperty(window, 'localStorage', original);
    vi.unstubAllGlobals();
  }
});
