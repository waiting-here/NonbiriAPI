import { scheduleIssues } from './scheduleTime';
import type { Dispatch, SetStateAction } from 'react';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { TimeInput } from '@shared/components/TimeInput';
import { Button, Field, Fields, Note, StatusBadge, Toggle } from '@shared/components/ui';
import { createTimeDraft, rezoneSiteTimeDraft, type TimeDraft } from '@shared/time';
import type { Pool } from '../../../user/activities/gacha/types';
import { day, statusOf, statusText, type Copy } from './configuration';
import { usePoolDate } from './usePoolClock';

function replaceDate(current: TimeDraft, value: number | null) {
  const next = createTimeDraft(value, 'second');
  return current.mode === 'site' ? rezoneSiteTimeDraft(next, current.siteOffsetMinutes) : next;
}

export function Schedule({
  pool,
  change,
  base,
  locked,
  busy,
  start,
  setStart,
  end,
  setEnd,
  now,
  current,
  t,
}: {
  pool: Pool;
  change: (next: Pool) => void;
  base: Pool;
  locked: boolean;
  busy: boolean;
  start: TimeDraft;
  setStart: Dispatch<SetStateAction<TimeDraft>>;
  end: TimeDraft;
  setEnd: Dispatch<SetStateAction<TimeDraft>>;
  now: number;
  current: () => number;
  t: Copy;
}) {
  const date = usePoolDate();
  const issues = scheduleIssues(base, pool.published, locked, start, end, t);
  const { starts_at: from, ends_at: until } = pool;
  const status = statusOf(pool, now);
  const writable =
    start.mode === 'site' && start.siteOffsetMinutes !== null && end.siteOffsetMinutes !== null;
  const instant = (value: number) => {
    if (locked) return;
    const duration = from != null && until != null && until > from ? until - from : 30 * day;
    setStart(replaceDate(start, value));
    if (value + duration <= 253402300799) setEnd(replaceDate(end, value + duration));
  };
  function setDuration(days: number) {
    const target =
      (locked ? Math.max(until ?? 0, base.ends_at ?? 0, current()) : (from ?? 0)) + days * day;
    setEnd(replaceDate(end, target));
  }
  return (
    <>
      <div className="gacha-admin-line">
        <TimeContextNotice station="admin" />
        {issues.valid && (
          <StatusBadge tone={status === 'open' ? 'ok' : status === 'paused' ? 'warn' : 'neutral'}>
            {t('保存后 · ', 'After save · ')}
            {statusText(status, t)}
          </StatusBadge>
        )}
      </div>
      {locked && (
        <Note>
          {t(
            '已到原定开放时间。可以改名、换封面、暂停和延长开放时间。新规则或新卡牌请另开一期。',
            'The original start time has passed. You can rename, change the cover, pause or extend this pool. Use a new period for rule or card changes.',
          )}
        </Note>
      )}
      <Fields columns={2}>
        <Field label={t('开放时间', 'Starts at')} error={issues.start}>
          {(props) => (
            <TimeInput
              {...props}
              station="admin"
              draft={start}
              onChange={setStart}
              showZoneHint={false}
              required={pool.published}
              disabled={locked}
            />
          )}
        </Field>
        <Field
          label={t('结束时间', 'Ends at')}
          error={issues.end}
          help={
            locked
              ? t('最早结束 · ', 'Earliest end · ') + date(base.ends_at)
              : t(
                  '到这一刻即停止抽取和限定兑换。',
                  'Draws and limited exchanges stop at this instant.',
                )
          }
        >
          {(props) => (
            <TimeInput
              {...props}
              station="admin"
              draft={end}
              onChange={setEnd}
              showZoneHint={false}
              required={pool.published}
            />
          )}
        </Field>
      </Fields>
      <div className="gacha-admin-actions gacha-admin-presets-time">
        {!locked && (
          <>
            <Button size="sm" disabled={!writable} onClick={() => instant(current())}>
              {t('从现在起', 'Start now')}
            </Button>
            <Button
              size="sm"
              disabled={!writable}
              onClick={() => {
                const offset = (start.siteOffsetMinutes ?? 0) * 60;
                instant((Math.floor((current() + offset) / day) + 1) * day - offset);
              }}
            >
              {t('明天零点开始', 'Start tomorrow at midnight')}
            </Button>
          </>
        )}
        <div className="gacha-admin-actions">
          <span className="nb-small nb-muted">
            {locked ? t('延长', 'Extend by') : t('持续', 'Run for')}
          </span>
          {[7, 14, 30].map((days) => (
            <Button
              key={days}
              size="sm"
              disabled={
                !writable ||
                (!locked && from == null) ||
                (locked ? Math.max(until ?? 0, base.ends_at ?? 0, now) : (from ?? 0)) + days * day >
                  253402300799
              }
              onClick={() => setDuration(days)}
            >
              {days}
              {t(' 天', ' days')}
            </Button>
          ))}
        </div>
        {!locked && !pool.published && (
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              setStart(replaceDate(start, null));
              setEnd(replaceDate(end, null));
            }}
          >
            {t('清空排期', 'Clear dates')}
          </Button>
        )}
        {(issues.end || issues.start || !issues.valid) && base.revision > 0 && (
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              setStart(replaceDate(start, base.starts_at));
              setEnd(replaceDate(end, base.ends_at));
            }}
          >
            {t('恢复原排期', 'Restore schedule')}
          </Button>
        )}
      </div>
      <Toggle
        label={t('发布奖池，按配置时间开放', 'Publish and open on schedule')}
        checked={pool.published}
        disabled={busy || locked}
        description={
          pool.published
            ? t(
                '达到开放时间后，卡牌、规则和开始时间会锁定，暂停也一样。',
                'Cards, rules and the start time lock at the scheduled start, even if paused.',
              )
            : t(
                '草稿只在管理站可见，可以稍后再排期。',
                'Drafts stay in the admin site. You can schedule them later.',
              )
        }
        onChange={(published) => change({ ...pool, published })}
      />
      {(pool.published || pool.paused) && (
        <Toggle
          label={t('暂停奖池和限定兑换', 'Pause drawing and limited exchanges')}
          description={t('暂停期间仍按原定时间结束。', 'Pausing does not extend the end time.')}
          checked={pool.paused}
          disabled={busy}
          onChange={(paused) => change({ ...pool, paused })}
        />
      )}
      {issues.valid && status === 'ended' && (
        <Note tone="warn">
          {t(
            '结束时间已过。要继续开放，请把结束时间延到将来。',
            'The end time has passed. Extend the schedule into the future to reopen.',
          )}
        </Note>
      )}
    </>
  );
}
