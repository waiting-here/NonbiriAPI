import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import games from './testdata/full-game.json';
import actions from './testdata/actions.json';
import {
  RULES_ID,
  advance,
  advanceClock,
  advanceContracts,
  applyAction,
  catalog,
  ensureContractBoard,
  fish,
  initialProfile,
  parseAmount,
  resolveTreasure,
  start,
  stateBytes,
  step,
  storeCatch,
  terminal,
  validateCast,
  validateProfile,
} from './index';
import type { Action, Cast, Profile } from './types';

describe('Lake Notes source conformance', () => {
  it('matches every original full-game tick and terminal profile', () => {
    expect(games.vectors).toHaveLength(426);
    for (const vector of games.vectors) {
      let at = 0;
      let { profile, cast } = start(
        vector.profile as Profile,
        () => vector.samples[at++],
        vector.seed,
      );
      const target = catalog.FISH_TYPES.find((fish) => fish.kind === cast.plan.fishKind);
      expect(cast.snapshot.followHooks ?? 0).toBe(
        target?.rarity === 'common' ? cast.snapshot.effects.barbedCount : 0,
      );
      if (cast.plan.fishKind && cast.snapshot.effects.barbedCount)
        cast.snapshot.followHooks = cast.snapshot.effects.barbedCount;
      expect(cast.plan).toEqual(vector.plan);
      const hash = createHash('sha256');
      for (const held of vector.held) {
        step(profile, cast, held);
        if (cast.phase === 'success' && cast.treasure?.secured) {
          let i = 0;
          ({ profile, cast } = resolveTreasure(profile, cast, () => vector.rewardSamples[i++]));
        }
        hash.update(stateBytes(profile, cast));
      }
      expect(hash.digest('hex'), vector.name).toBe(vector.hash);
      expect(JSON.parse(JSON.stringify(profile)), vector.name).toEqual(vector.finalProfile);
      expect(JSON.parse(JSON.stringify(cast)), vector.name).toEqual({
        ...vector.finalCast,
        rules_id: RULES_ID,
        snapshot: {
          ...vector.finalCast.snapshot,
          ...(cast.snapshot.followHooks ? { followHooks: cast.snapshot.followHooks } : {}),
        },
      });
      expect(terminal(cast)).toBe(true);
      if (cast.reward) {
        const again = resolveTreasure(profile, cast, () => {
          throw Error('reward drew twice');
        });
        expect(again.profile).toEqual(profile);
        expect(again.cast).toEqual(cast);
      }
    }
  });
  it('matches original shop, skill, basket and contract actions', () => {
    expect(actions.actions).toHaveLength(94);
    for (const vector of actions.actions) {
      const r = applyAction(vector.profile as Profile, vector.action as Action);
      expect(JSON.parse(JSON.stringify(r.profile)), vector.name).toEqual(vector.finalProfile);
      expect(r.coin_delta).toBe(vector.coinDelta);
    }
  });
  it('rejects nonfinite restoration, bad random and unsafe integer assets', () => {
    const profile = initialProfile();
    expect(Object.keys(catalog.GEAR)).toHaveLength(15);
    expect(catalog.FISH_TYPES).toHaveLength(96);
    const { cast } = start(profile, () => 0, 1);
    expect(() => validateCast({ ...cast, barVelocity: Infinity })).toThrow();
    expect(() => start(profile, () => 1, 1)).toThrow();
    expect(() => advance(profile, { ...cast, paused: true }, [false])).toThrow();
    expect(() => advance(profile, cast, Array<boolean>(121).fill(false))).toThrow();
    for (const amount of ['00', '-1', '1.5', '340282366920938463463374607431768211456'])
      expect(() => parseAmount(amount)).toThrow();
    expect(parseAmount('340282366920938463463374607431768211455')).toBe((1n << 128n) - 1n);
    const terminalCast = structuredClone(games.vectors[0].finalCast) as Cast;
    terminalCast.rules_id = RULES_ID;
    expect(() => validateCast(terminalCast)).not.toThrow();
  });
  it('claims earned current-day and cross-day quests exactly once without generating a board', () => {
    for (const slot of ['cleanup', 'delivery1']) {
      for (const nextDay of [false, true]) {
        for (const currentBoard of [false, true]) {
          let profile = initialProfile();
          ensureContractBoard(profile);
          const id = `1-${slot}`;
          profile = applyAction(profile, { action: 'accept_contract', id }).profile;
          if (nextDay) advanceClock(profile, 1440);
          if (currentBoard) ensureContractBoard(profile);
          if (slot === 'cleanup') {
            for (let i = 0; i < 4; i++) advanceContracts(profile, 'cleanup');
          } else {
            for (let i = 0; i < 3; i++) storeCatch(profile, fish('gold')!, 20, 0, false);
          }
          const before = structuredClone(profile);
          const result = applyAction(profile, { action: 'claim_contract', id });
          expect(profile).toEqual(before);
          expect(result.profile.coins).toBe(slot === 'cleanup' ? '140' : '119');
          expect(result.coin_delta).toBe(result.profile.coins);
          expect(result.profile.baitStock.basic).toBe(slot === 'cleanup' ? 5 : 3);
          expect(result.profile.completedContracts).toBe('1');
          expect(result.profile.basket).toHaveLength(0);
          expect(result.profile.contractsDay).toBe(before.contractsDay);
          expect(result.profile.contracts).toHaveLength(before.contracts.length - Number(nextDay));
          expect(result.profile.contracts.find((quest) => quest.id === id)).toEqual(
            nextDay
              ? undefined
              : { ...before.contracts.find((quest) => quest.id === id), status: 'completed' },
          );
          expect(() => validateProfile(result.profile)).not.toThrow();
          const claimed = structuredClone(result.profile);
          expect(() => applyAction(result.profile, { action: 'claim_contract', id })).toThrow();
          expect(result.profile).toEqual(claimed);
          profile.coins = '340282366920938463463374607431768211455';
          const overflow = structuredClone(profile);
          expect(() => applyAction(profile, { action: 'claim_contract', id })).toThrow();
          expect(profile).toEqual(overflow);
        }
      }
    }
  });
  it('validates incoming segments before prediction and preserves rejected inputs', () => {
    const profile = initialProfile();
    const { cast } = start(profile, () => 0, 1);
    const malformed = { ...cast, barVelocity: Infinity };
    const before = structuredClone(malformed);
    expect(() => advance(profile, malformed, [false])).toThrow();
    expect(malformed).toEqual(before);
    expect(profile).toEqual(initialProfile());
  });
});

