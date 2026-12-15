import type { ModelType } from '@shared/modelTypes';
import type { CharityModel } from '@shared/operations/charity';
import { excludedFields } from '@shared/operations/charityScope';
import { buildRolePolicy, draftFromRolePolicy, type RolePolicyDraft } from '@shared/rolePolicy';
import {
  buildSessionHeaders,
  isUnavailableSessionHeader,
  sessionHeaderDraft,
  sessionIdleSeconds,
  validSessionHeaderDraft,
  type SessionHeaderDraft,
} from '@shared/sessionHeaders';
import { wholeNumberInput } from '@shared/utils/numberInput';
import {
  MODEL_LEVELS,
  normalizePublicDescriptionInput,
  validPublicDescription,
  validText,
} from './managementFields';
import {
  priceDraft,
  draftPriceConfig,
  priceDraftError,
  priceDraftSignature,
  type PriceDraft,
} from './priceDraft';
import { mergePriceEdits, type RevisionChange } from './priceRevision';

export interface ModelDraft extends PriceDraft {
  cloudflareProxy: boolean;
  sessionHeaders: SessionHeaderDraft[];
  modelTypes: ModelType[];
  transportRule: string;
  rolePolicy: RolePolicyDraft;
  isMainstream: boolean;
  excluded: string;
  routeStrategy: CharityModel['route_strategy'];
  affinityTTLSeconds: string;
  provider: string;
  model: string;
  enabled: boolean;
  allowedLevels: number[];
  publicDescription: string;
  flatten: boolean;
}
export function modelDraft(model?: CharityModel): ModelDraft {
  return {
    ...priceDraft(model),
    cloudflareProxy: model?.cloudflare_proxy_enabled ?? false,
    sessionHeaders: sessionHeaderDraft(model?.session_headers),
    modelTypes: model ? [...model.model_types] : ['chat_completions'],
    transportRule: model?.transport_rule ?? 'passthrough',
    rolePolicy: draftFromRolePolicy(model?.role_policy),
    isMainstream: model?.is_mainstream ?? false,
    excluded: (model?.excluded_request_fields ?? []).join(', '),
    routeStrategy: model?.route_strategy ?? 'cache_balanced',
    affinityTTLSeconds: String(model?.affinity_ttl_seconds ?? 300),
    provider: model?.provider ?? '',
    model: model?.model ?? '',
    enabled: model?.enabled ?? true,
    allowedLevels: model ? [...model.allowed_levels] : [...MODEL_LEVELS],
    publicDescription: model?.public_description ?? '',
    flatten: model?.flatten_tool_calls ?? false,
  };
}
export const affinitySeconds = (raw: string) => wholeNumberInput(raw, 1, 86_400);

// Compare the values that can actually change on the server. Keep the
// original strings in the editor, including unfinished input.
function comparableModel(draft: ModelDraft): ModelDraft {
  const seconds = affinitySeconds(draft.affinityTTLSeconds);
  return {
    ...draft,
    provider: draft.provider.trim(),
    model: draft.model.trim(),
    allowedLevels: [...draft.allowedLevels].sort((a, b) => a - b),
    publicDescription: normalizePublicDescriptionInput(draft.publicDescription),
    excluded: excludedFields(draft.excluded)?.join(', ') ?? draft.excluded,
    affinityTTLSeconds: seconds === null ? draft.affinityTTLSeconds : String(seconds),
    sessionHeaders: draft.sessionHeaders.map((row) => ({
      ...row,
      name: row.name.trim(),
      idle_seconds: String(sessionIdleSeconds(row.idle_seconds) ?? row.idle_seconds),
    })),
  };
}

export function modelSignature(draft: ModelDraft) {
  return priceDraftSignature(comparableModel(draft));
}

