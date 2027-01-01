import { StewardPermissionNotice } from './StewardPermissionNotice';
import { useQuotaPermissionDenied } from './charity/donationActionAccess';
import { DraftLeaveGuard } from './charity/DraftLeaveScope';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import {
  getModelLimits,
  putModelLimits,
  type ModelLimitPayload,
  type ModelLimitView,
  type ModelMetric,
  type ModelBudgets,
} from '@shared/operations/modelLimits';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePageResults } from '@shared/operations/usePageResults';
import type { PageSize } from '@shared/operations/pageNumbers';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { recurringLimitsKeys } from '@shared/operations/recurringLimits';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { displayQuotaAmount, quotaInput, validQuotaInput } from '@shared/utils/quotaAmounts';
import { exceedsSearchLimit } from '@shared/utils/textLimits';
import { clearStationSession } from '@shared/charityManagement';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import { QuotaAmountField } from './QuotaAmountField';
import { UpstreamModelID } from './UpstreamModelID';
import { CreditText } from './CreditText';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { RecurringLimits, type RecurringLimitsProps } from './RecurringLimits';
import { useCharityModelScope } from './charityModelScopeContext';
import { Button } from './ui/Button';
import { DataTable } from './ui/DataTable';
import { Field } from './ui/Field';
import { Fields, FormActions } from './ui/Fields';
import { FilterBar } from './ui/FilterBar';
import { Fold } from './ui/Fold';
import { EmptyState, ErrorState, LoadingState } from './States';
import './modelLimits.css';

// The model filter accepts exact whitespace and up to 2048 UTF-8 bytes.
const searchBytes = 2048;
const primaryMetrics = ['credits', 'calls', 'tokens'] as const;
const splitMetrics = ['input_tokens', 'output_tokens'] as const;
const metrics: readonly ModelMetric[] = [...primaryMetrics, ...splitMetrics];
const labelKeys = {
  credits: 'common.modelLimits.credits',
  calls: 'common.modelLimits.calls',
  tokens: 'common.modelLimits.tokens',
  input_tokens: 'common.modelLimits.input_tokens',
  output_tokens: 'common.modelLimits.output_tokens',
  limits: 'common.modelLimits.limits',
  used: 'common.modelLimits.used',
  reserved: 'common.modelLimits.reserved',
  remaining: 'common.modelLimits.remaining',
} as const;

function Amount({ value, metric }: { value: string | null; metric: ModelMetric }) {
  const { t } = useTranslation();
  if (value === null) return <>{t('common.modelLimits.unlimited')}</>;
  const display = displayQuotaAmount(value, metric);
  return metric === 'credits' ? (
    <CreditText i18nKey="common.modelLimits.creditAmount" amounts={{ amount: display }} />
  ) : (
    <>{display}</>
  );
}

export function ModelLimits(props: RecurringLimitsProps) {
  const { t } = useTranslation();
  const charityModelID = useCharityModelScope();
  const [open, setOpen] = useState(false);
  const scope = JSON.stringify([
    props.role,
    props.accountId,
    props.donationId,
    props.keyId,
    charityModelID,
  ]);
  return (
    <Fold
      title={t('common.modelLimits.title')}
      className="model-limits"
      plain
      lazy
      open={open}
      onOpenChange={setOpen}
    >
      <ModelLimitList key={scope} {...props} visible={open} />
    </Fold>
  );
}

function useModelLimitAccess(
  { role, onQuotaDenied, onCapabilityLoss }: RecurringLimitsProps,
  readError: unknown,
  saveError?: unknown,
) {
  const client = useQueryClient();
  const quotaDenied = useQuotaPermissionDenied(role, onQuotaDenied, readError, saveError);
  const denied = [readError, saveError].some(
    (error) => isForbidden(error) || isUnauthorized(error),
  );
  const unauthorizedRead = isUnauthorized(readError);
  useEffect(() => {
    if (!denied) return;
    if (unauthorizedRead) clearStationSession(client, role === 'admin' ? 'admin' : 'steward');
    onCapabilityLoss?.();
  }, [client, denied, onCapabilityLoss, role, unauthorizedRead]);
  return { quotaDenied, denied };
}

