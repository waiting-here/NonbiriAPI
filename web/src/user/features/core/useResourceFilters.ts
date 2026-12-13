import { useEffect, useLayoutEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { resourceNavigation } from '@shared/operations/resourceNavigation';
import {
  canonicalResourceFilters,
  resourceFilterFields,
  resourceFilterIdentity,
  type ResourceFilters,
  type ResourceListKind,
} from './resourceFilters';

export function useResourceFilters(
  kind: ResourceListKind,
  accountId: string,
  prefix = '',
  pageParam = 'page',
) {
  const client = useQueryClient();
  const location = useLocation();
  const [params, setParams] = useSearchState();
  const scope = `${resourceNavigation(client).epoch}:${accountId}`;
  const state = (location.state ?? {}) as Record<string, unknown>;
  const stale = state.resourceSession !== undefined && state.resourceSession !== scope;
  const raw: ResourceFilters = {};
  for (const field of resourceFilterFields[kind]) {
    const values = params.getAll(prefix + field);
    if (values.length === 1 && !stale) raw[field] = values[0];
  }
  let filters: ResourceFilters;
  try {
    filters = canonicalResourceFilters(kind, raw);
  } catch {
    filters = {};
  }
  const identity = resourceFilterIdentity(kind, filters);
  const canonical = new URLSearchParams(identity);
  const needsNormalization = resourceFilterFields[kind].some(
    (field) =>
      params.getAll(prefix + field).length > 1 ||
      (params.get(prefix + field) ?? '') !== (canonical.get(field) ?? ''),
  );
  useEffect(() => {
    if (
      !stale &&
      !needsNormalization &&
      (state.resourceSession === scope || (!identity && !params.has(pageParam)))
    )
      return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const field of resourceFilterFields[kind]) {
          next.delete(prefix + field);
          const value = canonical.get(field);
          if (value) next.set(prefix + field, value);
        }
        if (stale) next.set(pageParam, '1');
        return next;
      },
      {
        replace: true,
        state: { ...state, ...(stale ? { returnTo: undefined } : {}), resourceSession: scope },
      },
    );
  });
  const update = (value: ResourceFilters | ((current: ResourceFilters) => ResourceFilters)) => {
    setParams(
      (previous) => {
        const current: ResourceFilters = {};
        for (const field of resourceFilterFields[kind]) {
          const values = previous.getAll(prefix + field);
          if (values.length === 1 && !stale) current[field] = values[0];
        }
        const nextFilters = canonicalResourceFilters(
          kind,
          typeof value === 'function' ? value(current) : value,
        );
        const next = new URLSearchParams(previous);
        for (const field of resourceFilterFields[kind]) {
          next.delete(prefix + field);
          if (nextFilters[field]) next.set(prefix + field, nextFilters[field]);
        }
        next.set(pageParam, '1');
        return next;
      },
      { state: { ...state, resourceSession: scope } },
    );
  };
  return {
    kind,
    accountId,
    scope,
    filters,
    identity,
    update,
    clear: () => update({}),
    active: identity !== '',
  };
}

export type ResourceFilterControl = ReturnType<typeof useResourceFilters>;

/** Scroll positions remain in this session's memory and are erased on account changes. */
export function useResourceListScroll(accountId: string, ready: boolean, visible = true) {
  const client = useQueryClient();
  const location = useLocation();
  const nav = resourceNavigation(client);
  const search = new URLSearchParams(location.search);
  search.sort();
  const epoch = nav.epoch;
  const key = `${epoch}:${accountId}:${location.pathname}?${search.toString()}`;
  // A pending page can still be displaying its neighbour's rows. Only remember
  // positions after this page has shown its own rows at least once.
  const position = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const remember = () => {
      if (position.current !== null) position.current = window.scrollY;
    };
    window.addEventListener('scroll', remember, { passive: true });
    return () => {
      window.removeEventListener('scroll', remember);
      if (position.current !== null && nav.epoch === epoch) nav.scroll.set(key, position.current);
      position.current = null;
    };
  }, [epoch, key, nav, visible]);
  useLayoutEffect(() => {
    // Restore before paint so a later frame cannot undo the reader's first scroll.
    if (!visible || !ready || position.current !== null) return;
    const saved = nav.scroll.get(key);
    if (saved !== undefined) window.scrollTo({ top: saved, behavior: 'instant' });
    position.current = window.scrollY;
  }, [key, nav, ready, visible]);
}
