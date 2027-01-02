import { useEffect, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { Field } from '@shared/components/ui/Field';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { Fold } from '@shared/components/ui';
import { useSearchState } from '@shared/operations/useSearchState';
import { usePageResults } from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import { isPageNumber, isPageSize } from '@shared/operations/pageNumbers';
import { formatCount } from '@shared/utils/formatNumber';
import { accessPaths, riskAPI } from './api';
import { pathLabel } from './copy';
import { ReviewFilters } from './ReviewFilters';
import { SourceView } from './RequestView';
import { queryOptions, useStamp, type Scope } from './reviewScope';
import { validAccount, setWindow, type Inspect, type ReviewSearch } from './auditWindow';

export function Access({
  role,
  scopeKey,
  c,
  filters,
  canRead,
  inspect,
}: Scope & { inspect: Inspect }) {
  const { t } = useTranslation();
  const results = usePageResults(c.access);
  const client = useQueryClient();
  const stamp = useStamp();
  const [params, setParams] = useSearchState();
  const rawPage = params.get('audit_access_page');
  const page = isPageNumber(rawPage) ? rawPage : '1';
  const rawSize = Number(params.get('audit_access_size'));
  const size = isPageSize(rawSize) && rawSize !== 10 ? rawSize : 20;
  const selected = useMemo(
    () => ({
      user_id: params.get('audit_access_user') ?? '',
      key_generation: params.get('audit_access_key') ?? '',
      path_kind: params.get('audit_access_path') ?? '',
      status_class: params.get('audit_access_status') ?? '',
    }),
    [params],
  );
  const selectedKey = JSON.stringify(selected);
  // A reset drops edits. Read untouched fields from the current query, even
  // when Back interrupts a reset and the list then pins its result window.
  const [edits, setEdits] = useState<{
    key: string;
    value: typeof selected;
    invalid?: boolean;
  } | null>(null);
  const activeEdits = edits?.key === selectedKey ? edits : null;
  if (edits && !activeEdits) setEdits(null);
  const draft = activeEdits?.value ?? selected;
  const updateDraft = (change: Partial<typeof selected>) =>
    setEdits((previous) => ({
      key: selectedKey,
      value: { ...(previous?.key === selectedKey ? previous.value : selected), ...change },
    }));
  const fixedFrom = params.get('audit_access_from');
  const fixedTo = params.get('audit_access_to');
  const f =
    fixedFrom && fixedTo
      ? { from: fixedFrom, to: fixedTo, ...selected }
      : {
          from: filters.from,
          to: filters.to,
          lookback_hours: filters.lookback_hours,
          ...selected,
        };
  const watermark = params.get('audit_access_watermark');
  const expectedTotal = params.get('audit_access_total');
  const events = useQuery({
    queryKey: ['risk', role, scopeKey, 'access', f, page, size, watermark, expectedTotal],
    queryFn: ({ signal }) =>
      riskAPI(role).numberedAccess(
        { ...f, watermark: watermark ?? undefined, expected_total: expectedTotal ?? undefined },
        page,
        size,
        signal,
      ),
    ...queryOptions,
    staleTime: 3000,
    refetchOnReconnect: 'always',
  });
  useEffect(() => {
    if (!events.data || (fixedFrom && fixedTo && watermark !== null)) return;
    const current = events.data;
    client.setQueryData(
      [
        'risk',
        role,
        scopeKey,
        'access',
        { from: String(current.from), to: String(current.to), ...selected },
        page,
        size,
        current.watermark,
        current.total_items,
      ],
      current,
    );
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (!next.has('audit_access_from'))
          next.set('audit_access_from', String(events.data!.from));
        if (!next.has('audit_access_to')) next.set('audit_access_to', String(events.data!.to));
        if (!next.has('audit_access_watermark'))
          next.set('audit_access_watermark', events.data!.watermark);
        if (!next.has('audit_access_total'))
          next.set('audit_access_total', events.data!.total_items);
        return next;
      },
      { replace: true },
    );
  }, [
    events.data,
    fixedFrom,
    fixedTo,
    watermark,
    setParams,
    client,
    page,
    size,
    selected,
    scopeKey,
    role,
  ]);
  const summary = useQuery({
    queryKey: ['risk', role, scopeKey, 'access-summary', f],
    queryFn: ({ signal }) => riskAPI(role).accessSummary(f, signal),
    enabled: !!(fixedFrom && fixedTo) || !!events.error,
    ...queryOptions,
  });
  const applyAccess = (value: typeof selected, search: ReviewSearch) => {
    if (
      (value.user_id && !validAccount(value.user_id)) ||
      (value.key_generation &&
        (!value.user_id ||
          !/^\d{1,32}$/.test(value.key_generation) ||
          BigInt(value.key_generation) > 9223372036854775807n))
    ) {
      setEdits({ key: selectedKey, value: draft, invalid: true });
      return;
    }
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      setWindow(next, search);
      const keys = {
        user_id: 'audit_access_user',
        key_generation: 'audit_access_key',
        path_kind: 'audit_access_path',
        status_class: 'audit_access_status',
      };
      for (const key of Object.keys(keys) as (keyof typeof selected)[]) {
        if (value[key]) next.set(keys[key], value[key]);
        else next.delete(keys[key]);
      }
      for (const key of ['from', 'to', 'watermark', 'total']) next.delete('audit_access_' + key);
      next.set('audit_access_page', '1');
      return next;
    });
  };
  return (
    <div className="nb-stack">
      <Card className="review-controls">
        <h2>{c.access}</h2>
        <ReviewFilters
          role={role}
          kind="access"
          filters={filters}
          label={t('common.search')}
          onSubmit={(search) =>
            applyAccess(
              {
                ...draft,
                user_id: draft.user_id.trim(),
                key_generation: draft.key_generation.trim(),
              },
              search,
            )
          }
          onReset={() => {
            const empty = { user_id: '', key_generation: '', path_kind: '', status_class: '' };
            setEdits(null);
            applyAccess(empty, { kind: 'total' });
          }}
        >
          <Field label={c.user} size="medium">
            {(field) => (
              <input
                {...field}
                inputMode="numeric"
                placeholder={c.accessUserPlaceholder}
                value={draft.user_id}
                onChange={(e) => updateDraft({ user_id: e.target.value, key_generation: '' })}
              />
            )}
          </Field>
          <Field label={c.key} size="medium">
            {(field) => (
              <input
                {...field}
                maxLength={32}
                inputMode="numeric"
                placeholder={c.accessKeyPlaceholder}
                disabled={!draft.user_id}
                value={draft.key_generation}
                onChange={(e) => updateDraft({ key_generation: e.target.value })}
              />
            )}
          </Field>
          <Field label={c.path} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={draft.path_kind}
                onChange={(e) => updateDraft({ path_kind: e.target.value })}
                options={[
                  { value: '', label: c.all },
                  ...accessPaths.map((value) => ({ value, label: pathLabel(value) })),
                ]}
                renderLabel={(label) => (
                  <span>
                    {label.split('/').map((part, i) => (
                      <span key={i}>
                        {i > 0 && (
                          <>
                            /<wbr />
                          </>
                        )}
                        {part}
                      </span>
                    ))}
                  </span>
                )}
              />
            )}
          </Field>
          <Field label={c.http} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={draft.status_class}
                onChange={(e) => updateDraft({ status_class: e.target.value })}
                options={[
                  { value: '', label: c.all },
                  ...[1, 2, 3, 4, 5].map((code) => ({ value: String(code), label: `${code}xx` })),
                ]}
              />
            )}
          </Field>
        </ReviewFilters>
        {activeEdits?.invalid && <p role="alert">{t('common.auditReview.accessInvalid')}</p>}
        <small>{c.accessHelp}</small>
      </Card>
      <QueryFeedback query={summary} />
      {summary.error && !summary.isFetching ? (
        <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
      ) : summary.data ? (
        <Card>
          <dl className="nb-facts nb-facts--inline">
            {(
              [
                [c.authenticated, formatCount(summary.data.authenticated_events).display],
                [c.anonymous, formatCount(summary.data.anonymous_events).display],
                [c.models, formatCount(summary.data.model_list_events).display],
                [c.generations, formatCount(summary.data.generation_requests).display],
                [c.ratio, summary.data.model_generation_ratio ?? c.unknown],
                [c.capture, stamp(summary.data.coverage.capture_started_at)],
                [c.dropped, formatCount(summary.data.coverage.dropped).display],
                [
                  c.gap,
                  summary.data.coverage.last_gap_at === null
                    ? c.noGap
                    : stamp(summary.data.coverage.last_gap_at),
                ],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <Fold title={c.path} plain>
            {summary.data.paths.map((p) => (
              <p key={p.path_kind + p.response_kind} className="nb-small">
                {pathLabel(p.path_kind)} · {p.response_kind} · {c.authenticated}:{' '}
                {formatCount(p.authenticated).display} · {c.anonymous}:{' '}
                {formatCount(p.anonymous).display}
              </p>
            ))}
          </Fold>
        </Card>
      ) : (
        <LoadingState />
      )}
      <div {...results} className="nb-stack">
        <QueryFeedback query={events} />
        {events.error && !events.isFetching ? (
          <ErrorState error={events.error} onRetry={() => void events.refetch()} />
        ) : events.data ? (
          <>
            {events.data.items.length === 0 ? (
              <EmptyState title={c.empty} body={c.accessHelp} />
            ) : (
              events.data.items.map((e) => (
                <Card key={e.id} className="review-request">
                  <div className="review-section-line">
                    <div>
                      <strong>
                        {pathLabel(e.path_kind)} · {e.http_status} · {e.response_kind}
                      </strong>
                      <p>
                        {stamp(e.occurred_at)} · {c.user}: {e.user_id} · {c.key}:{' '}
                        {e.caller_key_generation ?? c.unknown}
                      </p>
                    </div>
                    {canRead && (
                      <button
                        type="button"
                        className="nb-btn nb-btn--secondary nb-btn--sm"
                        data-review-id={e.user_id}
                        onClick={(event) =>
                          inspect(e.user_id, event.currentTarget, {
                            from: events.data.from,
                            to: events.data.to,
                          })
                        }
                      >
                        {c.inspect}
                      </button>
                    )}
                  </div>
                  <SourceView source={e.source} c={c} />
                </Card>
              ))
            )}
            {events.data.changed && (
              <p role="status">
                {c.partial}: {c.sourcePage}
              </p>
            )}
            <PagePagination
              resultsId={results.id}
              metadata={events.data}
              requestedPage={page}
              pageSizes={[20, 50, 100]}
              busy={events.isFetching}
              onPageChange={(next) =>
                setParams((previous) => {
                  const p = new URLSearchParams(previous);
                  p.set('audit_access_page', next);
                  return p;
                })
              }
              onPageSizeChange={(next) =>
                setParams((previous) => {
                  const p = new URLSearchParams(previous);
                  p.set('audit_access_size', String(next));
                  p.set('audit_access_page', '1');
                  return p;
                })
              }
            />
          </>
        ) : (
          <LoadingState />
        )}
      </div>
    </div>
  );
}
