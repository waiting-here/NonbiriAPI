import { act, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { GameActionBar } from './GameActionBar';

it('updates the reserved height when the bar resizes and releases it on unmount', async () => {
  let resize: () => void = () => {};
  let height = 76;
  const observe = vi.fn(),
    disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const bounds = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(() => height);
  try {
    const view = await renderWithProviders(
      <GameActionBar cost="1,000">
        <button>Start</button>
      </GameActionBar>,
      { station: 'user' },
    );
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--game-actionbar-h')).toBe('76px');
    expect(observe).toHaveBeenCalledWith(view.container.querySelector('.game-actionbar'), {
      box: 'border-box',
    });
    height = 112;
    act(() => resize());
    expect(root.style.getPropertyValue('--game-actionbar-h')).toBe('112px');
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(root.style.getPropertyValue('--game-actionbar-h')).toBe('');
  } finally {
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('does not alternate layouts when the same bar gets less padding inside the card', async () => {
  vi.stubGlobal('innerHeight', 576);
  let fixed = 192.25;
  const measure = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      const inline = this.hasAttribute('data-inline');
      return { height: inline ? fixed - 5 : fixed, width: inline ? 238 : 320 } as DOMRect;
    });
  try {
    const view = await renderWithProviders(
      <GameActionBar cost="40">
        <button>Start</button>
      </GameActionBar>,
      { station: 'user' },
    );
    const bar = () => view.container.querySelector('.game-actionbar');
    expect(bar()).toHaveAttribute('data-inline');
    fireEvent.resize(window);
    expect(bar()).toHaveAttribute('data-inline');
    vi.stubGlobal('innerHeight', 577);
    fireEvent.resize(window);
    expect(bar()).not.toHaveAttribute('data-inline');
    vi.stubGlobal('innerHeight', 576);
    fireEvent.resize(window);
    expect(bar()).toHaveAttribute('data-inline');
    fixed = 172;
    fireEvent.resize(window);
    expect(bar()).not.toHaveAttribute('data-inline');
    view.unmount();
  } finally {
    measure.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('escapes a mobile card, keeps its game scope, and returns inline on desktop', async () => {
  let mobile = true;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return mobile;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  const start = vi.fn();
  try {
    const view = await renderWithProviders(
      <main className="game-page">
        <div className="bidding-game">
          <section className="card">
            <GameActionBar cost="1,000">
              <button onClick={start}>Start</button>
            </GameActionBar>
          </section>
        </div>
      </main>,
      { station: 'user' },
    );
    expect(view.container.querySelector('.bidding-game > .game-actionbar')).not.toBeNull();
    expect(view.container.querySelector('.card .game-actionbar')).toBeNull();
    view.getByRole('button', { name: 'Start' }).focus();
    fireEvent.click(view.getByRole('button', { name: 'Start' }));
    expect(start).toHaveBeenCalledOnce();
    act(() => {
      mobile = false;
      listeners.forEach((listener) => listener());
    });
    expect(view.container.querySelector('.card > .game-actionbar')).not.toBeNull();
    expect(view.getByRole('button', { name: 'Start' })).toHaveFocus();
    act(() => {
      mobile = true;
      listeners.forEach((listener) => listener());
    });
    expect(view.container.querySelectorAll('.game-actionbar')).toHaveLength(1);
    expect(view.getByRole('button', { name: 'Start' })).toHaveFocus();
    expect(start).toHaveBeenCalledOnce();
    view.unmount();
    expect(document.querySelector('.game-actionbar')).toBeNull();
    expect(listeners.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
