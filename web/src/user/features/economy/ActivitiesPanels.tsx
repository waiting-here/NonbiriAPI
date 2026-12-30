import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Fold, FormActions, Note, StatusBadge } from '@shared/components/ui';
import { Card } from '@shared/components/States';
import { MarkdownText } from '@shared/components/MarkdownText';
import { elapsedClock } from '@shared/operations/elapsedClock';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCredits } from '@shared/utils/formatNumber';
import { isApiError } from '@shared/query/http';
import { isConflictError } from './api';
import { CreditAmount, ExactCount } from './ExactValue';
import { calculateWelfareAward } from './normalize';
import { useClaimWelfare, useContributeThursday, type ActivityConnectionState } from './queries';
import type { ActivitiesSnapshot, ThursdayView, WelfareView } from './types';
import type { ActivityRefresh } from './useActivityRefresh';

function ActivityActions({
  refresh,
  action,
  success,
  rejection,
  canSubmit,
  submit,
  label,
  retryLabel,
  same,
}: {
  refresh?: ActivityRefresh;
  action: ReturnType<typeof useClaimWelfare> | ReturnType<typeof useContributeThursday>;
  success: ReactNode;
  rejection?: string;
  canSubmit: boolean;
  submit: () => Promise<unknown>;
  label: string | null;
  retryLabel: string;
  same: boolean;
}) {
  const { t } = useTranslation();
  const pending = action.isPending || action.isReconciling || refresh?.pending;
  const check = action.unknown || Boolean(action.reconcileError);
  const update = check ? action.retryReconcile : refresh?.retry;
  const canRetry = !refresh && action.retryable && canSubmit && same;
  const warning = action.unknown
    ? action.reconcileError
      ? t('user.activities.checkFailed')
      : canRetry
        ? t('user.activities.missingReceipt')
        : t('user.activities.mutationResponseUnknown')
    : action.decision === 'expired'
      ? t('user.activities.retryExpired')
      : action.decision === 'changed'
        ? t('user.activities.attemptChanged')
        : isConflictError(action.error)
          ? t('user.activities.mutationConflictRefreshed')
          : action.error
            ? (rejection ?? t('user.activities.mutationRejected'))
            : null;
  return (
    <>
      {success ? (
        <div className="inline-notice economy-notice" role="status">
          {success}
        </div>
      ) : !pending && warning ? (
        <p className="inline-notice economy-notice economy-notice--warning" role="alert">
          {warning}
        </p>
      ) : null}
      {(action.snapshotFailed || refresh) && !pending ? (
        <p className="inline-notice economy-notice economy-notice--warning" role="alert">
          {t('user.activities.snapshotFailed')}
        </p>
      ) : null}
      {(update || label || pending) && (
        <FormActions>
          {update ? (
            <>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={pending}
                onClick={() => void update()}
              >
                {pending
                  ? t('common.working')
                  : action.unknown
                    ? t('user.activities.checkAttempt')
                    : t('user.activities.refreshActivity')}
              </button>
              {canRetry && !pending ? (
                <button
                  type="button"
                  className="nb-btn nb-btn--primary"
                  onClick={() => void action.retry()}
                >
                  {retryLabel}
                </button>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              disabled={!canSubmit || pending}
              onClick={() => void submit().catch(() => undefined)}
            >
              {pending ? t('common.working') : label}
            </button>
          )}
        </FormActions>
      )}
    </>
  );
}

function useServerCountdown(serverNow: number, target: number) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const elapsed = elapsedClock();
    const tick = () => {
      const age = elapsed();
      if (!document.hidden) setSeconds(Math.floor(age / 1000));
    };
    const timer = window.setInterval(tick, 1_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return Math.max(0, target - serverNow - seconds);
}

function Countdown({
  serverNow,
  target,
  labelKey,
}: {
  serverNow: number;
  target: number;
  labelKey: string;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const remaining = useServerCountdown(serverNow, target);
  const days = Math.floor(remaining / 86_400);
  const hours = Math.floor((remaining % 86_400) / 3_600);
  const minutes = Math.floor((remaining % 3_600) / 60);
  const seconds = remaining % 60;
  const clock =
    days > 0
      ? t('user.activities.countdownDays', { days, hours, minutes })
      : [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
  return (
    <div className="economy-countdown" aria-live="off">
      <span>{t(labelKey)}</span>
      <strong className="mono">{clock}</strong>
      <small>{formatDateTime(target)}</small>
    </div>
  );
}

function stateDanger(state: string): boolean {
  return state === 'configuration_error' || state === 'unavailable';
}

export function ActivitiesMasterNotice({ snapshot }: { snapshot: ActivitiesSnapshot }) {
  const { t } = useTranslation();
  if (snapshot.master.available) return null;
  return (
    <Note tone={snapshot.master.reason === 'configuration_error' ? 'warn' : 'info'}>
      {t('user.activities.presentation.closed')}
    </Note>
  );
}

export function ActivityConnectionNotice({
  recoveryError,
  onRetry,
}: {
  connection: ActivityConnectionState;
  recoveryError: unknown;
  reconciled: boolean;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  if (!recoveryError) return null;
  return (
    <div className="economy-stream-state">
      <Note tone="warn">
        {t('user.activities.stream.recoveryFailed')}
        {onRetry ? (
          <button type="button" className="nb-btn nb-btn--ghost nb-btn--sm" onClick={onRetry}>
            {t('common.retry')}
          </button>
        ) : null}
      </Note>
    </div>
  );
}

export function WelfareCard({
  account,
  welfare,
  masterAvailable,
  refresh,
}: {
  account: string;
  welfare: WelfareView;
  masterAvailable: boolean;
  refresh?: ActivityRefresh;
}) {
  const { t } = useTranslation();
  const mutation = useClaimWelfare(account);
  const stale = mutation.snapshotFailed || Boolean(refresh);
  const award = welfare.state === 'available' ? calculateWelfareAward(welfare) : '0';
  const receipt = mutation.data;
  const same = mutation.input === welfare.siteDay;
  const canClaim =
    !stale &&
    masterAvailable &&
    welfare.enabled &&
    welfare.state === 'available' &&
    award !== '0' &&
    !(receipt && receipt.siteDay === welfare.siteDay && receipt.awarded !== '0');
  const success = receipt ? (
    receipt.awarded === '0' ? (
      t('user.activities.welfare.noClaimUsed', { day: receipt.siteDay })
    ) : (
      <span>
        {receipt.siteDay} · {t('user.activities.welfare.claimedAmount')}{' '}
        <CreditAmount
          value={receipt.awarded}
          unit={t(
            receipt.awarded === '1'
              ? 'user.activities.welfare.awardUnit_one'
              : 'user.activities.welfare.awardUnit_other',
          )}
        />
      </span>
    )
  ) : null;
  return (
    <Card className="economy-activity-card economy-welfare-card">
      <div className="card-title-row">
        <div>
          <h2>{t('user.activities.welfare.title')}</h2>
        </div>
        <StatusBadge
          tone={
            stale
              ? 'warn'
              : welfare.state === 'available'
                ? 'ok'
                : stateDanger(welfare.state)
                  ? 'bad'
                  : welfare.state === 'empty'
                    ? 'warn'
                    : 'neutral'
          }
        >
          {stale ? t('user.activities.stale') : t(`user.activities.welfare.state.${welfare.state}`)}
        </StatusBadge>
      </div>
      {!stale ? <p>{t(`user.activities.welfare.body.${welfare.state}`)}</p> : null}
      {!stale && welfare.siteDay && (
        <p className="muted">
          {t('user.activities.siteDay')} <time dateTime={welfare.siteDay}>{welfare.siteDay}</time>
        </p>
      )}
      <div className="nb-stats economy-stat-grid">
        <section>
          <span>{t('user.activities.welfare.poolBalance')}</span>
          <strong>{stale ? '—' : <CreditAmount value={welfare.poolBalance} />}</strong>
        </section>
        <section>
          <span>{t('user.activities.welfare.availableAmount')}</span>
          <strong>{stale ? '—' : <CreditAmount value={award} />}</strong>
        </section>
        <section>
          <span>{t('user.activities.welfare.threshold')}</span>
          <strong>
            <CreditAmount value={welfare.threshold} />
          </strong>
        </section>
      </div>
      {!stale && (
        <Fold plain title={t('user.activities.presentation.rules')}>
          <p>{t('user.activities.welfare.funding')}</p>
          {welfare.siteDay && (
            <p>
              {t('user.activities.welfare.claimedToday')} ·{' '}
              {t(welfare.claimedToday ? 'common.yes' : 'common.no')}
            </p>
          )}
        </Fold>
      )}
      {welfare.state === 'empty' &&
      !stale &&
      !(receipt?.awarded === '0' && receipt.siteDay === welfare.siteDay) ? (
        <p className="inline-notice economy-notice" role="note">
          {t('user.activities.welfare.zeroAward')}
        </p>
      ) : null}
      <ActivityActions
        refresh={refresh}
        action={mutation}
        success={success}
        canSubmit={canClaim}
        same={same}
        label={t('user.activities.welfare.claim')}
        retryLabel={t('user.activities.welfare.retry')}
        submit={() => mutation.mutateAsync(welfare.siteDay)}
      />
    </Card>
  );
}

function ThursdayResult({ thursday }: { thursday: ThursdayView }) {
  const { t } = useTranslation();
  const result = thursday.lastResult;
  if (!result || thursday.current !== null) return null;
  return (
    <section className="economy-thursday-result" aria-labelledby="thursday-result-title">
      <p className="eyebrow">{t('user.activities.thursday.lastResultEyebrow')}</p>
      <h3 id="thursday-result-title">{t('user.activities.thursday.lastResultTitle')}</h3>
      <div className="nb-stats economy-stat-grid">
        <section>
          <span>{t('user.activities.thursday.resultCount')}</span>
          <strong>
            <ExactCount value={result.myCount} />
          </strong>
        </section>
        <section>
          <span>{t('user.activities.thursday.resultContributed')}</span>
          <strong>
            <CreditAmount value={result.myContributed} />
          </strong>
        </section>
        <section>
          <span>{t('user.activities.thursday.payout')}</span>
          <strong>
            <CreditAmount value={result.payout} />
          </strong>
        </section>
      </div>
      {result.unpaidReason ? (
        <p className="inline-notice economy-notice--warning">
          {t(`user.activities.thursday.unpaidReason.${result.unpaidReason}`)}
        </p>
      ) : null}
    </section>
  );
}

function ThursdayPreview({
  next,
  serverNow,
  compact,
}: {
  next: NonNullable<ThursdayView['next']>;
  serverNow: number;
  compact: boolean;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const preview = (
    <section
      className="economy-thursday-preview"
      aria-label={t('user.activities.thursday.nextPreview')}
    >
      {!compact && <h3>{t('user.activities.thursday.nextPreview')}</h3>}
      {next.literature ? (
        <MarkdownText className="economy-literature">{next.literature}</MarkdownText>
      ) : null}
      <div className="nb-stats economy-stat-grid">
        <section>
          <span>{t('user.activities.thursday.nextPoolBalance')}</span>
          <strong>
            <CreditAmount value={next.poolBalance} />
          </strong>
        </section>
        <section>
          <span>{t('user.activities.thursday.fixedEntry')}</span>
          <strong>
            <CreditAmount value={next.entry} />
          </strong>
        </section>
        <section>
          <span>{t('user.activities.thursday.perUserLimit')}</span>
          <strong>
            <ExactCount value={String(next.perUserLimit)} />
          </strong>
        </section>
      </div>
      <Countdown
        key={`next:${serverNow}:${next.opensAt}`}
        serverNow={serverNow}
        target={next.opensAt}
        labelKey="user.activities.thursday.opensIn"
      />
      <p>
        {t('user.activities.thursday.closesAt')} {formatDateTime(next.closesAt)}
      </p>
    </section>
  );
  return compact ? (
    <Fold plain title={t('user.activities.thursday.nextPreview')}>
      {preview}
    </Fold>
  ) : (
    preview
  );
}

export function ThursdayCard({
  account,
  thursday,
  masterAvailable,
  refresh,
}: {
  account: string;
  thursday: ThursdayView;
  masterAvailable: boolean;
  refresh?: ActivityRefresh;
}) {
  const { t } = useTranslation();
  const mutation = useContributeThursday(account);
  const rejection =
    isApiError(mutation.error) && mutation.error.code === 'insufficient_credits'
      ? t('user.activities.thursday.insufficientCredits')
      : undefined;
  const current = thursday.current;
  const stale = mutation.snapshotFailed || Boolean(refresh);
  const limitReached = current ? BigInt(current.myCount) >= BigInt(current.perUserLimit) : true;
  const open = masterAvailable && thursday.enabled && thursday.state === 'open' && current !== null;
  const canContribute = open && !stale && !limitReached;
  const samePeriod = !!current && mutation.input?.periodId === current.periodId;
  const same = samePeriod && mutation.input?.expectedRevision === current?.revision;
  const success = mutation.data
    ? t(
        samePeriod
          ? 'user.activities.thursday.contributionAccepted'
          : 'user.activities.thursday.earlierEntry',
        { entryNumber: mutation.data.count },
      )
    : null;
  const cost = current
    ? t(
        current.entry === '1'
          ? 'user.activities.thursday.cost_one'
          : 'user.activities.thursday.cost_other',
        { amount: formatCredits(current.entry) },
      )
    : '';
  const label = !open
    ? null
    : limitReached
      ? t('user.activities.thursday.limitReached')
      : t(
          current.myCount === '0'
            ? 'user.activities.thursday.enter'
            : 'user.activities.thursday.again',
          { cost },
        );
  return (
    <Card className="economy-activity-card economy-thursday-card">
      <div className="card-title-row">
        <div>
          <h2>{t('user.activities.thursday.title')}</h2>
        </div>
        <StatusBadge
          tone={
            stale
              ? 'warn'
              : thursday.state === 'open'
                ? 'ok'
                : stateDanger(thursday.state)
                  ? 'bad'
                  : thursday.state === 'settling'
                    ? 'info'
                    : 'neutral'
          }
        >
          {stale
            ? t('user.activities.stale')
            : t(`user.activities.thursday.state.${thursday.state}`)}
        </StatusBadge>
      </div>
      {!stale ? <p>{t(`user.activities.thursday.body.${thursday.state}`)}</p> : null}
      {current ? <h3>{t('user.activities.thursday.currentPeriod')}</h3> : null}
      {current?.literature ? (
        <MarkdownText className="economy-literature">{current.literature}</MarkdownText>
      ) : null}
      {current && (
        <>
          <div className="nb-stats economy-stat-grid">
            <section>
              <span>{t('user.activities.thursday.currentPoolBalance')}</span>
              <strong>{stale ? '—' : <CreditAmount value={current.poolBalance} />}</strong>
            </section>
            <section>
              <span>{t('user.activities.thursday.fixedEntry')}</span>
              <strong>
                <CreditAmount value={current.entry} />
              </strong>
            </section>
            <section>
              <span>{t('user.activities.thursday.myCount')}</span>
              <strong>
                {stale ? '—' : <ExactCount value={current.myCount} />} /{' '}
                <ExactCount value={String(current.perUserLimit)} />
              </strong>
            </section>
          </div>
          {!stale && thursday.state === 'open' ? (
            <Countdown
              key={`${thursday.serverNow}:${current.closesAt}`}
              serverNow={thursday.serverNow}
              target={current.closesAt}
              labelKey="user.activities.thursday.closesIn"
            />
          ) : null}
          {!stale && current.myCount !== '0' && (
            <p>
              {t('user.activities.thursday.myContributed')}{' '}
              <CreditAmount value={current.myContributed} />
            </p>
          )}
        </>
      )}
      {!stale && <ThursdayResult thursday={thursday} />}
      {!stale && thursday.next && (
        <ThursdayPreview
          next={thursday.next}
          compact={Boolean(current)}
          serverNow={thursday.serverNow}
        />
      )}
      <ActivityActions
        refresh={refresh}
        action={mutation}
        success={success}
        rejection={rejection}
        canSubmit={canContribute}
        same={same}
        label={label}
        retryLabel={t('user.activities.thursday.retry', { cost })}
        submit={async () =>
          current &&
          mutation.mutateAsync({ periodId: current.periodId, expectedRevision: current.revision })
        }
      />
    </Card>
  );
}
