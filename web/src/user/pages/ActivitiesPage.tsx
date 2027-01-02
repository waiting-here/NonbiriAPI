import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { supportsAccountStream } from '@shared/query/accountStream';
import { withWordBreaks } from '@shared/components/messageText';
import { RetryButton } from '@shared/components/ui/Button';
import { useActivityReadRetry } from '../components/useActivityReadRetry';
import { useAttendanceDestination } from '../components/activityNavigation';
import { useDirectoryRestoration } from '../components/directoryNavigation';
import { ActivityReadError, isInvalidActivityResponse } from '../features/economy/normalize';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Card, PageHeader, SectionHead, Skeleton } from '@shared/components/States';
import { Note, StatusBadge } from '@shared/components/ui';
import { UserPageGate } from '../components/UserPageGate';
import { Fold } from '@shared/components/ui/Fold';
import { useUserSession } from '../data';
import {
  ActivitiesMasterNotice,
  ActivityConnectionNotice,
  ThursdayCard,
  WelfareCard,
} from '../features/economy/ActivitiesPanels';
import { useActivities, useActivityAccountEvents } from '../features/economy/queries';
import { useActivityRefresh } from '../features/economy/useActivityRefresh';
import { LoanCard } from '../features/economy/LoanCard';
import { GachaEntry, GachaPoolEntries } from '../activities/gacha/GachaEntry';
import { useGachaEntry } from '../activities/gacha/entry';
import { AttendanceSection } from '../features/attendance/AttendanceSection';
import { LimitedActivitiesSection } from '../features/limitedactivities/LimitedActivities';
import '../features/economy/economy.css';
import '../features/economy/activities.css';

