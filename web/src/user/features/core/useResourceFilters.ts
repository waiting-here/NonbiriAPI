import { hasOwn } from '@shared/utils/hasOwn';
import { useEffect, useLayoutEffect, useRef, useTransition } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigationType } from 'react-router';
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
  const [changing, startChange] = useTransition();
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
    startChange(() => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          for (const field of fields) {
            if (!clearAll && !stale && !hasOwn(patch, field)) continue;
            const value = cleaned[field];
            if (value) next.set(prefix + field, value);
            else next.delete(prefix + field);
          }
          next.set(pageParam, '1');
          return next;
        },
        { state: { ...state, resourceSession: scope } },
      );
    });
  };
  return {
    kind,
    accountId,
    scope,
    filters,
    errors,
    blocked,
    raw,
    prefix,
    changing,
    textIdentity: JSON.stringify([scope, kind, prefix]),
    identity,
    update,
    clear: () => update({}, true),
    active: blocked || identity !== '',
  };
}

export type ResourceFilterControl = ReturnType<typeof useResourceFilters>;

// Retain recent visits and the latest position for a direct return from detail.
// Keep the cache bounded even when each search or page has a different URL.
function rememberPosition(positions: Map<string, number>, key: string, top: number) {
  positions.delete(key);
  positions.set(key, top);
  if (positions.size > 256) {
    const oldest = positions.keys().next().value;
    if (oldest !== undefined) positions.delete(oldest);
  }
}

/** Scroll positions remain in this session's memory and are erased on account changes. */
export function useResourceListScroll(accountId: string, ready: boolean, visible = true) {
  const client = useQueryClient();
  const location = useLocation();
  const navigation = useNavigationType();
  const nav = resourceNavigation(client);
  const search = new URLSearchParams(location.search);
  search.sort();
  const epoch = nav.epoch;
  const key = `${epoch}:${accountId}:${location.pathname}?${search.toString()}`;
  const entry = `history:${location.key}:${key}`;
  const active = useRef<{ entry: string; restore: number | undefined; top: number | null } | null>(
    null,
  );
  useLayoutEffect(() => {
    if (!visible) {
      active.current = null;
      return;
    }
    if (active.current?.entry !== entry) {
      // Back and Forward return to a particular visit. The detail's return link
      // can have a new history key. A page turn within this list owns its position.
      const restore =
        (navigation === 'POP' ? nav.scroll.get(entry) : undefined) ??
        (!active.current ? nav.scroll.get(key) : undefined);
      active.current = { entry, restore, top: null };
    }
    const visit = active.current;
    const remember = () => {
      if (visit.top !== null) visit.top = window.scrollY;
    };
    window.addEventListener('scroll', remember, { passive: true });
    return () => {
      window.removeEventListener('scroll', remember);
      if (visit.top !== null && nav.epoch === epoch) {
        rememberPosition(nav.scroll, key, visit.top);
        rememberPosition(nav.scroll, entry, visit.top);
      }
    };
  }, [entry, epoch, key, nav, navigation, visible]);
  useLayoutEffect(() => {
    const visit = active.current;
    if (!visit || visit.top !== null) return;
    if (!ready) {
      // While old rows or a placeholder are visible, the reader may start a
      // new search or scroll away. Never yank that interaction off screen.
      if (visit.restore === undefined) return;
      const cancel = () => {
        visit.restore = undefined;
      };
      window.addEventListener('pointerdown', cancel, true);
      window.addEventListener('keydown', cancel, true);
      window.addEventListener('input', cancel, true);
      window.addEventListener('wheel', cancel, { capture: true, passive: true });
      return () => {
        window.removeEventListener('pointerdown', cancel, true);
        window.removeEventListener('keydown', cancel, true);
        window.removeEventListener('input', cancel, true);
        window.removeEventListener('wheel', cancel, true);
      };
    }
    if (visit.restore !== undefined) window.scrollTo({ top: visit.restore, behavior: 'instant' });
    visit.top = window.scrollY;
  }, [entry, ready, visible]);
}
