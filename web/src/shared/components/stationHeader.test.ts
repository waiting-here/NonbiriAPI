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
