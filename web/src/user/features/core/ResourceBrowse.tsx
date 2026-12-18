import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { Link, useLocation, useNavigate } from 'react-router';
import { KeyLimitSummary } from '@shared/components/KeyRoutingLimits';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { useEndpointBindingsPage, useKeyBindingsPage } from './browseData';
import { CoreErrorPanel, CoreLoading, StatusPill } from './components';
import { useCoreCopy } from './copy';
import { ModelPair } from './models/RoutePreview';
import type { Endpoint, EndpointKey, KeyBindingView, Model } from './types';

export function BindingPreviewList({
  items,
  showSource = false,
  showKey = false,
}: {
  items: readonly KeyBindingView[];
  showSource?: boolean;
  showKey?: boolean;
}) {
  const { t } = useCoreCopy();
  const location = useLocation();
  const fromEndpoint = /^\/endpoints(?:\/[1-9][0-9]*)?$/.test(location.pathname);
  return (
    <ul className="core-routing-list">
      {items.map((item) => (
        <li key={item.target_id ?? item.id}>
          <div>
            <ModelPair
              name={
                <Link
                  to={`/models?model_id=${encodeURIComponent(item.model_id)}`}
                  state={
                    fromEndpoint
                      ? {
                          returnTo: location.pathname + location.search,
                          resourceSession: location.state?.resourceSession,
                        }
                      : undefined
                  }
                >
                  {item.model_full_name}
                </Link>
              }
              upstream={item.upstream_model_id}
            />
            {showKey ? (
              <div className="core-muted">
                {item.credential_note || item.key_note || t('endpoints.key')} ·{' '}
                <bdi className="core-mono">
                  {item.display_head}…{item.display_tail}
                </bdi>{' '}
                · #{item.endpoint_key_id}
              </div>
            ) : null}
            {showSource ? (
              <>
                <div className="core-muted">
                  {item.endpoint_note || item.endpoint_base_url} ·{' '}
                  {item.credential_note ||
                    item.key_note ||
                    `${item.display_head}…${item.display_tail}`}
                </div>
                <KeyLimitSummary
                  concurrency={item.max_concurrency}
                  rpm={item.max_rpm}
                  queue={item}
                />
              </>
            ) : null}
          </div>
          <StatusPill tone={item.state === 'available' ? 'success' : 'warning'}>
            {t(`browse.state.${item.state}`)}
          </StatusPill>
        </li>
      ))}
    </ul>
  );
}

export function EndpointBrowseSummary({ endpoint }: { endpoint: Endpoint }) {
  const { t } = useCoreCopy();
  const summary = endpoint.browse;
  return (
    <div className="core-resource-summary">
      <StatusPill tone={summary?.state === 'available' ? 'success' : 'warning'}>
        {summary ? t(`browse.endpoint.${summary.state}`) : t('common.unknown')}
      </StatusPill>
      <span>{t('browse.keyCount', { count: endpoint.key_count })}</span>
      <span>{t('browse.modelCount', { count: summary?.model_count ?? '—' })}</span>
    </div>
  );
}

export function ModelBrowseSummary({ model }: { model: Model }) {
  const { t } = useCoreCopy();
  const summary = model.browse;
  if (model.binding_count === '0')
    return <p className="core-inline-warning">{t('browse.noConnections')}</p>;
  return (
    <div>
      <p
        className={
          summary && summary.available_binding_count !== '0'
            ? 'core-inline-success'
            : 'core-inline-warning'
        }
      >
        {summary
          ? t('browse.availableConnections', {
              available: summary.available_binding_count,
              total: model.binding_count,
            })
          : t('endpoints.routingUnknown')}
      </p>
      {summary && summary.preview.length > 0 ? (
        <BindingPreviewList items={summary.preview} showSource />
      ) : null}
    </div>
  );
}

