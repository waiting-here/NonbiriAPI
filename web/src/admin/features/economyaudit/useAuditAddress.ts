import { useState } from 'react';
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
  const [initial] = useState(() => {
    const at = location.state?.audit?.at;
    return preset(
      1,
      Number.isSafeInteger(at) && at >= 0 && at < 253402214400 ? at : Math.floor(Date.now() / 1000),
      0,
    );
  });
  const one = (key: string) => (params.getAll(key).length === 1 ? params.get(key) : null);
  const rawView = one('view');
  const view: View = rawView === 'channels' || rawView === 'operations' ? rawView : 'series';
  const asset = assets.find((a) => a === one('asset')) ?? 'general';
  const [from, to] = ['from', 'to'].map((k) => {
    const value = one(k);
    return value && /^\d{1,12}$/.test(value) ? Number(value) : NaN;
  });
  const valid = from >= 0 && to > from && to <= 253402300799 && to - from <= 366 * day;
  const bucket = one('bucket') === 'day' || (valid && to - from > 31 * day) ? 'day' : 'hour';
  const state =
    account && location.state?.audit?.account === account ? location.state.audit : undefined;
  const focus: Focus = state?.focus ?? defaultFocus;
  const kind = one('kind'),
    channel = one('channel');
  const drill = kind && channel && publicDrill(kind, channel) ? { kind, channel } : state?.drill;
  const filter: AuditFilter = {
    asset,
    bucket,
    from: valid ? from : initial.from,
    to: valid ? to : initial.to,
    ...drill,
  };
  const period: Period | null = valid ? (state?.period ?? null) : 1;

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
  const open = (next: Focus, assetOverride = asset) =>
    update({ ...allOperations, asset: assetOverride }, { view: 'channels', focus: next });
  const compare = () => open({ ...focus, channel: '', single: false });
  const adjust = (next: Focus) => update(allOperations, { focus: next, replace: true });
  const clear = () => update(allOperations, { focus: defaultFocus });
  const switchView = (next: View) =>
    next === 'channels' && filter.channel
      ? open({ ...focus, channel: filter.channel })
      : update(filter, { view: next });
  const operation: string | undefined =
    filter.channel === 'treasury' &&
    typeof state?.operation === 'string' &&
    /^op_[A-Za-z0-9_-]{21}[AQgw]$/.test(state.operation)
      ? state.operation
      : undefined;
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
  };
}
