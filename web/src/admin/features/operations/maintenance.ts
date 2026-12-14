import { apiFetch } from '@shared/query/http';
import { isHeaderCapacity, type HeaderCapacity } from '@shared/observability/api';

export interface DatabaseStorage {
  page_bytes: number;
  reusable_bytes: number;
  main_file_bytes?: number;
  wal_file_bytes?: number;
  volume_available_bytes?: number;
}

function readStorage(value: unknown): DatabaseStorage | undefined {
  if (!value || typeof value !== 'object') return;
  const fields = value as Record<string, unknown>;
  const bytes = (v: unknown) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
  const pages = bytes(fields.page_bytes),
    free = bytes(fields.reusable_bytes);
  if (pages == null || free == null || free > pages) return;
  return {
    page_bytes: pages,
    reusable_bytes: free,
    main_file_bytes: bytes(fields.main_file_bytes),
    wal_file_bytes: bytes(fields.wal_file_bytes),
    volume_available_bytes: bytes(fields.volume_available_bytes),
  };
}

export interface Maintenance {
  storage?: DatabaseStorage;
  headers?: HeaderCapacity;
  unavailable?: boolean;
  retention?: {
    status: string;
    revision?: string;
    last_success_at?: number;
    next_attempt_at?: number;
    failures: Array<{ domain: string; code: string }>;
  };
}

export function maintenanceStatus(value: unknown): Maintenance | undefined {
  if (value == null) return;
  if (typeof value !== 'object') return { unavailable: true };
  const { storage, headers, retention, unavailable } = value as Record<string, unknown>;
  const result: Maintenance = { unavailable: unavailable === true };
  if (storage != null) {
    result.storage = readStorage(storage);
    if (!result.storage) result.unavailable = true;
  }
  if (isHeaderCapacity(headers)) result.headers = headers;
  else if (headers != null) result.unavailable = true;
  if (retention == null) return result;
  const row = retention as Record<string, unknown>;
  if (typeof row.status !== 'string') return { ...result, unavailable: true };
  const failures = Array.isArray(row.failures) ? row.failures : [];
  result.retention = {
    status: row.status,
    revision: typeof row.revision === 'string' ? row.revision : undefined,
    last_success_at: typeof row.last_success_at === 'number' ? row.last_success_at : undefined,
    next_attempt_at: typeof row.next_attempt_at === 'number' ? row.next_attempt_at : undefined,
    failures: failures.filter((f) => typeof f?.domain === 'string' && typeof f?.code === 'string'),
  };
  if (
    result.retention.failures.length !== failures.length ||
    (row.failures != null && !Array.isArray(row.failures))
  )
    result.unavailable = true;
  return result;
}

export function resumeRetention(revision: string) {
  return apiFetch('/admin/api/alerts/retention/resume', { method: 'POST', json: { revision } });
}
