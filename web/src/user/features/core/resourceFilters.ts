import { ApiError } from '@shared/query/http';
import { exactTextIssue } from '@shared/utils/textLimits';
import { validateScalarInput } from './normalizers';

export type ResourceListKind = 'endpoints' | 'keys' | 'models';
export type ResourceFilters = Partial<
  Record<
    | 'q'
    | 'connector_type'
    | 'source'
    | 'state'
    | 'enabled'
    | 'donated'
    | 'credential_available'
    | 'suspension_state'
    | 'provider'
    | 'route_strategy'
    | 'connection_state',
    string
  >
>;

export const resourceFilterFields = {
  endpoints: ['q', 'connector_type', 'source', 'state'],
  keys: ['q', 'enabled', 'donated', 'suspension_state', 'credential_available'],
  models: ['q', 'provider', 'route_strategy', 'connection_state'],
} as const;

const choices: Partial<Record<keyof ResourceFilters, readonly string[]>> = {
  source: ['mainstream', 'custom'],
  state: ['available', 'endpoint_disabled', 'no_keys', 'no_usable_key'],
  enabled: ['true', 'false'],
  donated: ['true', 'false'],
  credential_available: ['true', 'false'],
  suspension_state: ['none', 'security_processing'],
  route_strategy: ['ordered', 'random', 'cache_balanced'],
  connection_state: ['available', 'unavailable', 'unconfigured'],
};

export function canonicalResourceFilters(
  kind: ResourceListKind,
  value: ResourceFilters,
): ResourceFilters {
  const fields: readonly string[] = resourceFilterFields[kind];
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((field) => !fields.includes(field))
  )
    throw new ApiError('invalid_request', 'Invalid resource filters.', 400);
  const out: ResourceFilters = {};
  for (const field of resourceFilterFields[kind]) {
    const raw = value[field];
    if (raw === undefined || raw === '') continue;
    const max = field === 'q' ? (kind === 'models' ? 512 : 128) : 64;
    const canonical = validateScalarInput(
      field === 'q' && typeof raw === 'string' ? raw.trim() : raw,
      max,
      'resource filter',
      true,
    );
    if (!canonical) continue;
    if (
      (choices[field] && !choices[field]?.includes(canonical)) ||
      (field === 'provider' && (exactTextIssue(canonical, 64) || canonical.startsWith('[公益]')))
    )
      throw new ApiError('invalid_request', 'Invalid resource filter.', 400);
    out[field] = canonical;
  }
  return out;
}

export function resourceFilterIdentity(kind: ResourceListKind, value: ResourceFilters): string {
  return new URLSearchParams(canonicalResourceFilters(kind, value)).toString();
}
