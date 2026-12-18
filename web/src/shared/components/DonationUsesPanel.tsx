import { invalidResponse } from '@shared/operations/wire';
import { mapConcurrent } from '@shared/query/mapConcurrent';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DonationUsesReviewAll, DonationUseReviewResults } from './DonationUsesPanelReview';
export { DonationUseReviewResults } from './DonationUsesPanelReview';
import { DonationKeyUseControls } from './DonationKeyUseControls';
import { DonationKeyCatalogFold } from './DonationKeyCatalogFold';
import { donationKeyCatalogKeys } from '@shared/operations/donationKeyCatalog';
import { Fold, Note } from './ui';
import { ErrorState, LoadingState } from './States';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import {
  getDonationUses,
  type DonationUse,
  type UseReviewResult,
  type UseRole,
  type UseVersion,
} from '@shared/operations/donationUses';
import type { ReviewedUseLabel } from '@shared/operations/donationUsesReview';
import { charityKeys } from '@shared/operations/charity';
import { DonationRerankSettings } from './DonationRerankSettings';
import { RerankURL } from './RerankPathField';

export function DonationUsesPanel({
  role,
  accountId,
  donationId,
  donationKeyId,
  donationRevision,
  reviewable = true,
  onReviewed,
  onPendingChange,
}: {
  role: UseRole;
  accountId: string;
  donationId: string;
  donationKeyId?: string;
  reviewable?: boolean;
  onReviewed?: (results: UseReviewResult[], labels: ReviewedUseLabel[]) => void;
  onPendingChange?: (pending: boolean) => void;
} & (
  | { role: 'owner'; donationRevision?: never }
  | { role: 'admin' | 'steward'; donationRevision: string }
)) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const root = role === 'admin' ? ['admin', 'operations'] : ['user'];
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const [receipt, setReceipt] = useState<{
    results: UseReviewResult[];
    labels: ReviewedUseLabel[];
  }>({ results: [], labels: [] });
  const query = useQuery({
    queryKey: [
      ...root,
      'donation-uses',
      accountId,
      donationId,
      donationKeyId ?? 'all',
      'materials',
    ],
    enabled: materialsOpen || (role === 'owner' && Boolean(donationKeyId)),
    queryFn: async ({ signal }) => {
      const load = (page: number) =>
        getDonationUses(role, donationId, String(page), 100, '', signal, donationKeyId);
      const first = await load(1);
      const rows = [...first.data];
      let page = 2;
      let last = Number(first.pagination.total_pages);
      while (page <= last) {
        // A donation can contain 100 physical keys and 19 uses per key.
        if (last > 19) invalidResponse('donation materials page count');
        const pages = Array.from({ length: Math.min(4, last - page + 1) }, (_, i) => page + i);
        const batch = await mapConcurrent(pages, signal, load);
        for (const result of batch) {
          rows.push(...result.data);
          last = Number(result.pagination.total_pages);
        }
        page += batch.length;
      }
      return rows;
    },
  });
  const groups = useMemo(() => {
    const grouped = new Map<string, DonationUse[]>();
    for (const row of query.data ?? []) {
      const rows = grouped.get(row.donation_key_id) ?? [];
      rows.push(row);
      grouped.set(row.donation_key_id, rows);
    }
    return [...grouped].map(([id, rows]) => ({ id, rows }));
  }, [query.data]);
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'donation-materials',
    scopeKey: accountId + ':' + donationId + ':' + (donationKeyId ?? 'all'),
    pageParam: 'materials_page',
    pageSizeParam: 'materials_page_size',
  });
  const pageCount = Math.max(1, Math.ceil(groups.length / pager.pageSize));
  const page = Math.min(Number(pager.page), pageCount);
  const refresh = async () => {
    const keys =
      role === 'owner'
        ? [
            [...root, 'donation-uses', accountId, donationId],
            ['user', 'economy', 'donations'],
          ]
        : [
            [...root, 'donation-uses', accountId, donationId],
            donationKeyCatalogKeys.donation(role, accountId, donationId),
            charityKeys.donation(role, donationId),
            charityKeys.badge(role, accountId),
            [...charityKeys.root(role), 'key-pages', accountId, donationId],
            [...charityKeys.root(role), 'donation-pages', accountId],
            [...charityKeys.root(role), 'source-browser', accountId],
          ];
    await Promise.all(
      keys.map((queryKey) => client.invalidateQueries({ queryKey }, { throwOnError: true })),
    );
  };
  useEffect(() => {
    onPendingChange?.(locked);
    return () => onPendingChange?.(false);
  }, [locked, onPendingChange]);
  return (
    <div className="nb-stack">
      {role !== 'owner' && !donationKeyId ? (
        <DonationUsesReviewAll
          role={role}
          donationId={donationId}
          donationRevision={donationRevision}
          reviewable={reviewable}
          onLockedChange={setLocked}
          onReviewed={(results, labels) => {
            setReceipt({ results, labels });
            onReviewed?.(results, labels);
          }}
          refresh={refresh}
        />
      ) : null}
      {role === 'owner' && donationKeyId ? (
        query.isPending ? (
          <LoadingState />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <DonationKeyUseControls
            role={role}
            accountId={accountId}
            donationId={donationId}
            donationKeyId={donationKeyId}
            uses={query.data}
          />
        )
      ) : null}
      {role !== 'owner' && donationKeyId ? (
        <DonationKeyCatalogFold
          role={role}
          accountId={accountId}
          donationId={donationId}
          keyId={donationKeyId}
        />
      ) : null}
      {!onReviewed ? (
        <DonationUseReviewResults results={receipt.results} labels={receipt.labels} />
      ) : null}
      {role === 'owner' && donationKeyId && !groups.length ? null : (
        <Fold
          title={t('common.connections.donationMaterials')}
          open={materialsOpen}
          onOpenChange={setMaterialsOpen}
          lazy
        >
          {query.isPending ? (
            <LoadingState />
          ) : query.error ? (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          ) : groups.length === 0 ? (
            <p>{t('common.connections.noDonationMaterials')}</p>
          ) : (
            groups.slice((page - 1) * pager.pageSize, page * pager.pageSize).map((group) => {
              const first = group.rows[0]!;
              const material = first.pending ?? first.approved ?? first.latest;
              const materialKey = (value: UseVersion) =>
                JSON.stringify([
                  value.credential_id,
                  value.credential_version,
                  value.grant_revision,
                  value.status,
                  value.review_note,
                  value.discovery_source_id,
                  value.discovery_source_revision,
                ]);
              const versions = (kind: 'approved' | 'pending' | 'latest') => {
                const unique = new Map<string, { value: UseVersion; rerankURL?: string }>();
                for (const row of group.rows) {
                  const value = row[kind];
                  if (!value) continue;
                  const key = materialKey(value);
                  const material = unique.get(key) ?? { value };
                  if (row.native_service === 'rerank') material.rerankURL = value.rerank_url;
                  unique.set(key, material);
                }
                return [...unique.values()];
              };
              return (
                <div key={group.id} className="nb-stack nb-stack--sm">
                  <strong className="nb-mono">
                    {material?.display_head}…{material?.display_tail}
                  </strong>
                  {role !== 'owner'
                    ? group.rows
                        .filter((row) => row.native_service === 'rerank')
                        .map((row) => (
                          <DonationRerankSettings
                            key={row.id}
                            role={role}
                            donationId={donationId}
                            use={row}
                            refresh={refresh}
                            disabled={locked}
                          />
                        ))
                    : null}
                  {versions('approved').map(({ value, rerankURL }) => (
                    <VersionMaterial
                      key={'approved:' + materialKey(value)}
                      label={t('common.connections.approvedVersion')}
                      value={value}
                      rerankURL={rerankURL}
                      showDiscovery
                    />
                  ))}
                  {versions('pending').map(({ value, rerankURL }) => (
                    <VersionMaterial
                      key={'pending:' + materialKey(value)}
                      label={t('common.connections.pendingVersion')}
                      value={value}
                      rerankURL={rerankURL}
                      showDiscovery
                    />
                  ))}
                  {versions('latest')
                    .filter(
                      ({ value }) => value.status !== 'pending' && value.status !== 'approved',
                    )
                    .map(({ value, rerankURL }) => (
                      <VersionMaterial
                        key={'latest:' + materialKey(value)}
                        label={t('common.operations.charity.review')}
                        value={value}
                        rerankURL={rerankURL}
                      />
                    ))}
                  {role !== 'owner' && !donationKeyId ? (
                    <DonationKeyCatalogFold
                      role={role}
                      accountId={accountId}
                      donationId={donationId}
                      keyId={group.id}
                    />
                  ) : null}
                </div>
              );
            })
          )}
          {query.isSuccess && groups.length > 1 ? (
            <PagePagination
              metadata={{
                page: String(page),
                page_size: pager.pageSize,
                total_items: String(groups.length),
                total_pages: String(pageCount),
              }}
              requestedPage={pager.page}
              busy={query.isFetching || locked}
              onPageChange={pager.setPage}
              onPageSizeChange={pager.setPageSize}
            />
          ) : null}
        </Fold>
      )}
    </div>
  );
}
function VersionMaterial({
  label,
  value,
  showDiscovery = true,
  rerankURL,
}: {
  label: string;
  value: UseVersion;
  showDiscovery?: boolean;
  rerankURL?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="nb-stack nb-stack--sm">
      <h4>{label}</h4>
      <p className="nb-mono">
        {value.display_head}…{value.display_tail} ·{' '}
        {t('common.connections.versionNumber', { version: value.credential_version })}
      </p>
      <p>{t(`common.connections.useStates.${value.status}`)}</p>
      {value.review_note ? <Note>{value.review_note}</Note> : null}
      {rerankURL ? <RerankURL value={rerankURL} /> : null}
      <p className="nb-sub">
        {value.review.required
          ? t('common.connections.bodyReviewRequired')
          : t('common.connections.bodyReviewNotRequired')}{' '}
        ·{' '}
        {value.review.material_available
          ? t('common.connections.reviewMaterialAvailable')
          : t('common.connections.reviewMaterialUnavailable')}
      </p>
      {showDiscovery && value.discovery ? (
        <p className="nb-sub">
          {t('common.connections.sharedDiscoveryState', {
            state: t(`common.connections.sourceStates.${value.discovery.state}`),
            count: value.discovery.count ?? '—',
          })}
        </p>
      ) : null}
    </div>
  );
}
