import { SamplingPolicySummary } from '@shared/components/SamplingPolicy';
import { TextSummary } from '@shared/components/TextSummary';
import { usePriceRefresh } from '@shared/operations/usePriceRefresh';
import { isTemporaryReadError } from '@shared/query/http';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { contextPriceProps, contextRows } from './contextPrices';
import { ModelCallName } from '@shared/components/ModelCallName';
import { ModelTypesSummary } from '@shared/components/ModelTypesField';
import { formatLevelRanges } from '@shared/utils/levels';
import { useRef, useState, type MouseEventHandler, type RefObject } from 'react';
import { withWordBreaks } from '@shared/components/messageText';
import { focusAfterClear } from '@shared/components/ui/focusAfterClear';
import { useTranslation } from 'react-i18next';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { CharityPriceTable, type CharityPriceRow } from '@shared/components/CharityPriceTable';
import {
  Button,
  DataTable,
  Field,
  FilterBar,
  StatusBadge,
  WrappingSelect,
} from '@shared/components/ui';
import type { StatusTone } from '@shared/components/ui/StatusBadge';
import { CopyValue } from '@shared/components/CopyValue';
import { ModelPreflightSheet } from '../core/ModelPreflightSheet';
import { usePreflightAction } from '../core/setupReturn';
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
  type CatalogFilterIssues,
  charityCatalogFilterKey,
  DEFAULT_CHARITY_CATALOG_FILTERS,
  readCharityCatalogUrlState,
  writeCharityCatalogFilters,
  useCharityCatalog,
  validCatalogQuery,
  MAX_QUERY_CODE_POINTS,
  type CatalogAccessFilter,
  type CatalogAvailability,
  type CatalogAvailabilityFilter,
  type CatalogFilter,
  type CatalogLevelFilter,
  type CatalogModelTypeFilter,
  type CatalogModel,
} from './catalog';
import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import './catalog.css';

const AVAILABILITY_COPY: Record<CatalogAvailability, string> = {
  feature_disabled: 'user.charity.catalog.availability.feature_disabled',
  model_disabled: 'user.charity.catalog.availability.model_disabled',
  level_denied: 'user.charity.catalog.availability.level_denied',
  charity_suspended: 'user.charity.catalog.suspended',
  no_usable_key: 'user.charity.catalog.availability.no_usable_key',
  available: 'user.charity.catalog.availability.available',
};
const AVAILABILITY_TONE: Record<CatalogAvailability, StatusTone> = {
  feature_disabled: 'bad',
  model_disabled: 'neutral',
  level_denied: 'neutral',
  charity_suspended: 'warn',
  no_usable_key: 'warn',
  available: 'ok',
};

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

function recoveryLabel(label: string) {
  return (
    <span className="charity-recovery-label">
      {withWordBreaks(label, ['清除', '搜索词', '全部', '筛选', '显示', '模型'])}
    </span>
  );
}

