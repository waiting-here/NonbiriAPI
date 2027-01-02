import { apiFetch } from '@shared/query/http';
import { decoded, idempotentOptions, queryPath } from '@shared/operations/api';
import { decodeAttendancePage, decodeSavedAttendance, decodeSignInResult } from './decode';
import type { PageSize, PageMetadata } from '@shared/operations/pageNumbers';
import type { Item, Result } from '@shared/rewards/api';

export interface AttendanceCover {
  kind: 'pool' | 'collection' | 'external';
  value: string;
  fit: 'cover' | 'contain';
}

export interface AttendanceTier {
  days: number;
  featured?: boolean;
  rewards: Item[];
  awarded: boolean;
  results?: Result[];
  awarded_at?: number;
}
export interface AttendanceInput {
  title: string;
  description: string;
  start_date: string;
  end_date: string;
  mode: 'cumulative' | 'consecutive';
  published: boolean;
  cover?: AttendanceCover;
  tiers: Pick<AttendanceTier, 'days' | 'rewards' | 'featured'>[];
}
export interface AttendancePeriod extends AttendanceInput {
  id: string;
  revision: number;
  timezone_offset_minutes: number;
  created_at: number;
  status: 'upcoming' | 'active' | 'ended';
  site_date: string;
  signed_today: boolean;
  total_days: number;
  current_streak: number;
  best_streak: number;
  eligible_days: number;
  config_editable: boolean;
  can_sign_in: boolean;
  rewards_complete?: boolean;
  available: boolean;
  tiers: AttendanceTier[];
}
export interface AttendancePage {
  items: AttendancePeriod[];
  page: number;
  page_size: PageSize;
  total: number;
  site_date: string;
  timezone_offset_minutes: number;
  available: boolean;
  unavailable_reason?: string;
}
export type AttendanceListStatus = 'active' | 'ended';
export interface AttendanceEntryState {
  enabled: boolean;
  signable_count: number;
  first_title: string;
  site_date: string;
  timezone_offset_minutes: number;
}
export interface SignInResult {
  period: AttendancePeriod;
  already_signed: boolean;
  period_id: string;
  site_date: string;
  signed_at: number;
  awards: { days: number; results: Result[]; awarded_at: number }[];
}
export const attendanceKeys = {
  root: (admin: boolean, account: string) =>
    [admin ? 'admin' : 'user', 'attendance', account] as const,
  entry: (account: string) => ['user', 'attendance-entry', account] as const,
};
export const getAttendanceEntry = (account: string, signal?: AbortSignal) =>
  apiFetch<AttendanceEntryState>('/api/attendance/entry', {
    headers: { 'X-Expected-User-ID': account },
    signal,
  });
export const listAttendance = (
  viewer: 'admin' | { account: string },
  page: string,
  size: PageSize,
  signal?: AbortSignal,
  status?: AttendanceListStatus,
) =>
  decoded(
    queryPath((viewer === 'admin' ? '/admin' : '') + '/api/attendance', {
      page,
      page_size: size,
      ...(viewer === 'admin' && status ? { status } : {}),
    }),
    decodeAttendancePage,
    { headers: viewer === 'admin' ? undefined : { 'X-Expected-User-ID': viewer.account }, signal },
  );
export const signIn = (
  id: string,
  siteDate: string,
  key: string,
  account: string,
  signal?: AbortSignal,
) =>
  decoded(
    '/api/attendance/' + encodeURIComponent(id) + '/sign-in',
    (value) => decodeSignInResult(value, id, siteDate),
    idempotentOptions(key, {
      method: 'POST',
      headers: { 'X-Expected-User-ID': account },
      json: { site_date: siteDate },
      signal,
    }),
  );
export const saveAttendance = (
  input: AttendanceInput,
  key: string,
  period?: Pick<AttendancePeriod, 'id' | 'revision'>,
  signal?: AbortSignal,
) =>
  decoded(
    '/admin/api/attendance' + (period ? '/' + encodeURIComponent(period.id) : ''),
    (value) => decodeSavedAttendance(value, period?.id),
    idempotentOptions(key, {
      method: period ? 'PUT' : 'POST',
      json: { ...input, ...(period ? { expected_revision: period.revision } : {}) },
      signal,
    }),
  );
export function attendanceMetadata(page: AttendancePage): PageMetadata {
  return {
    page: String(page.page),
    page_size: page.page_size,
    total_items: String(page.total),
    total_pages: String(Math.max(1, Math.ceil(page.total / page.page_size))),
  };
}
