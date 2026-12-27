import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@shared/components/States';
import { Fold } from '@shared/components/ui/Fold';
import { BreakableDateText } from '@shared/components/BreakableDateText';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { GameMoney } from '../common/GameMoney';
import type { GamePayment } from '../common/types';
import type { Mode } from './harbor/content';
import { formatCentis } from './boardModel';
import { ruleClosures, type Voyage, type RuleClosure } from './platform';

function RefundAmounts({ payment, reason }: { payment: GamePayment; reason: string }) {
  const zh = useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  const free = payment.game === '0' && payment.general === '0';
  return (
    <>
      {reason === 'rules_changed' && (zh ? '航行规则已更新。' : 'The sailing rules changed. ')}
      {free ? (
        zh ? (
          '免费门票，无需退款。'
        ) : (
          'Free ticket. No refund was due.'
        )
      ) : (
        <>
          {zh ? '已退还门票' : 'Ticket refunded'} ·{' '}
          <span className="harbor-credit-kind">{zh ? '游戏积分' : 'Game credits'}</span>{' '}
          <GameMoney value={payment.game} wrapThousands /> ·{' '}
          <span className="harbor-credit-kind">{zh ? '通用积分' : 'General credits'}</span>{' '}
          <GameMoney value={payment.general} wrapThousands />
        </>
      )}
    </>
  );
}

export function ClosureDetails({
  voyage,
  details = true,
}: {
  voyage: RuleClosure | Voyage;
  details?: boolean;
}) {
  const zh = useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  if (voyage.status === 'cancelled')
    return <RefundAmounts payment={voyage.payment} reason={voyage.closure_reason ?? ''} />;
  if (voyage.status !== 'returned' || voyage.closure_reason !== 'rules_changed') return null;
  return (
    <>
      {zh
        ? '航行规则已更新，无尽深潜已按最后确认的进度返航。'
        : 'The sailing rules changed. Your dive returned at its last confirmed checkpoint.'}{' '}
      {details && (
        <>
          {formatCentis(voyage.elapsed_centis ?? 0)} · {voyage.score} {zh ? '分' : 'points'}
          {voyage.standard && (zh ? ' · 标准四班通关成绩保留' : ' · Standard clear retained')}
        </>
      )}
    </>
  );
}

function title(titles: Record<Mode, string>, mode: Mode, challenge = 0) {
  return mode === 'escort' || mode === 'bossrush' ? titles[mode] : titles[mode] + ' A' + challenge;
}

export function RuleClosureHistory({
  userID,
  titles,
  recovered,
}: {
  userID: string;
  titles: Record<Mode, string>;
  recovered?: Voyage;
}) {
  const zh = useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  const formatTime = useDateTimeFormatter();
  const [open, setOpen] = useState(false);
  const history = useInfiniteQuery({
    queryKey: ['user', 'games', 'bluewhale', 'rule-closures', userID],
    queryFn: ({ pageParam, signal }) => ruleClosures(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: open,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const rows = history.data?.pages.flatMap((page) => page.items);
  return (
    <section className="harbor-receipts" aria-label={zh ? '航次结案' : 'Voyage receipts'}>
      {recovered && (
        <p role="status">
          {zh ? '已找回航次回执' : 'Recovered voyage receipt'} ·{' '}
          {title(titles, recovered.mode, recovered.challenge)} ·{' '}
          <ClosureDetails voyage={recovered} />
        </p>
      )}
      <Fold title={zh ? '规则更新记录' : 'Rule change history'} open={open} onOpenChange={setOpen}>
        {rows ? (
          rows.length ? (
            <ul>
              {rows.map((item) => (
                <li key={item.id}>
                  <strong>{title(titles, item.mode, item.challenge)}</strong> ·{' '}
                  {zh ? '出航' : 'Departed'}{' '}
                  <BreakableDateText value={formatTime(item.created_at)} /> ·{' '}
                  {item.status === 'returned'
                    ? zh
                      ? '已返航'
                      : 'Returned'
                    : zh
                      ? '已取消'
                      : 'Cancelled'}{' '}
                  <BreakableDateText value={formatTime(item.terminal_at)} />
                  <br />
                  <ClosureDetails voyage={item} />
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {zh
                ? '近 30 天没有因规则更新而结束的航次。'
                : 'No voyages ended because of a rule change in the last 30 days.'}
            </p>
          )
        ) : history.error ? (
          <ErrorState error={history.error} onRetry={() => void history.refetch()} />
        ) : (
          open && <LoadingState />
        )}
        {history.isFetchNextPageError && (
          <ErrorState error={history.error} onRetry={() => void history.fetchNextPage()} />
        )}
        {history.hasNextPage && !history.isFetchNextPageError && (
          <button
            className="nb-btn"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {zh ? '查看更多' : 'Load more'}
          </button>
        )}
      </Fold>
    </section>
  );
}
