import { describe, expect, it } from 'vitest';
import { editTimeDraft, rezoneSiteTimeDraft } from '@shared/time';
import { priceDraft } from './priceDraft';
import { applySavedFields, mergePriceEdits } from './priceRevision';

const initial = () => ({
  ...priceDraft(),
  name: 'My prices',
  description: 'Original',
  enabled: true,
  discountEnabled: true,
  discountPercent: '80',
});
describe('price revision decisions', () => {
  it('does not turn an unsaved inactive penalty into a conflict with a new price', () => {
    const base = initial();
    const local = {
      ...base,
      description: 'New text',
      penaltyEnabled: false,
      penaltyThreshold: '500',
      penaltyFine: '20',
    };
    const saved = { ...base, requestUser: '35' };
    const result = mergePriceEdits(base, local, saved);
    expect(result.changes.map((c) => c.conflict)).toEqual([false]);
    expect(result.draft.requestUser).toBe('35');
    expect(result.draft.description).toBe('New text');
  });
  it('distinguishes equivalent amounts from unfinished prices in two editors', () => {
    const base = { ...initial(), requestUser: '0.1', tokenReserveCredits: '1' };
    const saved = { ...base, requestUser: '2.75' };
    const local = { ...base, requestUser: '0.100', tokenReserveCredits: '1.00' };
    const update = mergePriceEdits(base, local, saved);
    expect(update.changes.map((c) => c.conflict)).toEqual([false]);
    expect(update.draft.requestUser).toBe('2.75');
    expect(mergePriceEdits(base, { ...local, requestUser: '2.750' }, saved).changes).toHaveLength(
      0,
    );
    expect(mergePriceEdits(base, { ...local, requestUser: '0.' }, saved).changes[0].conflict).toBe(
      true,
    );
  });

  it('adopts independent changes but keeps ambiguous settings as a unit', () => {
    const base = initial();
    const local = { ...base, description: 'On this page', discountPercent: '0', requestUser: '20' };
    const saved = {
      ...base,
      name: 'New',
      enabled: false,
      requestDonor: '12',
      recurringDiscount: { ...base.recurringDiscount, enabled: true, default_percent: 42 },
    };
    const { draft, changes } = mergePriceEdits(base, local, saved);
    expect(draft).toMatchObject({ ...local, name: 'New', enabled: false });
    const conflicts = changes.filter((c) => c.conflict);
    expect(conflicts).toHaveLength(2);
    expect(
      applySavedFields(
        draft,
        conflicts.find((c) => c.fields.includes('requestDonor'))!,
      ),
    ).toMatchObject({
      requestDonor: '12',
      requestUser: '0',
      discountPercent: '0',
      description: 'On this page',
    });
    const chooseSaved = applySavedFields(
      draft,
      conflicts.find((c) => c.fields.includes('discountPercent'))!,
    );
    expect(chooseSaved).toMatchObject({
      discountPercent: '80',
      recurringDiscount: saved.recurringDiscount,
      requestUser: '20',
    });
  });
  it('retains unresolved decisions across subsequent revisions, then accepts convergence', () => {
    const base = initial();
    const local = { ...base, discountPercent: '0' };
    const remote = { ...base, discountPercent: '42' };
    const first = mergePriceEdits(base, local, remote);
    const another = { ...remote, name: 'Latest' };
    const next = mergePriceEdits(remote, first.draft, another, first.changes);
    expect(next.changes.filter((c) => c.conflict)).toMatchObject([
      { before: base, saved: another },
    ]);
    expect(next.draft).toMatchObject({ name: 'Latest', discountPercent: '0' });
    const same = { ...another, discountPercent: '00' };
    expect(mergePriceEdits(another, next.draft, same, next.changes).changes).toEqual([]);
  });
  it('ignores zone hydration and padded integers but preserves an unfinished edit', () => {
    const base = initial();
    const local = {
      ...base,
      discountPercent: '080',
      discountStart: rezoneSiteTimeDraft(base.discountStart, 330),
    };
    const saved = { ...base, discountPercent: '42' };
    const hydrated = mergePriceEdits(base, local, saved);
    expect(hydrated.draft.discountPercent).toBe('42');
    expect(hydrated.changes[0]?.conflict).toBe(false);
    const edit = { ...local, discountStart: editTimeDraft(local.discountStart, '', true) };
    const pending = mergePriceEdits(base, edit, saved);
    expect(pending.changes[0]?.conflict).toBe(true);
    expect(pending.draft.discountStart.invalidInput).toBe(true);
  });
});
