import { describe, expect, it } from 'vitest';
import { parseDriverNumbers } from './driverNumbers';
import { mergeDriverSettings, type DriverInput } from './driverRevision';
import { newProfile, changeProvider, type ProfileSettings } from './driversApi';

const base: ProfileSettings = {
  ...newProfile().settings,
  driver_id: '6',
  revision: '1',
  provider: 'responses',
  base_url: 'https://one.invalid/v1',
  model: 'alpha',
  temperature: 0.7,
};
const input: DriverInput = { edits: {}, extra: '{}', keyEdited: false };

describe('assistant driver revision reconciliation', () => {
  it('retains incomplete edits, explicit zero and a cleared option without adopting stale metadata', () => {
    const saved = { ...base, timeout_seconds: 101, revision: '2', has_key: true };
    const merged = mergeDriverSettings(
      base,
      base,
      saved,
      { ...input, edits: { max_output_tokens: '0', temperature: '', top_p: '1e' } },
      [],
    );
    expect(merged.conflicts).toEqual([]);
    expect(merged.values).toMatchObject({ timeout_seconds: 101, has_key: true, revision: '2' });
    const view = parseDriverNumbers(merged.values, merged.edits);
    expect(view.raw('top_p')).toBe('1e');
    expect(view.invalid).toBe(true);
    expect(view.values.temperature).toBeUndefined();
    expect(view.values.max_output_tokens).toBe(0);
  });
  it('validates the merged window even if both edits are individually valid', () => {
    const local = { ...input, edits: { max_output_tokens: '8000' } };
    const saved = { ...base, revision: '2', context_window: 6000 };
    expect(parseDriverNumbers(saved, {}).invalid).toBe(false);
    expect(parseDriverNumbers(base, local.edits).invalid).toBe(false);
    const merged = mergeDriverSettings(base, base, saved, local, []);
    const view = parseDriverNumbers(merged.values, merged.edits);
    expect(view.raw('max_output_tokens')).toBe('8000');
    expect(view.errors.max_output_tokens).toEqual({ min: 0, max: 5999 });
  });
  it('requires a new endpoint and local model to be reviewed together, including on reread', () => {
    const saved = { ...base, base_url: 'https://two.invalid/v1', model: 'beta', revision: '2' };
    const local = { ...base, model: 'gamma' };
    const edit = { ...input, edits: { timeout_seconds: '100' } };
    const merged = mergeDriverSettings(base, local, saved, edit, []);
    expect(merged.values).toMatchObject({ base_url: base.base_url, model: 'gamma', revision: '2' });
    expect(merged.conflicts.map((x) => x.id)).toEqual(['driver_source']);
    const again = mergeDriverSettings(
      saved,
      merged.values,
      saved,
      { ...edit, edits: merged.edits },
      ['driver_source'],
    );
    expect(again.conflicts).toHaveLength(1);
    const picked = mergeDriverSettings(
      saved,
      merged.values,
      saved,
      { ...edit, edits: merged.edits },
      ['driver_source'],
      undefined,
      { id: 'driver_source', useSaved: true },
    );
    expect(picked.conflicts).toEqual([]);
    expect(picked.values).toEqual(saved);
    expect(picked.edits).toEqual({ timeout_seconds: '100' });
  });
  it('adopts an independent provider change without retaining the previous model options', () => {
    const next = { ...changeProvider(base, 'codex'), revision: '2', model: 'new' };
    const edit = { ...input, edits: { timeout_seconds: '130' } };
    const merged = mergeDriverSettings(base, base, next, edit, []);
    expect(merged.conflicts).toEqual([]);
    expect(merged.values).toEqual(next);
    expect(merged.edits).toEqual(edit.edits);
  });
  it('does not disclose a pending key or clear it when reviewing another field', () => {
    const next = { ...base, revision: '2', has_key: true, timeout_seconds: 86 };
    const edit = { ...input, keyEdited: true, edits: { timeout_seconds: '97' } };
    const merged = mergeDriverSettings(base, base, next, edit, []);
    const pending = merged.conflicts.map((x) => x.id);
    expect(pending).toEqual(['timeout_seconds', 'driver_source']);
    expect(merged.conflicts[1].keyEdited).toBe(true);
    expect(merged.conflicts[1].mine).not.toHaveProperty('has_key');
    const time = mergeDriverSettings(
      next,
      merged.values,
      next,
      { ...edit, edits: merged.edits },
      pending,
      undefined,
      { id: 'timeout_seconds', useSaved: true },
    );
    expect(time.clearKey).toBe(false);
    expect(time.conflicts.map((x) => x.id)).toEqual(['driver_source']);
    for (const useSaved of [true, false]) {
      const resolved = mergeDriverSettings(
        next,
        time.values,
        next,
        { ...edit, edits: time.edits },
        ['driver_source'],
        undefined,
        { id: 'driver_source', useSaved },
      );
      expect(resolved.conflicts).toEqual([]);
      expect(resolved.clearKey).toBe(useSaved);
    }
  });
  it('does not turn an unresolved model conflict into a local edit on a protocol switch', () => {
    const changed = changeProvider({ ...base, model: 'elsewhere' }, 'chat_completions');
    const merged = mergeDriverSettings(base, changed, base, input, ['model']);
    expect(merged.conflicts.map((x) => x.id)).toEqual(['driver_source']);
  });
});