function modelBody(
  draft: ModelDraft,
  includeTokenReserveCredits: boolean,
  includeAffinityTTL: boolean,
  includeHeaders: boolean,
) {
  const affinity = affinitySeconds(draft.affinityTTLSeconds);
  if (includeAffinityTTL && affinity === null) throw new Error('Association duration is not ready');
  const config = draftPriceConfig(draft);
  if (!config) throw new Error('Pricing is not ready');
  const rolePolicy = buildRolePolicy(draft.rolePolicy);
  if (rolePolicy.error) throw new Error('Role fields are not ready');
  const body = {
    cloudflare_proxy_enabled: draft.cloudflareProxy,
    ...(includeHeaders ? { session_headers: buildSessionHeaders(draft.sessionHeaders) } : {}),
    model_types: draft.modelTypes,
    transport_rule: draft.transportRule,
    role_policy: rolePolicy.policy,
    is_mainstream: draft.isMainstream,
    excluded_request_fields: excludedFields(draft.excluded) ?? [],
    route_strategy: draft.routeStrategy,
    provider: draft.provider.trim(),
    model: draft.model.trim(),
    enabled: draft.enabled,
    allowed_levels: MODEL_LEVELS.filter((level) => draft.allowedLevels.includes(level)),
    public_description: normalizePublicDescriptionInput(draft.publicDescription),
    pricing: config.pricing,
    recurring_discount: config.recurring_discount,
    discount: config.discount,
    flatten_tool_calls: draft.flatten,
  };
  return {
    ...body,
    ...(includeTokenReserveCredits ? { token_reserve_credits: draft.tokenReserveCredits } : {}),
    ...(includeAffinityTTL ? { affinity_ttl_seconds: affinity } : {}),
  };
}

type ModelValidation =
  | 'searchUnitOperations'
  | 'modelTypes'
  | 'rolePolicy'
  | 'excludedFields'
  | 'modelIdentity'
  | 'modelLevels'
  | 'publicDescription'
  | 'modelPrices'
  | 'sessionHeaders'
  | 'contextThreshold'
  | 'tokenReserveCredits'
  | 'affinityTTLSeconds'
  | 'discountPercent'
  | 'discountDates'
  | 'recurringDiscount';

export function modelDraftError(draft: ModelDraft, stored?: CharityModel): ModelValidation | null {
  if (
    draft.mode === 'per_search_unit' &&
    (draft.modelTypes.length !== 1 || draft.modelTypes[0] !== 'rerank')
  )
    return 'searchUnitOperations';
  if (!validSessionHeaderDraft(draft.sessionHeaders)) return 'sessionHeaders';
  if (!draft.modelTypes.length) return 'modelTypes';
  if (buildRolePolicy(draft.rolePolicy).error) return 'rolePolicy';
  if (affinitySeconds(draft.affinityTTLSeconds) === null) return 'affinityTTLSeconds';
  if (excludedFields(draft.excluded) === null) return 'excludedFields';
  const provider = draft.provider.trim();
  const model = draft.model.trim();
  if (
    !validText(provider, 64, true) ||
    !validText(model, 64, true) ||
    provider.startsWith('[公益]')
  ) {
    return 'modelIdentity';
  }
  if (
    draft.allowedLevels.some(
      (level) => !MODEL_LEVELS.includes(level as (typeof MODEL_LEVELS)[number]),
    ) ||
    new Set(draft.allowedLevels).size !== draft.allowedLevels.length
  ) {
    return 'modelLevels';
  }
  if (!validPublicDescription(draft.publicDescription)) return 'publicDescription';
  return priceDraftError(draft, stored?.recurring_discount);
}

export function changedModelFields(
  draft: ModelDraft,
  base: CharityModel | undefined,
  canEditAffinity: boolean,
) {
  const includeHeaders = !base?.session_headers?.some(isUnavailableSessionHeader);
  const candidate = modelBody(
    draft,
    !base || draft.tokenReserveCredits !== (base.token_reserve_credits ?? null),
    canEditAffinity,
    includeHeaders,
  );
  if (!base) return candidate;
  const baseline = modelBody(modelDraft(base), true, canEditAffinity, includeHeaders);
  return Object.fromEntries(
    Object.entries(candidate).filter(
      ([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(baseline[key as keyof typeof baseline]),
    ),
  );
}

export function mergeModelEdits(
  before: ModelDraft,
  local: ModelDraft,
  latest: ModelDraft,
  pending: readonly RevisionChange<ModelDraft>[] = [],
) {
  return mergePriceEdits(before, local, latest, pending, {
    related: [['provider', 'model']],
    normalize: comparableModel,
  });
}
