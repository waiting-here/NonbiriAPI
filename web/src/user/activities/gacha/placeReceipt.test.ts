import { afterEach, expect, it, vi } from 'vitest';
import { placeReceipt } from './placeReceipt';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('places the receipt immediately without observing its portal in the current resize delivery', () => {
  vi.useFakeTimers();
  const watching = new Set<Element>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(element: Element) {
        watching.add(element);
      }
      disconnect() {
        watching.clear();
      }
    },
  );
  const app = document.createElement('div');
  app.className = 'gacha-app';
  const toast = document.createElement('div');
  toast.getBoundingClientRect = () => new DOMRect(100, 400, 160, 40);
  Object.defineProperty(toast, 'offsetHeight', { value: 40 });
  document.body.append(app, toast);
  const root = document.documentElement.style;
  let dispose: (() => void) | undefined;
  try {
    dispose = placeReceipt(toast);
    expect(root.getPropertyValue('--gacha-toast-h')).toBe('40px');
    expect(watching.has(toast)).toBe(false);
    vi.advanceTimersToNextFrame();
    expect(watching).toEqual(new Set([app, toast]));
    dispose?.();
    expect(watching.size).toBe(0);
    expect(root.getPropertyValue('--gacha-toast-h')).toBe('');

    // A second action may replace the receipt before the next frame.
    dispose = placeReceipt(toast);
    dispose?.();
    dispose = undefined;
    vi.advanceTimersToNextFrame();
    expect(watching.size).toBe(0);
  } finally {
    dispose?.();
    toast.remove();
    app.remove();
  }
});