export function EndpointBindingPages({
  accountId,
  endpointId,
}: {
  accountId: string;
  endpointId: string;
}) {
  const { t } = useTranslation();
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'endpoint-bindings',
    scopeKey: `${accountId}:${endpointId}`,
    pageParam: 'routes_endpoint_page',
    pageSizeParam: 'routes_endpoint_page_size',
  });
  const query = useEndpointBindingsPage(accountId, endpointId, {
    page: pager.page,
    pageSize: pager.pageSize,
  });
  return (
    <div
      {...pager.results(t('user.core.endpoints.routing'))}
      className="nb-stack nb-stack--sm"
      aria-busy={query.isFetching}
    >
      {query.error ? (
        <CoreErrorPanel compact error={query.error} onRetry={() => void query.refetch()} />
      ) : !query.data ? (
        <CoreLoading compact />
      ) : !query.data.data.length ? (
        <p className="core-muted">{t('user.services.noEndpointModels')}</p>
      ) : (
        <>
          <QueryFeedback query={query} />
          <p className="nb-small nb-muted">
            {t('user.services.endpointModelSources', { total: query.data.pagination.total_items })}
          </p>
          <BindingPreviewList items={query.data.data} showKey />
          <PagePagination
            metadata={query.data.pagination}
            {...pager.controls}
            busy={query.isFetching}
          />
        </>
      )}
    </div>
  );
}

function KeyBindingPages({
  ref,
  accountId,
  endpointId,
  keyId,
}: {
  ref?: Ref<HTMLDivElement>;
  accountId: string;
  endpointId: string;
  keyId: string;
}) {
  const { t } = useCoreCopy();
  const pager = useUrlPagePager({
    station: 'user',
    listType: 'key-bindings',
    scopeKey: `${accountId}:${endpointId}:${keyId}`,
    scopeReady: Boolean(accountId),
    pageParam: `routes_${keyId}_page`,
    pageSizeParam: `routes_${keyId}_page_size`,
  });
  const query = useKeyBindingsPage(accountId, endpointId, keyId, {
    page: pager.page,
    pageSize: pager.pageSize,
  });
  return (
    <div ref={ref} {...pager.results(t('endpoints.routing'))} aria-busy={query.isFetching}>
      {query.error ? (
        <CoreErrorPanel compact error={query.error} onRetry={() => void query.refetch()} />
      ) : !query.data ? (
        <CoreLoading compact />
      ) : (
        <>
          <QueryFeedback query={query} />
          <BindingPreviewList items={query.data.data} />
          <PagePagination
            metadata={query.data.pagination}
            {...pager.controls}
            busy={query.isFetching}
          />
        </>
      )}
    </div>
  );
}

export function KeyBrowseSummary({
  ref,
  accountId,
  endpointId,
  keyData,
  onRefresh,
}: {
  ref?: Ref<HTMLDivElement>;
  accountId: string;
  endpointId: string;
  keyData: EndpointKey;
  onRefresh: () => void;
}) {
  const { t } = useCoreCopy();
  const location = useLocation();
  const navigate = useNavigate();
  const open = new URLSearchParams(location.search).has(`routes_${keyData.id}_page`);
  const summary = keyData.browse;
  if (!summary)
    return (
      <div ref={ref} data-page-results="" tabIndex={-1}>
        <p className="core-inline-warning">{t('endpoints.routingUnknown')}</p>
        <button type="button" className="nb-btn nb-btn--secondary" onClick={onRefresh}>
          {t('common.refresh')}
        </button>
      </div>
    );
  return (
    <section className="core-card key-source-status">
      <div className="core-card__header">
        <h3>{t('endpoints.routing')}</h3>
      </div>
      {summary.binding_count === '0' ? (
        <div ref={ref} data-page-results="" tabIndex={-1} className="core-muted">
          {t('endpoints.routingNone')}
        </div>
      ) : (
        <>
          <p>
            {t('browse.modelCount', { count: summary.model_count })} ·{' '}
            {t('browse.availableConnections', {
              available: summary.available_binding_count,
              total: summary.binding_count,
            })}
          </p>
          {!open ? <BindingPreviewList items={summary.preview} /> : null}
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            aria-expanded={open}
            onClick={() => {
              const params = new URLSearchParams(location.search);
              if (open) {
                params.delete(`routes_${keyData.id}_page`);
                params.delete(`routes_${keyData.id}_page_size`);
              } else {
                params.set(`routes_${keyData.id}_page`, '1');
              }
              navigate(
                { pathname: location.pathname, search: params.toString() },
                { state: location.state },
              );
            }}
          >
            {open
              ? t('common.close')
              : t('browse.allConnections', { count: summary.binding_count })}
          </button>
          {open ? (
            <KeyBindingPages
              ref={ref}
              accountId={accountId}
              endpointId={endpointId}
              keyId={keyData.id}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
