import { expect, it } from 'vitest';
import { ArtworkPlayback } from '@shared/animation/artwork-playback';
import { createSurfaceSizer } from './special-surface';

it('keeps the first frame through the initial resize notification and resizes the next view', () => {
  const target = document.createElement('canvas');
  const layer = document.createElement('canvas');
  const resize = createSurfaceSizer(target, layer, {
    polished: true,
    playback: new ArtworkPlayback(false),
    characterOnly: true,
    momentFrame: {
      canvas: [1536, 1536],
      originalRegion: { x: 256, y: 0, width: 1024, height: 1536 },
    },
  });
  expect(resize(1012, 1012, 2)).toEqual({ materialWidth: 2024, materialHeight: 2024 });
  expect([target.width, layer.width]).toEqual([1012, 1012]);
  expect(resize(1012, 1012, 2)).toBeNull();
  expect(resize(624, 624, 2)).toEqual({ materialWidth: 1248, materialHeight: 1248 });
  expect([target.height, layer.height]).toEqual([624, 800]);
  resize(390, 390, 2);
  expect([target.width, layer.width]).toEqual([390, 780]);
});

it.each([
  ['highest', new ArtworkPlayback(true), false, 1200],
  ['card', undefined, false, 1200],
  ['export', undefined, true, 600],
] as const)('retains the independent %s resolution', (_, playback, exportSize, expected) => {
  const target = document.createElement('canvas');
  const layer = document.createElement('canvas');
  createSurfaceSizer(
    target,
    layer,
    { polished: true, playback, exportSize },
    [4096, 4096],
  )(600, 900, 3);
  expect([target.width, layer.width]).toEqual([600, expected]);
});