function ModelLimitList(props: RecurringLimitsProps) {
  const { t } = useTranslation();
  const results = usePageResults(t('common.modelLimits.title'));
  const charityModelID = useCharityModelScope();
  const [page, setPage] = useState('1');
  const [pageSize, setPageSize] = useState<PageSize>(10);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const tooLong = exceedsSearchLimit(search, { bytes: searchBytes });
  const [selection, setSelection] = useState({ model: '', editing: false });
  const selected = selection.editing ? selection.model : '';
  const returnButton = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const resultGroup = useRef<HTMLDivElement>(null);
  const restore = useRef<'back' | 'waiting' | null>(null);
  const [opened, setOpened] = useState<ModelLimitView[]>([]);
  const root = [
    props.role === 'admin' ? 'admin' : 'user',
    'operations',
    'model-limits',
    props.role,
    props.accountId,
    charityModelID,
    props.donationId,
    props.keyId,
  ];
  const list = useQuery({
    queryKey: [...root, page, pageSize, query],
    queryFn: ({ signal }) =>
      getModelLimits(
        props.role,
        props.donationId,
        props.keyId,
        page,
        pageSize,
        query,
        signal,
        charityModelID,
      ),
    retry: false,
  });
  const { quotaDenied, denied } = useModelLimitAccess(props, list.error);
  // A failed refresh replaces the entire table. Resolve the original model's
  // button again after Retry, unless the reader has moved away in the meantime.
  useLayoutEffect(() => {
    const group = resultGroup.current;
    if (!group || selected || !restore.current) return;
    if (restore.current === 'waiting' && group.ownerDocument.activeElement !== group) {
      restore.current = null;
      return;
    }
    if (list.isFetching) {
      restore.current = 'waiting';
      group.focus({ preventScroll: true });
      return;
    }
    restore.current = null;
    const target = retry.current ?? returnButton.current ?? group;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({
      block: target === group ? 'start' : 'center',
      inline: 'nearest',
      behavior: 'instant',
    });
  }, [selected, list.isFetching, list.data, list.error]);
  if (quotaDenied) return <StewardPermissionNotice permission="donations.recurring" />;
  if (denied) return <ErrorState error={list.error} />;
  return (
    <div className="nb-stack">
      <p className="field-help">{t('common.modelLimits.scope')}</p>
      <div hidden={Boolean(selected)}>
        <div className="nb-stack">
          <FilterBar
            query={list}
            search={
              <Field
                label={t('common.modelLimits.model')}
                error={tooLong ? t('common.searchTooManyBytes', { limit: searchBytes }) : undefined}
                help={
                  !tooLong && search !== query ? (
                    <span role="status">{t('common.searchNotApplied')}</span>
                  ) : undefined
                }
              >
                {(field) => (
                  <input
                    {...field}
                    value={search}
                    placeholder={t('common.modelLimits.search')}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                )}
              </Field>
            }
            activeCount={query ? 1 : 0}
            submitDisabled={tooLong}
            onSubmit={() => {
              setQuery(search);
              setPage('1');
            }}
            onReset={() => {
              setSearch('');
              setQuery('');
              setPage('1');
            }}
            submitLabel={t('common.modelLimits.searchAction')}
          />
          <div {...results} ref={resultGroup} className="nb-stack">
            {list.isPending ? (
              <LoadingState />
            ) : list.error ? (
              <ErrorState
                error={list.error}
                retryRef={retry}
                onRetry={() => {
                  restore.current = 'waiting';
                  resultGroup.current?.focus({ preventScroll: true });
                  void list.refetch();
                }}
              />
            ) : list.data.data.length === 0 ? (
              <EmptyState
                title={t('common.modelLimits.empty')}
                body={t(query ? 'common.modelLimits.filteredHelp' : 'common.modelLimits.emptyHelp')}
              />
            ) : (
              <>
                <DataTable
                  caption={t('common.modelLimits.title')}
                  rows={list.data.data}
                  rowKey={(item) => item.upstream_model_id}
                  selectedKey={selected}
                  columns={[
                    {
                      key: 'model',
                      header: t('common.modelLimits.model'),
                      cell: 'title',
                      render: (item) => (
                        <UpstreamModelID
                          className="model-limits__model"
                          value={item.upstream_model_id}
                        />
                      ),
                    },
                    {
                      key: 'remaining',
                      header: t('common.modelLimits.remaining'),
                      cell: 'meta',
                      render: (item) => {
                        const limited = metrics.filter((metric) => item.limits[metric] != null);
                        return limited.length ? (
                          <div className="nb-stack nb-stack--sm">
                            {limited.map((metric) => (
                              <span key={metric}>
                                {metric === 'credits' ? null : <>{t(labelKeys[metric])} · </>}
                                <Amount value={item.remaining[metric]} metric={metric} />
                              </span>
                            ))}
                          </div>
                        ) : (
                          t('common.modelLimits.unlimited')
                        );
                      },
                    },
                    {
                      key: 'action',
                      header: t('common.modelLimits.actions'),
                      cell: 'action',
                      render: (item) => (
                        <Button
                          size="sm"
                          ref={
                            selection.model === item.upstream_model_id ? returnButton : undefined
                          }
                          onClick={() => {
                            setSelection({ model: item.upstream_model_id, editing: true });
                            setOpened((current) =>
                              current.some(
                                (entry) => entry.upstream_model_id === item.upstream_model_id,
                              )
                                ? current
                                : [...current, item],
                            );
                          }}
                        >
                          {t(
                            props.role === 'owner' || props.readOnly
                              ? 'common.modelLimits.view'
                              : 'common.modelLimits.edit',
                          )}
                        </Button>
                      ),
                    },
                  ]}
                />
                <PagePagination
                  resultsId={results.id}
                  metadata={list.data.pagination}
                  requestedPage={page}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setPage('1');
                  }}
                  busy={list.isFetching}
                  alwaysShowJump
                />
              </>
            )}
          </div>
        </div>
      </div>
      {opened.map((item) => (
        <div key={item.upstream_model_id} hidden={selected !== item.upstream_model_id}>
          <ModelLimitEditor
            {...props}
            initial={item}
            list={list}
            active={selected === item.upstream_model_id}
            onBack={() => {
              restore.current = 'back';
              setSelection({ model: item.upstream_model_id, editing: false });
            }}
          />
        </div>
      ))}
    </div>
  );
}

