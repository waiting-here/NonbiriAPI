import { afterEach, expect, it, vi } from 'vitest';
import { observeStationHeader } from './stationHeader';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ['unscaled', 1],
  ['scaled', 2],
] as const)('uses the visible height with %s rectangles at double zoom', (_, scale) => {
  vi.stubGlobal('innerHeight', 600);
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ zoom: '2' } as CSSStyleDeclaration);
  const header = document.createElement('header');
  let height = 100;
  Object.defineProperty(header, 'offsetHeight', { get: () => height });
  vi.spyOn(header, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 320, height * scale),
  );
  const offset = () => document.documentElement.style.getPropertyValue('--nb-header-height');
  const stop = observeStationHeader(header);
  try {
    expect(header).not.toHaveAttribute('data-inline');
    expect(offset()).toBe('100px');
    height++;
    window.dispatchEvent(new Event('resize'));
    expect(header).toHaveAttribute('data-inline');
    expect(offset()).toBe('0px');
  } finally {
    stop?.();
  }
  expect(header).not.toHaveAttribute('data-inline');
  expect(offset()).toBe('');
});

it('measures the current header before a skip link jumps, even before a resize event', () => {
  vi.stubGlobal('innerHeight', 600);
  const shell = document.createElement('div');
  const skip = document.createElement('a');
  skip.className = 'skip-link';
  skip.href = '#main';
  const header = document.createElement('header');
  shell.append(skip, header);
  let height = 62;
  Object.defineProperty(header, 'offsetHeight', { get: () => height });
  vi.spyOn(header, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 320, height),
  );
  const offset = () => document.documentElement.style.getPropertyValue('--nb-header-height');
  const stop = observeStationHeader(header);
  try {
    expect(offset()).toBe('62px');
    height = 245;
    skip.dispatchEvent(new MouseEvent('click'));
    expect(header).toHaveAttribute('data-inline');
    expect(offset()).toBe('0px');
    height = 75;
    skip.dispatchEvent(new MouseEvent('click'));
    expect(header).not.toHaveAttribute('data-inline');
    expect(offset()).toBe('75px');
  } finally {
    stop?.();
  }
  skip.dispatchEvent(new MouseEvent('click'));
  expect(offset()).toBe('');
});

it('settles header resizes after observer delivery and cancels a pending read on teardown', () => {
  vi.stubGlobal('innerHeight', 600);
  let notify!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  const header = document.createElement('header');
  let height = 72;
  Object.defineProperty(header, 'offsetHeight', { get: () => height });
  const rect = vi
    .spyOn(header, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(0, 0, 320, height));
  const offset = () => document.documentElement.style.getPropertyValue('--nb-header-height');
  vi.useFakeTimers();
  const stop = observeStationHeader(header);
  try {
    expect(offset()).toBe('72px');
    height = 225;
    notify();
    height = 85;
    notify();
    expect(rect).toHaveBeenCalledTimes(1);
    vi.advanceTimersToNextFrame();
    expect(rect).toHaveBeenCalledTimes(2);
    expect(offset()).toBe('85px');
    height = 225;
    notify();
    vi.advanceTimersToNextFrame();
    expect(header).toHaveAttribute('data-inline');
    expect(offset()).toBe('0px');
    notify();
  } finally {
    stop?.();
    vi.advanceTimersToNextFrame();
    vi.useRealTimers();
  }
  expect(disconnect).toHaveBeenCalledOnce();
  expect(rect).toHaveBeenCalledTimes(3);
  expect(header).not.toHaveAttribute('data-inline');
  expect(offset()).toBe('');
});
