import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Field, FormActions, StatusBadge } from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { LoanFacts, LoanHistory } from '@shared/components/LoanDetails';
import { loanReasons, useLoanText } from '@shared/components/loanCopy';
import { Card, ErrorState } from '@shared/components/States';
import {
  acceptLoan,
  quoteLoan,
  type LoanQuote,
  type LoanReceipt,
  type LoanView,
} from '@shared/operations/loans';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ApiError } from '@shared/query/http';
import { economyKeys, economySessionRequest } from './queries';
import { creditHistoryKeys } from '../credits/queries';
import './loanPromo.css';
import { formatCredits } from '../../games/common/strict';

export function LoanCard({
  loan,
  account,
  masterAvailable,
}: {
  loan: LoanView;
  account: string;
  masterAvailable: boolean;
}) {
  const { t } = useTranslation();
  const text = useLoanText(),
    client = useQueryClient();
  const [tier, setTier] = useState<'1' | '2' | '3'>('1');
  const [quote, setQuote] = useState<{ value: LoanQuote; deadline: number } | null>(null);
  const [receipt, setReceipt] = useState<LoanReceipt | null>(null);
  const [reason, setReason] = useState<number | null>(null);
  const [expiredQuote, setExpiredQuote] = useState<LoanQuote | null>(null);
  const [conflict, setConflict] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  useEffect(() => {
    if (!quote) return;
    const timer = window.setTimeout(
      () => setExpiredQuote(quote.value),
      Math.max(0, quote.deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [quote]);
  const request = useMutation({
    mutationFn: () => economySessionRequest(client, () => quoteLoan(tier), account),
    retry: false,
    onSuccess: (value) => {
      setQuote({ value, deadline: Date.now() + (value.expires_at - value.as_of) * 1000 });
      setExpiredQuote(null);
      setReason(null);
      setUncertain(false);
      setDialogOpen(true);
    },
  });
  const borrow = useRetainedOperation(
    (token: string, key) => economySessionRequest(client, () => acceptLoan(token, key), account),
    async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: economyKeys.activities }),
        client.invalidateQueries({ queryKey: ['user', 'games'] }),
        client.invalidateQueries({ queryKey: creditHistoryKeys.account(account) }),
        client.invalidateQueries({ queryKey: ['user', 'loans'] }),
      ]);
    },
    ['user', 'economy'],
  );
  const busy = request.isPending || borrow.isPending;
  const expired = quote !== null && (expiredQuote === quote.value || Date.now() >= quote.deadline);
  const renew = () => {
    setConflict(true);
    setReason(null);
    borrow.reset();
    request.mutate();
  };
  const confirm = () => {
    if (!quote || busy) return;
    // A retry of an uncertain response must preserve the exact signed quote
    // and mutation identity, including after its ordinary acceptance expiry.
    if (!uncertain && (expired || Date.now() >= quote.deadline)) {
      renew();
      return;
    }
    borrow.mutate(quote.value.quote_token, {
      onSuccess: (value) => {
        setReceipt(value);
        setQuote(null);
        setReason(null);
        setUncertain(false);
        setDialogOpen(false);
      },
      onError: (error) => {
        const unknown = responseOutcomeUnknown(error);
        setUncertain(unknown);
        if (!unknown && error instanceof ApiError && error.status === 409) renew();
      },
    });
  };
  const available = loan.available && masterAvailable;
  return (
    <Card className="loan-card">
      <div className="loan-promo">
        <div className="loan-promo__copy">
          <p className="loan-promo__eyebrow">
            {text('游戏积分 · 快乐先行', 'GAME CREDITS · PLAY FIRST')}
          </p>
          <div className="card-title-row">
            <h2>{text('赛博网贷', 'Cyber loan')}</h2>
            <StatusBadge tone={available ? 'ok' : 'neutral'}>
              {available
                ? t('user.games.copy.common.open')
                : t('user.activities.presentation.unavailable')}
            </StatusBadge>
          </div>
          <p className="loan-promo__slogan">
            {text('升！升舱的钱我来出！', 'Upgrade! I’ll cover your ticket!')}
          </p>
          <div className="loan-promo__rules">
            <p className="loan-promo__pitch">
              {text(
                '大额游戏积分，随借随玩。即刻加入牌局，早日暴富不是梦！',
                'A bigger game wallet, a bigger adventure. Take your seat and dream of your next big win!',
              )}
            </p>
            <ul className="loan-promo__perks">
              <li>{text('游戏积分即刻到账', 'Game credits in an instant')}</li>
              <li>{text('多款游戏随心畅玩', 'More games to explore')}</li>
              <li>{text('高光时刻等你登场', 'Your next big moment awaits')}</li>
            </ul>
          </div>
        </div>
        <div className="loan-promo__offer">
          <div className="loan-promo__ticket-heading">
            <p>{text('你的游戏升舱通行证', 'Your ticket to more play')}</p>
            <span aria-hidden="true">↗</span>
          </div>
          {!available ? (
            <p>
              {loan.reason === 'negative_balance'
                ? text(
                    '通用积分为负，暂时无法再次借款。',
                    'Your general balance is negative. Another loan is unavailable.',
                  )
                : text('当前无法借款。', 'Borrowing is currently unavailable.')}
            </p>
          ) : null}
          {available ? (
            <Field label={text('借款额度', 'Loan amount')} size="short">
              {(field) => (
                <select
                  {...field}
                  value={tier}
                  disabled={!available || busy || quote !== null}
                  onChange={(event) => setTier(event.target.value as '1' | '2' | '3')}
                >
                  {loan.tiers.map((value, index) => (
                    <option value={String(index + 1)} key={value}>
                      {formatCredits(value)} {text('悠哉积分', 'Nonbiri credits')}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}
          <FormActions>
            {available ? (
              <button
                className="nb-btn nb-btn--primary"
                disabled={!available || busy || quote !== null}
                onClick={() => {
                  setReceipt(null);
                  setConflict(false);
                  borrow.reset();
                  request.mutate();
                }}
              >
                {text('我要借款', 'Get a loan')}
              </button>
            ) : null}
            {uncertain && !dialogOpen ? (
              <button className="nb-btn nb-btn--primary" onClick={() => setDialogOpen(true)}>
                {text('核对这笔借款', 'Check this loan')}
              </button>
            ) : null}
            <LoanHistory role="owner" account={account} userID={account} />
          </FormActions>
        </div>
      </div>
      {request.error ? <ErrorState error={request.error} /> : null}
      {receipt ? (
        <div className="loan-card__receipt" role="status">
          <h3>{text('借款已到账', 'Loan received')}</h3>
          <LoanFacts loan={receipt} projection="owner" />
        </div>
      ) : null}
      <ConfirmDialog
        open={dialogOpen && quote !== null}
        title={text('确认借款', 'Confirm loan')}
        description={
          <>
            {text('请确认是否借入以下额度', 'Please confirm the amount to borrow')}
            <button
              type="button"
              className="loan-asterisk"
              aria-label={text('查看借款明细', 'View loan breakdown')}
              aria-expanded={reason !== null}
              aria-controls="loan-quote-details"
              onClick={() =>
                setReason(reason === null ? Math.floor(Math.random() * loanReasons.length) : null)
              }
            >
              *
            </button>
            {text('。', '.')}
          </>
        }
        confirmLabel={
          uncertain
            ? text('核对这笔借款', 'Check this loan')
            : expired
              ? text('刷新借款方案', 'Refresh quote')
              : text('确认借款', 'Confirm loan')
        }
        busy={busy}
        onConfirm={confirm}
        onCancel={() => {
          setDialogOpen(false);
          setReason(null);
          if (!uncertain) setQuote(null);
        }}
        cancelLabel={uncertain ? text('稍后核对', 'Check later') : undefined}
      >
        {quote ? (
          <>
            <p className="loan-nominal">
              <strong>
                {quote.value.nominal}{' '}
                <span className="loan-nominal__unit">{text('悠哉积分', 'Nonbiri credits')}</span>
              </strong>
            </p>
            {reason !== null ? (
              <section id="loan-quote-details" className="loan-details">
                <p>{text(loanReasons[reason][0], loanReasons[reason][1])}</p>
                <LoanFacts loan={quote.value} projection="owner" />
              </section>
            ) : null}
            {conflict ? (
              <p role="status">
                {text(
                  '借款方案已刷新，请重新确认。',
                  'The quote was refreshed. Please confirm again.',
                )}
              </p>
            ) : null}
            {expired && !uncertain ? (
              <p role="status">
                {text(
                  '方案已过期，请刷新后重新确认。',
                  'This quote expired. Refresh it and confirm again.',
                )}
              </p>
            ) : null}
            {uncertain ? (
              <p role="alert">
                {text(
                  '尚未确认这笔借款的结果。请核对原请求，避免重复借款。',
                  'This loan’s outcome is not yet confirmed. Check the original request before borrowing again.',
                )}
              </p>
            ) : null}
            {borrow.error ? <ErrorState error={borrow.error} /> : null}
          </>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
