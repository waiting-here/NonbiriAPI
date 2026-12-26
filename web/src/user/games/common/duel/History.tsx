import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { RandomnessProof } from '../RandomnessProof';
import { useQuery } from '@tanstack/react-query';
import { duelKeys, readDetail, readHistory, readRounds } from './api';
import type { DuelCodec, DuelDetail, DuelRound, Seat } from './types';
import { DuelDialog } from './Dialog';
import { DuelFeedback } from './Feedback';
import { DuelFinance } from './Finance';
import { outcomeText, useDuelText } from './copy';
type Props<V, F, P, S, L, A> = {
  readonly codec: DuelCodec<V, F, P, S, L, A>;
  readonly renderRound: (
    round: DuelRound<V, F, S>,
    you: Seat,
    context: {
      mode: string;
      contentHash: string;
    },
  ) => ReactNode;
  readonly renderDetail?: (detail: DuelDetail<V, P, S, A>) => ReactNode;
};
// The introduction survives page changes, even while the old buttons disappear.
// Only follow a navigation the reader started, and only while focus is still here.
function usePageFocus<T extends HTMLElement>(loading: boolean) {
  const intro = useRef<HTMLParagraphElement>(null);
  const item = useRef<T>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const requested = useRef(false);
  const begin = () => {
    requested.current = true;
    intro.current?.focus({ preventScroll: true });
    intro.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  };
  useLayoutEffect(() => {
    if (!requested.current) return;
    const start = intro.current;
    if (!start || start.ownerDocument.activeElement !== start) {
      requested.current = false;
      return;
    }
    if (loading) return;
    requested.current = false;
    const target = retry.current ?? item.current ?? empty.current ?? start;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
  });
  return { begin, intro, item, retry, empty };
}
export function DuelRoundLog<V, F, P, S, L, A>({
  codec,
  id,
  active,
  you,
  renderRound,
}: {
  readonly codec: DuelCodec<V, F, P, S, L, A>;
  readonly id: string;
  readonly active: boolean;
  readonly you: Seat;
  readonly renderRound: (round: DuelRound<V, F, S>, you: Seat) => ReactNode;
}) {
  const text = useDuelText();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: [...duelKeys.root(codec.game), 'rounds', id, active, cursor],
    queryFn: ({ signal }) => readRounds(codec, id, active, cursor, signal),
    retry: false,
  });
  const { begin, intro, item: itemRef, retry, empty } = usePageFocus<HTMLElement>(query.isFetching);
  return (
    <div>
      <p tabIndex={-1} ref={intro}>
        {text('common.readingTheLogDoesNotPauseThe')}
      </p>
      <DuelFeedback
        retryRef={retry}
        error={query.error}
        pending={query.isPending}
        onRetry={() => {
          begin();
          void query.refetch();
        }}
      />
      {query.data?.items.map((round, index) => (
        <details className="duel-round" key={round.round}>
          <summary ref={index === 0 ? itemRef : undefined}>
            {text('common.round')} {round.round} {text('bidding.message')}
          </summary>
          {renderRound(round, you)}
          {round.timeouts.some(Boolean) && (
            <p>
              {text('common.automaticTimeoutAction')}:{' '}
              {round.timeouts
                .map((value, seat) =>
                  value ? (seat === you ? text('bidding.you') : text('bidding.opponent')) : null,
                )
                .filter(Boolean)
                .join(' / ')}
            </p>
          )}
        </details>
      ))}
      {query.data?.items.length === 0 && (
        <p ref={empty} tabIndex={-1}>
          {text('common.noSettledRoundsYet')}
        </p>
      )}
      <div className="duel-actions">
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          disabled={query.isFetching}
          onClick={() => {
            begin();
            if (cursors.length === 1) void query.refetch();
            else setCursors([null]);
          }}
        >
          {text('common.refreshFirstPage')}
        </button>
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          disabled={cursors.length === 1 || query.isFetching}
          onClick={() => {
            begin();
            setCursors((previous) => previous.slice(0, -1));
          }}
        >
          {text('common.previousPage')}
        </button>
        <span aria-live="polite">{text('common.pagePosition', { page: cursors.length })}</span>
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          disabled={!query.data?.nextCursor || query.isFetching}
          onClick={() => {
            const nextCursor = query.data?.nextCursor;
            if (nextCursor) {
              begin();
              setCursors((previous) => [...previous, nextCursor]);
            }
          }}
        >
          {text('common.nextPage')}
        </button>
      </div>
    </div>
  );
}
function HistoryDetail<V, F, P, S, L, A>({
  codec,
  id,
  renderRound,
  renderDetail,
}: Props<V, F, P, S, L, A> & {
  readonly id: string;
}) {
  const query = useQuery({
    queryKey: [...duelKeys.root(codec.game), 'history', id],
    queryFn: ({ signal }) => readDetail(codec, id, signal),
    retry: false,
  });
  return (
    <>
      <DuelFeedback
        error={query.error}
        pending={query.isPending}
        onRetry={() => {
          void query.refetch();
        }}
      />
      {query.data && (
        <>
          <DuelFinance result={query.data.result} />
          <RandomnessProof game={codec.game} id={id} terminal />
          {renderDetail?.(query.data)}
          <DuelRoundLog
            codec={codec}
            id={id}
            active={false}
            you={query.data.result.you}
            renderRound={(round, you) =>
              renderRound(round, you, {
                mode: query.data!.result.mode,
                contentHash: query.data!.contentHash,
              })
            }
          />
        </>
      )}
    </>
  );
}
export function DuelHistory<V, F, P, S, L, A>({
  codec,
  onClose,
  renderRound,
  renderDetail,
}: Props<V, F, P, S, L, A> & {
  readonly onClose: () => void;
}) {
  const text = useDuelText();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1) ?? null;
  const [selection, setSelection] = useState<{ id: string; open: boolean } | null>(null);
  const id = selection?.open ? selection.id : null;
  const query = useQuery({
    queryKey: [...duelKeys.root(codec.game), 'history', 'list', cursor],
    queryFn: ({ signal }) => readHistory(codec, cursor, signal),
    retry: false,
    enabled: id === null,
  });
  const {
    begin,
    intro,
    item: itemRef,
    retry,
    empty,
  } = usePageFocus<HTMLButtonElement>(!id && query.isFetching);
  const items = query.data?.items;
  const selected = items?.find((item) => item.id === selection?.id) ?? items?.[0];
  const changePage = (next: (string | null)[]) => {
    begin();
    setSelection(null);
    setCursors(next);
  };
  return (
    <DuelDialog title={text('bidding.gameHistory')} onClose={onClose}>
      <p ref={intro} tabIndex={-1}>
        {text('common.yourCompleteGamesFromTheLast30')}
      </p>
      {id ? (
        <>
          <button
            ref={itemRef}
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => {
              begin();
              setSelection({ id, open: false });
            }}
          >
            {text('blackjack.backToList')}
          </button>
          <HistoryDetail
            key={id}
            codec={codec}
            id={id}
            renderRound={renderRound}
            renderDetail={renderDetail}
          />
        </>
      ) : (
        <>
          <DuelFeedback
            retryRef={retry}
            error={query.error}
            pending={query.isPending}
            onRetry={() => {
              begin();
              void query.refetch();
            }}
          />
          <ul className="duel-history-list">
            {items?.map((item) => (
              <li key={item.id}>
                <button
                  ref={item === selected ? itemRef : undefined}
                  type="button"
                  onClick={() => {
                    begin();
                    setSelection({ id: item.id, open: true });
                  }}
                >
                  <strong>{outcomeText(item.outcome, text)}</strong>
                  <span>{new Date(item.terminalAt * 1000).toLocaleString()}</span>
                  <span>
                    {item.scores[item.you]} : {item.scores[1 - item.you]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {items?.length === 0 && (
            <p tabIndex={-1} ref={empty}>
              {text('blackjack.noGamesYet')}
            </p>
          )}
          {!(items?.length === 0 && cursors.length === 1 && !query.data?.nextCursor) && (
            <div className="duel-actions">
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={cursors.length === 1 || query.isFetching}
                onClick={() => changePage([null])}
              >
                {text('common.firstPage')}
              </button>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={cursors.length === 1 || query.isFetching}
                onClick={() => changePage(cursors.slice(0, -1))}
              >
                {text('common.previousPage')}
              </button>
              <span aria-live="polite">
                {text('common.pagePosition', { page: cursors.length })}
              </span>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={!query.data?.nextCursor || query.isFetching}
                onClick={() => {
                  const nextCursor = query.data?.nextCursor;
                  if (nextCursor) changePage([...cursors, nextCursor]);
                }}
              >
                {text('common.nextPage')}
              </button>
            </div>
          )}
        </>
      )}
    </DuelDialog>
  );
}
