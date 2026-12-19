import { hashKey } from '@tanstack/react-query';
import type { Level } from '@shared/fatfish/engine/types';
import { utf8Bytes } from './draft';

export interface LevelTextAndBoard {
  title: string;
  description: string;
  level: Level;
}

export function levelCopyTitle(title: string, suffix: string) {
  const base = Array.from(title.trim());
  while (base.length && utf8Bytes(base.join('') + suffix) > 128) base.pop();
  return base.join('').trimEnd() + suffix;
}

// A layout, its objects, quotas and IDs are one unit. Mixing pieces from
// different snapshots could change the puzzle or leave dangling references.
export function reviewLevel(
  base: LevelTextAndBoard,
  mine: LevelTextAndBoard,
  latest: LevelTextAndBoard,
) {
  const changed: (keyof LevelTextAndBoard)[] = [];
  const conflicts: (keyof LevelTextAndBoard)[] = [];
  const combined = { ...mine };
  for (const key of ['title', 'description', 'level'] as const) {
    // The server can return identical objects with a different key order.
    const before = hashKey([base[key]]);
    const incoming = hashKey([latest[key]]);
    if (incoming === before) continue;
    changed.push(key);
    const here = hashKey([mine[key]]);
    if (here === incoming) continue;
    if (here !== before) {
      conflicts.push(key);
      continue;
    }
    if (key === 'level') combined.level = latest.level;
    else combined[key] = latest[key];
  }
  return { changed, conflicts, combined: conflicts.length ? null : combined };
}
