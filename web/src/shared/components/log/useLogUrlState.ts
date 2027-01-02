import { hasOwn } from '../../utils/hasOwn';
import { useLocation } from 'react-router';
import { useCallback, useEffect, useMemo } from 'react';
import { useSearchState } from '@shared/operations/useSearchState';
import { LOG_FILTER_KEYS, logFilterIssue, logFilterText, type LogRole } from './data';
import { ATTEMPT_SEQ_PARAM } from './managementFailures';

// Public controls can be shared. Private filters remain scoped to this role and
// account in the history entry, including filters in links saved on older versions.
const privateFields = new Set(['endpoint_base_url', 'upstream_model', 'model', 'error_code']);

export const relativeLogSeconds = { '15m': 900, '1h': 3600, '24h': 86400, '7d': 604800 } as const;
export type RelativeLogRange = keyof typeof relativeLogSeconds;
export interface LogUrlState {
  range?: RelativeLogRange;
  page: number;
  pageSize: number;
  /** Fields to repair before the list can run. A repeated field has no unambiguous draft. */
  rejected?: Record<string, string>;
  filters: Record<string, string>;
  /** Inclusive lower time bound in unix seconds; undefined when unset. */
  fromUnix?: number;
  /** Exclusive upper time bound in unix seconds; undefined when unset. */
  toUnix?: number;
}

interface LogPatchOptions {
  clearDetail?: boolean;
  replace?: boolean;
  keepFilters?: readonly string[];
}

function parsePositiveInt(raw: string | null): number | undefined {
  if (raw === null || !/^(0|[1-9][0-9]{0,11})$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= 253_402_300_799 ? value : undefined;
}

export function isLogTimeParam(name: string) {
  return name === 'from' || name === 'to' || name === 'range';
}

function parseState(params: URLSearchParams, role: LogRole, defaultPageSize: number): LogUrlState {
  const filters: Record<string, string> = {};
  const rejected: Record<string, string> = {};
  for (const name of LOG_FILTER_KEYS[role]) {
    if (name === 'from' || name === 'to') continue;
    const values = params.getAll(name);
    if (!values.length) continue;
    const raw = values.length === 1 ? values[0] : '';
    const value = logFilterText(name, raw);
    if (!value || logFilterIssue(name, value, role)) rejected[name] = raw;
    else filters[name] = value;
  }
  const page = parsePositiveInt(params.get('page')) ?? 1;
  const pageSize = parsePositiveInt(params.get('page_size')) ?? defaultPageSize;
  function timeBound(key: 'from' | 'to') {
    const values = params.getAll(key);
    if (!values.length || (values.length === 1 && values[0] === '')) return;
    const value = values.length === 1 ? parsePositiveInt(values[0]) : undefined;
    if (value === undefined) rejected[key] = '';
    return value;
  }
  const from = timeBound('from'),
    to = timeBound('to');
  const rawRange = params.getAll('range');
  const range =
    rawRange.length === 1 &&
    hasOwn(relativeLogSeconds, rawRange[0]) &&
    from === undefined &&
    to === undefined
      ? (rawRange[0] as RelativeLogRange)
      : undefined;
  if (rawRange.length && !range) rejected.range = '';
  const reversed = from !== undefined && to !== undefined && from >= to;
  if (reversed) {
    rejected.from = String(from);
    rejected.to = String(to);
  }
  return {
    page: Math.max(1, page),
    pageSize: Math.min(100, Math.max(1, pageSize)),
    filters,
    ...(Object.keys(rejected).length && { rejected }),
    ...(range && { range }),
    fromUnix: reversed ? undefined : from,
    toUnix: reversed ? undefined : to,
  };
}

/**
 * Two-way binding between log list state and the URL query string. `patch`
 * merges partial changes into the current state and rewrites the query string
 * while preserving unrelated query parameters and browser history.
 */
export function useLogUrlState(
  role: LogRole,
  defaultPageSize: number,
  scopeKey = '',
): {
  state: LogUrlState;
  patch: (partial: Partial<LogUrlState>, options?: LogPatchOptions) => void;
} {
  const [searchParams, setSearchParams] = useSearchState();
  const location = useLocation();
  const state = useMemo(() => {
    const source = new URLSearchParams(searchParams);
    const saved = location.state?.logPrivate;
    if (
      scopeKey &&
      saved?.scope === scopeKey &&
      saved.filters &&
      typeof saved.filters === 'object'
    ) {
      for (const [key, value] of Object.entries(saved.filters)) {
        if (privateFields.has(key) && !source.has(key) && typeof value === 'string')
          source.set(key, value);
      }
    }
    return parseState(source, role, defaultPageSize);
  }, [searchParams, role, defaultPageSize, location.state, scopeKey]);

  useEffect(() => {
    if (!scopeKey || !Array.from(privateFields).some((key) => searchParams.has(key))) return;
    const filters = Object.fromEntries(
      Object.entries({ ...state.filters, ...state.rejected }).filter(([key]) =>
        privateFields.has(key),
      ),
    );
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const key of privateFields) next.delete(key);
        return next;
      },
      { replace: true, state: { ...location.state, logPrivate: { scope: scopeKey, filters } } },
    );
  }, [scopeKey, searchParams, state.filters, state.rejected, setSearchParams, location.state]);

  const patch = useCallback(
    (partial: Partial<LogUrlState>, options?: LogPatchOptions) => {
      const localFilters = Object.fromEntries(
        Object.entries(partial.filters ?? state.filters).filter(
          ([key]) => scopeKey && privateFields.has(key),
        ),
      );
      for (const name of options?.keepFilters ?? []) {
        if (privateFields.has(name) && state.rejected?.[name] !== undefined)
          localFilters[name] = state.rejected[name];
      }
      setSearchParams(
        (prev) => {
          const next = { ...parseState(prev, role, defaultPageSize), ...partial };
          const params = new URLSearchParams(prev);
          for (const name of LOG_FILTER_KEYS[role]) {
            if (name === 'from' || name === 'to') continue;
            if (options?.keepFilters?.includes(name)) continue;
            params.delete(name);
            const value = next.filters?.[name];
            if (value && (!scopeKey || !privateFields.has(name))) params.set(name, value);
          }
          if (!options?.keepFilters?.some(isLogTimeParam)) {
            params.delete('range');
            if (next.range && next.fromUnix === undefined && next.toUnix === undefined)
              params.set('range', next.range);
            params.delete('from');
            if (next.fromUnix !== undefined && next.fromUnix >= 0) {
              params.set('from', String(next.fromUnix));
            }
            params.delete('to');
            if (next.toUnix !== undefined && next.toUnix >= 0) {
              params.set('to', String(next.toUnix));
            }
          }
          if (partial.page !== undefined) {
            params.delete('page');
            params.set('page', String(next.page));
          }
          if (partial.pageSize !== undefined) {
            params.delete('page_size');
            params.set('page_size', String(next.pageSize));
          }
          if (options?.clearDetail) {
            params.delete('request_id');
            params.delete('attempt_page');
            params.delete('attempt_page_size');
            params.delete(ATTEMPT_SEQ_PARAM);
          }
          return params;
        },
        {
          replace: options?.replace ?? false,
          ...(scopeKey
            ? {
                state: {
                  ...location.state,
                  logPrivate: { scope: scopeKey, filters: localFilters },
                },
              }
            : {}),
        },
      );
    },
    [
      setSearchParams,
      role,
      defaultPageSize,
      state.filters,
      state.rejected,
      scopeKey,
      location.state,
    ],
  );

  return { state, patch };
}
