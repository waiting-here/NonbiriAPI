import { useRateLimitRefresh } from '@shared/operations/useRateLimitRefresh';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { contextPriceProps, contextRows } from './contextPrices';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { formatLevelRanges } from '@shared/utils/levels';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchState } from '@shared/operations/useSearchState';
import { CharityPriceTable, type CharityPriceRow } from '@shared/components/CharityPriceTable';
import { Button, DataTable, Field, FilterBar, StatusBadge } from '@shared/components/ui';
import type { StatusTone } from '@shared/components/ui/StatusBadge';
import { CopyValue } from '@shared/components/CopyValue';
import { ModelPreflightSheet } from '../core/ModelPreflightSheet';
import { Icon } from '@shared/components/Icon';
import { RecentCharitySuccess } from '@shared/components/DonationControlFacts';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { type PageSize } from '@shared/operations/pageNumbers';
import {
  MODEL_TYPE_CHOICES,
  MODEL_TYPE_GROUP_LABEL_KEYS,
  modelTypeGroup,
} from '@shared/modelTypes';
import {
  canonicalCharityCatalogSearch,
  charityCatalogFilterKey,
  DEFAULT_CHARITY_CATALOG_FILTERS,
  readCharityCatalogUrlState,
  writeCharityCatalogFilters,
  useCharityCatalog,
  type CatalogAccessFilter,
  type CatalogAvailability,
  type CatalogAvailabilityFilter,
  type CatalogFilter,
  type CatalogLevelFilter,
  type CatalogModelTypeFilter,
  type CatalogModel,
} from './catalog';
import './catalog.css';

const MAX_QUERY_CODE_POINTS = 128;
const MAX_QUERY_BYTES = 512;
const AVAILABILITY_COPY: Record<CatalogAvailability, string> = {
  feature_disabled: 'user.charity.catalog.availability.feature_disabled',
  model_disabled: 'user.charity.catalog.availability.model_disabled',
  level_denied: 'user.charity.catalog.availability.level_denied',
  no_usable_key: 'user.charity.catalog.availability.no_usable_key',
  available: 'user.charity.catalog.availability.available',
};
const AVAILABILITY_TONE: Record<CatalogAvailability, StatusTone> = {
  feature_disabled: 'bad',
  model_disabled: 'neutral',
  level_denied: 'neutral',
  no_usable_key: 'warn',
  available: 'ok',
};

function boundQueryDraft(value: string): string {
  const encoder = new TextEncoder();
  let result = '';
  let codePoints = 0;
  let bytes = 0;
  for (const character of value) {
    if (codePoints >= MAX_QUERY_CODE_POINTS) break;
    const characterBytes = encoder.encode(character).byteLength;
    if (bytes + characterBytes > MAX_QUERY_BYTES) break;
    result += character;
    codePoints += 1;
    bytes += characterBytes;
  }
  return result;
}

function priceRows(model: CatalogModel, translate: (key: string) => string): CharityPriceRow[] {
  return contextRows(model.pricing, translate);
}

function discountProps(model: CatalogModel) {
  return {
    enabled: model.discount.enabled,
    percent: model.discount.percent,
    ...(model.discount.startAt !== null ? { startAt: model.discount.startAt } : {}),
    ...(model.discount.endAt !== null ? { endAt: model.discount.endAt } : {}),
  };
}

