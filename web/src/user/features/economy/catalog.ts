import { codePointEnd } from '@shared/utils/textLimits';
import { singleFilter } from '@shared/operations/useSearchDraft';
import { retainQueryScope } from '@shared/query/retain';
import { clearStationSession } from '@shared/charityManagement';
import {
  isPageNumber,
  normalizePageMetadata,
  PAGE_SIZES,
  type PageMetadata,
  type PageSize,
  validatePageResponse,
} from '@shared/operations/pageNumbers';
import {
  array,
  boolean,
  integer,
  invalidResponse,
  oneOf,
  record,
  string,
  unixSecond,
} from '@shared/operations/wire';
import { ApiError, apiFetch, isUnauthorized } from '@shared/query/http';
import { MODEL_TYPES, normalizeSuppliedTypes, type ModelType } from '@shared/modelTypes';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { normalizeCharityCapabilityModel } from './normalize';
import { economyKeys } from './queryKeys';
import type { CharityCapabilityModel, DonationIntakeState } from './types';

export type CatalogAvailability =
  | 'feature_disabled'
  | 'model_disabled'
  | 'level_denied'
  | 'charity_suspended'
  | 'no_usable_key'
  | 'available';

export type CatalogAccessFilter = 'all' | 'true' | 'false';
export type CatalogLevelFilter = 'all' | '1' | '2' | '3' | '4' | '5' | '6';
export type CatalogAvailabilityFilter = CatalogAccessFilter;
export type CatalogModelTypeFilter = 'all' | ModelType;

export interface CharityCatalogUrlFilters {
  query: string;
  allowedForMe: CatalogAccessFilter;
  allowedLevel: CatalogLevelFilter;
  currentlyAvailable: CatalogAvailabilityFilter;
  availableForMe: CatalogAvailabilityFilter;
  modelType: CatalogModelTypeFilter;
}

export interface CatalogFilter extends CharityCatalogUrlFilters {
  page: string;
  pageSize: PageSize;
}

export interface CatalogModel extends CharityCapabilityModel {
  publicDescription: string;
  enabled: boolean;
  allowedLevels: number[];
  levelAllowed: boolean;
  availability: CatalogAvailability;
  currentlyAvailable: boolean;
  availableForMe: boolean;
  availableTypes: ModelType[];
  usableTypes: ModelType[];
}

export interface CharityCatalog {
  models: CatalogModel[];
  pagination: PageMetadata;
  donationIntake: DonationIntakeState;
  serverNow: number;
}

export const charityCatalogKeys = {
  all: economyKeys.catalogRoot,
  page: (accountID: string, filter: CatalogFilter) =>
    [
      ...economyKeys.catalog(accountID),
      filter.query,
      filter.allowedForMe,
      filter.allowedLevel,
      filter.currentlyAvailable,
      filter.availableForMe,
      filter.modelType,
      filter.page,
      filter.pageSize,
    ] as const,
};

export const DEFAULT_CHARITY_CATALOG_FILTERS: CharityCatalogUrlFilters = {
  query: '',
  allowedForMe: 'true',
  allowedLevel: 'all',
  currentlyAvailable: 'true',
  availableForMe: 'all',
  modelType: 'all',
};

// Onboarding and the client picker both need an actual source for this
// account. The directory itself also supports browsing unavailable entries.
export const USABLE_CHARITY_FILTERS: CharityCatalogUrlFilters = {
  ...DEFAULT_CHARITY_CATALOG_FILTERS,
  currentlyAvailable: 'all',
  availableForMe: 'true',
};

const CATALOG_URL_FILTER_NAMES = {
  query: 'q',
  allowedForMe: 'allowed_for_me',
  allowedLevel: 'allowed_level',
  currentlyAvailable: 'currently_available',
  availableForMe: 'available_for_me',
  modelType: 'model_type',
} as const;

const CATALOG_AVAILABILITIES: readonly CatalogAvailability[] = [
  'feature_disabled',
  'model_disabled',
  'level_denied',
  'charity_suspended',
  'no_usable_key',
  'available',
];
export const MAX_QUERY_CODE_POINTS = 128;

