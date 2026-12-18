import { describe, expect, it } from 'vitest';
import type { Policy } from './api';
import { compareDrafts, editPolicy, readDraft } from './policyDraft';

const policy: Policy = {
  enabled: true,
  decay: {
    enabled: true,
    inactive_days: 40,
    interval_days: 5,
    assets: { general: { mode: 'percent', value: '125', floor: '15000' }, game: null },
  },
  protection: { enabled: false, inactive_days: null },
};
describe('Comparing inactivity policies from two tabs', () => {
  it('combines a new balance floor with a change of mode and amount without mixing units', () => {
    const base = editPolicy(policy),
      mine = editPolicy(policy),
      other = editPolicy(policy);
    mine.decay.assets.general = { mode: 'fixed', value: '12.345', floor: '15.00' };
    other.decay.assets.general!.floor = '18';
    const { differences, combined } = compareDrafts(base, mine, other);
    expect(differences.map((row) => [row.field, row.choice])).toEqual([
      ['general', 'mine'],
      ['generalFloor', 'current'],
    ]);
    expect(readDraft(combined, policy).value.decay.assets.general).toEqual({
      mode: 'fixed',
      value: '12345',
      floor: '18000',
    });
  });
  it('keeps the full rule together when another tab removes the currency', () => {
    const base = editPolicy(policy),
      mine = editPolicy(policy),
      other = editPolicy(policy);
    mine.decay.assets.general = null;
    other.decay.assets.general!.floor = '100';
    const { differences } = compareDrafts(base, mine, other);
    expect(differences).toHaveLength(1);
    expect(differences[0]).toMatchObject({ field: 'general', conflict: true, choice: undefined });
    expect(
      compareDrafts(base, mine, other, { general: 'mine' }).combined.decay.assets.general,
    ).toBeNull();
    expect(
      compareDrafts(base, mine, other, { general: 'current' }).combined.decay.assets.general,
    ).toEqual(other.decay.assets.general);
  });
  it('shows the decision for both a new amount and a different unit, independently of the floor', () => {
    const base = editPolicy(policy),
      mine = editPolicy(policy),
      other = editPolicy(policy);
    mine.decay.assets.general!.value = '5';
    other.decay.assets.general = { mode: 'fixed', value: '50', floor: '20' };
    expect(compareDrafts(base, mine, other).differences[0].conflict).toBe(true);
    const { combined } = compareDrafts(base, mine, other, { general: 'mine' });
    expect(readDraft(combined, policy).value.decay.assets.general).toEqual({
      mode: 'percent',
      value: '500',
      floor: '20000',
    });
  });
  it('does not promote an unfinished amount to zero when merging unrelated edits', () => {
    const base = editPolicy(policy),
      mine = editPolicy(policy),
      other = editPolicy(policy);
    mine.decay.assets.general!.value = '0.';
    other.decay.inactive_days = '88';
    const { combined } = compareDrafts(base, mine, other);
    expect(combined.decay.assets.general!.value).toBe('0.');
    expect(combined.decay.inactive_days).toBe('88');
    expect(readDraft(combined, policy).invalid).toBe(true);
  });
  it('recognizes unchanged amounts and days regardless of display precision', () => {
    const base = editPolicy(policy),
      mine = editPolicy(policy),
      other = editPolicy(policy);
    mine.decay.assets.general!.floor = '15.000';
    mine.decay.inactive_days = '040';
    other.decay.inactive_days = '45';
    const { differences, combined } = compareDrafts(base, mine, other);
    expect(differences.map((v) => v.field)).toEqual(['days']);
    expect(combined.decay.inactive_days).toBe('45');
  });
});
