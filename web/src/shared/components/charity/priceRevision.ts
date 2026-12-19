import { comparablePriceDraft, priceDraft, type PriceDraft } from './priceDraft';

export interface RevisionChange<D extends PriceDraft> {
  fields: readonly (keyof D)[];
  before: D;
  saved: D;
  conflict: boolean;
}

// Keep all rates and reserves for a pricing mode together. A fixed discount
// takes precedence over a recurring one, so compare their windows as one unit.
const discounts = [
  'discountEnabled',
  'discountPercent',
  'discountStart',
  'discountEnd',
  'recurringDiscount',
] as const;
const prices: (keyof PriceDraft)[] = [
  'mode',
  ...(Object.keys(priceDraft()) as (keyof PriceDraft)[]).filter(
    (key) => key !== 'mode' && !discounts.some((field) => field === key),
  ),
];

export function applySavedFields<D extends PriceDraft>(draft: D, change: RevisionChange<D>): D {
  const result = { ...draft };
  for (const field of change.fields) result[field] = change.saved[field];
  return result;
}

export function mergePriceEdits<D extends PriceDraft>(
  previous: D,
  local: D,
  saved: D,
  pending: readonly RevisionChange<D>[] = [],
  options: {
    related?: readonly (readonly (keyof D)[])[];
    normalize?: (draft: D) => D;
  } = {},
) {
  const groups: (readonly (keyof D)[])[] = [prices, discounts, ...(options.related ?? [])];
  const comparable = (draft: D) => comparablePriceDraft(options.normalize?.(draft) ?? draft);
  const covered = new Set(groups.flat());
  for (const field of Object.keys(previous) as (keyof D)[]) {
    if (!covered.has(field)) groups.push([field]);
  }

  let draft = local;
  const changes: RevisionChange<D>[] = [];
  const mine = comparable(local);
  const latest = comparable(saved);
  const base = comparable(previous);
  for (const fields of groups) {
    const unresolved = pending.find((change) => change.conflict && change.fields[0] === fields[0]);
    const before = unresolved?.before ?? previous;
    const original = unresolved ? comparable(before) : base;
    const compare = (source: typeof mine) => JSON.stringify(fields.map((field) => source[field]));
    const current = compare(latest);
    const old = compare(original);
    const edited = compare(mine);
    if (current === edited || current === old) continue;
    const change = { fields, before, saved, conflict: old !== edited };
    if (!change.conflict) draft = applySavedFields(draft, change);
    changes.push(change);
  }
  return { draft, changes };
}
