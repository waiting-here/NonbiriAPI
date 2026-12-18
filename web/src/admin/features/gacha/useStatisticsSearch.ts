import { singleFilter, useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import type { PoolSort, CardSort } from './types';

export const searchLimit = 128;
export function validStatisticsSearch(query: string) {
  return !exceedsCodePointLimit(query, searchLimit);
}

export function useStatisticsSearch(area: 'pool' | 'card' | 'shop', sort: PoolSort | CardSort) {
  const [params, setParams] = useSearchState();
  const prefix = 'stats_' + area + '_';
  const raw = singleFilter(params, prefix + 'q');
  const rawSort = singleFilter(params, prefix + 'sort');
  const invalidSort = rawSort !== '' && rawSort !== sort;
  const applied = raw?.trim() ?? '';
  const [draft, setDraft] = useSearchDraft(raw === null ? null : applied, prefix + 'q');
  const duplicate = raw === null;
  const valid = !duplicate && !invalidSort && validStatisticsSearch(applied);
  const update = (key: 'q' | 'sort' | 'reset', value = '') => {
    if (key === 'reset') setDraft('');
    if (key === 'q') setDraft(value);
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (key === 'reset') {
        next.delete(prefix + 'q');
        next.delete(prefix + 'sort');
      } else if (value) next.set(prefix + key, value);
      else next.delete(prefix + key);
      next.delete(
        area === 'shop'
          ? 'stats_shop_page'
          : area === 'pool'
            ? 'stats_pools_page'
            : 'stats_cards_page',
      );
      return next;
    });
  };
  return { area, sort, draft, setDraft, applied, valid, duplicate, invalidSort, update };
}
