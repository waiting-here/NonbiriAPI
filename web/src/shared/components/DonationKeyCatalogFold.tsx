import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DataTable, Field, FilterBar, Fold, Note, StatusBadge, type DataColumn } from './ui';
import type { StatusTone } from './ui/StatusBadge';
import { actionLabel } from './actionLabel';
import './DonationKeyCatalogFold.css';
import { ErrorState, LoadingState } from './States';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePagePager } from '@shared/operations/usePagePager';
import {
  donationKeyCatalogKeys,
  getDonationKeyCatalog,
  type DonationKeyCatalogItem,
  type DonationKeyCatalogRole,
  type DonationKeyCatalogSource,
} from '@shared/operations/donationKeyCatalog';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import { formatCount } from '@shared/utils/formatNumber';

interface DonationKeyCatalogFoldProps {
  role: DonationKeyCatalogRole;
  accountId: string;
  donationId: string;
  keyId: string;
  onCapabilityLoss?: () => void;
}

function sourceStateBadge(
  source: DonationKeyCatalogSource,
  t: ReturnType<typeof useTranslation>['t'],
): { tone: StatusTone; label: string } {
  if (source.discovery_state === 'checking') {
    return { tone: 'info', label: t('common.connections.keyCatalog.stateChecking') };
  }
  if (source.discovery_state === 'failed') {
    if (source.discovered_count !== undefined) {
      return {
        tone: 'warn',
        label: t('common.connections.keyCatalog.lastSuccess', {
          count: formatCount(source.discovered_count).display,
        }),
      };
    }
    return { tone: 'warn', label: t('common.connections.keyCatalog.stateFailed') };
  }
  if (source.discovery_state === 'succeeded') {
    const count = source.discovered_count;
    if (count === undefined)
      return { tone: 'ok', label: t('common.connections.keyCatalog.fetched') };
    if (count === 0) {
      return { tone: 'neutral', label: t('common.connections.keyCatalog.stateEmpty') };
    }
    return {
      tone: 'ok',
      label: t('common.connections.keyCatalog.stateCount', {
        count: formatCount(count).display,
      }),
    };
  }
  return { tone: 'neutral', label: t('common.connections.keyCatalog.stateUnknown') };
}

