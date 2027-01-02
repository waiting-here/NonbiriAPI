import { useTranslation } from 'react-i18next';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Field, FormActions, StatusBadge, WrappingSelect } from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { LoanFacts, LoanHistory } from '@shared/components/LoanDetails';
import { loanReasons, useLoanText } from '@shared/components/loanCopy';
import { withWordBreaks } from '@shared/components/messageText';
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
import { ApiError, isAccountChanged } from '@shared/query/http';
import { economyKeys, economySessionRequest } from './queries';
import { creditHistoryKeys } from '../credits/queries';
import './loanPromo.css';
import { formatCredits } from '@shared/utils/formatNumber';

// Let long amounts break between thousands, preserving the native option text.
function renderTierLabel(label: string) {
  const split = label.indexOf(' ');
  const groups = label.slice(0, split).split(',');
  return (
    <span>
      <span className="loan-promo__amount">
        {groups.map((group, index) => (
          <Fragment key={index}>
            {index > 0 && (
              <>
                ,<wbr />
              </>
            )}
            {group}
          </Fragment>
        ))}
      </span>
      {label.slice(split)}
    </span>
  );
}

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
  function promo(zh: string, en: string) {
    return withWordBreaks(text(zh, en), [
      '游戏',
      '积分',
      '快乐',
      '先行',
      '升舱',
      '通行证',
      '门票',
      '甩竿',
      '到账',
      '出牌',
      '第一步',
      '第二步',
      '还欠',
      '余额',
      '借款',
    ]);
  }
  const [tier, setTier] = useState<'1' | '2' | '3'>('1');
  const [quote, setQuote] = useState<{ value: LoanQuote; deadline: number } | null>(null);
  const [receipt, setReceipt] = useState<LoanReceipt | null>(null);
  const [reason, setReason] = useState<number | null>(null);
  const [expiredQuote, setExpiredQuote] = useState<LoanQuote | null>(null);
  const [conflict, setConflict] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  // Requesting a quote disables the opener before the dialog can remember it.
  const returnFocus = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!quote) return;
    const timer = window.setTimeout(
      () => setExpiredQuote(quote.value),
      Math.max(0, quote.deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [quote]);
  const request = useMutation({
    mutationFn: () => economySessionRequest(client, () => quoteLoan(account, tier), account),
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
    (token: string, key) =>
      economySessionRequest(client, () => acceptLoan(account, token, key), account),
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
  const expired = quote !== null && expiredQuote === quote.value;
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
        if (
          !unknown &&
          error instanceof ApiError &&
          error.status === 409 &&
          !isAccountChanged(error)
        )
          renew();
      },
    });
  };
  const available = loan.available && masterAvailable;
  return (
    <Card className="loan-card">
      <div className="loan-promo">
        <div className="loan-promo__copy">
          <p className="loan-promo__eyebrow">
            {promo('游戏积分 · 快乐先行', 'GAME CREDITS · PLAY FIRST')}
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
            {promo('升！升舱的钱我来出！', 'Upgrade! I’ll cover your ticket!')}
          </p>
          <div className="loan-promo__rules">
            <p className="loan-promo__pitch">
              {promo(
                'AI 算了整整一夜，终于找到了暴富的第一步。它说，先得有张门票。',
                'Our AI spent all night on a plan to get rich. Step one? Get a ticket.',
              )}
            </p>
            <ul className="loan-promo__perks">
              <li>{promo('游戏积分即刻到账', 'Game credits in an instant')}</li>
              <li>{promo('上桌出牌，去池塘甩竿', 'Play a hand or cast a line')}</li>
              <li>{promo('第二步还在思考中……', 'Still thinking about step two…')}</li>
            </ul>
          </div>
        </div>
        <div className="loan-promo__offer">
          <div className="loan-promo__ticket-heading">
            <p>{promo('你的游戏升舱通行证', 'Your ticket to more play')}</p>
            <span aria-hidden="true">↗</span>
          </div>
          {!available ? (
            <p>
              {loan.reason === 'negative_balance'
                ? promo(
                    '通用积分还欠着。等余额回到 0 或以上，就能再借。',
                    'You can borrow again once your general balance reaches zero.',
                  )
                : promo('当前无法借款。', 'Borrowing is currently unavailable.')}
            </p>
          ) : null}
          {available ? (
            <Field label={text('借款额度', 'Loan amount')} size="short">
              {(field) => (
                <WrappingSelect
                  {...field}
                  value={tier}
                  renderLabel={renderTierLabel}
                  disabled={!available || busy || quote !== null}
                  onChange={(event) => setTier(event.target.value as '1' | '2' | '3')}
                  options={loan.tiers.map((value, index) => ({
                    value: String(index + 1),
                    label: formatCredits(value) + ' ' + text('悠哉积分', 'Nonbiri credits'),
                  }))}
                />
              )}
            </Field>
          ) : null}
          <FormActions>
            {available ? (
              <button
                ref={uncertain ? undefined : returnFocus}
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
              <button
                ref={returnFocus}
                className="nb-btn nb-btn--primary"
                onClick={() => setDialogOpen(true)}
              >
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
        returnFocusRef={returnFocus}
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
                {formatCredits(quote.value.nominal)}{' '}
                <span className="loan-nominal__unit">{text('悠哉积分', 'Nonbiri credits')}</span>
              </strong>
            </p>
            {reason !== null ? (
              <section id="loan-quote-details" className="loan-details">
                <p>{text(loanReasons[reason][0], loanReasons[reason][1])}</p>
                <LoanFacts loan={quote.value} projection="owner" />
                <p>
                  {text(
                    '确认后，平台发游戏积分、扣通用积分。若通用余额为负，后续收入自动抵扣。',
                    'You get game credits and pay general credits now. Future earnings cover any negative balance.',
                  )}
                </p>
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
                  '还没收到结果。点「核对这笔借款」查原来的申请，不会再借一次。',
                  'No result yet. Choose “Check this loan” to look up the original request without borrowing again.',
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
