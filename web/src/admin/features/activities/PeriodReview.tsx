import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLoanText } from '@shared/components/loanCopy';
import { Button, Note } from '@shared/components/ui';
import type { Period } from '../operations/economy';
import { formatBeijingTime } from '../operations/thursdaySchedule';
import {
  changedPeriodFields,
  periodFields,
  rebasePeriod,
  type PeriodDraft,
  type PeriodEdit,
  type PeriodField,
  type PeriodWindow,
} from './periodDraft';

export function PeriodValues({ from, to }: { from?: PeriodDraft; to: PeriodDraft }) {
  const text = useLoanText();
  const { t } = useTranslation();
  const labels: Record<PeriodField, string> = {
    entry: t('admin.activities.period.entry'),
    per_user_limit: t('admin.activities.period.perUserLimit'),
    platform: t('admin.activities.period.platformBp'),
    welfare: t('admin.activities.period.welfareBp'),
    next_pool: t('admin.activities.period.nextPoolBp'),
    literature: t('admin.activities.period.literature'),
  };
  const display = (key: PeriodField, value: string) => {
    if (value === '') return <i>{text('空白', 'Empty')}</i>;
    if (key === 'literature') return <span className="period-copy">{value}</span>;
    return key === 'entry' || key === 'per_user_limit' ? value : value + '%';
  };
  const fields = !from ? periodFields : changedPeriodFields(from, to);
  if (!fields.length) return null;
  return (
    <ul>
      {fields.map((field) => (
        <li key={field}>
          <span>{labels[field]}</span>
          <span className="period-value">
            {from && (
              <>
                {display(field, from[field])} <span aria-hidden="true">→</span>{' '}
              </>
            )}
            <b>{display(field, to[field])}</b>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function PeriodReview({
  edit,
  current,
  schedule,
  disabled,
  onReview,
  onDiscard,
}: {
  edit: PeriodEdit;
  current: Period | null;
  schedule: PeriodWindow;
  disabled: boolean;
  onReview: (merged: PeriodDraft) => void;
  onDiscard: () => void;
}) {
  const text = useLoanText();
  const review = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Keep the operator's place if a background update arrives during an edit.
    if (document.activeElement?.matches('input, textarea, select, [contenteditable]')) return;
    if (document.activeElement !== document.body && !document.activeElement?.closest('#thursday'))
      return;
    review.current?.scrollIntoView?.({ block: 'nearest' });
  }, [schedule.opens_at, current?.id, current?.revision]);
  const { original, latest, merged } = rebasePeriod(edit, current);
  const moved = edit.schedule.opens_at !== schedule.opens_at;
  const changes = changedPeriodFields(latest, merged);
  const inherited = changedPeriodFields(original, latest).filter(
    (field) => !changes.includes(field),
  );
  const incoming = { ...original };
  for (const field of inherited) incoming[field] = latest[field];
  const headline = moved
    ? text('排期日期有变化，请核对', 'Review the new date')
    : edit.base?.id !== current?.id && current?.state === 'configured'
      ? text('已有排期，请先核对', 'A period is already scheduled')
      : text('排期已更新，请先核对', 'The schedule has changed');
  return (
    <Note tone="warn" title={headline}>
      <div ref={review} className="activity-review period-review">
        {moved && (
          <div>
            {text('北京时间', 'Beijing time')} · {formatBeijingTime(edit.schedule.opens_at)} →{' '}
            <b>{formatBeijingTime(schedule.opens_at)}</b>
          </div>
        )}
        {inherited.length > 0 && (
          <>
            <strong>{text('沿用最新设置', 'Latest values to keep')}</strong>
            <PeriodValues from={original} to={incoming} />
          </>
        )}
        {changes.length > 0 ? (
          <>
            <strong>{text('当前设置 → 你的修改', 'Current settings → your edits')}</strong>
            <PeriodValues from={latest} to={merged} />
          </>
        ) : (
          <span>{text('输入与当前设置一致。', 'Your entries match the current settings.')}</span>
        )}
        {!disabled && (
          <>
            {(changes.length > 0 || moved) && (
              <span>
                {text(
                  '核对会保留你的修改。确认无误后，再点「保存并排期」。',
                  'Review keeps your edits. Select Save and schedule when ready.',
                )}
              </span>
            )}
            <div className="nb-actions">
              {(changes.length > 0 || moved) && (
                <Button variant="secondary" onClick={() => onReview(merged)}>
                  {text('按最新期次核对', 'Review latest period')}
                </Button>
              )}
              <Button variant="link" onClick={onDiscard}>
                {current?.state === 'configured'
                  ? text('采用当前排期', 'Use current schedule')
                  : text('放弃修改', 'Discard edits')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Note>
  );
}
