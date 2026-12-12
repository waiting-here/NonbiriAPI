import {
  displayAmount,
  siteDateTime,
  type Asset,
  type AuditFilter,
  type Channel,
  type Metrics,
  type Metadata,
  type Operations,
  type Series,
} from './api';
import type { Text } from './copy';

export type Basis = 'circulation' | 'wallet' | 'supply';
export type SortBy = 'impact' | 'change' | 'incoming' | 'outgoing' | 'operations';

export const zeroMetrics: Metrics = {
  issued: '0',
  reclaimed: '0',
  user_income: '0',
  user_expense: '0',
  internal_transfer: '0',
  operations: '0',
  platform_in: '0',
  platform_out: '0',
};

// The two visible terms of each equation. Net issuance and net platform
// receipts can both be negative. Showing their difference avoids counting a
// charge again when its platform balance is retired in a later batch.
export function firstTerm(m: Metrics, basis: Basis) {
  if (basis === 'circulation') return BigInt(m.issued) - BigInt(m.reclaimed);
  return BigInt(basis === 'wallet' ? m.user_income : m.issued);
}
export function secondTerm(m: Metrics, basis: Basis) {
  if (basis === 'circulation')
    return m.platform_in == null || m.platform_out == null
      ? null
      : BigInt(m.platform_in) - BigInt(m.platform_out);
  return BigInt(basis === 'wallet' ? m.user_expense : m.reclaimed);
}
export function net(m: Metrics, basis: 'wallet' | 'supply'): bigint;
export function net(m: Metrics, basis: Basis): bigint | null;
export function net(m: Metrics, basis: Basis) {
  const b = secondTerm(m, basis);
  return b === null ? null : firstTerm(m, basis) - b;
}
export const magnitude = (v: bigint) => (v < 0n ? -v : v);

export function signed(value: bigint) {
  return (value > 0n ? '+' : '') + displayAmount(String(value));
}

export function creditUnit(asset: Asset, t: Text) {
  return {
    general: t('积分', 'credits'),
    game: t('游戏积分', 'game credits'),
    sketch_paper: t('张草稿纸', 'sheets'),
    sketch_brush: t('支画笔', 'brushes'),
  }[asset];
}

export function walletShare(amount: string, total: string) {
  const divider = BigInt(total);
  if (divider <= 0n) return '—';
  const tenths = (BigInt(amount) * 1000n + divider / 2n) / divider;
  if (tenths === 0n && BigInt(amount) > 0n) return '<0.1%';
  return String(tenths / 10n) + (tenths % 10n === 0n ? '' : '.' + String(tenths % 10n)) + '%';
}

export function shareWidth(value: bigint, maximum: bigint) {
  return maximum > 0n ? Number((magnitude(value) * 10000n) / maximum) / 100 : 0;
}

export type Contribution = {
  channel: string;
  kind?: string;
  current: Metrics;
  prior: Metrics | null;
  known: boolean;
};

function addMetrics(a: Metrics, b: Metrics) {
  for (const key of Object.keys(zeroMetrics) as (keyof Metrics)[]) {
    const l = a[key],
      r = b[key];
    if (l == null || r == null) {
      if (key === 'platform_in' || key === 'platform_out') a[key] = null;
    } else a[key] = String(BigInt(l) + BigInt(r));
  }
}

// A reserve and its release can hit different operations in the same business.
// Net the business first. Keep both operations visible when inspecting it.
export function contributions(
  rows: readonly Channel[],
  previous: readonly Channel[] | null,
  group: 'channel' | 'kind',
) {
  const parts = new Map<string, Contribution>();
  function add(row: Channel, before: boolean) {
    const key = group === 'channel' ? row.channel : row.channel + '/' + row.kind;
    let part = parts.get(key);
    if (!part) {
      part = {
        channel: row.channel,
        kind: group === 'kind' ? row.kind : undefined,
        known: row.known,
        current: { ...zeroMetrics },
        prior: previous ? { ...zeroMetrics } : null,
      };
      parts.set(key, part);
    }
    if (!row.known) part.known = false;
    if (before && part.prior) addMetrics(part.prior, row.metrics);
    else addMetrics(part.current, row.metrics);
  }
  for (const row of rows) add(row, false);
  for (const row of previous ?? []) add(row, true);
  return [...parts.values()];
}

type Pair = { channel: string; general?: Metrics; game?: Metrics };

export function pairCredits(general: readonly Channel[], game: readonly Channel[]) {
  const rows = new Map<string, Pair>();
  for (const asset of ['general', 'game'] as const) {
    for (const part of contributions(asset === 'general' ? general : game, null, 'channel')) {
      const row: Pair = rows.get(part.channel) ?? { channel: part.channel };
      row[asset] = part.current;
      rows.set(row.channel, row);
    }
  }
  return Array.from(rows.values());
}

