import { normalizeFailure, type FailureDiagnostics } from '@shared/observability/failure';

export interface OperationFailure {
  id: string;
  operation: string;
  source_name: string;
  site_status: number;
  upstream_code?: string;
  saved: boolean;
  details: FailureDiagnostics;
}
export function decodeOperationFailure(value: unknown): OperationFailure | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const details = normalizeFailure(row.details);
  if (!details || typeof row.id !== 'string' || typeof row.operation !== 'string') return null;
  return {
    id: row.id,
    operation: row.operation,
    source_name: typeof row.source_name === 'string' ? row.source_name : '',
    site_status: typeof row.site_status === 'number' ? row.site_status : 0,
    upstream_code: typeof row.upstream_code === 'string' ? row.upstream_code : undefined,
    saved: row.saved === true,
    details,
  };
}
