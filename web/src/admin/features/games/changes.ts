// The games endpoint takes a complete revision. Merge edits at the leaves so an
// unrelated server change (including a read-only queue capacity) always survives.
type Leaf = string | number | boolean | string[];
export type Edit = {
  path: string;
  before: Leaf;
  after: Leaf;
  latest: Leaf;
  conflict: boolean;
};

function same(left: Leaf, right: Leaf): boolean {
  return (
    Object.is(left, right) ||
    (Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((v, i) => v === right[i]))
  );
}

export function editsFor<T extends object>(base: T, draft: T, authority: T = base) {
  const edits: Edit[] = [];
  const visit = (root: object, current: object, latest: object, prefix = '') => {
    for (const [name, after] of Object.entries(current)) {
      if (name === 'revision') continue;
      const before = root[name as keyof typeof root];
      const live = latest[name as keyof typeof latest];
      const path = prefix + name;
      if (typeof after === 'object' && !Array.isArray(after)) {
        visit(before, after, live, path + '.');
      } else if (!same(before, after)) {
        edits.push({
          path,
          before,
          after,
          latest: live,
          conflict: !same(before, live) && !same(after, live),
        });
      }
    }
  };
  visit(base, draft, authority);
  return edits;
}

export function applyEdits<T extends object>(target: T, changes: readonly Edit[]): T {
  const next = structuredClone(target);
  for (const change of changes) {
    const keys = change.path.split('.');
    const name = keys.pop()!;
    let group = next as Record<string, unknown>;
    for (const key of keys) group = group[key] as Record<string, unknown>;
    group[name] = change.after;
  }
  return next;
}

export function matches(search: string, terms: string[]) {
  const combined = terms.join(' ').toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((term) => combined.includes(term));
}
