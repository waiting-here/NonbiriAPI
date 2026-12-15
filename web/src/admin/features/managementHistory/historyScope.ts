import { singleFilter } from '@shared/operations/useSearchDraft';
import { exceedsSearchLimit } from '@shared/utils/textLimits';
import { historyFilterFields, type Filter } from './api';

export const sources = ['web', 'caller_key', 'mainstream_rule', 'ai_auto', 'ai_manual'];
export const outcomes = [
  'succeeded',
  'partial',
  'failed',
  'rejected',
  'no_change',
  'accepted',
  'unknown',
];
export const individualFields = [
  'search',
  'event_id',
  'target_kind',
  'target_id',
  'group_key',
] as const;
export const lastMillis = 253402300799999;
export const localSearchParam = 'mh_local';
export type HistoryField = keyof Filter;

export function needsIndividual(filter: Filter) {
  return individualFields.filter((name) => filter[name]);
}

export function textProblem(field: HistoryField, value: string) {
  if (
    field === 'search' ||
    field === 'actor_id' ||
    field === 'authorizer_id' ||
    field === 'target_id'
  ) {
    const bytes = field === 'search' ? 256 : 192;
    if (exceedsSearchLimit(value, { bytes })) return bytes;
    if (value.includes('\0') || value.includes('\r') || /[\ud800-\udfff]/u.test(value))
      return 'text';
  } else if (value.length > 160 || /[^A-Za-z0-9_./:{} -]/.test(value)) return 'token';
}

interface SavedSearch {
  account: string;
  value: string;
}

export function readHistoryScope(params: URLSearchParams, account: string, saved?: SavedSearch) {
  const filter: Filter = {};
  const invalid = new Set<HistoryField>();
  for (const field of historyFilterFields) {
    if (field === 'search') continue;
    const value = singleFilter(params, 'mh_' + field);
    if (value === '') continue;
    if (value === null) {
      invalid.add(field);
    } else if (field === 'time_from' || field === 'time_to') {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n <= 0 || n > lastMillis || String(n) !== value)
        invalid.add(field);
      else filter[field] = n;
    } else if (
      field === 'source'
        ? !sources.includes(value)
        : field === 'outcome'
          ? !outcomes.includes(value)
          : textProblem(field, value)
    ) {
      invalid.add(field);
    } else filter[field] = value;
  }
  if (filter.time_from && filter.time_to && filter.time_from >= filter.time_to)
    invalid.add('time_to');
  if (filter.target_id && !filter.target_kind) invalid.add('target_id');

  // The URL notes that a search is needed. Only this account's history entry has the text.
  // Accept older entries that predate the marker, without reading any raw search parameter.
  if (
    params.has('mh_search') ||
    (params.has(localSearchParam) && singleFilter(params, localSearchParam) !== '1')
  ) {
    invalid.add('search');
  } else if (params.has(localSearchParam) || saved) {
    if (
      account &&
      saved?.account === account &&
      typeof saved.value === 'string' &&
      saved.value &&
      !textProblem('search', saved.value)
    )
      filter.search = saved.value;
    else invalid.add('search');
  }
  return { filter, invalid: [...invalid] };
}
