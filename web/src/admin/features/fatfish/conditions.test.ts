import { describe, expect, it } from 'vitest';
import { conditionReferences, validateCondition } from './conditionRules';
import { creditInput, validAmount } from './nodeDraft';
import { addPassedPrerequisite } from './conditionEdges';
import type { Condition } from './api';

describe('Fat Fish period prerequisites and amounts', () => {
  const ids = new Set(['ffn_one', 'ffn_two']);
  it('adds a requirement when a clear is optional and leaves mandatory clears intact', () => {
    const optional: Condition = { any: [{ passed: 'A' }, { passed: 'B' }] };
    expect(addPassedPrerequisite(optional, 'A')).toEqual({ all: [optional, { passed: 'A' }] });
    const required: Condition = {
      any: [{ passed: 'A' }, { all: [{ stars: { node: 'A', min: 2 } }, { passed: 'B' }] }],
    };
    expect(addPassedPrerequisite(required, 'A')).toBe(required);
  });
  it('collects graph edges from nested conditions', () => {
    const condition: Condition = {
      all: [
        { passed: 'ffn_one' },
        { any: [{ stars: { node: 'ffn_two', min: 2 } }, { passed_count: 1 }] },
      ],
    };
    expect(conditionReferences(condition)).toEqual(['ffn_one', 'ffn_two']);
    expect(validateCondition(condition, ids)).toBeNull();
  });
  it('rejects stale references, unbounded depth and empty groups before save', () => {
    expect(validateCondition({ passed: 'ffn_deleted' }, ids)).toBe('cond_node');
    expect(validateCondition({ all: [] }, ids)).toBe('cond_group');
    let nested = {};
    for (let index = 0; index < 9; index++) nested = { all: [nested] };
    expect(validateCondition(nested, ids)).toBe('cond_too_deep');
  });
  it('normalizes exact decimal input while rejecting excess precision and overflow', () => {
    expect(['1.200', ' 1.000 ', '0000', '.5', '1.', '0.001'].map(creditInput)).toEqual([
      '1.2',
      '1',
      '0',
      '0.5',
      '1',
      '0.001',
    ]);
    for (const bad of ['', '  ', '.', '-.2', '-1', '1.0001', '1e-3', '1,000', '1.2300'])
      expect(creditInput(bad)).toBeNull();
    expect(creditInput('170141183460469231731687303715884105.727')).toBe(
      '170141183460469231731687303715884105.727',
    );
    expect(creditInput('170141183460469231731687303715884105.728')).toBeNull();
  });
  it('uses canonical milli-credit strings', () => {
    for (const amount of ['0', '1', '1.2', '0.001', '1.234'])
      expect(validAmount(amount)).toBe(true);
    for (const amount of ['01', '-1', '1.000', '1.2340', '1e3', '0.0', ''])
      expect(validAmount(amount)).toBe(false);
  });
});