function ActivitySlot({
  title,
  available,
  children,
}: {
  title: string;
  available: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState({ available, expanded: false });
  // Keep an open card visible when the service closes during a request.
  // Arriving at a closed station still starts with the details collapsed.
  if (state.available !== available) setState({ available, expanded: state.available });
  return (
    <Fold
      title={withWordBreaks(title, ['每日', '游戏', '低保', '疯狂', '星期四'])}
      className={`activity-slot${available ? ' is-available' : ''}`}
      open={available || state.expanded}
      onOpenChange={(expanded) => {
        if (!available) setState({ available, expanded });
      }}
      meta={
        <StatusBadge tone="neutral">{t('user.activities.presentation.unavailable')}</StatusBadge>
      }
    >
      <div className="activity-slot__body">{children}</div>
    </Fold>
  );
}

function ActivityReadState({
  query,
  heading,
  live,
}: {
  query: ReturnType<typeof useActivities>;
  heading: RefObject<HTMLHeadingElement | null>;
  live: boolean;
}) {
  const { t } = useTranslation();
  const { error, feedback, paused, pending, retry, retryRef } = useActivityReadRetry(
    query,
    heading,
  );
  const retryFocused = useRef(false);
  useLayoutEffect(() => {
    if (query.data && retryFocused.current && document.activeElement === document.body)
      heading.current?.focus();
    if (query.data) retryFocused.current = false;
  }, [heading, query.data]);
  if (query.data) {
    if (live) return null;
    return (
      <div className="economy-stream-state">
        <Note
          tone={error && !paused ? 'warn' : 'info'}
          action={
            <RetryButton
              variant="ghost"
              size="sm"
              pending={pending}
              onClick={() => void query.refetch({ cancelRefetch: false })}
            >
              {t(error ? 'common.retry' : 'common.refresh')}
            </RetryButton>
          }
        >
          {paused ??
            withWordBreaks(
              t(error ? 'user.activities.stream.manualFailed' : 'user.activities.stream.manual'),
              [
                '浏览器',
                '不支持',
                '实时',
                '更新',
                '手动',
                '刷新',
                '活动',
                '失败',
                '显示',
                '上次',
                '读取',
              ],
            )}
        </Note>
      </div>
    );
  }
  if (!error && feedback) return feedback;
  if (!error)
    return (
      <div className="economy-activities-grid" role="status" aria-label={t('common.loading')}>
        {['loan', 'welfare', 'thursday'].map((slot) => (
          <Card
            key={slot}
            className={`activity-loading-card${slot === 'loan' ? ' loan-card' : ''}`}
          >
            <Skeleton />
            <Skeleton />
            <Skeleton />
          </Card>
        ))}
      </div>
    );
  if (!(error instanceof ActivityReadError) && !isInvalidActivityResponse(error)) return feedback;
  const section = error instanceof ActivityReadError ? error.section : 'response';
  const message = {
    response: 'user.activities.readFailure.response',
    timeout: 'user.activities.readFailure.timeout',
    document: 'user.activities.readFailure.document',
    body: 'user.activities.readFailure.body',
    master: 'user.activities.readFailure.master',
    loan: 'user.activities.readFailure.loan',
    welfare: 'user.activities.readFailure.welfare',
    thursday: 'user.activities.readFailure.thursday',
  } as const;
  return (
    <div className="economy-read-state">
      <Note
        tone="bad"
        title={withWordBreaks(t(message[section]), [
          '未能',
          '超时',
          '读取',
          '常驻',
          '活动',
          '数据',
          '不完整',
          '不一致',
          '内容',
          '网页',
          '格式',
          '返回',
          '核对',
          '开放',
          '状态',
          '借款',
          '信息',
          '低保',
          '疯狂',
          '星期四',
        ])}
        action={
          <RetryButton
            ref={retryRef}
            type="button"
            pending={pending}
            onClick={retry}
            onFocus={() => {
              retryFocused.current = true;
            }}
            onBlur={() => {
              retryFocused.current = false;
            }}
          >
            {t('common.retry')}
          </RetryButton>
        }
      >
        {paused ??
          withWordBreaks(t('user.activities.readFailure.help'), [
            '重试',
            '无效',
            '刷新',
            '页面',
            '提示',
            '时间',
            '浏览器',
            '站务',
            '说明',
          ])}
      </Note>
    </div>
  );
}

function ActivitiesContent() {
  const { t } = useTranslation();
  const session = useUserSession();
  const attendanceHeading = useRef<HTMLHeadingElement>(null);
  const permanentHeading = useRef<HTMLHeadingElement>(null);
  const activities = useActivities();
  const refresh = useActivityRefresh(activities);
  const gacha = useGachaEntry();
  const attendance = useAttendanceDestination(attendanceHeading, gacha.isPending);
  const { restoring, page } = useDirectoryRestoration();
  const accountID = session.data?.user.id;
  const live = supportsAccountStream();
  const recoverFirst =
    !activities.data &&
    activities.fetchStatus === 'idle' &&
    isInvalidActivityResponse(activities.error);
  const stream = useActivityAccountEvents(
    Boolean(live && accountID && (activities.data || recoverFirst)),
    `${accountID ?? ''}:${session.data?.user.effective_level ?? ''}:${session.data?.mfaSession ?? ''}`,
  );

  return (
    <div
      className="page economy-page economy-activities-page"
      ref={page}
      data-restoring={restoring || undefined}
    >
      <PageHeader
        title={t('user.activities.title')}
        description={t('user.activities.description')}
        icon="activities"
        actions={
          <Link className="nb-btn nb-btn--secondary" to="/credits">
            {t('user.activities.presentation.records')}
          </Link>
        }
      />
      <LimitedActivitiesSection
        key={accountID}
        hideEmpty
        onDirectoryReady={attendance.onDirectoryReady}
        nextHeading={() => attendanceHeading.current ?? permanentHeading.current}
      >
        {gacha.data?.enabled && gacha.data.pools.length > 0 ? (
          <GachaPoolEntries pools={gacha.data.pools} />
        ) : null}
      </LimitedActivitiesSection>
      {accountID && (
        <AttendanceSection
          key={accountID}
          account={accountID}
          headingRef={attendanceHeading}
          showEmpty={attendance.requested}
          deferAnchor={restoring && attendance.requested}
          nextHeading={() => permanentHeading.current}
        />
      )}
      <section className="economy-permanent-section" aria-label={t('common.activities.permanent')}>
        <SectionHead title={t('common.activities.permanent')} headingRef={permanentHeading} />
        <ActivityReadState
          key={accountID}
          query={activities}
          heading={permanentHeading}
          live={live}
        />
        {activities.data ? (
          <>
            <ActivityConnectionNotice
              key={accountID}
              recoveryError={stream.recoveryError}
              onRetry={stream.retry}
              heading={permanentHeading}
            />
            <ActivitiesMasterNotice snapshot={activities.data} />
            <section
              className="economy-activities-grid"
              aria-label={t('user.activities.cardsLabel')}
            >
              <LoanCard
                key={`loan:${accountID}`}
                account={accountID ?? ''}
                loan={activities.data.loan}
                masterAvailable={activities.data.master.available}
              />
              {gacha.data?.enabled && <GachaEntry />}
              <ActivitySlot
                title={t('user.activities.welfare.title')}
                available={activities.data.master.available}
              >
                <WelfareCard
                  key={`welfare:${accountID}`}
                  account={accountID ?? ''}
                  welfare={activities.data.welfare}
                  refresh={refresh}
                  masterAvailable={activities.data.master.available}
                />
              </ActivitySlot>
              <ActivitySlot
                title={t('user.activities.thursday.title')}
                available={activities.data.master.available}
              >
                <ThursdayCard
                  key={`thursday:${accountID}`}
                  account={accountID ?? ''}
                  thursday={activities.data.thursday}
                  refresh={refresh}
                  masterAvailable={activities.data.master.available}
                />
              </ActivitySlot>
            </section>
          </>
        ) : null}
      </section>
    </div>
  );
}

export function ActivitiesPage() {
  return (
    <UserPageGate>
      <ActivitiesContent />
    </UserPageGate>
  );
}
