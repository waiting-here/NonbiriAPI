import { Fragment, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FilterBar } from '@shared/components/ui';
import { singleFilter, useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import type { PoolSort, CardSort } from './types';
import { formatCount } from '@shared/utils/formatNumber';

export function StatisticsCount({ value }: { value: string }) {
  const exact = formatCount(value).display;
  const groups = exact.split(',');
  return (
    <span className="gacha-stats-count" aria-label={exact} title={exact}>
      {groups.map((group, index) => (
        <Fragment key={index}>
          <span className="gacha-stats-count-group">
            {group}
            {index < groups.length - 1 ? ',' : ''}
          </span>
          {index < groups.length - 1 ? <wbr /> : null}
        </Fragment>
      ))}
    </span>
  );
}

const searchLimit = 128;
function validStatisticsSearch(query: string) {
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

export function StatisticsFilters({
  filters,
  query,
}: {
  filters: ReturnType<typeof useStatisticsSearch>;
  query: ComponentProps<typeof FilterBar>['query'];
}) {
  const { t } = useTranslation();
  const { area, sort, draft, setDraft, applied, valid, duplicate, invalidSort, update } = filters;
  const pools = area === 'pool';
  const term = draft.trim();
  const tooLong = !validStatisticsSearch(term);
  const error = tooLong
    ? t('common.searchTooLong', { limit: searchLimit })
    : duplicate && !term
      ? t('common.repeatedFilter')
      : undefined;
  return (
    <FilterBar
      query={query}
      ariaLabel={t(pools ? 'admin.gachaStats.poolFilters' : 'admin.gachaStats.cardFilters')}
      activeCount={
        Number(Boolean(applied) && valid) + Number(sort !== (pools ? 'recent' : 'count'))
      }
      secondaryAlwaysVisible
      submitDisabled={tooLong || (duplicate && !term)}
      onSubmit={() => update('q', term)}
      onReset={() => update('reset')}
      search={
        <Field
          label={t(pools ? 'admin.gachaStats.searchPools' : 'admin.gachaStats.searchCards')}
          error={error}
        >
          {(props) => (
            <input
              {...props}
              type="search"
              placeholder={t(
                pools
                  ? 'admin.gachaStats.searchPoolsPlaceholder'
                  : 'admin.gachaStats.searchCardsPlaceholder',
              )}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </Field>
      }
      secondary={
        <Field
          error={invalidSort ? t('common.invalidFilterChoice') : undefined}
          label={t(pools ? 'admin.gachaStats.poolOrder' : 'admin.gachaStats.cardOrder')}
        >
          {(props) => (
            <select
              {...props}
              value={invalidSort ? '' : sort}
              onChange={(event) => update('sort', event.target.value)}
            >
              {invalidSort && (
                <option value="" disabled>
                  {t('common.chooseFilter')}
                </option>
              )}
              {pools ? (
                <>
                  <option value="recent">{t('admin.gachaStats.recentFirst')}</option>
                  <option value="draws">{t('admin.gachaStats.mostDraws')}</option>
                </>
              ) : (
                <>
                  <option value="count">
                    {t(
                      area === 'shop'
                        ? 'admin.gachaShopStats.mostRedeemed'
                        : 'admin.gachaStats.mostAcquired',
                    )}
                  </option>
                  <option value="rarity">{t('admin.gachaStats.rarityOrder')}</option>
                  <option value="name">{t('admin.gachaStats.nameOrder')}</option>
                </>
              )}
            </select>
          )}
        </Field>
      }
    />
  );
}
