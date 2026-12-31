import { isPageSize } from '../operations/pageNumbers';
import {
  array,
  boolean,
  integer,
  invalidResponse,
  oneOf,
  optionalField,
  record,
  string,
  unixSecond,
} from '../operations/wire';
import type { Item, Result } from '../rewards/api';
import type {
  AttendanceCover,
  AttendancePage,
  AttendancePeriod,
  AttendanceTier,
  SignInResult,
} from './api';

function date(value: unknown): string {
  const raw = string(value, 'attendance date');
  const ms = Date.parse(raw + 'T00:00:00Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== raw)
    invalidResponse('attendance date');
  return raw;
}

// Reward quantities can retain trailing zeros and need not use the precision
// of general credits. The catalog may omit an asset the user has not earned.
function quantity(value: unknown): string {
  const raw = string(value, 'reward quantity');
  if (!/^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(raw)) invalidResponse('reward quantity');
  return raw;
}

function reward(value: unknown): Item {
  const r = record(value, ['asset', 'quantity'], 'reward');
  return { asset: string(r.asset, 'reward asset', { min: 1 }), quantity: quantity(r.quantity) };
}

function result(value: unknown): Result {
  const r = record(value, ['granted', 'skipped', 'converted'], 'reward result', ['granted']);
  return {
    ...reward(value),
    granted: quantity(r.granted),
    skipped: optionalField(r, 'skipped', quantity),
    converted: optionalField(r, 'converted', reward),
  };
}

function tier(value: unknown): AttendanceTier {
  const required = ['days', 'rewards', 'awarded'];
  const r = record(
    value,
    [...required, 'featured', 'results', 'awarded_at'],
    'milestone',
    required,
  );
  const rewards = array(r.rewards, 'milestone rewards').map(reward);
  if (!rewards.length) invalidResponse('milestone rewards');
  return {
    days: integer(r.days, 'milestone day', 1),
    featured: optionalField(r, 'featured', (v) => boolean(v, 'featured milestone')),
    rewards,
    awarded: boolean(r.awarded, 'award state'),
    results: optionalField(r, 'results', (v) => array(v, 'milestone results').map(result)),
    awarded_at: optionalField(r, 'awarded_at', (v) => unixSecond(v, 'award time')),
  };
}

function cover(value: unknown): AttendanceCover {
  const r = record(value, ['kind', 'value', 'fit'], 'attendance cover');
  return {
    kind: oneOf(r.kind, ['pool', 'collection', 'external'], 'cover source'),
    value: string(r.value, 'cover value'),
    fit: oneOf(r.fit, ['cover', 'contain'], 'cover fit'),
  };
}

function timezone(value: unknown) {
  return integer(value, 'site time zone', -720, 840);
}

function period(value: unknown): AttendancePeriod {
  const required = [
    'id',
    'revision',
    'title',
    'description',
    'start_date',
    'end_date',
    'mode',
    'published',
    'timezone_offset_minutes',
    'created_at',
    'status',
    'site_date',
    'signed_today',
    'total_days',
    'current_streak',
    'best_streak',
    'eligible_days',
    'config_editable',
    'can_sign_in',
    'available',
    'tiers',
  ];
  const p = record(
    value,
    [...required, 'cover', 'rewards_complete'],
    'attendance period',
    required,
  );
  const tiers = array(p.tiers, 'milestones').map(tier);
  if (!tiers.length) invalidResponse('milestones');
  return {
    id: string(p.id, 'period id', { min: 1 }),
    revision: integer(p.revision, 'period revision'),
    title: string(p.title, 'period title', { min: 1, multiline: true }),
    description: string(p.description, 'period description', { multiline: true }),
    start_date: date(p.start_date),
    end_date: date(p.end_date),
    mode: oneOf(p.mode, ['cumulative', 'consecutive'], 'period mode'),
    published: boolean(p.published, 'publication state'),
    timezone_offset_minutes: timezone(p.timezone_offset_minutes),
    created_at: unixSecond(p.created_at, 'creation time'),
    status: oneOf(p.status, ['active', 'upcoming', 'ended'], 'period status'),
    site_date: date(p.site_date),
    signed_today: boolean(p.signed_today, 'sign-in state'),
    total_days: integer(p.total_days, 'sign-in days'),
    current_streak: integer(p.current_streak, 'current streak'),
    best_streak: integer(p.best_streak, 'best streak'),
    eligible_days: integer(p.eligible_days, 'eligible days'),
    config_editable: boolean(p.config_editable, 'period editability'),
    can_sign_in: boolean(p.can_sign_in, 'sign-in eligibility'),
    available: boolean(p.available, 'period availability'),
    rewards_complete: optionalField(p, 'rewards_complete', (v) => boolean(v, 'reward completion')),
    cover: optionalField(p, 'cover', cover),
    tiers,
  };
}

export function decodeAttendancePage(value: unknown): AttendancePage {
  const required = [
    'items',
    'page',
    'page_size',
    'total',
    'site_date',
    'timezone_offset_minutes',
    'available',
  ];
  const r = record(value, [...required, 'unavailable_reason'], 'attendance page', required);
  if (!isPageSize(r.page_size)) invalidResponse('attendance page size');
  const items = array(r.items, 'attendance periods', r.page_size).map(period);
  return {
    items,
    page: integer(r.page, 'attendance page', 1),
    page_size: r.page_size,
    total: integer(r.total, 'total periods', items.length),
    site_date: date(r.site_date),
    timezone_offset_minutes: timezone(r.timezone_offset_minutes),
    available: boolean(r.available, 'attendance availability'),
    unavailable_reason: optionalField(r, 'unavailable_reason', (v) =>
      string(v, 'unavailable reason'),
    ),
  };
}

export function decodeSavedAttendance(value: unknown, expectedID?: string): AttendancePeriod {
  const current = period(value);
  if (expectedID !== undefined && current.id !== expectedID) invalidResponse('saved campaign');
  return current;
}

export function decodeSignInResult(value: unknown, id: string, siteDate: string): SignInResult {
  const r = record(
    value,
    ['period', 'period_id', 'site_date', 'signed_at', 'already_signed', 'awards'],
    'sign-in receipt',
  );
  // A replay returns the original receipt alongside the current period.
  // Its calendar may have rolled over, but its identity must still match.
  if (r.period_id !== id || r.site_date !== siteDate) invalidResponse('sign-in receipt');
  return {
    period: decodeSavedAttendance(r.period, id),
    period_id: id,
    site_date: siteDate,
    already_signed: boolean(r.already_signed, 'sign-in replay state'),
    signed_at: unixSecond(r.signed_at, 'sign-in time'),
    awards: array(r.awards, 'sign-in awards').map((value) => {
      const a = record(value, ['days', 'awarded_at', 'results'], 'sign-in award');
      return {
        days: integer(a.days, 'milestone day', 1),
        awarded_at: unixSecond(a.awarded_at, 'award time'),
        results: array(a.results, 'award results').map(result),
      };
    }),
  };
}
