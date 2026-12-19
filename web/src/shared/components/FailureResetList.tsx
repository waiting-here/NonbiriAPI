import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PagePagination } from '@shared/operations/PagePagination';
import type { PageSize } from '@shared/operations/pageNumbers';
import { usePageResults } from '@shared/operations/usePageResults';
import type { FailureResetRun } from '@shared/operations/failureResetRun';
import { Button } from './ui/Button';
import { FailureResetDetails } from './FailureResetDetails';

const statusKey = {
  reset: 'common.failureReset.reset',
  conflict: 'common.failureReset.conflict',
  ineligible: 'common.failureReset.ineligible',
  not_found: 'common.failureReset.notFound',
  no_service: 'common.failureReset.noService',
} as const;

// A confirmation and its receipts must stay on the selected snapshot, even
// when a background refresh has moved a key to a different server page.
export function FailureResetList({
  run,
  preview = false,
}: {
  run: FailureResetRun;
  preview?: boolean;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<PageSize>(20);
  const [skippedOnly, setSkippedOnly] = useState(false);
  const results = usePageResults(
    t(preview ? 'common.failureReset.selection' : 'common.failureReset.results'),
  );
  const counts = run.counts;
  const available = preview ? counts.selected : counts.processed;
  const total = skippedOnly ? counts.skipped : available;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages);
  const start = (current - 1) * size;
  const rows = [];
  let index = 0;
  for (const item of run.entries.values()) {
    if (!item.status && (!preview || skippedOnly)) continue;
    if (skippedOnly && item.status === 'reset') continue;
    if (index++ < start) continue;
    rows.push(item);
    if (rows.length === size) break;
  }
  if (!total) return null;
  return (
    <div className="failure-reset-list">
      {preview && counts.skipped > 0 ? (
        <p>{t('common.failureReset.skippedHelp', { count: counts.skipped })}</p>
      ) : null}
      {counts.skipped > 0 && available > counts.skipped ? (
        <Button
          type="button"
          variant={skippedOnly ? 'primary' : 'secondary'}
          aria-pressed={skippedOnly}
          onClick={() => {
            setSkippedOnly(!skippedOnly);
            setPage(1);
          }}
        >
          {skippedOnly ? <span aria-hidden="true">✓</span> : null}
          {t('common.failureReset.skippedOnly', { count: counts.skipped })}
        </Button>
      ) : null}
      <div {...results}>
        <ul>
          {rows.map((item) => (
            <li key={item.key_id}>
              {t('common.failureReset.item', { donation: item.donation_id, key: item.key_id })}
              {item.status ? (
                <>
                  {' · '}
                  {t(
                    item.outcome === 'already_clear'
                      ? 'common.failureReset.alreadyClear'
                      : statusKey[item.status],
                  )}
                  {item.services_truncated ? (
                    <p>
                      {t('common.failureReset.serviceSummary', {
                        reset: item.service_counts?.reset,
                        clear: item.service_counts?.already_clear,
                        skipped: item.service_counts?.skipped,
                      })}{' '}
                      · {t('common.failureReset.servicesTruncated')}
                    </p>
                  ) : null}
                  <FailureResetDetails services={item.services ?? []} />
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      {total > 10 ? (
        <PagePagination
          resultsId={results.id}
          metadata={{
            page: String(current),
            page_size: size,
            total_items: String(total),
            total_pages: String(pages),
          }}
          alwaysShowJump
          onPageChange={(next) => setPage(Number(next))}
          onPageSizeChange={(next) => {
            setSize(next);
            setPage(1);
          }}
        />
      ) : null}
    </div>
  );
}
