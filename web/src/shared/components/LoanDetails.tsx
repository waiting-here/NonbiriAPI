import { NativeDialog } from '@shared/components/NativeDialog';
import { Button } from '@shared/components/ui/Button';
import { useId, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  captureStationSession,
  clearStationSession,
  stationSessionMatches,
  StationSessionChangedError,
} from '@shared/charityManagement';
import { getLoans, type LoanQuote, type LoanReceipt } from '@shared/operations/loans';
import { usePagePager } from '@shared/operations/usePagePager';
import { PagePagination } from '@shared/operations/PagePagination';
import { isUnauthorized } from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { ErrorState, LoadingState } from './States';
import { useLoanText } from './loanCopy';
import { formatCredits } from '@shared/utils/formatNumber';
import { CreditNumber } from './CreditNumber';
import './loan.css';

export function LoanFacts({
  loan,
  projection,
}: {
  loan: LoanQuote | LoanReceipt;
  projection: 'owner' | 'management';
}) {
  const text = useLoanText();
  const amount = (value: string) => <CreditNumber value={formatCredits(value)} />;
  const fields: [string, ReactNode, ('received' | 'deducted')?][] =
    projection === 'owner'
      ? [
          [text('本金', 'Principal'), amount(loan.nominal)],
          [text('手续费', 'Fee'), amount(loan.fee)],
          [text('游戏积分实到', 'Game credits received'), amount(loan.disbursed), 'received'],
          [text('利息', 'Interest'), amount(loan.interest)],
          [text('通用积分扣减', 'General credits deducted'), amount(loan.repayment), 'deducted'],
        ]
      : [
          [text('名义借款', 'Nominal loan'), amount(loan.nominal)],
          [text('游戏积分到账', 'Game credits received'), amount(loan.disbursed), 'received'],
          [text('手续费', 'Fee'), amount(loan.fee)],
          [
            text('扣除通用积分（本息合计）', 'General credits deducted (principal and interest)'),
            amount(loan.repayment),
            'deducted',
          ],
          [text('利息', 'Interest'), amount(loan.interest)],
          [text('到账系数 A', 'Disbursement coefficient A'), loan.a],
          [text('本息系数 B', 'Repayment coefficient B'), loan.b],
          [
            text('通用积分：成交前 → 成交后', 'General credits: before → after'),
            <>
              {amount(loan.general_before)} → {amount(loan.general_after)}
            </>,
          ],
          [
            text('游戏积分：成交前 → 成交后', 'Game credits: before → after'),
            <>
              {amount(loan.game_before)} → {amount(loan.game_after)}
            </>,
          ],
        ];
  return (
    <dl className={`loan-facts loan-facts--${projection}`}>
      {fields.map(([label, value, effect]) => (
        <div key={label} data-effect={effect}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function HistoryDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const text = useLoanText();
  return (
    <NativeDialog
      dismissOnBackdrop
      onDismiss={onClose}
      className="loan-dialog"
      aria-labelledby={id}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <Button onClick={onClose} autoFocus>
          {text('关闭', 'Close')}
        </Button>
      </header>
      {children}
    </NativeDialog>
  );
}

function LoanHistoryContent({
  role,
  account,
  userID,
}: {
  role: 'owner' | 'admin' | 'steward';
  account: string;
  userID: string;
}) {
  const formatDateTime = useDateTimeFormatter();
  const text = useLoanText(),
    client = useQueryClient();
  const frame = role === 'admin' ? 'admin' : 'steward';
  const pager = usePagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'loans',
    scopeKey: `${account}:${userID}`,
  });
  const query = useQuery({
    queryKey: [
      role === 'admin' ? 'admin' : 'user',
      'loans',
      role,
      account,
      userID,
      pager.page,
      pager.pageSize,
    ],
    queryFn: async ({ signal }) => {
      const session = captureStationSession(client, frame);
      try {
        const result = await getLoans(role, userID, pager.page, pager.pageSize, signal);
        if (!stationSessionMatches(client, frame, session)) throw new StationSessionChangedError();
        return result;
      } catch (error) {
        if (!stationSessionMatches(client, frame, session)) throw new StationSessionChangedError();
        if (isUnauthorized(error)) clearStationSession(client, frame);
        throw error;
      }
    },
    retry: false,
  });
  return (
    <>
      {query.isPending ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {query.data.data.length === 0 ? (
            <p>{text('暂无借款记录。', 'No loans yet.')}</p>
          ) : (
            query.data.data.map((loan) => (
              <article className="loan-record" key={loan.loan_id}>
                <h3>{formatDateTime(loan.created_at)}</h3>
                <LoanFacts loan={loan} projection={role === 'owner' ? 'owner' : 'management'} />
                {role !== 'owner' ? (
                  <dl className="loan-facts">
                    <div>
                      <dt>{text('借款编号', 'Loan ID')}</dt>
                      <dd>{loan.loan_id}</dd>
                    </div>
                    <div>
                      <dt>{text('账务流水编号', 'Ledger operation')}</dt>
                      <dd>{loan.operation_id}</dd>
                    </div>
                    <div>
                      <dt>{text('流水序号', 'Sequence')}</dt>
                      <dd>{loan.sequence}</dd>
                    </div>
                    <div>
                      <dt>{text('配置版本', 'Configuration revision')}</dt>
                      <dd>{loan.config_revision}</dd>
                    </div>
                  </dl>
                ) : null}
              </article>
            ))
          )}
          <PagePagination
            metadata={query.data.pagination}
            requestedPage={pager.page}
            onPageChange={pager.setPage}
            onPageSizeChange={pager.setPageSize}
            busy={query.isFetching}
          />
        </>
      )}
    </>
  );
}

export function LoanHistory({
  role,
  account,
  userID,
}: {
  role: 'owner' | 'admin' | 'steward';
  account: string;
  userID: string;
}) {
  const [open, setOpen] = useState(false),
    text = useLoanText();
  return (
    <>
      <Button onClick={() => setOpen(true)}>{text('借款明细', 'Loan history')}</Button>
      {open ? (
        <HistoryDialog title={text('借款明细', 'Loan history')} onClose={() => setOpen(false)}>
          <LoanHistoryContent role={role} account={account} userID={userID} />
        </HistoryDialog>
      ) : null}
    </>
  );
}
