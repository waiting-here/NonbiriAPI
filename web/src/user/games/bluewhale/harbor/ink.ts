import type { Point } from './run';
import { world } from './content';

// Each square of the deck can only collect one footprint, even on a long stationary watch.
export const cellSize = 14;
export const inkColumns = Math.ceil(world.width / cellSize);
export const cellCenter = (i: number) => ({
  x: ((i % inkColumns) + 0.5) * cellSize,
  y: (Math.floor(i / inkColumns) + 0.5) * cellSize,
});
export interface InkPool {
  owner: number;
  from: Point;
  to: Point;
  radius: number;
  pump?: Point;
}
