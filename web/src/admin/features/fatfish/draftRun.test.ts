import { describe, expect, it } from 'vitest';
import { Engine } from '@shared/fatfish/engine/engine';
import type { Level } from '@shared/fatfish/engine/types';
import cases from '@shared/fatfish/engine/motion_v4_golden.json';
import { DraftRun } from './draftRun';

const fixture = cases.find((item) => item.name === 'full-cover-and-return')!;
const sample = fixture.level as unknown as Level;
const seed = new Uint8Array(32).fill(9);
describe('editor trial', () => {
  it('previews moves while paused and consumes only the last position when stepping', () => {
    const first = JSON.stringify(sample);
    const run = new DraftRun(sample, seed),
      control = new Engine(sample, seed);
    const id = sample.tools[0].id;
    run.place(id, 21, 42);
    run.place(id, 91, 60);
    const paused = run.state();
    expect(paused.tools[0]).toMatchObject({ id, placed: true, x: 91, y: 60 });
    expect(paused.tick).toBe(0);
    expect(paused.fish).toEqual(control.state().fish);
    control.step([[0, 0, 'place', id, 91, 60]]);
    expect(run.advance(1)).toEqual(control.state());
    run.returnTool(id);
    control.step([[1, 0, 'return', id]]);
    expect(run.advance(1)).toEqual(control.state());
    expect(JSON.stringify(sample)).toBe(first);
    expect(run.restart().state()).toEqual(new Engine(sample, seed).state());
    expect(run.restart(true).state().fish[0].rng).not.toEqual(
      new Engine(sample, seed).state().fish[0].rng,
    );
  });
  it('matches regular steps at different speeds, caps the trail and halts at the same result', () => {
    const source = { ...sample, duration_seconds: 60 };
    const single = new DraftRun(source, seed);
    const group = single.restart();
    for (let frame = 0; frame < 210; frame++) single.advance(1);
    expect(group.advance(210)).toEqual(single.state());
    for (const points of group.trails.values()) expect(points.length).toBeLessThanOrEqual(61);
    const control = new Engine(source, seed);
    while (!control.terminal) control.step();
    expect(group.advance(4_000)).toEqual(control.state());
    expect(group.result()).toEqual(control.result());
    expect(group.advance(1)).toEqual(control.state());
    expect(group.canPlay).toBe(false);
  });
});
