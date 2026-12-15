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
  const filters: ResourceFilters = {};
  const raw: ResourceFilters = {};
  const errors: Partial<Record<keyof ResourceFilters, 'repeated' | 'invalid'>> = {};
  const fields = resourceFilterFields[kind];
  for (const field of fields) {
    if (stale) break;
    const values = params.getAll(prefix + field);
    if (values.length > 1) {
      errors[field] = 'repeated';
      continue;
    }
    if (!values[0]) continue;
    raw[field] = values[0];
    try {
      Object.assign(filters, canonicalResourceFilters(kind, { [field]: values[0] }));
    } catch {
      errors[field] = 'invalid';
    }
  }
  const blocked = Object.keys(errors).length > 0;
  const identity = resourceFilterIdentity(kind, filters);
  const needsNormalization = fields.some(
    (field) => !errors[field] && (params.get(prefix + field) ?? '') !== (filters[field] ?? ''),
  );
  useEffect(() => {
    if (
      !stale &&
      !needsNormalization &&
      (state.resourceSession === scope || (!identity && !blocked && !params.has(pageParam)))
    )
      return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const field of fields) {
          if (errors[field]) continue;
          if (filters[field]) next.set(prefix + field, filters[field]);
          else next.delete(prefix + field);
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
  // Only edit fields the user chose. An unrelated select change cannot discard
  // a malformed field or promote incomplete conditions to a real query.
  const update = (patch: ResourceFilters, clearAll = false) => {
    const cleaned = canonicalResourceFilters(kind, patch);
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const field of fields) {
          if (!clearAll && !stale && !Object.hasOwn(patch, field)) continue;
          const value = cleaned[field];
          if (value) next.set(prefix + field, value);
          else next.delete(prefix + field);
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
    errors,
    blocked,
    raw,
    textIdentity: JSON.stringify([scope, kind, raw.q, errors.q, raw.provider, errors.provider]),
    identity,
    update,
    clear: () => update({}, true),
    active: blocked || identity !== '',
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
