import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { loadReplay, RecordedRun, type ReplayBody } from './replay';
import type { Mode } from './content';

interface RecordedGame {
  mode: Mode;
  seed: number;
  won: boolean;
  score: number;
  challenge?: number;
  resultScore?: number;
  ticks: number;
  body: ReplayBody;
}
const fixture = (name: string): RecordedGame =>
  JSON.parse(
    readFileSync(resolve('../internal/game/bluewhale/replay/testdata', name + '.json'), 'utf8'),
  );

beforeAll(async () => {
  const asset = readFileSync(resolve('public/assets/bluewhale/rules.wasm'));
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(asset)));
  await loadReplay();
});
afterAll(() => vi.unstubAllGlobals());

it.each(['express-42', 'voyage-42', 'express-idle-42', 'express-a20-283'])(
  'resumes the full %s recording with its verified score',
  async (name) => {
    const game = fixture(name);
    const saved = await RecordedRun.restore(game.mode, game.seed, game.body, undefined, {
      challenge: game.challenge,
    });
    expect(saved.run.challenge).toBe(game.challenge ?? 0);
    if (game.resultScore !== undefined) expect(saved.run.resultScore).toBe(game.resultScore);
    expect(saved.run.phase).toBe(game.won ? 'won' : 'lost');
    expect(saved.run.score).toBe(game.score);
    expect(saved.body()).toEqual(game.body);
  },
);

it('round trips fresh joystick, dash and resize inputs', async () => {
  const play = new RecordedRun('express', 7, 1280, 720);
  const first = play.run.foes[0];
  expect(play.dash({ x: 0.4, y: -0.8 })).toBe(true);
  for (let tick = 0; tick < 300; tick++) {
    if (tick === 24) play.resize(1000, 560);
    play.step({ x: 0.48, y: tick % 30 < 15 ? 0.12 : 0.31 });
    if (tick === 1) expect(play.run.foes[0]).toBe(first);
  }
  const body = play.body();
  const saved = await RecordedRun.restore('express', 7, body);
  expect(saved.run.player).toEqual(play.run.player);
  expect(saved.run.viewport).toEqual(play.run.viewport);
  expect(saved.run.score).toEqual(play.run.score);
  expect(saved.body()).toEqual(body);
});

it('restores the A20 tide, courier and cable at the same frames as the live voyage', async () => {
  const origin = { challenge: 20 };
  const play = new RecordedRun('express', 42, 1280, 720, origin);
  const { run } = play;
  let tick = 0;
  function advance(to: number) {
    for (; tick < to; tick++) {
      play.step({ x: tick >= 1619 ? 1 : 0, y: 0 });
      while (run.phase === 'pick') {
        if (!run.choices.length) throw new Error('Missing upgrade choices');
        play.pick(run.choices[0]);
      }
    }
    expect(run.phase).toBe('play');
  }
  advance(1500);
  expect(run.mailFish?.mail?.piles).toEqual([]);
  expect(run.mailFish?.tuning.tier).toBe(3);
  expect(run.drops.some((drop) => drop.tier === 3)).toBe(true);
  expect(run.cargo.some((item) => item.expiresIn > 0 && item.expiresIn <= 18)).toBe(true);
  const courierFrame = play.body();
  const courier = run.mailFish;
  advance(1620);
  expect(run.anchor).toEqual(run.player);
  expect(run.canCutCable).toBe(false);
  const anchor = run.anchor;
  advance(1740);
  expect(run.canCutCable).toBe(true);
  const lastSecond = play.body();
  advance(1800);
  expect(run.venting).toBeCloseTo(5);
  expect(run.cablePull?.to).toEqual(anchor);
  expect(run.cablePull?.duration).toBeCloseTo(0.375);
  expect(run.mailFish).toBeUndefined();
  expect(run.canDash).toBe(false);
  advance(1805);
  const pulling = play.body();
  const sampled = { ...run.player };
  advance(1823);
  expect(run.cablePull).toBeNull();
  expect(run.canDash).toBe(true);
  const restored = await RecordedRun.restore('express', 42, pulling, undefined, origin);
  expect(restored.run.player).toEqual(sampled);
  expect(restored.run.cablePull?.to).toEqual(anchor);
  const restoredCourier = await RecordedRun.restore('express', 42, courierFrame, undefined, origin);
  expect(restoredCourier.run.mailFish?.id).toBe(courier?.id);
  const cut = await RecordedRun.restore('express', 42, lastSecond, undefined, origin);
  expect(cut.dash({ x: 1, y: 0 })).toBe(true);
  expect(cut.run.cableCut).toBe(true);
  for (let i = 0; i < 60; i++) cut.step({ x: 1, y: 0 });
  expect(cut.run.cablePull).toBeNull();
  expect(cut.run.venting).toBeCloseTo(5);
});

