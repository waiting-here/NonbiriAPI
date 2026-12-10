import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@shared/components/States';
import { Fold } from '@shared/components/ui/Fold';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { GameMoney } from '../common/GameMoney';
import type { GamePayment } from '../common/types';
import type { Mode } from './harbor/content';
import { ticketRefunds, type Voyage } from './platform';

export function RefundAmounts({ payment, reason }: { payment: GamePayment; reason: string }) {
  const zh = useTranslation().i18n.resolvedLanguage?.startsWith('zh');
  const free = payment.game === '0' && payment.general === '0';
  return (
    <>
      {reason === 'tide_rules_changed' &&
        (zh ? '危险区规则已更新。' : 'The danger zones changed. ')}
      {free ? (
        zh ? (
          '免费门票，无需退款。'
        ) : (
          'Free ticket. No refund was due.'
        )
      ) : (
        <>
          {zh ? '已退还门票' : 'Ticket refunded'} · {zh ? '游戏积分' : 'Game credits'}{' '}
          <GameMoney value={payment.game} /> · {zh ? '通用积分' : 'General credits'}{' '}
          <GameMoney value={payment.general} />
        </>
      )}
    </>
  );
}

export function TicketRefundHistory({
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
  const refunds = useQuery({
    queryKey: ['user', 'games', 'bluewhale', 'ticket-refunds', userID],
    queryFn: ({ signal }) => ticketRefunds(signal),
    enabled: open,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return (
    <section className="nb-panel" aria-label={zh ? '门票退款' : 'Ticket refunds'}>
      {recovered && (
        <p role="status">
          {zh ? '已找回航次回执' : 'Recovered voyage receipt'} · {titles[recovered.mode]} A
          {recovered.challenge} ·{' '}
          <RefundAmounts reason={recovered.cancellation_reason ?? ''} payment={recovered.payment} />
        </p>
      )}
      <Fold
        plain
        title={zh ? '门票退款记录' : 'Ticket refund history'}
        open={open}
        onOpenChange={setOpen}
      >
        {refunds.data ? (
          refunds.data.length ? (
            <ul>
              {refunds.data.map((item) => (
                <li key={item.id}>
                  <strong>
                    {titles[item.mode]} A{item.challenge}
                  </strong>{' '}
                  · {zh ? '出航' : 'Departed'} {formatTime(item.created_at)} ·{' '}
                  {zh ? '已取消' : 'Cancelled'} {formatTime(item.terminal_at)}
                  <br />
                  <RefundAmounts reason={item.cancellation_reason} payment={item.payment} />
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {zh
                ? '近 30 天没有因规则更新而取消的航次。'
                : 'No voyages were cancelled for a rule change in the last 30 days.'}
            </p>
          )
        ) : refunds.error ? (
          <ErrorState error={refunds.error} onRetry={() => void refunds.refetch()} />
        ) : (
          open && <LoadingState />
        )}
      </Fold>
    </section>
  );
}
