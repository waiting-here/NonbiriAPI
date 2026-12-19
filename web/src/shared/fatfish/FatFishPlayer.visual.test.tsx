import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import type { EngineState, Level } from './engine/types';
import { FatFishPlayer } from './FatFishPlayer';
import type { FatFishPlayerSnapshot, FatFishSessionController } from './session';

const square = (halfWidth: number, halfHeight: number) => ({
  outer: [
    { x: -halfWidth * 64, y: -halfHeight * 64 },
    { x: halfWidth * 64, y: -halfHeight * 64 },
    { x: halfWidth * 64, y: halfHeight * 64 },
    { x: -halfWidth * 64, y: halfHeight * 64 },
  ],
  holes: [],
});
const level: Level = {
  format: 'nonbiri-fatfish-level',
  format_version: 1,
  engine_version: 1,
  scoring_version: 1,
  duration_seconds: 90,
  speed_pixels_per_second: 72,
  thresholds: [1, 1, 1],
  fish: [{ id: 1, x: 80 * 64, y: 400 * 64, heading: 0 }],
  tools: [
    {
      id: 100,
      resource_key: 'memory',
      polygon: square(5, 55),
      placed: true,
      x: 170 * 64,
      y: 420 * 64,
    },
    { id: 101, resource_key: 'barrier', polygon: square(36, 9), placed: false, x: 0, y: 0 },
  ],
  solids: [],
  hazards: [],
  bowls: [
    {
      id: 2,
      polygon: {
        outer: [
          { x: 352 * 64, y: 156 * 64 },
          { x: 408 * 64, y: 156 * 64 },
          { x: 408 * 64, y: 204 * 64 },
          { x: 352 * 64, y: 204 * 64 },
        ],
        holes: [],
      },
      required: 0,
      capacity: 1,
    },
  ],
  switches: [],
  gates: [],
  directions: [],
};
const state: EngineState = {
  tick: 60,
  solid_revision: 0,
  terminal: false,
  reason: '',
  fish: [
    {
      id: 1,
      x: 80 * 64,
      y: 400 * 64,
      heading: 0,
      status: 'walking',
      bowl_id: 0,
      turn_dir: 0,
      turn_distance: 0,
      flow_id: 0,
      speed_remainder: 0,
      x_remainder: 0,
      y_remainder: 0,
      rng: [1, 2, 3, 4],
    },
  ],
  tools: [
    { id: 100, placed: true, x: 170 * 64, y: 420 * 64 },
    { id: 101, placed: false, x: 0, y: 0 },
  ],
  switches: [],
  gates: [],
  bowls: [{ id: 2, count: 0 }],
};
function controller(canPlay = true, scene = level, runState = state) {
  const place = vi.fn(async (...args: number[]) => {
    void args;
  });
  const returnTool = vi.fn(async (...args: number[]) => {
    void args;
  });
  const finish = vi.fn(async () => {});
  const abandon = vi.fn(async () => ({ state: 'abandoned' }));
  const snapshot = {
    phase: canPlay ? 'running' : 'prepared',
    challenge: { level: scene, state: 'active' },
    state: runState,
    canPlay,
    provisional: null,
    error: null,
  } as FatFishPlayerSnapshot;
  const value = {
    canPlay,
    snapshot: () => snapshot,
    subscribe: () => () => {},
    advance: () => {},
    flush: async () => {},
    poll: async () => null,
    place,
    returnTool,
    finish,
    abandon,
  } as unknown as FatFishSessionController;
  return { value, place, returnTool, finish, abandon };
}
function partlyFed(minimum = 0) {
  const scene = structuredClone(level);
  scene.thresholds = [1, 2, 2];
  scene.fish.push({ ...scene.fish[0], id: 3, y: 120 * 64 });
  scene.bowls[0] = { ...scene.bowls[0], capacity: 2, required: minimum };
  const run = structuredClone(state);
  run.fish.push({ ...run.fish[0], id: 3, status: 'fed', bowl_id: 2 });
  run.bowls[0].count = 1;
  return controller(true, scene, run);
}
function pointer(
  target: Element,
  type: string,
  x: number,
  y: number,
  pointerID = 7,
  kind = 'mouse',
) {
  const event = new Event(type, { bubbles: true }) as PointerEvent;
  Object.defineProperties(event, {
    pointerId: { value: pointerID },
    isPrimary: { value: true },
    button: { value: 0 },
    pointerType: { value: kind },
    clientX: { value: x },
    clientY: { value: y },
  });
  fireEvent(target, event);
}
function bounds(element: Element, x: number, y: number, width: number, height: number) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    x,
    y,
    toJSON: () => ({}),
  });
}
afterEach(() => vi.restoreAllMocks());