function DonationKeyCatalogBody({
  role,
  accountId,
  donationId,
  keyId,
  onCapabilityLoss,
}: DonationKeyCatalogFoldProps) {
  const { t } = useTranslation();
  const [draftQ, setDraftQ] = useState('');
  const [committedQ, setCommittedQ] = useState('');
  const pager = usePagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'donation-key-catalog',
    scopeKey: `${accountId}:${donationId}:${keyId}`,
    resetKey: committedQ,
  });

  const query = useQuery({
    queryKey: donationKeyCatalogKeys.page(
      role,
      accountId,
      donationId,
      keyId,
      pager.page,
      pager.pageSize,
      committedQ,
    ),
    queryFn: ({ signal }) =>
      getDonationKeyCatalog(
        role,
        donationId,
        keyId,
        pager.page,
        pager.pageSize,
        committedQ,
        signal,
      ),
    retry: false,
  });

  const lost = isUnauthorized(query.error) || isForbidden(query.error);
  useEffect(() => {
    if (lost) onCapabilityLoss?.();
  }, [lost, onCapabilityLoss]);

  const sources = query.data?.sources ?? [];
  const items = query.data?.data ?? [];
  const showSourceId =
    new Set(sources.map((s) => `${s.discovery_source_id}:${s.discovery_source_revision}`)).size > 1;
  const sourceLabel = (item: DonationKeyCatalogItem | DonationKeyCatalogSource) =>
    showSourceId && item.discovery_source_id
      ? ` #${item.discovery_source_id}${item.discovery_source_revision ? ` · v${item.discovery_source_revision}` : ''}`
      : '';
  const hasFailedSource = sources.some((s) => s.discovery_state === 'failed');
  const hasManualItems = items.some((item) => item.in_donor_manual || item.in_charity_manual);

  const columns: DataColumn<DonationKeyCatalogItem>[] = [
    {
      key: 'model',
      header: t('common.connections.keyCatalog.modelColumn'),
      cell: 'title',
      render: (item) => (
        <div className="nb-stack nb-stack--xs">
          <span className="nb-mono" style={{ overflowWrap: 'anywhere' }}>
            {item.model_id}
          </span>
          {item.display_name && item.display_name !== item.model_id ? (
            <span className="nb-small nb-muted" style={{ overflowWrap: 'anywhere' }}>
              {item.display_name}
            </span>
          ) : null}
          {showSourceId && item.discovery_source_id ? (
            <span className="nb-small nb-muted nb-mono">{sourceLabel(item)}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'origins',
      header: t('common.connections.keyCatalog.originColumn'),
      cell: 'status',
      render: (item) => (
        <div className="nb-inline">
          {item.in_pending_discovery ? (
            <StatusBadge tone="info">
              {t('common.connections.keyCatalog.originPendingDiscovery')}
            </StatusBadge>
          ) : null}
          {item.in_approved_discovery ? (
            <StatusBadge tone="ok">
              {t('common.connections.keyCatalog.originApprovedDiscovery')}
            </StatusBadge>
          ) : null}
          {item.in_donor_manual ? (
            <StatusBadge tone="neutral">
              {t('common.connections.keyCatalog.originDonorManual')}
            </StatusBadge>
          ) : null}
          {item.in_charity_manual ? (
            <StatusBadge tone="accent">
              {t('common.connections.keyCatalog.originCharityManual')}
            </StatusBadge>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="nb-stack nb-stack--sm">
      {query.data ? (
        sources.length > 0 ? (
          <div className="nb-stack nb-stack--xs">
            <div className="nb-inline">
              {sources.map((source, index) => {
                const badge = sourceStateBadge(source, t);
                return (
                  <span
                    key={`${source.scope}:${source.discovery_source_id}:${source.discovery_source_revision}:${index}`}
                    className="nb-inline"
                  >
                    <span className="nb-small">
                      {t(
                        source.scope === 'pending'
                          ? 'common.connections.keyCatalog.scopePending'
                          : 'common.connections.keyCatalog.scopeApproved',
                      )}
                      {sourceLabel(source)}
                    </span>
                    <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                  </span>
                );
              })}
            </div>
            {hasFailedSource && hasManualItems ? (
              <Note tone="warn">{t('common.connections.keyCatalog.failedManualHint')}</Note>
            ) : null}
          </div>
        ) : (
          <p className="nb-small nb-muted">
            {t('common.connections.keyCatalog.noDiscoverySource')}
          </p>
        )
      ) : null}

      <FilterBar
        as="div"
        ariaLabel={t('common.connections.keyCatalog.searchLabel')}
        activeCount={committedQ ? 1 : 0}
        submitDisabled={query.isFetching}
        resetDisabled={query.isFetching || (!draftQ && !committedQ)}
        onSubmit={() => {
          setCommittedQ(draftQ.trim());
          pager.reset();
        }}
        onReset={() => {
          setDraftQ('');
          setCommittedQ('');
          pager.reset();
        }}
        search={
          <Field label={t('common.connections.keyCatalog.searchLabel')}>
            {(fieldProps) => (
              <input
                {...fieldProps}
                type="search"
                value={draftQ}
                placeholder={t('common.connections.keyCatalog.searchPlaceholder')}
                onChange={(event) => setDraftQ(event.target.value)}
              />
            )}
          </Field>
        }
      />

      <div {...pager.results(t('common.connections.keyCatalog.title'))}>
        {query.isPending ? (
          <LoadingState />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={lost ? undefined : () => void query.refetch()} />
        ) : items.length === 0 ? (
          <p className="nb-small nb-muted">
            {t(
              committedQ
                ? 'common.connections.keyCatalog.emptySearch'
                : 'common.connections.keyCatalog.empty',
            )}
          </p>
        ) : (
          <DataTable
            dense
            caption={t('common.connections.keyCatalog.title')}
            rows={items}
            rowKey={(item) =>
              `${item.discovery_source_id ?? ''}:${item.discovery_source_revision ?? ''}:${item.model_id}`
            }
            columns={columns}
          />
        )}
      </div>

      {query.data ? (
        <PagePagination
          metadata={query.data.pagination}
          {...pager.controls}
          busy={query.isFetching}
        />
      ) : null}
    </div>
  );
}

export function DonationKeyCatalogFold(props: DonationKeyCatalogFoldProps) {
  const { t } = useTranslation();
  return (
    <Fold
      className="donation-key-catalog"
      lazy
      title={actionLabel(t('common.connections.keyCatalog.title'))}
    >
      <DonationKeyCatalogBody {...props} />
    </Fold>
  );
}
