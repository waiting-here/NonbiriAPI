import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Field } from '@shared/components/ui';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import {
  createTimeDraft,
  fetchTimeContext,
  fixedOffsetZone,
  timeContextQueryKey,
  timeDraftValue,
} from '@shared/time';
import { assets, type AuditFilter } from './api';
import { assetLabel, useEconomyText } from './copy';
import { bucketCount, preset, type Period } from './flow';
import type { useAuditAddress } from './useAuditAddress';

interface Props {
  filter: AuditFilter;
  period: Period | null;
  update: ReturnType<typeof useAuditAddress>['update'];
  refresh: () => void;
  pending: boolean;
}
function CustomPeriod({
  filter,
  apply,
}: {
  filter: AuditFilter;
  apply: (next: AuditFilter) => void;
}) {
  const t = useEconomyText();
  const [from, setFrom] = useState(() => createTimeDraft(filter.from, 'second'));
  const [to, setTo] = useState(() => createTimeDraft(filter.to, 'second'));
  const [bucket, setBucket] = useState(filter.bucket);
  const start = timeDraftValue(from),
    end = timeDraftValue(to),
    offset = from.siteOffsetMinutes;
  const ready =
    typeof start === 'number' &&
    typeof end === 'number' &&
    offset !== null &&
    offset === to.siteOffsetMinutes;
  const period = ready ? { ...filter, from: start, to: end, bucket } : null;
  const count = period && offset !== null ? bucketCount(period, offset) : 0;
  const error =
    period && period.to <= period.from
      ? t('结束时间要晚于开始时间。', 'The end must be after the start.')
      : count > (bucket === 'hour' ? 744 : 366)
        ? bucket === 'hour'
          ? t(
              '按小时最多查看 744 段。请改成按天，或缩短时间范围。',
              'The range exceeds 744 hours. Switch to days or shorten the period.',
            )
          : t('按天最多查看 366 天。请缩短时间范围。', 'Select no more than 366 days.')
        : null;
  return (
    <form
      className="audit-custom"
      onSubmit={(event) => {
        event.preventDefault();
        if (period && !error) apply(period);
      }}
    >
      <Field label={t('开始', 'From')}>
        {(props) => (
          <TimeInput
            {...props}
            station="admin"
            showZoneHint={false}
            draft={from}
            onChange={setFrom}
            required
          />
        )}
      </Field>
      <Field label={t('结束（不含）', 'To (exclusive)')}>
        {(props) => (
          <TimeInput
            {...props}
            station="admin"
            showZoneHint={false}
            draft={to}
            onChange={setTo}
            required
          />
        )}
      </Field>
      <Field label={t('统计间隔', 'Group by')}>
        {(props) => (
          <select
            {...props}
            value={bucket}
            onChange={(e) => setBucket(e.target.value === 'day' ? 'day' : 'hour')}
          >
            <option value="hour">{t('每小时', 'Hourly')}</option>
            <option value="day">{t('每天', 'Daily')}</option>
          </select>
        )}
      </Field>
      <Button type="submit" variant="primary" disabled={!ready || !!error}>
        {t('查这段时间', 'Apply dates')}
      </Button>
      {error && (
        <p className="nb-field__error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function PeriodPicker({ filter, period, update, refresh, pending }: Props) {
  const t = useEconomyText();
  const [custom, setCustom] = useState(false);
  const id = useId();
  const time = useQuery({
    queryKey: timeContextQueryKey('admin'),
    queryFn: ({ signal }) => fetchTimeContext('admin', signal),
    staleTime: 30000,
    retry: false,
  });
  const offset = time.data?.offset_minutes;
  const label = (days: Period) =>
    days === 1
      ? t('近 24 小时', 'Last 24 hours')
      : t('前 ' + days + ' 天', 'Last ' + days + ' days');
  const unavailable = (days: Period) => days !== 1 && offset == null;
  const choose = (days: Period, replace: boolean, now: number) => {
    const next = preset(days, Math.floor(now / 1000), offset ?? 0);
    if (
      replace &&
      filter.from === next.from &&
      filter.to === next.to &&
      filter.bucket === next.bucket
    )
      refresh();
    else update({ ...filter, ...next }, { period: days, replace });
  };
  return (
    <div className="audit-picker">
      <div className="audit-control-row">
        <Field size="short" label={t('资产', 'Asset')}>
          {(props) => (
            <select
              {...props}
              value={filter.asset}
              onChange={(e) => {
                const asset = e.target.value as AuditFilter['asset'];
                if (filter.kind === 'inactivity_decay' && asset.startsWith('sketch_')) {
                  // Inactivity deductions never apply to paper or brushes.
                  update(
                    { ...filter, asset, kind: undefined, channel: undefined },
                    {
                      focus: { channel: '', basis: 'wallet', sort: 'impact' },
                    },
                  );
                } else update({ ...filter, asset });
              }}
            >
              {assets.map((asset) => (
                <option key={asset} value={asset}>
                  {assetLabel(asset, t)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div
          className="audit-options audit-period-options"
          role="group"
          aria-label={t('时间范围', 'Time range')}
        >
          {([1, 7, 30, 90] as const).map((days) => (
            <Button
              key={days}
              aria-label={label(days)}
              variant="ghost"
              aria-pressed={period === days && !custom}
              disabled={unavailable(days)}
              onClick={() => {
                setCustom(false);
                choose(days, false, Date.now());
              }}
            >
              <span className="audit-period-long">{label(days)}</span>
              <span className="audit-period-short">
                {days === 1 ? t('24小时', '24h') : t(days + '天', days + 'd')}
              </span>
            </Button>
          ))}
          <Button
            variant="ghost"
            aria-label={t('自定时间', 'Custom dates')}
            aria-pressed={period === null || custom}
            aria-expanded={custom}
            aria-controls={custom ? id : undefined}
            onClick={() => setCustom((open) => !open)}
          >
            <span className="audit-period-long">{t('自定时间', 'Custom dates')}</span>
            <span className="audit-period-short">{t('自定义', 'Custom')}</span>
          </Button>
        </div>
        <Button
          className="audit-refresh"
          disabled={pending}
          onClick={() => {
            if (period !== null && !unavailable(period) && !custom)
              choose(period, true, Date.now());
            else refresh();
          }}
        >
          {t('刷新', 'Refresh')}
        </Button>
      </div>
      {custom && (
        <div id={id}>
          <CustomPeriod
            filter={filter}
            key={[filter.from, filter.to, filter.bucket].join('/')}
            apply={(next) => {
              update(next, { period: null });
              setCustom(false);
            }}
          />
        </div>
      )}
      <div className="audit-zone">
        {custom || time.isError || offset == null ? (
          <TimeContextNotice station="admin" />
        ) : (
          <span>
            {t('站点时间', 'Site time')} {fixedOffsetZone(offset)}
          </span>
        )}
        {period !== null && period !== 1 && !custom && (
          <span>{t('按整天统计，截止到昨天。', 'Full site days through yesterday.')}</span>
        )}
      </div>
    </div>
  );
}