it('applies barbed following only to common fish while preserving the independent slowdown', () => {
  const seen = new Set<string>();
  for (const f of catalog.FISH_TYPES) {
    if (seen.has(f.rarity)) continue;
    seen.add(f.rarity);
    for (const count of [1, 2]) {
      for (const follow of [0, count]) {
        const profile = initialProfile();
        const { cast } = start(profile, () => 0.5, 123);
        cast.phase = 'playing';
        cast.wasHit = true;
        cast.barY = 0.5;
        cast.barVelocity = 0;
        cast.progress = 0.5;
        cast.bitePreparationRemaining = 0;
        cast.snapshot.barHeight = 0.2;
        cast.snapshot.followHooks = follow;
        cast.snapshot.effects.barbedCount = count;
        cast.plan.fishKind = f.kind;
        cast.fish = {
          position: 0.55 * 568,
          y: 0.55,
          speed: 0,
          target: 200,
          drift: 0.1,
          dartDirection: 0,
          reverseRemaining: 0,
        };
        step(profile, cast, false);
        let expected = (((0.25 * 60 * 60) / 568) * 0.3) / 60;
        if (follow) expected = (count * 0.2 * 60) / 568 + expected;
        expect(cast.barVelocity, `${f.rarity}/${count}/${follow}`).toBe(expected);
      }
    }
  }
  expect([...seen].sort()).toEqual(['common', 'epic', 'legendary', 'rare', 'uncommon']);
  expect(start(initialProfile(), () => 0.5, 123).cast.snapshot.followHooks).toBeUndefined();
});
