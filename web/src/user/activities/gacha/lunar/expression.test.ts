import { expect, it } from 'vitest';
import { lunarRig } from './assets';
import { expressionAt } from './expression';
import { poseAt } from './performance';
import type { LunarTheme } from '../special-scenes';

it('releases the smile for the gesture, then rests with the lips together before the next one', () => {
  const beats: [LunarTheme, number, number][] = [
    ['bell-call', 1.8, 3.12],
    ['star-river', 1.6, 3.52],
    ['first-spring', 3.8, 5.48],
    ['hush-bell', 2.3, 3.77],
    ['ink-spring', 2.4, 4.13],
  ];
  for (const [theme, pause, response] of beats) {
    const rig = lunarRig(theme);
    const { period } = poseAt(theme, rig, 0);
    const closure = (time: number) => expressionAt(poseAt(theme, rig, time))?.closure;
    expect(closure(0), theme).toBe(0);
    expect(closure(pause), theme).toBe(1);
    expect(closure(response), theme).toBe(0);
    expect(closure(period - 0.01), theme).toBe(0);
    expect(closure(23 * period + pause), theme).toBe(1);
    let rest = 0;
    let last = closure(0)!;
    for (let frame = 1; frame / 30 <= period; frame++) {
      const t = frame / 30;
      const next = closure(t)!;
      if (t > response && next === 1) rest++;
      // At 30 fps the whole lip movement cannot happen between two frames.
      expect(Math.abs(next - last), theme).toBeLessThan(0.12);
      last = next;
    }
    expect(rest, theme).toBeGreaterThan(60);
  }
});

it('leaves an already closed smile under its existing corner animation', () => {
  const theme = 'paper-pair';
  const smiling = poseAt(theme, lunarRig(theme), 4);
  expect(smiling.smile).toBeGreaterThan(0);
  expect(expressionAt(smiling)).toBeUndefined();
});
