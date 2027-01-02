import { useCallback, useState } from 'react';
import { useNavigationType } from 'react-router';
import { pendingFilterValues, useSearchEntry } from './useSearchState';

/** Empty fields can be cleared. Repeated fields need an explicit choice. */
export function singleFilter(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length > 1 ? null : (values[0] ?? '');
}

interface SearchDraft {
  applied: string | null;
  scope: string;
  edited?: boolean;
  value: string;
  afterSubmit?: { from: string; submitted: string | null };
}

/** Follow history, but don't overwrite text typed after the last search was submitted. */
export function useSearchDraft(applied: string | null, name = 'q', scope = '') {
  const navigation = useNavigationType();
  const [draft, setDraft] = useState<SearchDraft>({ applied, scope, value: applied ?? '' });
  const location = useSearchEntry((attempted, actual) => {
    const next = attempted.getAll(name);
    const previous = actual.getAll(name);
    if (next.length !== previous.length || next.some((value, i) => value !== previous[i])) {
      setDraft({ applied, scope, value: applied ?? '' });
    }
  });
  const after = draft.afterSubmit;
  if (draft.scope !== scope) {
    setDraft({ applied, scope, value: applied ?? '' });
  } else if (draft.applied !== applied || (after && after.from !== location.key)) {
    const newer =
      after && after.from !== location.key && navigation !== 'POP' && after.submitted === applied;
    setDraft({
      applied,
      scope,
      value: newer ? draft.value : (applied ?? ''),
      edited: Boolean(newer),
    });
  }
  const edit = useCallback(
    (value: string) => {
      // Read on input, before the router commits. Only this field matters:
      // another control can update pagination during the same transition.
      const values = pendingFilterValues(location, name);
      const submitted = values && (values.length > 1 ? null : (values[0] ?? ''));
      setDraft({
        applied,
        scope,
        edited: true,
        value,
        afterSubmit:
          submitted !== undefined && submitted !== applied
            ? { from: location.key, submitted }
            : undefined,
      });
    },
    [location, name, applied, scope],
  );
  // An untouched repeated parameter and an explicit empty edit both display ''.
  return [draft.value, edit, Boolean(draft.edited)] as const;
}
