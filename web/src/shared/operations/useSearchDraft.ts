import { useState } from 'react';

/** Follow an applied search on back/forward, keeping drafts on unrelated page changes. */
export function useSearchDraft(applied: string) {
  const [draft, setDraft] = useState({ applied, value: applied });
  if (draft.applied !== applied) setDraft({ applied, value: applied });
  return [draft.value, (value: string) => setDraft({ applied, value })] as const;
}