function CatalogFilters({
  searchInput,
  filter,
  issues,
  onQuerySubmit,
  onAccessChange,
  onLevelChange,
  onAvailabilityChange,
  onCallerAvailabilityChange,
  onModelTypeChange,
  onClear,
}: {
  searchInput: RefObject<HTMLInputElement | null>;
  filter: CatalogFilter;
  issues: CatalogFilterIssues;
  onQuerySubmit: (query: string) => void;
  onAccessChange: (value: CatalogAccessFilter) => void;
  onLevelChange: (value: CatalogLevelFilter) => void;
  onAvailabilityChange: (value: CatalogAvailabilityFilter) => void;
  onCallerAvailabilityChange: (value: CatalogAvailabilityFilter) => void;
  onModelTypeChange: (value: CatalogModelTypeFilter) => void;
  onClear: MouseEventHandler<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  const repeated = issues.query === 'repeated';
  const [queryDraft, setQueryDraft] = useSearchDraft(repeated ? null : filter.query);
  const error =
    repeated && !queryDraft
      ? t('common.repeatedFilter')
      : validCatalogQuery(queryDraft)
        ? undefined
        : exceedsCodePointLimit(queryDraft, MAX_QUERY_CODE_POINTS)
          ? t('common.searchTooLong', { limit: MAX_QUERY_CODE_POINTS })
          : t('common.searchCharacters');
  const invalidChoice = Object.keys(issues).some((key) => key !== 'query');
  const pending = repeated || queryDraft !== filter.query;
  function select<T extends string>(
    key: Exclude<keyof CatalogFilterIssues, 'query'>,
    label: string,
    value: T,
    change: (value: T) => void,
    options: readonly { value: T; label: string }[],
  ) {
    const issue = issues[key];
    return (
      <Field
        label={label}
        size={key === 'modelType' ? undefined : 'short'}
        error={
          issue
            ? t(issue === 'repeated' ? 'common.repeatedFilter' : 'common.invalidFilterChoice')
            : undefined
        }
      >
        {(field) => (
          <WrappingSelect
            {...field}
            value={issue ? '' : value}
            onChange={(e) => change(e.target.value as T)}
            options={
              issue
                ? [{ value: '', label: t('common.chooseFilter'), disabled: true }, ...options]
                : options
            }
          />
        )}
      </Field>
    );
  }
  const clear: MouseEventHandler<HTMLButtonElement> = (event) => {
    setQueryDraft('');
    onClear(event);
  };
  const hasSearch = Boolean(filter.query) && validCatalogQuery(filter.query);
  const chips = [
    ...(hasSearch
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
    ...(filter.availableForMe === 'all'
      ? []
      : [
          {
            key: 'caller-availability',
            label: t(
              filter.availableForMe === 'true'
                ? 'user.charity.catalog.canUse'
                : 'user.charity.catalog.cannotUse',
            ),
            removeLabel: t('user.charity.catalog.clearMySupply'),
            onRemove: () => onCallerAvailabilityChange('all'),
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
            <Field
              label={t('user.charity.catalog.search')}
              error={error}
              help={!error && !invalidChoice && pending ? t('common.searchNotApplied') : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  ref={searchInput}
                  type="search"
                  value={queryDraft}
                  onChange={(event) => setQueryDraft(event.target.value)}
                />
              )}
            </Field>
            {repeated && (
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={(event) => {
                  focusAfterClear(event, searchInput.current);
                  setQueryDraft('');
                  onQuerySubmit('');
                }}
              >
                {recoveryLabel(t('user.charity.presentation.clearSearch'))}
              </Button>
            )}
          </>
        }
        onReset={clear}
        resetLabel={recoveryLabel(t('user.charity.presentation.clearFilters'))}
        resetDisabled={
          !queryDraft && !filter.query && chips.length === 0 && !repeated && !invalidChoice
        }
        revealSecondary={invalidChoice}
        activeCount={chips.length - Number(hasSearch)}
        chips={chips}
        submitDisabled={Boolean(error) || invalidChoice}
        onSubmit={() => onQuerySubmit(queryDraft)}
        secondary={
          <>
            {select(
              'modelType',
              t('user.charity.catalog.typeFilter'),
              filter.modelType === 'all' ? 'all' : modelTypeGroup(filter.modelType),
              onModelTypeChange,
              [
                { value: 'all', label: t('user.charity.catalog.typeAll') },
                ...MODEL_TYPE_CHOICES.map((value) => ({
                  value,
                  label: t(MODEL_TYPE_GROUP_LABEL_KEYS[value]),
                })),
              ],
            )}
            {select(
              'allowedForMe',
              t('user.charity.catalog.accessFilter'),
              filter.allowedForMe,
              onAccessChange,
              [
                { value: 'all', label: t('user.charity.catalog.accessAll') },
                { value: 'true', label: t('user.charity.catalog.accessAllowed') },
                { value: 'false', label: t('user.charity.catalog.accessDenied') },
              ],
            )}
            {select(
              'currentlyAvailable',
              t('user.charity.catalog.availabilityFilter'),
              filter.currentlyAvailable,
              onAvailabilityChange,
              [
                { value: 'all', label: t('user.charity.catalog.availabilityAll') },
                { value: 'true', label: t('user.charity.catalog.availabilityAllowed') },
                { value: 'false', label: t('user.charity.catalog.availabilityDenied') },
              ],
            )}
            {select(
              'availableForMe',
              t('user.charity.catalog.mySupply'),
              filter.availableForMe,
              onCallerAvailabilityChange,
              [
                { value: 'all', label: t('user.charity.catalog.availabilityAll') },
                { value: 'true', label: t('user.charity.catalog.canUse') },
                { value: 'false', label: t('user.charity.catalog.cannotUse') },
              ],
            )}
            {select(
              'allowedLevel',
              t('user.charity.catalog.levelFilter'),
              filter.allowedLevel,
              onLevelChange,
              [
                { value: 'all', label: t('user.charity.catalog.levelAll') },
                ...(['1', '2', '3', '4', '5', '6'] as const).map((level) => ({
                  value: level,
                  label: t('user.charity.catalog.level', { level }),
                })),
              ],
            )}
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
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchParams, setSearchParams] = useSearchState();
  const preflight = usePreflightAction(accountID, enabled);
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
  const queryValid = !Object.keys(urlState.issues).length && validCatalogQuery(filter.query);
  const catalog = useCharityCatalog(accountID, filter, enabled && queryValid);

  const pageData = queryValid ? catalog.data : undefined;
  const busy = catalog.isFetching;
  const readPriceTime = usePriceRefresh(
    catalog,
    pageData?.models.map(({ effectiveDiscount }) => effectiveDiscount.next_change_at) ?? [],
  );
  const retained = pageData && !catalog.isPlaceholderData && isTemporaryReadError(catalog.error);
  const retry = () => void catalog.refetch({ cancelRefetch: false });
  // The countdown can expire a frame before the query observer reports
  // fetching. Only an already stale server reply needs a manual retry then.
  const awaitingChange = catalog.isEnabled && !catalog.isPaused && !catalog.error;
  const priceTime = (model: CatalogModel, compact = false) => ({
    readPriceTime,
    checking:
      busy ||
      (awaitingChange &&
        pageData !== undefined &&
        model.effectiveDiscount.next_change_at !== null &&
        model.effectiveDiscount.next_change_at > pageData.serverNow),
    onRefresh: catalog.isEnabled && !(compact && expanded.has(model.id)) ? retry : undefined,
  });
  const toggleDescription = (modelID: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(modelID)) next.delete(modelID);
      else next.add(modelID);
      return next;
    });
  };
  const updateFilter = (changes: Partial<typeof DEFAULT_CHARITY_CATALOG_FILTERS>) => {
    setExpanded(new Set());
    setSearchParams((previous) => {
      const next = writeCharityCatalogFilters(previous, changes);
      next.delete('page');
      next.set('page', '1');
      return next;
    });
  };
  const submitQuery = (query: string) => updateFilter({ query });
  const changeAccess = (allowedForMe: CatalogAccessFilter) => updateFilter({ allowedForMe });
  const changeLevel = (allowedLevel: CatalogLevelFilter) => updateFilter({ allowedLevel });
  const changeAvailability = (currentlyAvailable: CatalogAvailabilityFilter) =>
    updateFilter({ currentlyAvailable });
  const changeModelType = (modelType: CatalogModelTypeFilter) => updateFilter({ modelType });
  const clearFilters: MouseEventHandler<HTMLButtonElement> = (event) => {
    focusAfterClear(event, searchInput.current);
    updateFilter({
      query: '',
      allowedForMe: 'all',
      currentlyAvailable: 'all',
      availableForMe: 'all',
      allowedLevel: 'all',
      modelType: 'all',
    });
  };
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
    filter.availableForMe !== 'all' ||
    filter.modelType !== 'all';
  const changePage = (page: string) => {
    setExpanded(new Set());
    pager.setPage(page);
  };

  return (
    <Card className="economy-catalog-card">
      <h2>{t('user.charity.catalog.title')}</h2>
      <p className="nb-sub">{t('user.charity.catalog.pricingHelp')}</p>
      <p className="nb-small nb-muted">{t('user.charity.catalog.supplyHelp')}</p>
      <CatalogFilters
        searchInput={searchInput}
        filter={filter}
        issues={urlState.issues}
        onQuerySubmit={submitQuery}
        onAccessChange={changeAccess}
        onLevelChange={changeLevel}
        onAvailabilityChange={changeAvailability}
        onCallerAvailabilityChange={(availableForMe) => updateFilter({ availableForMe })}
        onModelTypeChange={changeModelType}
        onClear={clearFilters}
      />
      {queryValid && <QueryFeedback query={catalog} />}
      {retained ? <ErrorState error={catalog.error} onRetry={busy ? undefined : retry} /> : null}
      <div
        {...pager.results(t('user.charity.catalog.modelsList'))}
        className="economy-catalog-results"
        aria-busy={busy}
      >
        {!queryValid ? null : catalog.isPending && !pageData ? (
          <LoadingState />
        ) : catalog.error && !retained ? (
          <ErrorState error={catalog.error} onRetry={retry} />
        ) : pageData ? (
          <>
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
                    : filter.availableForMe === 'true'
                      ? t('user.charity.catalog.noSupply')
                      : hasCatalogFilters
                        ? t('user.charity.presentation.filteredEmpty')
                        : t('user.charity.catalog.emptyBody')
                }
                action={
                  filter.query ? (
                    <button
                      type="button"
                      className="nb-btn nb-btn--secondary"
                      onClick={(event) => {
                        focusAfterClear(event, searchInput.current);
                        submitQuery('');
                      }}
                    >
                      {recoveryLabel(t('user.charity.presentation.clearSearch'))}
                    </button>
                  ) : filter.availableForMe === 'true' ? (
                    <div className="nb-actions">
                      <Button type="button" variant="secondary" disabled={busy} onClick={retry}>
                        {t('common.retry')}
                      </Button>
                      <Button type="button" variant="secondary" onClick={clearFilters}>
                        {recoveryLabel(t('user.charity.presentation.showAll'))}
                      </Button>
                    </div>
                  ) : hasCatalogFilters ? (
                    <button
                      type="button"
                      className="nb-btn nb-btn--secondary"
                      onClick={clearFilters}
                    >
                      {recoveryLabel(t('user.charity.presentation.showAll'))}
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
                          <code>
                            <ModelCallName value={model.fullName} />
                          </code>
                          <Icon name={expanded.has(model.id) ? 'chevron-down' : 'chevron-right'} />
                        </button>
                        <ModelTypesSummary value={model.modelTypes} />
                        <SamplingPolicySummary
                          enabled={model.autoIgnore}
                          types={model.modelTypes}
                        />
                        {model.publicDescription ? (
                          <div className="charity-catalog-description">
                            <TextSummary
                              text={model.publicDescription}
                              className="charity-catalog-summary nb-small nb-muted"
                            >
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
                            </TextSummary>
                          </div>
                        ) : null}
                      </>
                    ),
                  },
                  {
                    key: 'status',
                    header: t('user.charity.presentation.status'),
                    cell: 'status',
                    render: (model) => {
                      const partial =
                        filter.modelType === 'all' &&
                        model.availableForMe &&
                        model.usableTypes.length < model.modelTypes.length;
                      return (
                        <StatusBadge
                          tone={partial ? 'warn' : AVAILABILITY_TONE[model.availability]}
                        >
                          {partial
                            ? t('user.charity.catalog.partial')
                            : t(AVAILABILITY_COPY[model.availability])}
                        </StatusBadge>
                      );
                    },
                  },
                  {
                    key: 'price',
                    header: t('user.charity.userPrice'),
                    mobileLabel: t('user.charity.userPrice'),
                    cell: 'meta',
                    render: (model) => (
                      <CharityPriceTable
                        {...contextPriceProps(model.pricing, t)}
                        {...priceTime(model, true)}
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
                          showValue="on-failure"
                          variant="secondary"
                          value={model.fullName}
                          label={t('user.charity.modelName')}
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          {...preflight.trigger(
                            model.fullName,
                            model.modelTypes,
                            filter.modelType === 'all' ? undefined : filter.modelType,
                          )}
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
                        {...priceTime(model)}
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
                      <p>
                        {t(
                          model.currentlyAvailable
                            ? 'user.charity.catalog.currentlyAvailable'
                            : 'user.charity.catalog.currentlyUnavailable',
                        )}
                      </p>
                      <ul
                        className="charity-operation-supply"
                        aria-label={t('user.charity.catalog.resourceAvailability')}
                      >
                        {model.modelTypes.map((type) => (
                          <li key={type}>
                            <strong>{t(MODEL_TYPE_GROUP_LABEL_KEYS[type])}</strong>
                            <span>
                              {t(
                                model.availableTypes.includes(type)
                                  ? 'user.charity.catalog.siteYes'
                                  : 'user.charity.catalog.siteNo',
                              )}
                            </span>
                            <span>
                              {t(
                                model.usableTypes.includes(type)
                                  ? 'user.charity.catalog.canUse'
                                  : 'user.charity.catalog.cannotUse',
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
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
                resultsId={pager.controls.resultsId}
                requestedPage={filter.page}
              />
            </div>
          </>
        ) : (
          <LoadingState />
        )}
      </div>
      <ModelPreflightSheet {...preflight.sheet} />
    </Card>
  );
}
