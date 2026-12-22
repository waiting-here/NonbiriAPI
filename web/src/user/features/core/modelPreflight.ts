import { useQuery } from '@tanstack/react-query';
import { normalizeModelTypes, normalizeSuppliedTypes, type ModelType } from '@shared/modelTypes';
import { queryPath } from '@shared/operations/api';
import {
  array,
  boolean,
  integer,
  invalidResponse,
  oneOf,
  record,
  string,
} from '@shared/operations/wire';
import { coreRequest } from './request';

const PREFLIGHT_SCOPES = ['charity', 'personal'] as const;
const PREFLIGHT_AVAILABILITIES = [
  'available',
  'no_usable_key',
  'model_disabled',
  'reserve_unconfigured',
  'feature_disabled',
  'level_denied',
  'charity_suspended',
  'unbound',
  'not_found',
] as const;

type PreflightAvailability = (typeof PREFLIGHT_AVAILABILITIES)[number];

export interface ModelPreflightData {
  model: string;
  scope: (typeof PREFLIGHT_SCOPES)[number];
  found: boolean;
  hasCallerKey: boolean;
  callerKeyDisplay: string | null;
  featureEnabled: boolean;
  charitySuspended: boolean;
  modelEnabled: boolean;
  userLevel: number;
  allowedLevels: number[];
  levelAllowed: boolean;
  pricingMode: string | null;
  requiredMilli: number;
  balanceSufficient: boolean;
  currentlyAvailable: boolean;
  availability: PreflightAvailability;
  modelTypes: ModelType[];
  usableTypes: ModelType[];
  chatMinimum?: number;
  autoIgnore?: boolean;
  requestedTypeSupported: boolean;
  personalModelId: string | null;
}

const PREFLIGHT_REQUIRED_KEYS = [
  'model',
  'scope',
  'found',
  'has_caller_key',
  'feature_enabled',
  'charity_suspended',
  'model_enabled',
  'user_level',
  'allowed_levels',
  'level_allowed',
  'required_milli',
  'balance_sufficient',
  'currently_available',
  'availability',
  'model_types',
  'usable_types',
  'requested_type_supported',
] as const;

const PREFLIGHT_ALLOWED_KEYS = [
  ...PREFLIGHT_REQUIRED_KEYS,
  'caller_key_display',
  'pricing_mode',
  'personal_model_id',
  'chat_minimum_chars',
  'auto_ignore_unsupported_parameters',
] as const;

function normalizeModelPreflight(raw: unknown): ModelPreflightData {
  const row = record(raw, PREFLIGHT_ALLOWED_KEYS, 'model preflight', PREFLIGHT_REQUIRED_KEYS);
  const found = boolean(row.found, 'found');
  const modelTypes = found ? normalizeModelTypes(row.model_types) : [];
  return {
    model: string(row.model, 'model', { min: 1 }),
    scope: oneOf(row.scope, PREFLIGHT_SCOPES, 'scope'),
    found,
    hasCallerKey: boolean(row.has_caller_key, 'has_caller_key'),
    callerKeyDisplay:
      row.caller_key_display === undefined || row.caller_key_display === null
        ? null
        : string(row.caller_key_display, 'caller_key_display'),
    featureEnabled: boolean(row.feature_enabled, 'feature_enabled'),
    charitySuspended: boolean(row.charity_suspended, 'charity_suspended'),
    modelEnabled: boolean(row.model_enabled, 'model_enabled'),
    userLevel: integer(row.user_level, 'user_level', 0, 99),
    allowedLevels: array(row.allowed_levels, 'allowed_levels', 16).map((item) =>
      integer(item, 'allowed_level', 1, 6),
    ),
    levelAllowed: boolean(row.level_allowed, 'level_allowed'),
    pricingMode:
      row.pricing_mode === undefined || row.pricing_mode === null
        ? null
        : string(row.pricing_mode, 'pricing_mode'),
    requiredMilli: integer(row.required_milli, 'required_milli', 0),
    balanceSufficient: boolean(row.balance_sufficient, 'balance_sufficient'),
    currentlyAvailable: boolean(row.currently_available, 'currently_available'),
    availability: oneOf(row.availability, PREFLIGHT_AVAILABILITIES, 'availability'),
    modelTypes,
    usableTypes: normalizeSuppliedTypes(row.usable_types, modelTypes),
    ...(row.auto_ignore_unsupported_parameters === undefined
      ? {}
      : {
          autoIgnore: boolean(row.auto_ignore_unsupported_parameters, 'optional sampling policy'),
        }),
    chatMinimum:
      row.chat_minimum_chars == null
        ? undefined
        : integer(row.chat_minimum_chars, 'chat minimum', 0, 1 << 20),
    requestedTypeSupported: boolean(row.requested_type_supported, 'requested_type_supported'),
    personalModelId:
      row.personal_model_id === undefined || row.personal_model_id === null
        ? null
        : string(row.personal_model_id, 'personal_model_id'),
  };
}

async function getModelPreflight(
  modelName: string,
  type: ModelType | undefined,
  signal?: AbortSignal,
): Promise<ModelPreflightData> {
  const { payload } = await coreRequest(
    queryPath('/api/model-preflight', { model: modelName, model_type: type }),
    {
      method: 'GET',
      signal,
    },
  );
  const data = normalizeModelPreflight(payload);
  if (
    data.model !== modelName ||
    (type && data.found && data.requestedTypeSupported !== data.modelTypes.includes(type)) ||
    data.currentlyAvailable !==
      (type ? data.usableTypes.includes(type) : data.usableTypes.length > 0)
  ) {
    invalidResponse('model preflight selection');
  }
  return data;
}

export function useModelPreflight(
  accountId: string | undefined,
  name: string | undefined,
  type?: ModelType,
) {
  return useQuery({
    queryKey: ['user', 'model-preflight', accountId ?? 'current', name ?? '', type ?? 'all'],
    queryFn: ({ signal }) => getModelPreflight(name ?? '', type, signal),
    enabled: Boolean(name),
    retry: false,
    staleTime: 0,
  });
}
