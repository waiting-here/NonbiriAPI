import { fundOperation } from '../creditfund/receipt';
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchAdminClock } from '@shared/time';
import { useLocation } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { assets, type AuditFilter, type View } from './api';
import { publicDrill } from './copy';
import { day, preset, type Period } from './flow';
import type { Focus } from './Drivers';

const defaultFocus: Focus = { channel: '', basis: 'circulation', sort: 'impact' };

interface Change {
  view?: View;
  period?: Period | null;
  focus?: Focus;
  replace?: boolean;
}

export function useAuditAddress(account: string | undefined) {
  const [params, setParams] = useSearchState();
  const location = useLocation();
  const state =
    account && location.state?.audit?.account === account ? location.state.audit : undefined;
  const focus: Focus = state?.focus ?? defaultFocus;
  const one = (key: string) => (params.getAll(key).length === 1 ? params.get(key) : null);
  const rawView = one('view');
  const view: View = rawView === 'channels' || rawView === 'operations' ? rawView : 'series';
  const asset = assets.find((a) => a === one('asset'));
  const parseTime = (key: string) => {
    const raw = one(key);
    if (!raw || !/^\d{1,12}$/.test(raw)) return null;
    const stamp = Number(raw);
    return stamp <= 253402300799 ? stamp : null;
  };
  const from = parseTime('from'),
    to = parseTime('to');
  const explicit = params.has('from') || params.has('to');
  const valid = from !== null && to !== null && to > from && to - from <= 366 * day;
  const interval = one('bucket');
  const needsDays = valid && to - from > 31 * day;
  const bucket = interval === 'day' || needsDays ? 'day' : 'hour';
  const channel = one('channel');
  // Older funding links identified loans by channel only.
  const kind = channel === 'loan' && !params.has('kind') ? 'activity_loan' : one('kind');
  const operating = params.has('kind') || params.has('channel');
  const linked = kind && channel && publicDrill(kind, channel) ? { kind, channel } : undefined;
  const invalid = {
    view: params.has('view') && view !== rawView,
    asset: params.has('asset') && !asset,
    range: explicit && !valid,
    bucket: params.has('bucket') && bucket !== interval,
    business: operating && !linked,
  };
  const rejected = Object.values(invalid).some(Boolean);
  // Pin an entry without dates to its first server reading in this history
  // entry. Back, paging and automatic retries must not move the report.
  const at = state?.at;
  const pinned = Number.isSafeInteger(at) && at >= 0 && at < 253402300799;
  const needsClock = !explicit && !pinned && !rejected;
  const clock = useQuery({
    queryKey: ['admin', account, 'audit-clock', location.key],
    enabled: !!account && needsClock,
    queryFn: ({ signal }) => fetchAdminClock(signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (!needsClock || !account || !clock.data || clock.isFetching || clock.error) return;
    const instant = Math.floor(clock.data.nowMs / 1000);
    setParams(params, {
      replace: true,
      state: { ...location.state, audit: { ...state, account, at: instant, period: 1 } },
    });
  }, [
    needsClock,
    account,
    clock.data,
    clock.isFetching,
    clock.error,
    setParams,
    params,
    location.state,
    state,
  ]);
  const initial = pinned ? preset(1, at, 0) : null;
  const filter: AuditFilter = {
    asset: asset ?? 'general',
    bucket,
    from: valid ? from : (initial?.from ?? 0),
    to: valid ? to : (initial?.to ?? 0),
    ...(operating ? linked : state?.drill),
  };
  const period: Period | null = state?.period ?? null;
  const repair = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        for (const [name, value] of Object.entries(changes)) {
          if (value === null) prev.delete(name);
          else prev.set(name, value);
        }
        return prev;
      },
      {
        replace: true,
        state: {
          ...location.state,
          audit: {
            account,
            ...(!operating && state?.drill ? { drill: state.drill } : {}),
            ...(!explicit && pinned ? { at, period } : {}),
          },
        },
      },
    );

  function update(next: AuditFilter, change: Change = {}) {
    const linkable = !!next.kind && !!next.channel && publicDrill(next.kind, next.channel);
    const privateDrill =
      next.kind && next.channel && !linkable
        ? { kind: next.kind, channel: next.channel }
        : undefined;
    setParams(
      (previous) => {
        previous.set('view', change.view ?? view);
        for (const key of ['asset', 'bucket', 'from', 'to'] as const)
          previous.set(key, String(next[key]));
        previous.delete('kind');
        previous.delete('channel');
        if (linkable) {
          previous.set('kind', next.kind!);
          previous.set('channel', next.channel!);
        }
        return previous;
      },
      {
        replace: change.replace,
        state: {
          ...location.state,
          audit: {
            account,
            period: change.period === undefined ? period : change.period,
            focus: change.focus ?? focus,
            drill: privateDrill,
          },
        },
      },
    );
  }
  // Opening the business breakdown from a single operation must also
  // restore its siblings. A release alone can look like fresh income.
  const allOperations = { ...filter, kind: undefined, channel: undefined };
  const inspect = (from: number, to: number) =>
    update(
      { ...allOperations, from, to, bucket: 'hour' },
      { view: 'channels', period: null, focus: { ...defaultFocus, channel: filter.channel ?? '' } },
    );
  const open = (next: Focus, assetOverride = filter.asset) =>
    update({ ...allOperations, asset: assetOverride }, { view: 'channels', focus: next });
  const compare = () => open({ ...focus, channel: '', single: false });
  const adjust = (next: Focus) => update(allOperations, { focus: next, replace: true });
  const clear = () => update(allOperations, { focus: defaultFocus });
  const switchView = (next: View) =>
    next === 'channels' && filter.channel
      ? open({ ...focus, channel: filter.channel })
      : update(filter, { view: next });
  const operation = filter.channel === 'treasury' ? fundOperation(state?.operation) : undefined;
  return {
    filter,
    period,
    focus,
    view,
    update,
    open,
    compare,
    adjust,
    inspect,
    clear,
    switchView,
    operation,
    needsClock,
    clock,
    rejected,
    invalid,
    repair,
    from,
    to,
  };
}