function invalidRequest(field: string): never {
  throw new ApiError('invalid_request', `Invalid ${field}.`, 400);
}

function wellFormedUTF8(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return false;
  }
  return true;
}

function catalogQuery(value: string): string {
  if (
    typeof value !== 'string' ||
    !wellFormedUTF8(value) ||
    codePointEnd(value, MAX_QUERY_CODE_POINTS) < value.length ||
    value.includes('\u0000')
  ) {
    invalidRequest('catalog search');
  }
  return value;
}

function catalogPage(value: string): string {
  if (!isPageNumber(value)) invalidRequest('catalog page');
  return value;
}

function catalogPageSize(value: PageSize): PageSize {
  if (!PAGE_SIZES.includes(value)) invalidRequest('catalog page size');
  return value;
}

function isAccess(value: string): value is CatalogAccessFilter {
  return value === 'all' || value === 'true' || value === 'false';
}
function isLevel(value: string): value is CatalogLevelFilter {
  return value === 'all' || /^[1-6]$/.test(value);
}
function isModelType(value: string): value is CatalogModelTypeFilter {
  return value === 'all' || (MODEL_TYPES as readonly string[]).includes(value);
}

function normalizedFilter(filter: CatalogFilter): CatalogFilter {
  if (
    !isAccess(filter.allowedForMe) ||
    !isAccess(filter.currentlyAvailable) ||
    !isAccess(filter.availableForMe)
  )
    invalidRequest('catalog access filter');
  if (!isLevel(filter.allowedLevel)) invalidRequest('catalog allowed level filter');
  if (!isModelType(filter.modelType)) invalidRequest('catalog model type filter');
  return {
    ...filter,
    page: catalogPage(filter.page),
    pageSize: catalogPageSize(filter.pageSize),
    query: catalogQuery(filter.query),
  };
}

export function validCatalogQuery(value: string): boolean {
  try {
    catalogQuery(value);
    return true;
  } catch {
    return false;
  }
}

export type CatalogFilterIssues = Partial<
  Record<keyof CharityCatalogUrlFilters, 'repeated' | 'invalid'>
>;

export function readCharityCatalogUrlState(params: URLSearchParams) {
  const issues: CatalogFilterIssues = {};
  const defaults = DEFAULT_CHARITY_CATALOG_FILTERS;
  function choice<T extends string>(
    key: Exclude<keyof CharityCatalogUrlFilters, 'query'>,
    fallback: T,
    valid: (raw: string) => raw is T,
  ): T | 'all' {
    const name = CATALOG_URL_FILTER_NAMES[key];
    if (!params.has(name)) return fallback;
    const raw = singleFilter(params, name);
    if (raw !== null && valid(raw)) return raw;
    issues[key] = raw === null ? 'repeated' : 'invalid';
    // A missing choice gets a default. An ambiguous one has no applied chip or result.
    return 'all';
  }
  const query = singleFilter(params, CATALOG_URL_FILTER_NAMES.query);
  if (query === null) issues.query = 'repeated';
  const filters: CharityCatalogUrlFilters = {
    query: query ?? '',
    allowedForMe: choice('allowedForMe', defaults.allowedForMe, isAccess),
    allowedLevel: choice('allowedLevel', defaults.allowedLevel, isLevel),
    currentlyAvailable: choice('currentlyAvailable', defaults.currentlyAvailable, isAccess),
    availableForMe: choice('availableForMe', defaults.availableForMe, isAccess),
    modelType: choice('modelType', defaults.modelType, isModelType),
  };
  return { filters, issues };
}

