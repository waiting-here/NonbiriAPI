import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Fold, FormActions, Note, StatusBadge } from '@shared/components/ui';
import { Card } from '@shared/components/States';
import { MarkdownText } from '@shared/components/MarkdownText';
import { formatDateTime } from '@shared/utils/datetime';
import { formatCredits } from '@shared/utils/formatNumber';
import { isConflictError } from './api';
import { CreditAmount, ExactCount } from './ExactValue';
import { calculateWelfareAward } from './normalize';
import { useClaimWelfare, useContributeThursday, type ActivityConnectionState } from './queries';
import type { ActivitiesSnapshot, ThursdayView, WelfareView } from './types';

function ActivityActions({
  action,
  success,
  canSubmit,
  submit,
  label,
  retryLabel,
  same,
}: {
  action: ReturnType<typeof useClaimWelfare> | ReturnType<typeof useContributeThursday>;
  success: ReactNode;
  canSubmit: boolean;
  submit: () => Promise<unknown>;
  label: string;
  retryLabel: string;
  same: boolean;
}) {
  const { t } = useTranslation();
  const pending = action.isPending || action.isReconciling;
  const check = action.unknown || Boolean(action.reconcileError);
  const canRetry = action.retryable && canSubmit && same;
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
            ? t('user.activities.mutationRejected')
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
      {action.snapshotFailed && !pending ? (
        <p className="inline-notice economy-notice economy-notice--warning" role="alert">
          {t('user.activities.snapshotFailed')}
        </p>
      ) : null}
      <FormActions>
        {check ? (
          <>
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={pending}
              onClick={() => void action.retryReconcile()}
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
    </>
  );
}

function useServerCountdown(serverNow: number, target: number | null): number | null {
  const [receivedAt] = useState(Date.now);
  const [localNow, setLocalNow] = useState(receivedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setLocalNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (target === null) return null;
  return Math.max(
    0,
    Math.ceil((target * 1000 - (localNow + serverNow * 1000 - receivedAt)) / 1000),
  );
}

function Countdown({
  serverNow,
  target,
  labelKey,
}: {
  serverNow: number;
  target: number | null;
  labelKey: string;
}) {
  const { t } = useTranslation();
  const remaining = useServerCountdown(serverNow, target);
  if (target === null || remaining === null) return null;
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
}: {
  account: string;
  welfare: WelfareView;
  masterAvailable: boolean;
}) {
  const { t } = useTranslation();
  const mutation = useClaimWelfare(account);
  const award = welfare.state === 'available' ? calculateWelfareAward(welfare) : '0';
  const receipt = mutation.data;
  const same = mutation.input === welfare.siteDay;
  const canClaim =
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
            mutation.snapshotFailed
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
          {mutation.snapshotFailed
            ? t('user.activities.stale')
            : t(`user.activities.welfare.state.${welfare.state}`)}
        </StatusBadge>
      </div>
      {!mutation.snapshotFailed ? (
        <p>{t(`user.activities.welfare.body.${welfare.state}`)}</p>
      ) : null}
      <div className="nb-stats economy-stat-grid">
        <section>
          <span>{t('user.activities.welfare.poolBalance')}</span>
          <strong>
            {mutation.snapshotFailed ? '—' : <CreditAmount value={welfare.poolBalance} />}
          </strong>
        </section>
        <section>
          <span>{t('user.activities.welfare.availableAmount')}</span>
          <strong>{mutation.snapshotFailed ? '—' : <CreditAmount value={award} />}</strong>
        </section>
        <section>
          <span>{t('user.activities.welfare.threshold')}</span>
          <strong>
            <CreditAmount value={welfare.threshold} />
          </strong>
        </section>
      </div>
      <Fold plain title={t('user.activities.presentation.rules')}>
        <p>{t('user.activities.welfare.funding')}</p>
        <dl className="detail-grid economy-activity-details">
          <div className="detail-row">
            <dt>{t('user.activities.siteDay')}</dt>
            <dd>{welfare.siteDay || '—'}</dd>
          </div>
          <div className="detail-row">
            <dt>{t('user.activities.welfare.claimedToday')}</dt>
            <dd>{t(welfare.claimedToday ? 'common.yes' : 'common.no')}</dd>
          </div>
        </dl>
      </Fold>
      {welfare.state === 'empty' &&
      !mutation.snapshotFailed &&
      !(receipt?.awarded === '0' && receipt.siteDay === welfare.siteDay) ? (
        <p className="inline-notice economy-notice" role="note">
          {t('user.activities.welfare.zeroAward')}
        </p>
      ) : null}
      <ActivityActions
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

export function ThursdayCard({
  account,
  thursday,
  masterAvailable,
}: {
  account: string;
  thursday: ThursdayView;
  masterAvailable: boolean;
}) {
  const { t } = useTranslation();
  const mutation = useContributeThursday(account);
  const current = thursday.current;
  const limitReached = current ? BigInt(current.myCount) >= BigInt(current.perUserLimit) : true;
  const canContribute = Boolean(
    masterAvailable && thursday.enabled && thursday.state === 'open' && current && !limitReached,
  );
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
  const label = !current
    ? t('user.activities.thursday.contributeOnce')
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
            mutation.snapshotFailed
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
          {mutation.snapshotFailed
            ? t('user.activities.stale')
            : t(`user.activities.thursday.state.${thursday.state}`)}
        </StatusBadge>
      </div>
      {!mutation.snapshotFailed ? (
        <p>{t(`user.activities.thursday.body.${thursday.state}`)}</p>
      ) : null}
      {current ? <h3>{t('user.activities.thursday.currentPeriod')}</h3> : null}
      {current?.literature ? (
        <MarkdownText className="economy-literature">{current.literature}</MarkdownText>
      ) : null}
      <div className="nb-stats economy-stat-grid">
        {current ? (
          <section>
            <span>{t('user.activities.thursday.currentPoolBalance')}</span>
            <strong>
              {mutation.snapshotFailed ? '—' : <CreditAmount value={current.poolBalance} />}
            </strong>
          </section>
        ) : !thursday.next ? (
          <section>
            <span>{t('user.activities.poolBalance')}</span>
            <strong>{t('user.activities.poolUnavailable')}</strong>
          </section>
        ) : null}
        {current ? (
          <>
            <section>
              <span>{t('user.activities.thursday.fixedEntry')}</span>
              <strong>
                <CreditAmount value={current.entry} />
              </strong>
            </section>
            <section>
              <span>{t('user.activities.thursday.myCount')}</span>
              <strong>
                {mutation.snapshotFailed ? '—' : <ExactCount value={current.myCount} />} /{' '}
                <ExactCount value={String(current.perUserLimit)} />
              </strong>
            </section>
          </>
        ) : null}
      </div>
      {current ? (
        <Countdown
          key={`${thursday.serverNow}:${current.closesAt}`}
          serverNow={thursday.serverNow}
          target={current.closesAt}
          labelKey={
            thursday.state === 'open'
              ? 'user.activities.thursday.closesIn'
              : 'user.activities.thursday.currentDeadline'
          }
        />
      ) : null}
      <Fold plain title={t('user.activities.presentation.rules')}>
        {current ? (
          <p>
            {t('user.activities.thursday.myContributed')}:{' '}
            <CreditAmount value={current.myContributed} />
          </p>
        ) : null}
        {thursday.next ? (
          <section
            className="economy-thursday-preview"
            aria-label={t('user.activities.thursday.nextPreview')}
          >
            <h3>{t('user.activities.thursday.nextPreview')}</h3>
            {thursday.next.literature ? (
              <MarkdownText className="economy-literature">{thursday.next.literature}</MarkdownText>
            ) : null}
            <div className="nb-stats economy-stat-grid">
              <section>
                <span>{t('user.activities.thursday.nextPoolBalance')}</span>
                <strong>
                  <CreditAmount value={thursday.next.poolBalance} />
                </strong>
              </section>
              <section>
                <span>{t('user.activities.thursday.fixedEntry')}</span>
                <strong>
                  <CreditAmount value={thursday.next.entry} />
                </strong>
              </section>
              <section>
                <span>{t('user.activities.thursday.perUserLimit')}</span>
                <strong>
                  <ExactCount value={String(thursday.next.perUserLimit)} />
                </strong>
              </section>
            </div>
            <Countdown
              key={`next:${thursday.serverNow}:${thursday.next.opensAt}`}
              serverNow={thursday.serverNow}
              target={thursday.next.opensAt}
              labelKey="user.activities.thursday.opensIn"
            />
            <p>
              {t('user.activities.thursday.closesAt')} {formatDateTime(thursday.next.closesAt)}
            </p>
          </section>
        ) : null}
        {thursday.state === 'settling' ? (
          <p className="inline-notice economy-notice" role="status">
            {t('user.activities.thursday.noPrediction')}
          </p>
        ) : null}
        <ThursdayResult thursday={thursday} />
      </Fold>
      <ActivityActions
        action={mutation}
        success={success}
        canSubmit={canContribute}
        same={same}
        label={label}
        retryLabel={t('user.activities.thursday.retry', { cost })}
        submit={() =>
          mutation.mutateAsync({ periodId: current!.periodId, expectedRevision: current!.revision })
        }
      />
    </Card>
  );
}
