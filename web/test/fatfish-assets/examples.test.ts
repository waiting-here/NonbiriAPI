import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contentHash, parseLevel } from '../../src/shared/fatfish/engine/canonical';
import { Engine, replay } from '../../src/shared/fatfish/engine/engine';
import { containsPolygon, polygonIntersectionArea } from '../../src/shared/fatfish/engine/geometry';
import { fishFootprint } from '../../src/shared/fatfish/engine/trig_helpers';
import type { EngineState, InputTuple } from '../../src/shared/fatfish/engine/types';

interface ExampleEntry {
  id: string;
  title: string;
  title_en: string;
  hint: { zh: string; en: string };
  url: string;
  content_hash: string;
  raw_sha256: string;
  bytes: number;
  source_example: string;
  source_sha256: string;
  adaptation: string;
  coverage: string[];
}

const directory = new URL('../../public/examples/fatfish/', import.meta.url);
const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', directory), 'utf8')) as {
  format: string;
  version: number;
  license: string;
  examples: ExampleEntry[];
};
const seed = Uint8Array.from({ length: 32 }, (_, index) => index);
function move(tick: number, id: number, x: number, y: number): InputTuple {
  return [tick, 0, 'place', id, x * 64, y * 64];
}
function lift(tick: number, id: number): InputTuple {
  return [tick, 0, 'return', id];
}
const cases: [string, InputTuple[], number, number][] = [
  ['01-first-rice', [lift(240, 100)], 8, 686],
  ['02-buffer-pool', [move(120, 100, 218, 280), lift(240, 101)], 8, 933],
  ['03-narrow-bridge', [lift(180, 101), lift(345, 100)], 10, 512],
  ['04-two-turns', [lift(240, 100), lift(365, 101)], 10, 717],
  ['05-last-barrier', [move(168, 100, 240, 280), lift(260, 101), lift(345, 102)], 12, 938],
  ['06-power-button', [lift(120, 100), lift(235, 101)], 10, 477],
  ['07-one-way-stream', [move(85, 101, 269, 119), lift(235, 100), lift(620, 101)], 9, 764],
  [
    '08-rice-buffet',
    [move(170, 100, 202, 94), move(325, 101, 202, 466), lift(480, 101), lift(505, 100)],
    10,
    884,
  ],
];