/** Only an explicit edit resolves a duplicate or an unrecognized value in a link. */
export function writeCharityCatalogFilters(
  params: URLSearchParams,
  changes: Partial<CharityCatalogUrlFilters>,
): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const field of Object.keys(CATALOG_URL_FILTER_NAMES) as (keyof CharityCatalogUrlFilters)[]) {
    const name = CATALOG_URL_FILTER_NAMES[field];
    if (changes[field] === undefined && params.has(name)) continue;
    const value = changes[field] ?? DEFAULT_CHARITY_CATALOG_FILTERS[field];
    if (value === '' || (field === 'availableForMe' && value === 'all')) next.delete(name);
    else next.set(name, value);
  }
  return next;
}

export function charityCatalogFilterKey(filters: CharityCatalogUrlFilters): string {
  return [
    filters.query,
    filters.allowedForMe,
    filters.allowedLevel,
    filters.currentlyAvailable,
    filters.availableForMe,
    filters.modelType,
  ].join('\u001f');
}

function normalizePublicDescription(value: unknown): string {
  const description = string(value, 'charity catalog public description', { multiline: true });
  if (!wellFormedUTF8(description) || description.includes('\r')) {
    invalidResponse('charity catalog public description');
  }
  for (const character of description) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint >= 0x7f && codePoint <= 0x9f) {
      invalidResponse('charity catalog public description');
    }
  }
  return description;
}

function normalizeAllowedLevels(value: unknown): number[] {
  const raw = array(value, 'charity catalog allowed levels', 6);
  const levels = raw.map((entry) => integer(entry, 'charity catalog allowed level', 1, 6));
  for (let index = 1; index < levels.length; index += 1) {
    if (levels[index] <= levels[index - 1]) invalidResponse('charity catalog allowed levels');
  }
  return levels;
}

export function normalizeCatalogModel(
  value: unknown,
  type: CatalogModelTypeFilter = 'all',
): CatalogModel {
  const required = [
    'model_types',
    'id',
    'provider',
    'model',
    'full_name',
    'pricing',
    'discount',
    'recurring_discount',
    'effective_discount',
    'public_description',
    'enabled',
    'allowed_levels',
    'level_allowed',
    'currently_available',
    'available_for_me',
    'available_types',
    'usable_types',
    'availability',
  ];
  const root = record(
    value,
    [...required, 'recent_success', 'auto_ignore_unsupported_parameters'],
    'charity catalog model',
    required,
  );
  const capability = normalizeCharityCapabilityModel({
    id: root.id,
    provider: root.provider,
    model: root.model,
    full_name: root.full_name,
    model_types: root.model_types,
    ...(root.auto_ignore_unsupported_parameters !== undefined
      ? { auto_ignore_unsupported_parameters: root.auto_ignore_unsupported_parameters }
      : {}),
    pricing: root.pricing,
    discount: root.discount,
    recurring_discount: root.recurring_discount,
    effective_discount: root.effective_discount,
    ...(root.recent_success !== undefined ? { recent_success: root.recent_success } : {}),
  });
  const enabled = boolean(root.enabled, 'charity catalog enabled');
  const allowedLevels = normalizeAllowedLevels(root.allowed_levels);
  const levelAllowed = boolean(root.level_allowed, 'charity catalog level allowance');
  const availability = oneOf(
    root.availability,
    CATALOG_AVAILABILITIES,
    'charity catalog availability',
  );
  const currentlyAvailable = boolean(
    root.currently_available,
    'charity catalog current availability',
  );
  const availableTypes = normalizeSuppliedTypes(root.available_types, capability.modelTypes);
  const usableTypes = normalizeSuppliedTypes(root.usable_types, capability.modelTypes);
  const availableForMe = boolean(root.available_for_me, 'caller availability');
  const matches = (types: ModelType[]) =>
    type === 'all' ? types.length > 0 : types.includes(type);
  if (
    (availability === 'model_disabled' && enabled) ||
    (availability === 'level_denied' && (!enabled || levelAllowed)) ||
    ((availability === 'no_usable_key' || availability === 'available') &&
      (!enabled || !levelAllowed))
  ) {
    invalidResponse('charity catalog availability state');
  }
  if (
    !matches(capability.modelTypes) ||
    matches(availableTypes) !== currentlyAvailable ||
    matches(usableTypes) !== availableForMe ||
    (availability === 'available') !== availableForMe ||
    ((!enabled || availability === 'feature_disabled') && availableTypes.length > 0) ||
    (availability !== 'available' && availability !== 'no_usable_key' && usableTypes.length > 0)
  ) {
    invalidResponse('charity catalog current availability state');
  }
  return {
    ...capability,
    publicDescription: normalizePublicDescription(root.public_description),
    enabled,
    allowedLevels,
    levelAllowed,
    availability,
    currentlyAvailable,
    availableForMe,
    availableTypes,
    usableTypes,
  };
}

