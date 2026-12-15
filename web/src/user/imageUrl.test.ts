import { afterEach, expect, it, vi } from 'vitest';

const card = '/assets/gacha/cards/r-chatgpt.webp';
const version = '8c1be09a23b05737';
const current = card + '?v=' + version;

afterEach(() => {
  vi.resetModules();
});

it('leaves development URLs alone', async () => {
  const { imageUrl } = await import('./imageUrl');
  expect(imageUrl(card)).toBe(card);
});

it('only versions exact file matches and keeps existing queries and backgrounds', async () => {
  vi.stubGlobal('__NB_IMAGE_VERSIONS__', { [card]: version });
  const { imageUrl } = await import('./imageUrl');
  expect(imageUrl(card)).toBe(current);
  for (const src of [
    current,
    card + '?preview=1',
    card + '#crop',
    'blob:local-photo',
    'data:,image',
  ]) {
    expect(imageUrl(src)).toBe(src);
  }
  const { artSourceSet } = await import('./activities/gacha/art-resolution');
  expect(artSourceSet(card)).toBe(
    current + ' 1280w, /assets/gacha/hires/cards/r-chatgpt.webp 3840w',
  );
});
