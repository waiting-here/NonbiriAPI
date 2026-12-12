import { lunarCards, type LunarTheme } from '../special-scenes';
import { highResolutionArt } from '../art-resolution';
import type { LunarLayer, LunarOptions, LunarRig } from './types';
import registration from './registration.json';

export function lunarRig(theme: LunarTheme) {
  return (registration as unknown as Record<LunarTheme, LunarRig>)[theme];
}

export interface Layer extends LunarLayer {
  path: string;
}

const prefix = '/assets/gacha/';
const fixtures = new Set(['bell', 'star-lamp', 'lamb']);

export function visible(options: LunarOptions, name: string): boolean {
  if (options.only && !options.only.includes(name)) return false;
  if (options.hide?.includes(name)) return false;
  if (name === 'scene') return !options.characterOnly && !options.characterPlate;
  if (name === 'shadow')
    return (
      !options.characterOnly &&
      !options.characterPlate &&
      !options.backgroundOnly &&
      (!options.hide?.includes('scene') || !!options.only)
    );
  if (name === 'effects')
    return !options.characterOnly && !options.characterPlate && !options.backgroundOnly;
  return !options.backgroundOnly;
}

export function lunarLayers(theme: LunarTheme, rig: LunarRig, options: LunarOptions): Layer[] {
  const id = lunarCards[theme];
  const motion = prefix + 'motion/' + id + '/';
  const path = (url: string) => {
    const source = options.highResolution ? highResolutionArt(url) : url;
    return options.resolve?.(source) ?? source;
  };
  const actor = [0, 0, ...rig.actor] as const;
  const pieces = rig.layers ?? [];
  const order: LunarLayer[] = [
    ...pieces.filter((part) => part.behind || part.space === 'scene'),
    { name: 'hero', rect: actor },
    ...pieces.filter((part) => !part.behind && part.space !== 'scene'),
  ];
  return [
    {
      name: 'scene',
      rect: [0, 0, ...rig.plate] as const,
      path: path(prefix + 'appearances/' + theme + (options.dark ? '-dark' : '-light') + '.webp'),
    },
    {
      name: 'shadow',
      rect: actor,
      parent: 'fixed' as const,
      path: path(prefix + 'moment/' + id + '/shadow.webp'),
    },
    ...order.map((layer) => ({ ...layer, path: path(motion + layer.name + '.webp') })),
    ...(rig.closed
      ? [{ name: 'closed', rect: rig.closed, path: path(motion + 'closed.webp') }]
      : []),
  ]
    .filter((layer: Layer) => {
      if (!visible(options, layer.name === 'closed' ? 'hero' : layer.name)) return false;
      if (layer.name === 'closed' && options.hide?.includes('closed')) return false;
      if (layer.space === 'scene' && (options.characterOnly || options.characterPlate))
        return false;
      // In an isolated export the cut-out boat is a real, independently
      // inspectable object. Hanging fixtures and sky trails require the plate.
      if (!options.only && !visible(options, 'scene') && (fixtures.has(layer.name) || layer.effect))
        return false;
      if (layer.effect && !options.only && !visible(options, 'effects')) return false;
      return true;
    })
    .map((layer) =>
      options.only && !visible(options, 'effects') ? { ...layer, effect: false } : layer,
    );
}