export function impact(part: Contribution, basis: Basis, change: boolean) {
  const value = net(part.current, basis);
  if (!change || !part.prior) return value;
  const before = net(part.prior, basis);
  return value === null || before === null ? null : value - before;
}

export function ranked(items: Contribution[], basis: Basis, sort: SortBy) {
  const value = (item: Contribution) => {
    switch (sort) {
      case 'operations':
        return BigInt(item.current.operations);
      case 'incoming':
        return firstTerm(item.current, basis);
      case 'outgoing':
        return secondTerm(item.current, basis);
      default: {
        const v = impact(item, basis, sort === 'change');
        return v === null ? null : magnitude(v);
      }
    }
  };
  return [...items].sort((a, b) => {
    const l = value(a),
      r = value(b);
    if (l === null || r === null) return l === r ? 0 : l === null ? 1 : -1;
    const diff = r - l;
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  });
}

// External accounts move in the opposite direction to the site's supply.
// A multi-asset operation never mixes its component currencies.
export function entryNets(entries: Operations['data'][number]['entries'], asset: Asset) {
  let wallet = 0n,
    supply = 0n,
    circulation = 0n;
  for (const e of entries) {
    if (e.asset !== asset) continue;
    if (e.account_kind === 'user') wallet += BigInt(e.delta);
    if (e.account_kind === 'external') supply -= BigInt(e.delta);
    else if (e.account_kind !== 'platform' || e.reserve) circulation += BigInt(e.delta);
  }
  return { wallet, supply, circulation };
}

export function atSite(at: number, offset: number) {
  return siteDateTime(at, offset).replace('T', ' ');
}
export function rangeLabel(from: number, to: number, offset: number) {
  return rangeDates(from, to, offset).join(' – ');
}
export function rangeDates(from: number, to: number, offset: number): [string, string?] {
  const a = atSite(from, offset),
    b = atSite(to - 1, offset);
  const days = a.endsWith('00:00:00') && b.endsWith('23:59:59');
  const sameDay = a.slice(0, 10) === b.slice(0, 10);
  if (days) return sameDay ? [a.slice(0, 10)] : [a.slice(0, 10), b.slice(0, 10)];
  return [a, sameDay ? b.slice(11) : b];
}

// A missing day outside the recorded history is different from a day
// with confirmed zero activity. Keep its place on the time axis.
export function hasTimeCoverage(point: Series['data'][number], meta: Series['metadata']) {
  const first = meta.coverage.first_occurred_at;
  return (
    point.metrics.operations !== '0' ||
    (first !== null && point.end > first && point.start <= meta.snapshot_at)
  );
}

export function hasPeriodCoverage({ metadata, flows }: { metadata: Metadata; flows: Metrics }) {
  return hasTimeCoverage({ start: metadata.from, end: metadata.to, metrics: flows }, metadata);
}

export const day = 86400;

export function endsToday({ to, snapshot_at, offset_minutes }: Metadata) {
  const shift = offset_minutes * 60;
  return to === (Math.floor((snapshot_at + shift) / day) + 1) * day - shift;
}
export type Period = 1 | 7 | 30 | 90;

// Keep long presets on complete site days so their preceding intervals
// remain exactly comparable after the 30-day ledger detail retention limit.
export function preset(days: Period, now: number, offset: number) {
  const to = days === 1 ? now + 1 : Math.floor((now + offset * 60) / day) * day - offset * 60;
  return { from: to - days * day, to, bucket: days === 1 ? 'hour' : 'day' } as const;
}

export function bucketCount(filter: AuditFilter, offset: number) {
  const step = filter.bucket === 'hour' ? 3600 : 86400;
  return (
    Math.floor((filter.to - 1 + offset * 60) / step) -
    Math.floor((filter.from + offset * 60) / step) +
    1
  );
}

// Activity statistics use inclusive site dates. Only carry a complete date
// range there, so a rolling 24-hour report cannot silently become two days.
export function cleanupPath(
  meta?: Pick<Metadata, 'from' | 'to' | 'offset_minutes' | 'snapshot_at'>,
) {
  const fallback = '/activity-stats#cleanup';
  if (!meta) return fallback;
  const { from, to, offset_minutes: offset, snapshot_at: now } = meta;
  const shift = offset * 60;
  const today = Math.floor((now + shift) / day) * day - shift;
  if (
    from < today - 399 * day ||
    from > now ||
    to > today + day ||
    to <= from ||
    (from + shift) % day !== 0 ||
    ((to + shift) % day !== 0 && to !== now + 1)
  )
    return fallback;
  const first = siteDateTime(from, offset).slice(0, 10);
  const last = siteDateTime(to - 1, offset).slice(0, 10);
  return '/activity-stats?from=' + first + '&through=' + last + '#cleanup';
}
