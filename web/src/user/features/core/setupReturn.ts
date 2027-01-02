import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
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

interface OpenPreflight {
  owner: string | undefined;
  entry: string;
  name: string;
  types: readonly ModelType[];
  type?: ModelType;
  resumed?: boolean;
}

// The catalog and the personal directory can stay mounted across navigation.
// Only a return from debugging should reopen a preflight in a new visit.
export function usePreflightAction(accountId: string | undefined, enabled = true) {
  const { key: entry } = useLocation();
  const { saved, remember, clear } = useSetupReturn(accountId, 'preflight');
  const [target, setTarget] = useState<OpenPreflight | undefined>(() =>
    enabled && saved ? { ...saved, owner: accountId, entry, resumed: true } : undefined,
  );
  const button = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (target && (!enabled || target.owner !== accountId || target.entry !== entry)) {
    setTarget(undefined);
  }
  function trigger(name: string, types: readonly ModelType[], type?: ModelType) {
    return {
      ref: target?.name === name ? button : undefined,
      onClick() {
        triggerRef.current = null;
        setTarget({ owner: accountId, entry, name, types, type });
      },
    };
  }
  return {
    trigger,
    sheet: {
      accountId,
      open: Boolean(target),
      modelName: target?.name ?? null,
      modelTypes: target?.types,
      initialType: target?.type,
      resumeCurl: target?.resumed,
      remember,
      triggerRef,
      onClose() {
        // Only a dismissal returns focus. History changes use the new page's focus.
        triggerRef.current = button.current;
        setTarget(undefined);
        clear();
      },
    },
  };
}

export function debugTarget(name: string, type: ModelType) {
  return '/debug?model=' + encodeURIComponent(name) + '&model_type=' + encodeURIComponent(type);
}
