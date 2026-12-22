import { useId, useRef, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Panel, PanelBody } from '@shared/components/ui';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import {
  createTimeDraft,
  fetchAdminClock,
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
  initialFrom = filter.from,
  initialTo = filter.to,
}: {
  initialFrom?: number | null;
  initialTo?: number | null;
  filter: AuditFilter;
  apply: (next: AuditFilter) => void;
}) {
  const t = useEconomyText();
  const [from, setFrom] = useState(() => createTimeDraft(initialFrom, 'second'));
  const [to, setTo] = useState(() => createTimeDraft(initialTo, 'second'));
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

export function RepairAuditLink({ address }: { address: ReturnType<typeof useAuditAddress> }) {
  const t = useEconomyText();
  const { invalid, repair, filter, from, to } = address;
  const asset = t('资产', 'Asset');
  const interval = t('统计间隔', 'Group by');
  const defaults: Record<string, null> = {};
  if (invalid.view) defaults.view = null;
  if (invalid.asset) defaults.asset = null;
  if (invalid.range) {
    defaults.from = null;
    defaults.to = null;
  }
  if (invalid.bucket) defaults.bucket = null;
  if (invalid.business) {
    defaults.kind = null;
    defaults.channel = null;
  }
  return (
    <Panel>
      <PanelBody>
        <div className="audit-picker">
          <h2 role="alert">
            {t('链接中的条件有误，尚未查询', 'Check the link before running this report')}
          </h2>
          <p>
            {t(
              '请修正重复、缺失或无效的条件。其余有效条件会保留。',
              'Fix the duplicate, missing or invalid filters. Other valid filters will stay in place.',
            )}
          </p>
          {!invalid.asset && (
            <p>
              {asset} · {assetLabel(filter.asset, t)}
            </p>
          )}
          {invalid.asset && (
            <Field label={asset} size="short">
              {(props) => (
                <select
                  {...props}
                  value=""
                  aria-invalid="true"
                  onChange={(e) => repair({ asset: e.target.value })}
                >
                  <option value="" disabled>
                    {t('请选择资产', 'Choose an asset')}
                  </option>
                  {assets.map((item) => (
                    <option key={item} value={item}>
                      {assetLabel(item, t)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          {invalid.range ? (
            <div>
              <p>
                {t(
                  '起止时间须各有一个，且结束时间要晚于开始时间。',
                  'Enter one start and one later end time.',
                )}
              </p>
              <CustomPeriod
                filter={filter}
                initialFrom={from}
                initialTo={to}
                apply={(next) =>
                  repair({ from: String(next.from), to: String(next.to), bucket: next.bucket })
                }
              />
              <TimeContextNotice station="admin" />
              <Button onClick={() => repair({ from: null, to: null })}>
                {t('改用近 24 小时', 'Use the last 24 hours')}
              </Button>
            </div>
          ) : (
            invalid.bucket && (
              <Field label={interval} size="short">
                {(props) => (
                  <select
                    {...props}
                    value=""
                    aria-invalid="true"
                    onChange={(e) => repair({ bucket: e.target.value })}
                  >
                    <option value="" disabled>
                      {t('请选择适用的统计间隔', 'Choose a valid interval')}
                    </option>
                    {filter.to - filter.from <= 31 * 86400 && (
                      <option value="hour">{t('每小时', 'Hourly')}</option>
                    )}
                    <option value="day">{t('每天', 'Daily')}</option>
                  </select>
                )}
              </Field>
            )
          )}
          {invalid.view && (
            <Button onClick={() => repair({ view: null })}>
              {t('视图有误，改看趋势', 'Invalid view. Show the trend')}
            </Button>
          )}
          {invalid.business && (
            <Button onClick={() => repair({ kind: null, channel: null })}>
              {t('清除无效的业务筛选', 'Clear invalid business filters')}
            </Button>
          )}
          <div>
            <Button variant="secondary" onClick={() => repair(defaults)}>
              {t('仅将有误项恢复为默认值', 'Reset invalid filters only')}
            </Button>
          </div>
        </div>
      </PanelBody>
    </Panel>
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
  const client = useQueryClient();
  const location = useLocation();
  const [clock, setClock] = useState<{
    key: string;
    loading: boolean;
    days: Period;
    replace: boolean;
  } | null>(null);
  if (clock && clock.key !== location.key) setClock(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [location.key]);
  const reading = !!clock?.loading;
  const choose = async (days: Period, replace: boolean) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setClock({ key: location.key, days, replace, loading: true });
    try {
      const time = await fetchAdminClock(request.signal);
      if (request.signal.aborted) return;
      client.setQueryData(timeContextQueryKey('admin'), {
        mode: time.mode,
        offset_minutes: time.offset_minutes,
      });
      if (days !== 1 && time.offset_minutes === null) {
        setClock(null);
        return;
      }
      const base = preset(days, Math.floor(time.nowMs / 1000), time.offset_minutes ?? 0);
      const next = replace ? { ...base, bucket: filter.bucket } : base;
      setClock(null);
      setCustom(false);
      if (
        filter.from === next.from &&
        filter.to === next.to &&
        filter.bucket === next.bucket &&
        period === days
      )
        refresh();
      else update({ ...filter, ...next }, { period: days, replace });
    } catch {
      if (!request.signal.aborted) setClock({ key: location.key, days, replace, loading: false });
    }
  };
  return (
    <div className="audit-picker">
      <div className="audit-control-row">
        <Field size="short" label={t('资产', 'Asset')}>
          {(props) => (
            <select
              {...props}
              disabled={reading}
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
              disabled={reading || unavailable(days)}
              onClick={() => {
                void choose(days, false);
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
            disabled={reading}
            aria-controls={custom ? id : undefined}
            onClick={() => setCustom((open) => !open)}
          >
            <span className="audit-period-long">{t('自定时间', 'Custom dates')}</span>
            <span className="audit-period-short">{t('自定义', 'Custom')}</span>
          </Button>
        </div>
        <Button
          className="audit-refresh"
          disabled={pending || reading}
          onClick={() => {
            if (period !== null && !custom) void choose(period, true);
            else refresh();
          }}
        >
          {t('刷新', 'Refresh')}
        </Button>
      </div>
      {reading && <p role="status">{t('正在读取站点时间…', 'Reading site time…')}</p>}
      {clock && !clock.loading && (
        <p role="alert">
          {t(
            '无法读取站点时间，仍显示原时段。',
            'Unable to read site time. The previous range is still shown.',
          )}{' '}
          <Button size="sm" onClick={() => void choose(clock.days, clock.replace)}>
            {t('重试', 'Retry')}
          </Button>
        </p>
      )}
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