export function normalizeCharityCatalog(
  value: unknown,
  type: CatalogModelTypeFilter = 'all',
): CharityCatalog {
  const root = record(
    value,
    ['models', 'pagination', 'donation_intake', 'server_now'],
    'charity catalog',
  );
  const pagination = normalizePageMetadata(root.pagination);
  const models = array(root.models, 'charity catalog models', pagination.page_size).map((model) =>
    normalizeCatalogModel(model, type),
  );
  const total = BigInt(pagination.total_items);
  const page = BigInt(pagination.page);
  const pageSize = BigInt(pagination.page_size);
  const remaining = total - (page - 1n) * pageSize;
  const expectedItems = remaining > pageSize ? pageSize : remaining;
  if (expectedItems < 0n || BigInt(models.length) !== expectedItems) {
    invalidResponse('charity catalog page');
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const model of models) {
    if (ids.has(model.id)) invalidResponse('charity catalog model identities');
    if (names.has(model.fullName)) invalidResponse('charity catalog model names');
    ids.add(model.id);
    names.add(model.fullName);
  }
  return {
    models,
    pagination,
    donationIntake: oneOf(
      root.donation_intake,
      ['open', 'closed'] as const,
      'charity catalog donation intake',
    ),
    serverNow: unixSecond(root.server_now, 'charity catalog server time'),
  };
}

export async function getCharityCatalog(
  filter: CatalogFilter,
  signal?: AbortSignal,
): Promise<CharityCatalog> {
  const normalized = normalizedFilter(filter);
  const query = new URLSearchParams({
    view: 'catalog',
    page: normalized.page,
    page_size: String(normalized.pageSize),
  });
  if (normalized.query !== '') query.set('q', normalized.query);
  if (normalized.allowedForMe !== 'all') query.set('allowed_for_me', normalized.allowedForMe);
  if (normalized.allowedLevel !== 'all') query.set('allowed_level', normalized.allowedLevel);
  if (normalized.currentlyAvailable !== 'all') {
    query.set('currently_available', normalized.currentlyAvailable);
  }
  if (normalized.availableForMe !== 'all') query.set('available_for_me', normalized.availableForMe);
  if (normalized.modelType !== 'all') query.set('model_type', normalized.modelType);
  const result = normalizeCharityCatalog(
    await apiFetch<unknown>(`/api/charity/models?${query.toString()}`, { signal }),
    normalized.modelType,
  );
  validatePageResponse(result.pagination, normalized.page, normalized.pageSize);
  return result;
}

export function useCharityCatalog(
  accountID: string | undefined,
  filter: CatalogFilter,
  enabled = true,
) {
  const queryClient = useQueryClient();
  const handledError = useRef<unknown>(null);
  const queryKey = accountID
    ? charityCatalogKeys.page(accountID, filter)
    : ([...charityCatalogKeys.all, 'none'] as const);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getCharityCatalog(filter, signal),
    enabled: enabled && Boolean(accountID),
    placeholderData: accountID && enabled ? retainQueryScope(queryKey.slice(0, -2)) : undefined,
    retry: false,
    staleTime: 15_000,
  });
  useEffect(() => {
    if (accountID === undefined) {
      handledError.current = null;
      return;
    }
    if (!query.error || handledError.current === query.error || !isUnauthorized(query.error)) {
      return;
    }
    handledError.current = query.error;
    clearStationSession(queryClient, 'steward');
  }, [accountID, query.error, queryClient]);
  return query;
}