function ModelLimitEditor({
  initial,
  list,
  active,
  onBack,
  ...props
}: RecurringLimitsProps & {
  initial: ModelLimitView;
  list: Pick<UseQueryResult, 'error' | 'isFetching' | 'refetch'>;
  active: boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const formatDateTime = useDateTimeFormatter();
  const charityModelID = useCharityModelScope();
  const model = initial.upstream_model_id;
  const [section, setSection] = useState<'total' | 'recurring'>('total');
  const [visitedRules, setVisitedRules] = useState(false);
  const [draft, setDraft] = useState<{
    revision: string;
    changes: Partial<ModelBudgets>;
    original: ModelBudgets;
  } | null>(null);
  const review = useRef<typeof draft>(null);
  useLayoutEffect(() => {
    // A confirmation applies only to the draft the user was looking at.
    return () => {
      review.current = null;
    };
  }, [active, draft, section]);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!active) return;
    const inUserStation = props.role !== 'admin';
    heading.current?.focus({ preventScroll: inUserStation });
    if (inUserStation) panel.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, [active, props.role]);
  const root = [
    props.role === 'admin' ? 'admin' : 'user',
    'operations',
    'model-limits',
    props.role,
    props.accountId,
    charityModelID,
    props.donationId,
    props.keyId,
  ];
  const read = useQuery({
    queryKey: [...root, 'model', model],
    queryFn: ({ signal }) =>
      getModelLimits(
        props.role,
        props.donationId,
        props.keyId,
        '1',
        10,
        '',
        signal,
        charityModelID,
        model,
      ),
    enabled: active,
    retry: false,
  });
  const save = useRetainedOperation<ModelLimitPayload, Awaited<ReturnType<typeof putModelLimits>>>(
    (payload, key, context) =>
      putModelLimits(
        props.role,
        props.donationId,
        props.keyId,
        payload,
        key,
        charityModelID,
        context.signal,
      ),
    async (_payload, error, context) => {
      if (error === null) context.commit(() => setDraft(null));
      if (error === null) {
        void client.invalidateQueries({
          queryKey: recurringLimitsKeys.detail(
            props.role,
            props.accountId,
            props.donationId,
            props.keyId,
          ),
        });
      }
      if (!responseOutcomeUnknown(error)) {
        // List and detail have independent read errors and retries. Each one
        // can recover even while this editor is hidden or holds another edit.
        await client.invalidateQueries({ queryKey: root });
      }
    },
    root,
  );
  const listRetry = useRef<HTMLButtonElement>(null);
  const modelRetry = useRef<HTMLButtonElement>(null);
  const conflictNotice = useRef<HTMLDivElement>(null);
  const saved = useRef<HTMLParagraphElement>(null);
  const retrying = useRef<'model' | 'list' | null>(null);
  function retry(source: 'model' | 'list') {
    retrying.current = source;
    panel.current?.focus({ preventScroll: true });
    void (source === 'model' ? read : list).refetch({ cancelRefetch: false });
  }
  useLayoutEffect(() => {
    const source = retrying.current;
    if (!source) return;
    const editor = panel.current;
    if (!active || !editor || editor.ownerDocument.activeElement !== editor) {
      retrying.current = null;
      return;
    }
    if (source === 'model' ? read.isFetching : list.isFetching) return;
    retrying.current = null;
    const target =
      (source === 'model' ? modelRetry.current : listRetry.current) ??
      modelRetry.current ??
      listRetry.current ??
      conflictNotice.current ??
      saved.current ??
      heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [active, list.error, list.isFetching, read.error, read.isFetching]);
  useLayoutEffect(() => {
    const button = modelRetry.current;
    if (!read.error || !review.current || !button || !active) return;
    if (button.ownerDocument.activeElement !== conflictNotice.current) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [active, read.error]);
  const { quotaDenied, denied } = useModelLimitAccess(props, read.error, save.error);
  if (quotaDenied) return <StewardPermissionNotice permission="donations.recurring" />;
  if (denied)
    return (
      <>
        <Button type="button" variant="ghost" onClick={onBack}>
          {t('common.modelLimits.back')}
        </Button>
        <ErrorState error={read.error ?? save.error} />
      </>
    );
  const current = read.data?.data[0];
  const value = current ?? initial;
  const editable = props.role !== 'owner' && !props.readOnly;
  const uncertain = save.outcome === 'unknown';
  const conflict =
    save.outcome === 'conflict' ||
    Boolean(
      draft &&
      read.data &&
      draft.revision !== read.data.donation_revision &&
      metrics.some(
        (metric) => metric in draft.changes && draft.original[metric] !== value.limits[metric],
      ),
    );
  const staleComparison = Boolean(
    read.error && current && editable && draft && conflict && section === 'total',
  );
  const readFailure = read.error ? (
    <ErrorState
      error={read.error}
      retryLabel={t('common.modelLimits.retryModel')}
      retryRef={modelRetry}
      onRetry={() => retry('model')}
    />
  ) : null;
  const busy = props.disabled || save.isPending || uncertain;
  const budgets = { ...value.limits, ...draft?.changes };
  // Preserve the exact input while typing. A prefix such as "1.0" can be
  // equal to a saved quota even though the user is entering "1.05".
  const limits = { ...value.limits };
  for (const metric of metrics) {
    const input = draft?.changes[metric];
    if (input !== undefined) limits[metric] = input === null ? null : quotaInput(input, metric);
  }
  const dirty = metrics.some((metric) => limits[metric] !== value.limits[metric]);
  const invalid = (metric: ModelMetric) => {
    const amount = budgets[metric];
    return amount != null && !validQuotaInput(amount, metric);
  };
  function submit(payload: ModelLimitPayload) {
    save.mutate(payload, { onSuccess: (receipt) => props.onSaved?.(receipt) });
  }
  function amountField(metric: ModelMetric) {
    const amount = budgets[metric] ?? null;
    return (
      <QuotaAmountField
        key={metric}
        label={t(labelKeys[metric])}
        value={amount}
        inputMode={metric === 'credits' ? 'decimal' : 'numeric'}
        maxLength={128}
        placeholder={t('common.modelLimits.unlimited')}
        disabled={busy || !current}
        error={
          invalid(metric)
            ? t(
                metric === 'credits'
                  ? 'common.modelLimits.invalidCredits'
                  : 'common.modelLimits.invalidCount',
              )
            : undefined
        }
        help={
          <Trans
            i18nKey="common.modelLimits.usage"
            components={{
              used: <Amount metric={metric} value={value.used[metric]} />,
              reserved: <Amount metric={metric} value={value.reserved[metric]} />,
              remaining: <Amount metric={metric} value={value.remaining[metric]} />,
            }}
          />
        }
        onChange={(text) => {
          if (!read.data) return;
          const revision = read.data.donation_revision;
          setDraft((previous) => {
            const original = previous?.original ?? value.limits;
            const changes = { ...previous?.changes, [metric]: text || null };
            if (changes[metric] === original[metric] && original[metric] === value.limits[metric])
              delete changes[metric];
            return Object.keys(changes).length
              ? { revision: previous?.revision ?? revision, original, changes }
              : null;
          });
          if (!conflict) save.reset();
        }}
      />
    );
  }

  return (
    <section ref={panel} tabIndex={-1} className="nb-stack model-limits__editor" aria-label={model}>
      <DraftLeaveGuard dirty={dirty} />
      <Button variant="ghost" type="button" onClick={onBack}>
        {t('common.modelLimits.back')}
      </Button>
      <h3 ref={heading} tabIndex={-1} className="model-limits__model">
        <UpstreamModelID value={model} />
      </h3>
      <p className="nb-small nb-muted">{t('common.modelLimits.keyScope', { key: props.keyId })}</p>
      {staleComparison ? null : readFailure}
      {read.data && !current ? (
        <EmptyState
          title={t('common.modelLimits.empty')}
          body={t('common.modelLimits.emptyHelp')}
        />
      ) : (
        <>
          <div className="nb-actions" role="group" aria-label={t('common.modelLimits.title')}>
            <Button
              type="button"
              aria-pressed={section === 'total'}
              onClick={() => setSection('total')}
            >
              {t('common.modelLimits.cumulative')}
            </Button>
            <Button
              type="button"
              aria-pressed={section === 'recurring'}
              onClick={() => {
                setVisitedRules(true);
                setSection('recurring');
              }}
            >
              {t('common.modelLimits.recurring')}
            </Button>
          </div>
          <div hidden={section !== 'total'} className="nb-stack">
            {editable ? (
              <form
                className="nb-stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!read.data || !current || !dirty || busy || conflict || metrics.some(invalid))
                    return;
                  submit({
                    ...limits,
                    upstream_model_id: model,
                    expected_revision: read.data.donation_revision,
                  });
                }}
              >
                <Fields
                  legend={t('common.modelLimits.cumulative')}
                  hint={t('common.modelLimits.limitHelp')}
                >
                  {primaryMetrics.map(amountField)}
                </Fields>
                <Fold
                  title={t('common.modelLimits.split')}
                  plain
                  defaultOpen={splitMetrics.some((metric) => value.limits[metric] !== null)}
                >
                  <p className="field-help">{t('common.modelLimits.splitHelp')}</p>
                  <Fields columns={2}>{splitMetrics.map(amountField)}</Fields>
                </Fold>
                <FormActions>
                  {draft ? (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDraft(null);
                        save.reset();
                      }}
                    >
                      {t('common.modelLimits.discardTotal')}
                    </Button>
                  ) : null}
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={busy || !current || !dirty || conflict || metrics.some(invalid)}
                  >
                    {t('common.modelLimits.save')}
                  </Button>
                </FormActions>
                {save.error && !(draft && save.outcome === 'conflict') ? (
                  <ErrorState error={save.error} />
                ) : null}
                {list.error ? (
                  <ErrorState
                    error={list.error}
                    retryLabel={t('common.modelLimits.retryList')}
                    retryRef={listRetry}
                    onRetry={() => retry('list')}
                  />
                ) : null}
                {staleComparison ? (
                  <div className="nb-stack nb-stack--sm" ref={conflictNotice} tabIndex={-1}>
                    <p role="status">{t('common.modelLimits.stale')}</p>
                    {readFailure}
                  </div>
                ) : conflict && draft ? (
                  <div
                    className="nb-stack nb-stack--sm"
                    ref={conflictNotice}
                    role="status"
                    tabIndex={-1}
                  >
                    <p>{t('common.modelLimits.conflict')}</p>
                    {metrics
                      .filter((metric) => metric in draft.changes)
                      .map((metric) => (
                        <p key={metric}>
                          {t('common.modelLimits.currentLimit', {
                            metric: t(labelKeys[metric]),
                            limit:
                              value.limits[metric] === null
                                ? t('common.modelLimits.unlimited')
                                : displayQuotaAmount(value.limits[metric], metric),
                          })}
                        </p>
                      ))}
                    <Button
                      type="button"
                      disabled={read.isFetching}
                      onClick={async () => {
                        review.current = draft;
                        conflictNotice.current?.focus({ preventScroll: true });
                        const latest = await read.refetch({ cancelRefetch: false });
                        if (review.current !== draft || !latest.isSuccess || !latest.data.data[0])
                          return;
                        const revision = latest.data.donation_revision;
                        const original = latest.data.data[0].limits;
                        // The read may reveal another edit. Only rebase over
                        // values the user saw or fields they did not change.
                        if (
                          metrics.some(
                            (metric) =>
                              metric in draft.changes && original[metric] !== value.limits[metric],
                          )
                        )
                          return;
                        setDraft({ ...draft, revision, original });
                        save.reset();
                      }}
                    >
                      {t('common.modelLimits.reload')}
                    </Button>
                  </div>
                ) : null}
                {uncertain ? (
                  <div role="status" className="nb-stack nb-stack--sm">
                    <p>{t('common.modelLimits.unknown')}</p>
                    <Button
                      type="button"
                      disabled={save.isPending}
                      onClick={() => {
                        if (save.variables) submit(save.variables);
                      }}
                    >
                      {t('common.modelLimits.retry')}
                    </Button>
                  </div>
                ) : null}
                {save.isSuccess ? (
                  <p ref={saved} role="status" tabIndex={-1}>
                    {t('common.modelLimits.saved')}
                  </p>
                ) : null}
              </form>
            ) : (
              <>
                <h4>{t('common.modelLimits.cumulative')}</h4>
                <DataTable
                  caption={t('common.modelLimits.cumulative')}
                  rows={metrics}
                  rowKey={(metric) => metric}
                  columns={[
                    {
                      key: 'metric',
                      header: t('common.modelLimits.metric'),
                      cell: 'title',
                      render: (metric) => t(labelKeys[metric]),
                    },
                    ...(['limits', 'used', 'reserved', 'remaining'] as const).map((key) => ({
                      key,
                      header: t(labelKeys[key]),
                      cell: 'meta' as const,
                      mobileLabel: t(labelKeys[key]),
                      render: (metric: ModelMetric) => (
                        <Amount metric={metric} value={value[key][metric]} />
                      ),
                    })),
                  ]}
                />
              </>
            )}
            <div className="nb-stack nb-stack--sm field-help">
              <p>{t('common.modelLimits.creditsHelp')}</p>
              <p>
                {value.tracking_started_at === null
                  ? t('common.modelLimits.trackingNew')
                  : t('common.modelLimits.trackingSince', {
                      time: formatDateTime(value.tracking_started_at),
                    })}
              </p>
              {value.historical_costs_partial ? (
                <p>{t('common.modelLimits.partialCosts')}</p>
              ) : null}
              {value.unattributed_total_tokens !== '0' ? (
                <p>
                  {t('common.modelLimits.unattributed', {
                    tokens: displayQuotaAmount(value.unattributed_total_tokens, 'tokens'),
                  })}
                </p>
              ) : null}
            </div>
          </div>
          <div hidden={section !== 'recurring'}>
            {visitedRules ? (
              <RecurringLimits
                {...props}
                upstreamModelID={model}
                visible={props.visible && active && section === 'recurring'}
                onSaved={(receipt) => {
                  void client.invalidateQueries({ queryKey: root });
                  props.onSaved?.(receipt);
                }}
              />
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
