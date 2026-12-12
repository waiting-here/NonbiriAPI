import { expect, it, vi } from 'vitest';
import { watchGameMedia } from './media';

it('unsubscribes using the same legacy media API and listener', () => {
  const media = { addListener: vi.fn(), removeListener: vi.fn() };
  const change = vi.fn();
  const off = watchGameMedia(media as unknown as MediaQueryList, change);
  expect(media.addListener).toHaveBeenCalledWith(change);
  off();
  expect(media.removeListener).toHaveBeenCalledWith(change);
  expect(() => watchGameMedia(undefined, change)()).not.toThrow();
});