describe('Fat Fish illustrated player controls', () => {
  it('coalesces delayed verification reads, resumes on visibility and ignores a late terminal result after exit', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.useFakeTimers();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const active = controller(false);
    const advance = vi.spyOn(active.value, 'advance');
    let finish!: (value: Awaited<ReturnType<typeof active.value.poll>>) => void;
    const read = vi.spyOn(active.value, 'poll').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const terminal = vi.fn();
    try {
      const view = await renderWithProviders(
        <FatFishPlayer controller={active.value} onTerminal={terminal} />,
        { station: 'user', role: 'user' },
      );
      await vi.advanceTimersByTimeAsync(6000);
      expect(read).not.toHaveBeenCalled();
      visible.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(6100);
      expect(read).toHaveBeenCalledTimes(1);
      expect(advance).not.toHaveBeenCalled();
      await act(async () => {
        finish(null);
      });
      await vi.advanceTimersByTimeAsync(2000);
      expect(read).toHaveBeenCalledTimes(2);
      view.unmount();
      await act(async () => {
        finish({ state: 'settled_pass' } as NonNullable<
          Awaited<ReturnType<typeof active.value.poll>>
        >);
      });
      await vi.advanceTimersByTimeAsync(4000);
      expect(read).toHaveBeenCalledTimes(2);
      expect(terminal).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the same credited music control in user play and admin playtest', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    const user = await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    expect(screen.getByRole('button', { name: 'Play music' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByText(/Monkeys Spinning Monkeys/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/4.0/',
    );
    user.unmount();

    await renderWithProviders(<FatFishPlayer controller={active.value} mode="playtest" />, {
      station: 'admin',
      role: 'admin',
    });
    expect(screen.getByRole('button', { name: 'Play music' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('exposes the active loop for browser playback inspection and removes it on exit', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const active = controller();
    const view = await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    expect(document.querySelector('[data-fatfish-music]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play music' }));
    const audio = document.querySelector<HTMLAudioElement>('[data-fatfish-music]');
    expect(audio).toBeInstanceOf(HTMLAudioElement);
    expect(audio?.getAttribute('src')).toBe('/assets/fatfish/music/monkeys-spinning-monkeys.mp3');
    expect(audio?.loop).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(document.querySelector('[data-fatfish-music]')).toBeNull();
  });

  it('shows the missing total or per-bowl requirement before offering an early finish', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    for (const [run, message] of [
      [controller(), '1 more to pass'],
      [partlyFed(2), 'Unmet bowl goals · 1'],
    ] as const) {
      const view = await renderWithProviders(<FatFishPlayer controller={run.value} />, {
        station: 'user',
        role: 'user',
      });
      expect(screen.getByText(message)).toBeInTheDocument();
      const finish = screen.getByRole('button', { name: 'Finish' });
      expect(finish).toBeDisabled();
      fireEvent.click(finish);
      expect(run.finish).not.toHaveBeenCalled();
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('finishes free playtests directly and keeps a rejected finish playable', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const nativeConfirm = vi.spyOn(window, 'confirm');
    const active = partlyFed();
    active.finish.mockRejectedValueOnce(
      new Error('finish requires the minimum fish and bowl quotas'),
    );
    await renderWithProviders(<FatFishPlayer controller={active.value} mode="playtest" />, {
      station: 'admin',
      role: 'admin',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(active.finish).toHaveBeenCalledTimes(1);
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Finish' })).toBeEnabled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(active.finish).toHaveBeenCalledTimes(2);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });

  it('confirms early user finishes in the page and supports cancellation', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const nativeConfirm = vi.spyOn(window, 'confirm');
    const active = partlyFed();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(/The other 1 won.t count/);
    expect(active.finish).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(active.finish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Finish' }),
    );
    await waitFor(() => expect(active.finish).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(nativeConfirm).not.toHaveBeenCalled();
  });

  it('retains the ticket consequence before abandoning a user challenge', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const nativeConfirm = vi.spyOn(window, 'confirm');
    const active = partlyFed();
    const onTerminal = vi.fn();
    await renderWithProviders(<FatFishPlayer controller={active.value} onTerminal={onTerminal} />, {
      station: 'user',
      role: 'user',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Abandon' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('not refunded');
    expect(active.abandon).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Abandon' }));
    await waitFor(() => expect(onTerminal).toHaveBeenCalledWith({ state: 'abandoned' }));
    expect(active.abandon).toHaveBeenCalledTimes(1);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });

  it('shares one continuous field and workbench without a detached tool tray', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-fish-tick', '60');
    expect(screen.getByText('1:29')).toBeInTheDocument();
    expect(document.querySelector('[data-fish-board]')).toBeInstanceOf(HTMLCanvasElement);
    expect(document.querySelector('[data-staging-area]')).toBeNull();
    expect(screen.getByRole('option', { name: '1. Memory module' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '2. Space keycap' })).toBeInTheDocument();
  });

  it('keeps the final field available for inspection without offering another placement', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller(true, level, { ...state, terminal: true, reason: 'timeout' });
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    expect(document.querySelector('[data-fish-board]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Tap to place' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Drag pieces with a gold grip/)).not.toBeInTheDocument();
    expect(document.querySelector('[data-piece-id]')).toBeNull();
    expect(document.querySelector('.ff-zoom')).not.toBeNull();
  });

  it('preserves a grab offset and sends real positions both inside and on the bench', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const board = document.querySelector('.fatfish-player__board')!;
    const canvas = document.querySelector('[data-fish-board]')!;
    bounds(board, -128, -128, 736, 816);
    bounds(canvas, -128, -128, 736, 816);
    pointer(canvas, 'pointerdown', 174, 420);
    pointer(canvas, 'pointermove', 194, 420);
    pointer(canvas, 'pointerup', 194, 420);
    expect(active.place).toHaveBeenLastCalledWith(100, 190 * 64, 420 * 64);
    pointer(canvas, 'pointerdown', 174, 420);
    pointer(canvas, 'pointermove', 174, 650);
    pointer(canvas, 'pointerup', 174, 650);
    expect(active.place).toHaveBeenLastCalledWith(100, 170 * 64, 650 * 64);
    expect(active.returnTool).not.toHaveBeenCalled();
    pointer(canvas, 'pointerdown', 136, 624);
    pointer(canvas, 'pointermove', -72, 220);
    pointer(canvas, 'pointerup', -72, 220);
    expect(active.place).toHaveBeenLastCalledWith(101, -72 * 64, 220 * 64);
  });

  it('does not move pieces during prepared preview or teleport a selection on an empty click', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const waiting = controller(false);
    const view = await renderWithProviders(<FatFishPlayer controller={waiting.value} />, {
      station: 'user',
      role: 'user',
    });
    const canvas = document.querySelector('[data-fish-board]')!;
    bounds(canvas, -128, -128, 736, 816);
    pointer(canvas, 'pointerdown', 170, 420);
    pointer(canvas, 'pointermove', 180, 420);
    pointer(canvas, 'pointerup', 180, 420);
    expect(waiting.place).not.toHaveBeenCalled();
    view.unmount();
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const activeCanvas = document.querySelector('[data-fish-board]')!;
    bounds(activeCanvas, -128, -128, 736, 816);
    fireEvent.keyDown(activeCanvas, { key: 'n' });
    pointer(activeCanvas, 'pointerdown', 320, 300);
    pointer(activeCanvas, 'pointerup', 320, 300);
    expect(active.place).not.toHaveBeenCalled();
  });

  it('lets a keyboard player choose, adjust, return, and select a bench piece', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const canvas = document.querySelector('[data-fish-board]')!;
    fireEvent.keyDown(canvas, { key: 'n' });
    fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    expect(active.place).toHaveBeenCalledWith(100, 180 * 64, 420 * 64);
    fireEvent.keyDown(canvas, { key: 'Delete' });
    expect(active.returnTool).toHaveBeenCalledWith(100);
    fireEvent.keyDown(canvas, { key: 'n' });
    fireEvent.keyDown(canvas, { key: 'ArrowUp', shiftKey: true });
    expect(active.place).toHaveBeenLastCalledWith(101, 136 * 64, 622 * 64);
  });

  it('coalesces drag previews until the next frame and flushes release without waiting', async () => {
    const render = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const board = document.querySelector('[data-fish-board]')!;
    bounds(board, -128, -128, 736, 816);
    pointer(board, 'pointerdown', 170, 420);
    render.mockClear();
    for (let x = 180; x <= 230; x += 5) pointer(board, 'pointermove', x, 415);
    expect(active.place).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(active.place).toHaveBeenCalledExactlyOnceWith(100, 230 * 64, 415 * 64),
    );
    pointer(board, 'pointermove', 240, 424);
    pointer(board, 'pointerup', 245, 427);
    expect(active.place).toHaveBeenCalledTimes(2);
    expect(active.place).toHaveBeenLastCalledWith(100, 245 * 64, 427 * 64);
  });

  it('does not pick through holes and keeps the last applied position after pointer cancellation', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const hollow = structuredClone(level);
    hollow.tools[0].polygon.holes = [square(2, 2).outer];
    const active = controller(true, hollow);
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const board = document.querySelector('.fatfish-player__board')!;
    const canvas = document.querySelector('[data-fish-board]')!;
    bounds(board, -128, -128, 736, 816);
    bounds(canvas, -128, -128, 736, 816);
    pointer(canvas, 'pointerdown', 170, 420);
    pointer(canvas, 'pointermove', 190, 420);
    pointer(canvas, 'pointerup', 190, 420);
    expect(active.place).not.toHaveBeenCalled();
    pointer(canvas, 'pointerdown', 174, 420);
    pointer(canvas, 'pointermove', 195, 420);
    await waitFor(() => expect(active.place).toHaveBeenCalled());
    const applied = active.place.mock.calls.length;
    pointer(canvas, 'pointercancel', 202, 420);
    fireEvent(window, new Event('blur'));
    expect(active.returnTool).not.toHaveBeenCalled();
    expect(active.place).toHaveBeenCalledTimes(applied);
    expect(active.place).toHaveBeenLastCalledWith(100, 191 * 64, 420 * 64);
  });

  it('discards old coordinates when a pointer is released before a resize notification', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const board = document.querySelector('[data-fish-board]')!;
    bounds(board, -128, -128, 736, 816);
    pointer(board, 'pointerdown', 170, 420);
    pointer(board, 'pointermove', 190, 420);
    bounds(board, -64, -64, 368, 408);
    pointer(board, 'pointerup', 190, 420);
    expect(active.place).not.toHaveBeenCalled();
    pointer(board, 'pointerdown', 85, 210);
    pointer(board, 'pointerup', 95, 210);
    expect(active.place).toHaveBeenCalledExactlyOnceWith(100, 190 * 64, 420 * 64);
  });

  it('releases the board capture as soon as a drag is interrupted outside the board', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const board = document.querySelector<HTMLCanvasElement>('[data-fish-board]')!;
    bounds(board, -128, -128, 736, 816);
    const held = new Set<number>();
    board.setPointerCapture = (id) => {
      held.add(id);
    };
    board.hasPointerCapture = (id) => held.has(id);
    board.releasePointerCapture = (id) => {
      held.delete(id);
    };
    pointer(board, 'pointerdown', 170, 420, 7, 'touch');
    pointer(board, 'pointermove', 178, 420, 7, 'touch');
    expect(board.hasPointerCapture(7)).toBe(true);
    fireEvent(window, new Event('blur'));
    expect(board.hasPointerCapture(7)).toBe(false);
    pointer(board, 'pointerup', 210, 420, 7, 'touch');
    expect(active.place).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-piece-id="101"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Tap to place' }));
    pointer(board, 'pointerdown', 109, 232, 7, 'touch');
    pointer(board, 'pointerup', 109, 232, 7, 'touch');
    expect(active.place).toHaveBeenCalledExactlyOnceWith(101, 109 * 64, 232 * 64);
  });

  it('places by tap on release only and recovers a touch after capture loss', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    const canvas = document.querySelector('[data-fish-board]')!;
    bounds(canvas, -64, -64, 368, 408);
    const tap = screen.getByRole('button', { name: 'Tap to place' });
    expect(tap).toBeDisabled();
    pointer(canvas, 'pointerdown', 94, 210, 1, 'touch');
    pointer(canvas, 'pointerup', 94, 210, 1, 'touch');
    fireEvent.click(tap);
    pointer(canvas, 'pointerdown', 100, 100, 2, 'touch');
    pointer(canvas, 'pointermove', 130, 100, 2, 'touch');
    pointer(canvas, 'pointerdown', 180, 100, 3, 'touch');
    pointer(canvas, 'pointerup', 180, 100, 3, 'touch');
    expect(active.place).not.toHaveBeenCalled();
    pointer(canvas, 'lostpointercapture', 130, 100, 2, 'touch');
    pointer(canvas, 'pointerup', 130, 100, 2, 'touch');
    expect(active.place).not.toHaveBeenCalled();
    expect(tap).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(tap);
    pointer(canvas, 'pointerdown', 110, 180, 4, 'touch');
    pointer(canvas, 'pointermove', 111, 181, 4, 'touch');
    expect(active.place).not.toHaveBeenCalled();
    pointer(canvas, 'pointerup', 111, 181, 4, 'touch');
    expect(active.place).toHaveBeenCalledExactlyOnceWith(100, 222 * 64, 362 * 64);
    expect(tap).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps zoomed pointer coordinates accurate and does not place an uncommitted cancelled drag', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const active = controller();
    await renderWithProviders(<FatFishPlayer controller={active.value} />, {
      station: 'user',
      role: 'user',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge field' }));
    expect(document.querySelector('.fatfish-player__viewport')).toHaveAttribute(
      'data-zoomed',
      'true',
    );
    const board = document.querySelector('.fatfish-player__board')!;
    const canvas = document.querySelector('[data-fish-board]')!;
    bounds(board, -256, -256, 1472, 1632);
    bounds(canvas, -256, -256, 1472, 1632);
    pointer(canvas, 'pointerdown', 348, 840);
    pointer(canvas, 'pointermove', 388, 840);
    pointer(canvas, 'pointerup', 388, 840);
    expect(active.place).toHaveBeenLastCalledWith(100, 190 * 64, 420 * 64);
    active.place.mockClear();
    pointer(canvas, 'pointerdown', 272, 1248);
    pointer(canvas, 'pointercancel', 272, 1248);
    expect(active.place).not.toHaveBeenCalled();
    expect(active.returnTool).not.toHaveBeenCalled();
  });
});
