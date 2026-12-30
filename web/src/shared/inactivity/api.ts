import { apiFetch } from '@shared/query/http';
import {
  normalizePageMetadata,
  validatePageResponse,
  type PageMetadata,
  type PageSize,
} from '@shared/operations/pageNumbers';
import { invalidResponse, nullableUnixSecond, unixSecond } from '@shared/operations/wire';
import { fixedOffsetZone } from '@shared/time';
import { matchesPolicy } from './policyDraft';

export interface AssetRule {
  mode: 'percent' | 'fixed';
  value: string;
  floor: string;
}
export interface Policy {
  enabled: boolean;
  execution_time?: string;
  decay: {
    enabled: boolean;
    inactive_days: number | null;
    interval_days: number | null;
    assets: { general: AssetRule | null; game: AssetRule | null };
  };
  protection: { enabled: boolean; inactive_days: number | null };
}
export interface Configuration extends Policy {
  site_timezone_offset_minutes?: number;
  revision: string;
  decay_grace_until: number;
  protection_grace_until: number;
  updated_at: number;
}
export interface Status {
  configuration: Configuration;
  activity: {
    observation_started_at: number;
    last_active_at: number | null;
    last_decay_at: number | null;
    activity_seq: string;
    activity_epoch: string;
  };
  exempt_reason: string;
  decay_at: number | null;
  protection_at: number | null;
}
export interface PreviewEntry {
  user_id: string;
  exempt_reason: string;
  action: 'none' | 'decay' | 'protection';
  scheduled_at: number | null;
  general_milli: string;
  game_milli: string;
}
export interface Preview {
  data: PreviewEntry[];
  next_cursor: string | null;
  as_of: number;
  configuration: Configuration;
  pagination: PageMetadata;
}
export interface Run {
  id: string;
  user_id: string | null;
  policy_revision: string;
  action: 'decay' | 'protection';
  general_milli: string;
  game_milli: string;
  created_at: number;
}
export interface Runs {
  data: Run[];
  next_cursor: string | null;
  pagination: PageMetadata;
}
export interface Audit {
  id: string;
  actor_user_id: string | null;
  action: string;
  policy_revision: string;
  details: unknown;
  created_at: number;
}
export interface Audits {
  data: Audit[];
  next_cursor: string | null;
  pagination: PageMetadata;
}
const root = '/admin/api/inactivity-policy';
function validatePolicy(value: Policy) {
  const validDays = (n: number | null) =>
    n === null || (Number.isInteger(n) && n >= 1 && n <= 36500);
  const validRule = (r: AssetRule | null) =>
    r === null ||
    (r &&
      (r.mode === 'fixed' || r.mode === 'percent') &&
      [r.floor, r.value].every(
        (amount) => typeof amount === 'string' && /^(0|[1-9][0-9]{0,38})$/.test(amount),
      ));
  if (
    !value ||
    typeof value.enabled !== 'boolean' ||
    typeof value.decay?.enabled !== 'boolean' ||
    typeof value.protection?.enabled !== 'boolean' ||
    (value.execution_time !== undefined &&
      value.execution_time !== '' &&
      (typeof value.execution_time !== 'string' ||
        !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value.execution_time))) ||
    !validDays(value.decay.inactive_days) ||
    !validDays(value.decay.interval_days) ||
    !validDays(value.protection.inactive_days) ||
    !validRule(value.decay.assets?.general) ||
    !validRule(value.decay.assets?.game)
  )
    invalidResponse('inactivity policy');
}

function savedConfiguration(value: Configuration) {
  validatePolicy(value);
  if (typeof value.revision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value.revision))
    invalidResponse('inactivity policy');
  return value;
}
export const getPolicy = async (signal?: AbortSignal) =>
  savedConfiguration(await apiFetch<Configuration>(root, { signal }));
export async function getStatus(signal?: AbortSignal) {
  const value = await apiFetch<Status>('/api/inactivity-policy/status', { signal });
  if (!value?.activity || typeof value.exempt_reason !== 'string')
    invalidResponse('inactivity status');
  const config = value.configuration;
  validatePolicy(config);
  const { decay, protection } = config;
  if (
    (decay.enabled &&
      (decay.inactive_days === null ||
        decay.interval_days === null ||
        (!decay.assets.general && !decay.assets.game))) ||
    (protection.enabled && protection.inactive_days === null)
  )
    invalidResponse('inactivity schedule');
  if (config.execution_time && config.site_timezone_offset_minutes != null) {
    try {
      fixedOffsetZone(config.site_timezone_offset_minutes);
    } catch {
      invalidResponse('inactivity timezone');
    }
  }
  unixSecond(value.activity.observation_started_at, 'observation start');
  nullableUnixSecond(value.activity.last_active_at, 'last activity');
  nullableUnixSecond(value.decay_at, 'next decay');
  nullableUnixSecond(value.protection_at, 'next protection');
  return value;
}

export async function putPolicy(revision: string, policy: Policy, key: string) {
  const updated = savedConfiguration(
    await apiFetch<Configuration>(root, {
      method: 'PUT',
      headers: { 'Idempotency-Key': key },
      json: { expected_revision: revision, policy },
    }),
  );
  if (BigInt(updated.revision) !== BigInt(revision) + 1n || !matchesPolicy(policy, updated))
    invalidResponse('saved inactivity policy');
  return updated;
}
export async function previewPolicy(
  revision: string,
  policy: Policy,
  page = '1',
  pageSize: PageSize = 20,
) {
  const result = await apiFetch<Preview>(`${root}/preview`, {
    method: 'POST',
    json: { expected_revision: revision, policy, page, page_size: pageSize },
  });
  if (
    !Array.isArray(result?.data) ||
    result.data.some((item) => !item || typeof item.user_id !== 'string') ||
    savedConfiguration(result.configuration).revision !== revision ||
    !matchesPolicy(policy, result.configuration)
  )
    invalidResponse('inactivity preview');
  const pagination = normalizePageMetadata(result.pagination);
  validatePageResponse(pagination, page, pageSize);
  return { ...result, pagination };
}
export const getRuns = (page = '1', pageSize: PageSize = 20, signal?: AbortSignal) =>
  apiFetch<Runs>(`${root}/runs?page=${page}&page_size=${pageSize}`, {
    signal,
  });

export const getAudits = (page = '1', pageSize: PageSize = 20, signal?: AbortSignal) =>
  apiFetch<Audits>(`${root}/audits?page=${page}&page_size=${pageSize}`, {
    signal,
  });
export function credits(milli: string): string {
  if (!/^-?(0|[1-9][0-9]{0,38})$/.test(milli)) return '—';
  const value = BigInt(milli);
  const sign = value < 0n ? '-' : '';
  const absolute = value < 0n ? -value : value;
  const fraction = (absolute % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return `${sign}${absolute / 1000n}${fraction ? `.${fraction}` : ''}`;
}