it('interrupts restoration after a navigation', async () => {
  const game = fixture('voyage-42');
  const abort = new AbortController();
  const pending = RecordedRun.restore(game.mode, game.seed, game.body, abort.signal);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('exports mid-run checkpoints without splitting active RLE movement spans', () => {
  // The WASM reactor owns one live simulation. Compare two sequential plays.
  const move = (save: boolean) => {
    const recorded = new RecordedRun('express', 11, 1280, 720);
    for (let tick = 0; tick < 90; tick++) {
      recorded.step({ x: 1, y: 0 });
      if (save && (tick === 29 || tick === 59)) expect(recorded.body().commands).toBeTruthy();
    }
    return recorded.body();
  };
  const uninterrupted = move(false);
  expect(Array.from(atob(uninterrupted.commands), (b) => b.charCodeAt(0))).toEqual([
    0, 90, 0, 127, 0,
  ]);
  expect(move(true)).toEqual(uninterrupted);
});

it.each(['salvo', 'wake', 'circuit'] as const)(
  'restores boss rush loadout %s before movement',
  async (id) => {
    const play = new RecordedRun('bossrush', 42, 1080, 680);
    expect(play.run.phase).toBe('loadout');
    const boss = play.run.nextBoss;
    expect(boss).toBeTruthy();
    expect(play.build(id)).toBe(true);
    expect(play.run.level).toBe(12);
    expect(play.run.maxHp).toBe(id === 'wake' ? 110 : 80);
    expect(play.run.phase).toBe('play');
    const saved = await RecordedRun.restore('bossrush', 42, play.body());
    expect(saved.run.ranks).toEqual(play.run.ranks);
    expect(saved.run.majors[0]?.kind).toBe(boss);
  },
);
it('shows the rescue boat and a complete departure HUD', () => {
  const { run } = new RecordedRun('escort', 97, 1334, 750);
  expect(run.escort?.boat).toMatchObject({ hp: 250, shield: 5000 });
  expect(run.escort?.beacons).toHaveLength(3);
  expect(run.escort?.threats).toEqual([]);
});
it('restores advanced origins without inheriting choices from a different run', async () => {
  const play = new RecordedRun('voyage', 42, 1080, 680, { challenge: 9 });
  expect(play.run.challenge).toBe(9);
  expect(play.run.stage).toContain('75 秒');
  const body = play.body();
  const saved = await RecordedRun.restore('voyage', 42, body, undefined, { challenge: 9 });
  expect(saved.run.challenge).toBe(9);
  await expect(
    RecordedRun.restore('voyage', 42, { ...body, commands: btoa(String.fromCharCode(4, 2)) }),
  ).rejects.toThrow();
});

it('shows the announced district on the boundary of each thirty-second watch', () => {
  const play = new RecordedRun('express', 42, 1280, 720, { challenge: 5 });
  let tick = 0;
  for (const [until, active, warning] of [
    [0, 0, -1],
    [1499, 0, -1],
    [1500, 0, 1],
    [1799, 0, 1],
    [1800, 1, -1],
    [3299, 1, -1],
    [3300, 1, 2],
    [3599, 1, 2],
    [3600, 2, -1],
  ] as const) {
    while (tick < until) {
      if (play.run.phase === 'pick') play.pick(play.run.choices[0]!);
      play.step({ x: 0, y: 0 });
      tick++;
    }
    expect([play.run.dangerZone, play.run.warningZone]).toEqual([active, warning]);
  }
  const lower = new RecordedRun('voyage', 42, 1280, 720, { challenge: 4 });
  expect([lower.run.dangerZone, lower.run.warningZone]).toEqual([-1, -1]);
});
