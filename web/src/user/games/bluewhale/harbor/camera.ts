import { clamp, world } from './content';

export interface Point {
  x: number;
  y: number;
}
export interface ViewSize {
  width: number;
  height: number;
}

export function cameraBounds(player: Point, size: ViewSize) {
  const left = clamp(player.x - size.width / 2, -13, world.width - size.width + 13);
  const top = clamp(player.y - size.height / 2, -13, world.height - size.height + 13);
  return { left, top, right: left + size.width, bottom: top + size.height };
}