function CatalogFilters({
  filter,
  onQuerySubmit,
  onAccessChange,
  onLevelChange,
  onAvailabilityChange,
  onModelTypeChange,
  onClear,
}: {
  filter: CatalogFilter;
  onQuerySubmit: (query: string) => void;
  onAccessChange: (value: CatalogAccessFilter) => void;
  onLevelChange: (value: CatalogLevelFilter) => void;
  onAvailabilityChange: (value: CatalogAvailabilityFilter) => void;
  onModelTypeChange: (value: CatalogModelTypeFilter) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const [queryDraft, setQueryDraft] = useState(filter.query);
  const [submittedQuery, setSubmittedQuery] = useState(filter.query);
  if (submittedQuery !== filter.query) {
    setSubmittedQuery(filter.query);
    setQueryDraft(filter.query);
  }
  const clear = () => {
    setQueryDraft('');
    onClear();
  };
  const chips = [
    ...(filter.query
      ? [
          {
            key: 'query',
            label: filter.query,
            removeLabel: t('user.charity.presentation.removeSearch', { query: filter.query }),
            onRemove: () => onQuerySubmit(''),
          },
        ]
      : []),
    ...(filter.modelType === 'all'
      ? []
      : [
          {
            key: 'model-type',
            label: t(MODEL_TYPE_GROUP_LABEL_KEYS[modelTypeGroup(filter.modelType)]),
            removeLabel: t('user.charity.presentation.removeModelType'),
            onRemove: () => onModelTypeChange('all'),
          },
        ]),
    ...(filter.allowedForMe === 'all'
      ? []
      : [
          {
            key: 'access',
            label: t(
              filter.allowedForMe === 'true'
                ? 'user.charity.catalog.accessAllowed'
                : 'user.charity.catalog.accessDenied',
            ),
            removeLabel: t('user.charity.presentation.removeAccess'),
            onRemove: () => onAccessChange('all'),
          },
        ]),
    ...(filter.currentlyAvailable === 'all'
      ? []
      : [
          {
            key: 'availability',
            label: t(
              filter.currentlyAvailable === 'true'
                ? 'user.charity.catalog.availabilityAllowed'
                : 'user.charity.catalog.availabilityDenied',
            ),
            removeLabel: t('user.charity.presentation.removeAvailability'),
            onRemove: () => onAvailabilityChange('all'),
          },
        ]),
    ...(filter.allowedLevel === 'all'
      ? []
      : [
          {
            key: 'level',
            label: t('user.charity.catalog.level', { level: filter.allowedLevel }),
            removeLabel: t('user.charity.presentation.removeLevel'),
            onRemove: () => onLevelChange('all'),
          },
        ]),
  ];
  return (
    <div className="economy-catalog-filters">
      <FilterBar
        persistKey="charity-catalog-filters"
        search={
          <>
            <Field label={t('user.charity.catalog.search')}>
              {(props) => (
                <input
                  {...props}
                  type="search"
                  placeholder={t('user.charity.catalog.searchPlaceholder')}
                  value={queryDraft}
                  maxLength={MAX_QUERY_BYTES}
                  onChange={(event) => setQueryDraft(boundQueryDraft(event.target.value))}
                />
              )}
            </Field>
          </>
        }
        onReset={clear}
        resetLabel={t('user.charity.presentation.clearFilters')}
        resetDisabled={!queryDraft && chips.length === 0}
        activeCount={chips.length - Number(Boolean(filter.query))}
        chips={chips}
        onSubmit={() => onQuerySubmit(queryDraft)}
        secondary={
          <>
            <Field label={t('user.charity.catalog.typeFilter')}>
              {(field) => (
                <select
                  {...field}
                  value={filter.modelType === 'all' ? 'all' : modelTypeGroup(filter.modelType)}
                  onChange={(event) =>
                    onModelTypeChange(event.target.value as CatalogModelTypeFilter)
                  }
                >
                  <option value="all">{t('user.charity.catalog.typeAll')}</option>
                  {MODEL_TYPE_CHOICES.map((modelType) => (
                    <option key={modelType} value={modelType}>
                      {t(MODEL_TYPE_GROUP_LABEL_KEYS[modelType])}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('user.charity.catalog.accessFilter')} size="short">
              {(field) => (
                <select
                  {...field}
                  value={filter.allowedForMe}
                  onChange={(event) => onAccessChange(event.target.value as CatalogAccessFilter)}
                >
                  <option value="all">{t('user.charity.catalog.accessAll')}</option>
                  <option value="true">{t('user.charity.catalog.accessAllowed')}</option>
                  <option value="false">{t('user.charity.catalog.accessDenied')}</option>
                </select>
              )}
            </Field>
            <Field label={t('user.charity.catalog.availabilityFilter')} size="short">
              {(field) => (
                <select
                  {...field}
                  value={filter.currentlyAvailable}
                  onChange={(event) =>
                    onAvailabilityChange(event.target.value as CatalogAvailabilityFilter)
                  }
                >
                  <option value="all">{t('user.charity.catalog.availabilityAll')}</option>
                  <option value="true">{t('user.charity.catalog.availabilityAllowed')}</option>
                  <option value="false">{t('user.charity.catalog.availabilityDenied')}</option>
                </select>
              )}
            </Field>
            <Field label={t('user.charity.catalog.levelFilter')} size="short">
              {(field) => (
                <select
                  {...field}
                  value={filter.allowedLevel}
                  onChange={(event) => onLevelChange(event.target.value as CatalogLevelFilter)}
                >
                  <option value="all">{t('user.charity.catalog.levelAll')}</option>
                  {[1, 2, 3, 4, 5, 6].map((level) => (
                    <option key={level} value={level}>
                      {t('user.charity.catalog.level', { level })}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </>
        }
      />
    </div>
  );
}

export function CharityCatalogPanel({
  accountID,
  enabled = true,
}: {
  accountID: string | undefined;
  enabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [searchParams, setSearchParams] = useSearchState();
  const [preflightModel, setPreflightModel] = useState<CatalogModel | null>(null);
  const urlState = readCharityCatalogUrlState(searchParams);
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'charity-catalog',
    scopeKey: accountID ?? 'anonymous',
    scopeReady: Boolean(accountID),
    resetKey: charityCatalogFilterKey(urlState.filters),
  });
  const filter: CatalogFilter = {
    ...urlState.filters,
    page: pager.page,
    pageSize: pager.pageSize,
  };
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const catalog = useCharityCatalog(accountID, filter, enabled);

  useEffect(() => {
    if (!urlState.needsNormalization) return;
    const canonical = canonicalCharityCatalogSearch(searchParams);
    if (canonical.toString() !== searchParams.toString()) {
      setSearchParams(canonicalCharityCatalogSearch, { replace: true });
    }
  }, [searchParams, setSearchParams, urlState.needsNormalization]);

  const pageData = catalog.data;
  const busy = catalog.isFetching;
  useRateLimitRefresh(
    enabled && pageData && !catalog.isPlaceholderData
      ? pageData.models.map(({ effectiveDiscount }) => {
          const next = effectiveDiscount.next_change_at;
          return next === null || next <= pageData.serverNow
            ? null
            : Math.ceil(catalog.dataUpdatedAt / 1000) + next - pageData.serverNow;
        })
      : [],
    () => catalog.refetch({ throwOnError: true }),
  );
  const toggleDescription = (modelID: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(modelID)) next.delete(modelID);
      else next.add(modelID);
      return next;
    });
  };
  const submitQuery = (query: string) => {
    setExpanded(new Set());
    setSearchParams(
      (previous) => {
        const next = writeCharityCatalogFilters(previous, {
          ...readCharityCatalogUrlState(previous).filters,
          query,
        });
        next.delete('page');
        next.set('page', '1');
        return next;
      },
      { replace: false },
    );
  };
  const updateFilter = (changes: Partial<typeof DEFAULT_CHARITY_CATALOG_FILTERS>) => {
    setExpanded(new Set());
    setSearchParams((previous) => {
      const current = readCharityCatalogUrlState(previous).filters;
      const next = writeCharityCatalogFilters(previous, { ...current, ...changes });
      next.delete('page');
      next.set('page', '1');
      return next;
    });
  };
  const changeAccess = (allowedForMe: CatalogAccessFilter) => updateFilter({ allowedForMe });
  const changeLevel = (allowedLevel: CatalogLevelFilter) => updateFilter({ allowedLevel });
  const changeAvailability = (currentlyAvailable: CatalogAvailabilityFilter) =>
    updateFilter({ currentlyAvailable });
  const changeModelType = (modelType: CatalogModelTypeFilter) => updateFilter({ modelType });
  const clearFilters = () =>
    updateFilter({
      query: '',
      allowedForMe: 'all',
      currentlyAvailable: 'all',
      allowedLevel: 'all',
      modelType: 'all',
    });
  const changePageSize = (pageSize: PageSize) => {
    setExpanded(new Set());
    pager.setPageSize(pageSize);
  };
  const priceCount = pageData?.models.length ?? 0;
  const hasCatalogFilters =
    Boolean(filter.query) ||
    filter.allowedForMe !== 'all' ||
    filter.allowedLevel !== 'all' ||
    filter.currentlyAvailable !== 'all' ||
    filter.modelType !== 'all';
  const changePage = (page: string) => {
    setExpanded(new Set());
    pager.setPage(page);
  };

  return (
    <Card className="economy-catalog-card">
      <h2>{t('user.charity.catalog.title')}</h2>
      <p className="nb-sub">{t('user.charity.catalog.pricingHelp')}</p>
      <CatalogFilters
        filter={filter}
        onQuerySubmit={submitQuery}
        onAccessChange={changeAccess}
        onLevelChange={changeLevel}
        onAvailabilityChange={changeAvailability}
        onModelTypeChange={changeModelType}
        onClear={clearFilters}
      />
      <QueryFeedback query={catalog} />
      {catalog.isPending && !pageData ? (
        <LoadingState />
      ) : catalog.error ? (
        <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
      ) : pageData ? (
        <div className="economy-catalog-results" aria-busy={busy}>
          {busy && (
            <span className="sr-only" role="status">
              {t('common.loading')}
            </span>
          )}
          {priceCount === 0 ? (
            <EmptyState
              title={t('user.charity.catalog.emptyTitle')}
              body={
                filter.query
                  ? t('user.charity.presentation.noSearchMatch', { query: filter.query })
                  : hasCatalogFilters
                    ? t('user.charity.presentation.filteredEmpty')
                    : t('user.charity.catalog.emptyBody')
              }
              action={
                filter.query ? (
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary"
                    onClick={() => submitQuery('')}
                  >
                    {t('user.charity.presentation.clearSearch')}
                  </button>
                ) : hasCatalogFilters ? (
                  <button type="button" className="nb-btn nb-btn--secondary" onClick={clearFilters}>
                    {t('user.charity.presentation.showAll')}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              caption={t('user.charity.catalog.modelsList')}
              rows={pageData.models}
              rowKey={(model) => model.id}
              columns={[
                {
                  key: 'name',
                  header: t('user.charity.modelName'),
                  cell: 'title',
                  render: (model) => (
                    <>
                      <button
                        type="button"
                        className="charity-model-name"
                        aria-expanded={expanded.has(model.id)}
                        aria-controls={`charity-model-${model.id}`}
                        onClick={() => toggleDescription(model.id)}
                      >
                        <code>{model.fullName}</code>
                        <Icon name={expanded.has(model.id) ? 'chevron-down' : 'chevron-right'} />
                      </button>
                      <ModelTypesSummary value={model.modelTypes} />
                      {model.publicDescription ? (
                        <div className="charity-catalog-description">
                          <span className="nb-sub charity-catalog-summary">
                            {model.publicDescription}
                          </span>
                          {Array.from(model.publicDescription).length > 80 ||
                          model.publicDescription.includes('\n') ? (
                            <button
                              type="button"
                              className="nb-btn nb-btn--link charity-catalog-more"
                              aria-expanded={expanded.has(model.id)}
                              aria-controls={`charity-model-${model.id}`}
                              onClick={() => toggleDescription(model.id)}
                            >
                              {t(
                                expanded.has(model.id)
                                  ? 'user.charity.catalog.collapseDescription'
                                  : 'user.charity.catalog.expandDescription',
                              )}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ),
                },
                {
                  key: 'status',
                  header: t('user.charity.presentation.status'),
                  cell: 'status',
                  render: (model) => (
                    <StatusBadge tone={AVAILABILITY_TONE[model.availability]}>
                      {t(AVAILABILITY_COPY[model.availability])}
                    </StatusBadge>
                  ),
                },
                {
                  key: 'price',
                  header: t('user.charity.userPrice'),
                  mobileLabel: t('user.charity.userPrice'),
                  cell: 'meta',
                  render: (model) => (
                    <CharityPriceTable
                      {...contextPriceProps(model.pricing, t)}
                      compact
                      mode={model.pricing.mode}
                      rows={priceRows(model, t)}
                      serverNow={pageData.serverNow}
                      effectiveDiscount={model.effectiveDiscount}
                      recurringDiscount={model.recurringDiscount}
                      discount={discountProps(model)}
                    />
                  ),
                },
                {
                  key: 'levels',
                  header: t('user.charity.catalog.allowedLevels'),
                  mobileLabel: t('user.charity.catalog.allowedLevels'),
                  cell: 'meta',
                  render: (model) =>
                    model.allowedLevels.length
                      ? formatLevelRanges(
                          model.allowedLevels,
                          i18n.language.startsWith('zh') ? '、' : ', ',
                        )
                      : t('user.charity.catalog.noAllowedLevels'),
                },
                {
                  key: 'copy',
                  header: t('common.workflow.actions'),
                  cell: 'action',
                  align: 'action',
                  render: (model) => (
                    <div className="nb-actions">
                      <CopyValue
                        showValue={false}
                        variant="secondary"
                        value={model.fullName}
                        label={t('user.charity.modelName')}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setPreflightModel(model)}
                      >
                        {t('user.core.preflight.openAction')}
                      </Button>
                    </div>
                  ),
                },
              ]}
              renderDetail={(model) =>
                expanded.has(model.id) ? (
                  <section
                    id={`charity-model-${model.id}`}
                    className="charity-model-detail"
                    aria-label={model.fullName}
                  >
                    {model.publicDescription ? <p>{model.publicDescription}</p> : null}
                    <CharityPriceTable
                      {...contextPriceProps(model.pricing, t)}
                      mode={model.pricing.mode}
                      rows={priceRows(model, t)}
                      serverNow={pageData.serverNow}
                      effectiveDiscount={model.effectiveDiscount}
                      recurringDiscount={model.recurringDiscount}
                      discount={discountProps(model)}
                    />
                    <RecentCharitySuccess value={model.recentSuccess} />
                    <p>
                      {t('user.charity.catalog.yourAccess')}:{' '}
                      {t(
                        model.levelAllowed
                          ? 'user.charity.catalog.allowedForMe'
                          : 'user.charity.catalog.deniedForMe',
                      )}
                    </p>
                    {!model.levelAllowed ? (
                      <p>
                        {t('user.charity.catalog.resourceAvailability')}:{' '}
                        {t(
                          model.currentlyAvailable
                            ? 'user.charity.catalog.currentlyAvailable'
                            : 'user.charity.catalog.currentlyUnavailable',
                        )}
                      </p>
                    ) : null}
                  </section>
                ) : null
              }
            />
          )}
          <div className="economy-catalog-pagination">
            <PagePagination
              metadata={pageData.pagination}
              busy={busy}
              onPageChange={changePage}
              onPageSizeChange={changePageSize}
              requestedPage={filter.page}
            />
          </div>
        </div>
      ) : (
        <LoadingState />
      )}
      <ModelPreflightSheet
        open={Boolean(preflightModel)}
        onClose={() => setPreflightModel(null)}
        accountId={accountID}
        modelName={preflightModel?.fullName ?? null}
        modelTypes={preflightModel?.modelTypes}
      />
    </Card>
  );
}
