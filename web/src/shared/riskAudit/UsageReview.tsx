import { useTranslation } from 'react-i18next';
import { DataTable } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { TaskScans } from './TaskScans';
import type { Inspect, ReviewWindow } from './auditWindow';
import type { Scope } from './reviewScope';
import type { RiskCopy } from './copy';
import type { Summary } from './api';

function Signal({ active, minutes, label }: { active: boolean; minutes: number; label: string }) {
  const { t } = useTranslation();
  return (
    <span className="review-mark" data-active={active}>
      {active ? <strong>{label}</strong> : null}
      {t('common.auditReview.duration', { minutes: formatCount(minutes).display })}
      {!active && <span className="nb-sr">{t('common.auditReview.below')}</span>}
    </span>
  );
}
export function SummaryView({ value, c }: { value: Summary; c: RiskCopy }) {
  const { t } = useTranslation();
  return (
    <dl className="review-metrics">
      {(
        [
          [c.rpmUsed, formatCount(value.rpm_committed).display],
          [c.peak, formatCount(value.peak).display],
          [c.rpmDenied, formatCount(value.rpm_denied).display],
          [c.concurrentDenied, formatCount(value.concurrency_denied).display],
          [
            c.rpm,
            <Signal
              active={value.rpm_risk}
              minutes={value.high_rpm_minutes}
              label={t('common.auditReview.triggered')}
            />,
          ],
          [
            c.concurrency,
            <Signal
              active={value.concurrency_risk}
              minutes={value.high_concurrency_minutes}
              label={t('common.auditReview.triggered')}
            />,
          ],
          [c.completed, formatCount(value.complete_minutes).display],
          [c.incomplete, formatCount(value.incomplete_minutes).display],
        ] as const
      ).map(([key, v]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
function Accounts({
  rows,
  period,
  c,
  inspect,
  canReadUsers,
}: {
  rows: Summary[];
  period: ReviewWindow;
  c: RiskCopy;
  inspect: Inspect;
  canReadUsers: boolean;
}) {
  const { t } = useTranslation();
  return (
    <DataTable
      caption={c.users}
      rows={rows}
      rowKey={(row) => row.user_id}
      wrapClassName="review-accounts"
      columns={[
        {
          key: 'id',
          header: c.user,
          cell: 'title',
          render: (row) => (
            <div className="review-account-id">
              <span className="review-account-label">
                {canReadUsers && row.username && <bdi title={row.username}>{row.username}</bdi>}
                <strong>
                  {c.user}: {row.user_id}
                </strong>
              </span>
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm"
                data-review-id={row.user_id}
                onClick={(event) => inspect(row.user_id, event.currentTarget, period)}
              >
                {c.inspect}
              </button>
            </div>
          ),
        },
        {
          key: 'rpm',
          header: c.rpm,
          cell: 'meta',
          mobileLabel: c.rpm,
          render: (row) => (
            <span className="review-account-value">
              <Signal
                active={row.rpm_risk}
                minutes={row.high_rpm_minutes}
                label={t('common.auditReview.triggered')}
              />
              <span className="review-account-usage">
                <span>
                  {t('common.auditReview.counted')} {formatCount(row.rpm_committed).display}
                </span>
                <span>
                  {t('common.auditReview.refused')} {formatCount(row.rpm_denied).display}
                </span>
              </span>
            </span>
          ),
        },
        {
          key: 'concurrent',
          header: c.concurrency,
          cell: 'meta',
          mobileLabel: c.concurrency,
          render: (row) => (
            <span className="review-account-value">
              <Signal
                active={row.concurrency_risk}
                minutes={row.high_concurrency_minutes}
                label={t('common.auditReview.triggered')}
              />
              <span className="review-account-usage">
                <span>
                  {t('common.auditReview.peak')} {formatCount(row.peak).display}
                </span>
                <span>
                  {t('common.auditReview.refused')} {formatCount(row.concurrency_denied).display}
                </span>
              </span>
            </span>
          ),
        },
        {
          key: 'coverage',
          header: t('common.auditReview.minuteRows'),
          cell: 'meta',
          mobileLabel: t('common.auditReview.minuteRows'),
          render: (row) => (
            <span className="review-account-value">
              <span>
                {t('common.auditReview.used', { n: formatCount(row.complete_minutes).display })}
              </span>
              <span className="review-account-usage">
                {t('common.auditReview.excluded', {
                  n: formatCount(row.incomplete_minutes).display,
                })}
              </span>
            </span>
          ),
        },
      ]}
    />
  );
}
export function Users({ inspect, ...scope }: Scope & { inspect: Inspect }) {
  return (
    <TaskScans<Summary>
      {...scope}
      kind="users"
      renderRows={(rows, period) => (
        <Accounts
          rows={rows}
          period={period}
          inspect={inspect}
          c={scope.c}
          canReadUsers={scope.canReadUsers}
        />
      )}
    />
  );
}
