import { useState } from 'react';

/** Empty fields can be cleared. Repeated fields need an explicit choice. */
export function singleFilter(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length > 1 ? null : (values[0] ?? '');
}

/** Follow an applied search on back/forward, keeping drafts on unrelated page changes. */
export function useSearchDraft(applied: string | null) {
  const [draft, setDraft] = useState({ applied, value: applied ?? '' });
  if (draft.applied !== applied) setDraft({ applied, value: applied ?? '' });
  return [draft.value, (value: string) => setDraft({ applied, value })] as const;
}
