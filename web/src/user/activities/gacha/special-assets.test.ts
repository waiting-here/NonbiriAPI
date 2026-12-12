import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { cards, themes } from './catalog';
import { isLunarTheme, specialCards } from './special-scenes';
import { lunarLayers, lunarRig } from './lunar/assets';
import { highResolutionArt } from './art-resolution';
import { momentByKey } from '../../appearance/moments';

function checkImage(path: string, expected?: readonly [number, number]) {
  const bytes = readFileSync(resolve('public', '.' + path));
  if (path.endsWith('.png')) {
    expect(bytes.subarray(0, 8).toString('hex'), path).toBe('89504e470d0a1a0a');
    expect(bytes.toString('ascii', 12, 16), path).toBe('IHDR');
    expect(Math.min(bytes.readUInt32BE(16), bytes.readUInt32BE(20)), path).toBeGreaterThan(0);
    return;
  }
  expect(bytes.toString('ascii', 0, 4), path).toBe('RIFF');
  expect(bytes.readUInt32LE(4) + 8, path).toBe(bytes.length);
  expect(bytes.toString('ascii', 8, 12), path).toBe('WEBP');
  const format = bytes.toString('ascii', 12, 16);
  const lossless = bytes.readUInt32LE(21);
  const [width, height] =
    format === 'VP8X'
      ? [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)]
      : format === 'VP8L'
        ? [1 + (lossless & 0x3fff), 1 + ((lossless >> 14) & 0x3fff)]
        : format === 'VP8 '
          ? [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]
          : [0, 0];
  expect(Math.min(width, height), path).toBeGreaterThan(0);
  if (!expected) return;
  // The high and standard files have different native sizes. Their
  // proportions must agree with the source crop, allowing pixel rounding.
  const [w, h] = expected;
  expect(Math.abs(width * h - height * w), path).toBeLessThanOrEqual(
    Math.max(w + h, width + height),
  );
}

it('ships each new SP surface and registered moment layer in both resolutions', () => {
  const composition = JSON.parse(
    readFileSync(resolve('public/assets/gacha/composition.json'), 'utf8'),
  );
  for (const [id, appearance] of Object.entries(specialCards)) {
    const card = cards.find((value) => value.id === id)!;
    const theme = themes.find((value) => value.id === card.theme)!;
    expect(card.appearance).toBe(appearance);
    expect(theme.appearance).toBe(appearance);
    expect(momentByKey.has('cover:' + theme.id)).toBe(true);
    expect(composition.characters[id]).toBe('motion/' + id + '/hero.webp');
    const crops = new Map<string, readonly [number, number]>();
    const images = [
      card.art,
      theme.art,
      '/assets/gacha/covers/' + theme.id + '.webp',
      '/assets/gacha/' + (composition.cards[id].background ?? 'backgrounds/' + theme.id + '.webp'),
      '/assets/gacha/motion/' + id + '/hero.webp',
      ...['light', 'dark'].map(
        (mode) => '/assets/gacha/appearances/' + appearance + '-' + mode + '.webp',
      ),
    ];
    if (appearance && isLunarTheme(appearance)) {
      const rig = lunarRig(appearance);
      expect(rig, appearance).toBeDefined();
      const supports = new Set<string>();
      for (const layer of rig.layers ?? []) {
        if (layer.attachedTo) expect(supports.has(layer.attachedTo), layer.name).toBe(true);
        supports.add(layer.name);
      }
      // Plates are resampled to the station's wide export, including rooms
      // drawn on a wider or taller reference grid. Crops retain their ratio.
      const wide = [3840, 2160] as const;
      for (const part of lunarLayers(appearance, rig, {})) {
        if (!images.includes(part.path)) images.push(part.path);
        crops.set(part.path, part.name === 'scene' ? wide : [part.rect[2], part.rect[3]]);
      }
      crops.set('/assets/gacha/appearances/' + appearance + '-dark.webp', wide);
    }
    const appearanceLayers = composition.cards[id].appearance_layers;
    if (appearanceLayers && !appearanceLayers.character) {
      for (const filename of [appearanceLayers.character_light, appearanceLayers.character_dark])
        checkImage('/assets/gacha/' + filename);
    }
    if (appearanceLayers?.character) {
      for (const mode of ['light', 'dark']) {
        const filename = appearanceLayers.character.replace('{light,dark}', mode);
        if (appearanceLayers.character_high_resolution) images.push('/assets/gacha/' + filename);
        else checkImage('/assets/gacha/' + filename);
      }
      for (const filename of [appearanceLayers.reflection, appearanceLayers.light].filter(Boolean))
        images.push('/assets/gacha/' + filename);
    }
    const inputs = (composition.cards[id].inputs as string[]).map(
      (file) => '/assets/gacha/' + file,
    );
    for (const src of new Set([
      ...images,
      ...images.map(highResolutionArt),
      card.thumb,
      ...inputs,
    ])) {
      checkImage(src, crops.get(src.replace('/hires/', '/')));
    }
  }
});