describe('importable example levels', () => {
  it('lists exactly eight pure level imports with distinct canonical hashes and useful attribution', () => {
    expect(manifest.format).toBe('nonbiri-fatfish-examples');
    expect(manifest.version).toBe(1);
    expect(manifest.license).toBe('AGPL-3.0');
    expect(manifest.examples.map((entry) => entry.id)).toEqual(cases.map(([id]) => id));
    expect(new Set(manifest.examples.map((entry) => entry.content_hash)).size).toBe(8);
    expect(
      fs
        .readdirSync(directory)
        .filter((name) => name.endsWith('.fatfish.json'))
        .sort(),
    ).toEqual(cases.map(([id]) => `${id}.fatfish.json`));
    for (const entry of manifest.examples) {
      for (const text of [entry.title, entry.title_en, entry.hint.zh, entry.hint.en])
        expect(text.trim().length).toBeGreaterThan(0);
      expect(entry.url).toBe(`/examples/fatfish/${entry.id}.fatfish.json`);
      expect(entry.source_example.length).toBeGreaterThan(0);
      expect(entry.source_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.adaptation.length).toBeGreaterThan(0);
      expect(entry.coverage.length).toBeGreaterThan(0);
    }
  });

  for (const [id, inputs, expectedFed, expectedTick] of cases) {
    it(id, () => {
      const entry = manifest.examples.find((item) => item.id === id);
      expect(entry).toBeDefined();
      const data = fs.readFileSync(new URL(`${id}.fatfish.json`, directory));
      expect(data.length).toBe(entry!.bytes);
      expect(createHash('sha256').update(data).digest('hex')).toBe(entry!.raw_sha256);
      const level = parseLevel(data.toString('utf8'));
      expect(level.engine_version).toBe(4);
      expect(contentHash(level)).toBe(entry!.content_hash);
      if (id === '01-first-rice') {
        expect(level.tools.filter((item) => item.placed).map((item) => item.id)).toEqual([100]);
        expect(level.tools.filter((item) => !item.placed).map((item) => item.id)).toEqual([
          101, 102,
        ]);
      }
      if (id === '03-narrow-bridge') {
        const partialFish = level.fish[0];
        expect(
          polygonIntersectionArea(
            fishFootprint(partialFish.x, partialFish.y),
            level.solids[0].polygon,
          ).sign(),
        ).toBeGreaterThan(0);
        const islandFish = level.fish[1];
        expect(
          containsPolygon(level.hazards[0].polygon, { x: islandFish.x, y: islandFish.y }),
        ).toBe(false);
      }
      const firstTurns = new Map<number, number>();
      let escapedPartialCover = false;
      let safeIslandFed = false;
      let gateOpened = false;
      const flows = new Set<number>();
      const observe = (state: EngineState) => {
        if (id === '02-buffer-pool')
          for (const fish of state.fish.filter((item) => item.id <= 2)) {
            if (fish.turn_dir !== 0 && !firstTurns.has(fish.id))
              firstTurns.set(fish.id, fish.turn_dir);
          }
        if (id === '03-narrow-bridge') {
          escapedPartialCover ||= state.fish[0].x < 110 * 64;
          safeIslandFed ||= state.fish[1].status === 'fed' && state.fish[1].bowl_id === 402;
        }
        if (id === '06-power-button') gateOpened ||= state.gates[0].open;
        if (id === '07-one-way-stream')
          for (const fish of state.fish) if (fish.flow_id > 0) flows.add(fish.flow_id);
      };
      const replaySeed = Uint8Array.from(seed);
      if (id === '02-buffer-pool') replaySeed[0] = 3;
      const result = replay(level, replaySeed, inputs, { onTick: observe });
      expect(result.engine_version).toBe(4);
      expect(result.scoring_version).toBe(1);
      expect(result.content_hash).toBe(entry!.content_hash);
      expect(result.passed).toBe(true);
      expect(result.fed).toBe(expectedFed);
      expect(result.terminal_tick).toBe(expectedTick);
      expect(result.reason).toBe('all_resolved');
      expect(result.stars).toBe(3);
      if (id === '02-buffer-pool') {
        expect(firstTurns.size).toBe(2);
        expect(firstTurns.get(1)).not.toBe(firstTurns.get(2));
      }
      if (id === '03-narrow-bridge') {
        expect(escapedPartialCover).toBe(true);
        expect(safeIslandFed).toBe(true);
        // Without the island bowl the same fish can still fall into the pool.
        const emptyIsland = { ...level, bowls: level.bowls.filter((b) => b.id !== 402) };
        let lost = false;
        replay(emptyIsland, replaySeed, inputs, {
          onTick: (s) => {
            lost ||= s.fish[1].status === 'lost';
          },
        });
        expect(lost).toBe(true);
        expect(level.hazards[0].polygon.holes).toHaveLength(1);
      }
      if (id === '06-power-button') expect(gateOpened).toBe(true);
      if (id === '07-one-way-stream') expect([...flows].sort()).toEqual([700, 701, 702]);
      if (id === '08-rice-buffet')
        expect(result.bowl_counts).toEqual([
          { id: 400, count: 4 },
          { id: 401, count: 6 },
        ]);
    });
    it(id + ' waits for the player and still allows three stars after a delay', () => {
      const level = parseLevel(fs.readFileSync(new URL(id + '.fatfish.json', directory), 'utf8'));
      for (const offset of [-18, 18]) {
        const modified = inputs.map((original): InputTuple => {
          const q = original.slice() as InputTuple;
          q[0] += 30 * 60;
          if (q[2] === 'place') {
            q[4] += 64 * offset;
            q[5] -= 64 * offset;
          }
          return q;
        });
        const later = Uint8Array.from(seed, (v) => v + offset);
        let waiting = 0;
        const result = replay(level, later, modified, {
          onTick: (s) => {
            if (s.tick === 30 * 60) waiting = s.fish.filter((f) => f.status === 'walking').length;
          },
        });
        expect(waiting).toBeGreaterThan(level.fish.length - level.thresholds[0]);
        expect(result.stars).toBe(3);
      }
    });
  }
  it('needs the deflector to divert fish from the outage pool', () => {
    const level = parseLevel(
      fs.readFileSync(new URL('02-buffer-pool.fatfish.json', directory), 'utf8'),
    );
    expect(replay(level, seed, [lift(60, 101)]).passed).toBe(false);
  });
  it('keeps the final gate shut with only one of two switches held', () => {
    const level = parseLevel(
      fs.readFileSync(new URL('08-rice-buffet.fatfish.json', directory), 'utf8'),
    );
    const e = new Engine(level, seed);
    e.step([move(0, 100, 202, 94)]);
    for (let i = 0; i < 240; i++) e.step();
    expect(e.state().switches.map((s) => s.active)).toEqual([true, false]);
    expect(e.state().gates[0].open).toBe(false);
  });
});
