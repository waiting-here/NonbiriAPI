import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import type { ModelType } from '@shared/modelTypes';

type Selection = { name: string; types: readonly ModelType[]; type: ModelType };

// A return belongs to one account and one history entry. The caller key and the
// example body never go into router state, the URL, or browser storage.
export function useSetupReturn(accountId: string | undefined, source: 'preflight' | 'keys') {
  const client = useQueryClient();
  const location = useLocation();
  const navigation = useNavigationType();
  const key = ['user', 'setup-return', accountId, source, location.key];
  const [visit, setVisit] = useState(() =>
    accountId && navigation === 'POP'
      ? { owner: accountId, entry: location.key, saved: client.getQueryData<Selection>(key) }
      : undefined,
  );
  const saved =
    visit && visit.owner === accountId && visit.entry === location.key ? visit.saved : undefined;
  function clear() {
    client.removeQueries({ queryKey: key, exact: true });
    setVisit(undefined);
  }
  function remember(selection: Selection) {
    if (accountId) client.setQueryData(key, selection);
  }
  return { saved, clear, remember };
}

export function debugTarget(name: string, type: ModelType) {
  return '/debug?model=' + encodeURIComponent(name) + '&model_type=' + encodeURIComponent(type);
}
