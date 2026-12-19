import { createContext, useContext, useState, type Dispatch, type SetStateAction } from 'react';

type Entry = { raw: string; parsed: number };
export type NumberDrafts = Record<string, Entry>;

// Game panels unmount when closed. Keep incomplete numbers with their draft
// instead of trying to reconstruct the input from a failed conversion.
export const NumberDraftContext = createContext<
  [NumberDrafts, Dispatch<SetStateAction<NumberDrafts>>] | null
>(null);

export function useNumberDraft(name?: string) {
  const shared = useContext(NumberDraftContext);
  const [local, setLocal] = useState<Entry>();
  if (!shared || !name) return [local, setLocal] as const;
  const [entries, setEntries] = shared;
  return [
    entries[name],
    (entry: Entry) => setEntries((previous) => ({ ...previous, [name]: entry })),
  ] as const;
}
