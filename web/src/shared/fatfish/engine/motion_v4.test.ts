import { describe, expect, it } from 'vitest';
import { contentHash, parseLevel, seedCommitForVersion, stateDigestForVersion } from './canonical';
import { Engine, replay } from './engine';
import golden from './motion_v4_golden.json';
import { decodeHex, hex, sha256, utf8 } from './sha256';
import { FIELD_HEIGHT, FIELD_WIDTH, FISH_RADIUS, type InputTuple } from './types';

describe('version 4 steering', () => {
  for (const vector of golden) {
    it(`matches every server tick in ${vector.name}`, () => {
      const level = parseLevel(JSON.stringify(vector.level));
      expect(level.engine_version).toBe(4);
      const seed = decodeHex(vector.seed);
      const hashes: string[] = [];
      const result = replay(level, seed, (vector.inputs ?? []) as InputTuple[], {
        onTick(state) {
          hashes.push(stateDigestForVersion(4, state));
        },
      });
      expect(hashes).toHaveLength(vector.tick_states);
      expect(hex(sha256(utf8(hashes.join('\n') + '\n')))).toBe(vector.trace_hash);
      expect(result).toEqual(vector.result);
      expect(contentHash({ ...level, engine_version: 3 })).not.toBe(result.content_hash);
      const commitment = (version: number) =>
        seedCommitForVersion('challenge', 'period', 'node', result.content_hash, version, 1, seed);
      expect(commitment(4)).not.toBe(commitment(3));
    });
  }

  it('gets out of a corner without touching or crossing the field boundary', () => {
    const vector = golden.find((item) => item.name === 'corner-and-open-field')!;
    const level = parseLevel(JSON.stringify(vector.level));
    const engine = new Engine(level, decodeHex(vector.seed));
    let furthest = 0;
    const turns = new Set<number>();
    for (let tick = 0; tick < 240; tick++) {
      engine.step();
      const { x, y, turn_dir } = engine.state().fish[0];
      if (turn_dir !== 0) turns.add(turn_dir);
      const margin = Math.min(x, y, FIELD_WIDTH - x, FIELD_HEIGHT - y);
      expect(margin).toBeGreaterThanOrEqual(FISH_RADIUS);
      furthest = Math.max(margin, furthest);
    }
    expect(turns.size).toBe(1);
    expect(furthest).toBeGreaterThan(64 * 64);
  });

  it('finds the way back out of a corridor one pixel wider than the fish', () => {
    const vector = golden.find((item) => item.name === 'narrow-return')!;
    const level = parseLevel(JSON.stringify(vector.level));
    const engine = new Engine(level, decodeHex(vector.seed));
    while (!engine.terminal) {
      engine.step();
      const { x, y } = engine.state().fish[0];
      if (x >= 150 * 64) expect(Math.abs(y - 280 * 64)).toBeLessThan(32);
    }
    expect(engine.result().passed).toBe(true);
    expect(engine.tick).toBeLessThan(180);
  });
});
