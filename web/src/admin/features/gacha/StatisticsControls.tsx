import { Fragment, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FilterBar } from '@shared/components/ui';
import {
  searchLimit,
  validStatisticsSearch,
  type useStatisticsSearch,
} from './useStatisticsSearch';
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
