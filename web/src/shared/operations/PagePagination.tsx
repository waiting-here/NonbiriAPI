import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NumberEntry } from '../components/ui/NumberEntry';
import { revealPageResults } from './usePageResults';
import {
  isPageNumber,
  isPageSize,
  MAX_PAGE,
  PAGE_SIZES,
  type PageMetadata,
  type PageSize,
} from './pageNumbers';

interface PagePaginationProps {
  metadata: PageMetadata;
  /** The id of the result group for this pager, including while it loads. */
  resultsId: string;
  /** When results unmount, move focus on the new panel's mount instead. */
  onTurn?: () => void;
  requestedPage?: string;
  onPageChange: (page: string) => void;
  onPageSizeChange: (size: PageSize) => void;
  busy?: boolean;
  /** Some existing domain protocols accept the full positive int64 range. */
  maxPage?: bigint;
  pageSizes?: readonly PageSize[];
  alwaysShowJump?: boolean;
}

function windowPages(current: bigint, last: bigint): (bigint | 'gap')[] {
  if (last <= 7n) return Array.from({ length: Number(last) }, (_, index) => BigInt(index + 1));
  const pages = [...new Set([1n, last, current - 1n, current, current + 1n])]
    .filter((page) => page >= 1n && page <= last)
    .sort((a, b) => (a < b ? -1 : 1));
  const result: (bigint | 'gap')[] = [];
  pages.forEach((page, index) => {
    if (index > 0 && page - pages[index - 1] > 1n) result.push('gap');
    result.push(page);
  });
  return result;
}

export function PagePagination(props: PagePaginationProps) {
  const afterTurn = useRef<ReturnType<typeof revealPageResults>>(undefined);
  const { busy, metadata, resultsId } = props;
  useLayoutEffect(() => {
    if (busy || !afterTurn.current) return;
    afterTurn.current();
    afterTurn.current = undefined;
  }, [busy, metadata.page, metadata.page_size, resultsId]);
  return (
    <PagePaginationControls
      key={metadata.page}
      {...props}
      onTurn={
        props.onTurn ??
        (() => {
          afterTurn.current = revealPageResults(resultsId);
        })
      }
    />
  );
}

function PagePaginationControls({
  onTurn,
  metadata,
  resultsId,
  onPageChange,
  onPageSizeChange,
  busy = false,
  requestedPage,
  maxPage = MAX_PAGE,
  pageSizes = PAGE_SIZES,
  alwaysShowJump = false,
}: PagePaginationProps & { onTurn: () => void }) {
  const { t } = useTranslation();
  const errorId = useId();
  const [jump, setJump] = useState(metadata.page);
  const [invalid, setInvalid] = useState(false);
  const total = BigInt(metadata.total_items);
  const current = BigInt(metadata.page);
  const last = BigInt(metadata.total_pages) > maxPage ? maxPage : BigInt(metadata.total_pages);
  const turn = (page: string) => {
    if (busy) return;
    if (page !== metadata.page) onTurn();
    onPageChange(page);
  };
  const go = () => {
    if (busy) return;
    if (!isPageNumber(jump, maxPage)) {
      setInvalid(true);
      return;
    }
    const selected = BigInt(jump) > last ? last.toString() : jump;
    setJump(selected);
    setInvalid(false);
    turn(selected);
  };
  if (total === 0n) return null;
  return (
    <nav
      className="pagination page-pagination nb-pager"
      aria-label={t('common.pagination')}
      aria-controls={resultsId}
    >
      <span className="nb-pager__total" aria-live="polite">
        {total === 1n
          ? t('common.pageControls.oneItem')
          : t('common.pageControls.totalOnly', { total: metadata.total_items })}
      </span>
      {last > 1n ? (
        <span className="nb-pager__pages">
          <span className="nb-pager__stepper">
            <button
              type="button"
              aria-label={t('common.previous')}
              disabled={busy || current <= 1n}
              onClick={() => turn((current - 1n).toString())}
            >
              ‹
            </button>
            <span className="nb-pager__indices">
              {windowPages(current, last).map((page, index) =>
                page === 'gap' ? (
                  <span key={`gap-${index}`} className="nb-pager__number" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <button
                    key={page.toString()}
                    type="button"
                    className="nb-pager__number"
                    aria-current={page === current ? 'page' : undefined}
                    disabled={busy}
                    onClick={() => turn(page.toString())}
                  >
                    {page.toString()}
                  </button>
                ),
              )}
            </span>
            <span className="nb-pager__mobile" aria-live="polite">
              {t('common.pageControls.pageOf', {
                page: metadata.page,
                pages: metadata.total_pages,
              })}
            </span>
            <button
              type="button"
              aria-label={t('common.next')}
              disabled={busy || current >= last}
              onClick={() => turn((current + 1n).toString())}
            >
              ›
            </button>
          </span>
          {last > 7n || alwaysShowJump ? (
            <span className="nb-pager__target">
              <NumberEntry
                className="nb-pager__jump nb-pager__number"
                inputMode="numeric"
                enterKeyHint="go"
                data-long={jump.length > 5 || undefined}
                data-wide={jump.length > 10 || undefined}
                aria-label={t('common.pageControls.jump')}
                placeholder={t('common.pageControls.jumpShort')}
                value={jump}
                disabled={busy}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
                onChange={(event) => {
                  setJump(event.target.value);
                  setInvalid(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    if (!event.repeat) go();
                  }
                }}
              />
              <button type="button" disabled={busy} onClick={go}>
                {t('common.pageControls.jumpAction')}
              </button>
            </span>
          ) : null}
        </span>
      ) : null}
      {total > BigInt(pageSizes.length ? Math.min(...pageSizes) : 10) ? (
        <label className="nb-pager__size">
          <span>{t('common.pageControls.sizeShort')}</span>
          <select
            aria-label={t('common.pageControls.size')}
            value={metadata.page_size}
            disabled={busy}
            onChange={(event) => {
              const size = Number(event.target.value);
              if (busy || !isPageSize(size) || !pageSizes.includes(size)) return;
              if (size !== metadata.page_size) onTurn();
              onPageSizeChange(size);
            }}
          >
            {pageSizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {!busy && requestedPage !== undefined && requestedPage !== metadata.page ? (
        <span className="nb-pager__notice" role="status">
          {t('common.pageControls.clamped', { page: metadata.page })}
        </span>
      ) : null}
      {invalid ? (
        <span id={errorId} className="field-error nb-pager__notice" role="alert">
          {t('common.pageControls.invalid', { maximum: maxPage.toString() })}
        </span>
      ) : null}
    </nav>
  );
}
