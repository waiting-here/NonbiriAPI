import { Button } from '@shared/components/ui/Button';
import { useDonationActionAccess } from './charity/donationActionAccess';
import { StewardPermissionText } from './StewardPermissionNotice';
import { BatchCounts } from './BatchCounts';
import { actionLabel } from './actionLabel';
import { Fold } from '@shared/components/ui/Fold';
import { DraftLeaveGuard } from './charity/DraftLeaveScope';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  captureStationSession,
  clearStationSession,
  isStationSessionChanged,
  stationSessionMatches,
  StationSessionChangedError,
} from '@shared/charityManagement';
import {
  isAccountChanged,
  isStewardPermissionDenied,
  isForbidden,
  isUnauthorized,
} from '@shared/query/http';
import { charityKeys, type CharityRole } from '@shared/operations/charity';
import { donationKeyCatalogKeys } from '@shared/operations/donationKeyCatalog';
import { focusAndReveal, useBatchStepFocus } from '@shared/operations/useDetailNavigation';
import { managedUseQueries } from '@shared/operations/useDonationUses';
import {
  readDonationDiscovery,
  selectDonationDiscoveries,
  startDonationDiscovery,
  type DiscoveryTarget,
} from '@shared/operations/donationDiscovery';
import {
  DonationDiscoveryRun,
  type DiscoveryResult,
} from '@shared/operations/donationDiscoveryRun';
import { formatDateTime } from '@shared/utils/datetime';
import { useDisplayTimeContext } from './timeContextValue';
import { useCharityModelScope } from './charityModelScopeContext';
import { ErrorState } from './States';
import './DonationDiscoveryControl.css';

interface Props {
  role: CharityRole;
  accountId: string;
  target: DiscoveryTarget;
  disabled?: boolean;
  buttonLabel?: string;
  onCapabilityLoss?: () => void;
}

function CheckResult({ item }: { item: DiscoveryResult }) {
  const { t } = useTranslation();
  const time = useDisplayTimeContext();
  return (
    <>
      {t('common.donationDiscovery.current', {
        donation: item.donation_id,
        key: item.key_id,
      })}
      {' · '}
      {t(`common.donationDiscovery.status.${item.status}`, { count: item.count ?? '0' })}
      {item.status === 'failed' && item.reason && item.reason !== 'none'
        ? ` · ${t(`common.donationDiscovery.reasons.${item.reason}`)}`
        : null}
      {item.status === 'failed' && item.observedAt !== undefined ? (
        <span className="donation-discovery-time">
          {' '}
          {formatDateTime(item.observedAt, undefined, time, 'second')}
        </span>
      ) : null}
    </>
  );
}

export function DonationDiscoveryControl(props: Props) {
  const { discover } = useDonationActionAccess();
  return discover ? <DiscoveryAction {...props} /> : null;
}

function DiscoveryAction({
  role,
  accountId,
  target,
  disabled,
  buttonLabel,
  onCapabilityLoss,
}: Props) {
  const modelID = useCharityModelScope();
  const { t } = useTranslation();
  const client = useQueryClient();
  const trackStep = useBatchStepFocus();
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [job, setJob] = useState<DonationDiscoveryRun | null>(null);
  const [lost, setLost] = useState(false);
  const [, render] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const progress = useRef<HTMLParagraphElement>(null);
  // A result may arrive after the operator has moved to another donation.
  // Follow explicit steps only, never the polling updates within a job.
  useLayoutEffect(() => {
    if (confirming) focusAndReveal(notice.current);
  }, [confirming]);
  useLayoutEffect(() => {
    if (job) focusAndReveal(progress.current);
  }, [job]);
  const cancel = () => {
    setConfirming(false);
    focusAndReveal(trigger.current, 'center');
  };
  const active = useRef<DonationDiscoveryRun | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.stop();
    };
  }, []);
  const begin = () => {
    if (active.current && active.current.phase !== 'done') return;
    let session: ReturnType<typeof captureStationSession>;
    try {
      session = captureStationSession(client, role);
    } catch {
      setLost(true);
      onCapabilityLoss?.();
      return;
    }
    const guard = () => {
      if (!mounted.current || !stationSessionMatches(client, role, session))
        throw new StationSessionChangedError();
    };
    const send = async <T,>(operation: () => Promise<T>): Promise<T> => {
      guard();
      try {
        const result = await operation();
        guard();
        return result;
      } catch (error) {
        guard();
        if (role === 'steward' && isStewardPermissionDenied(error)) {
          void client.invalidateQueries({ queryKey: ['user', 'session'], exact: true });
        } else if (isUnauthorized(error) || isForbidden(error)) {
          if (isUnauthorized(error)) clearStationSession(client, role);
          setLost(true);
          onCapabilityLoss?.();
        }
        throw error;
      }
    };
    const run = new DonationDiscoveryRun(target, {
      select: (donationID, cursor) =>
        send(() => selectDonationDiscoveries(role, donationID, cursor, modelID)),
      start: (item, key) => send(() => startDonationDiscovery(role, item, key, modelID)),
      read: (item) => send(() => readDonationDiscovery(role, item, modelID)),
      guard,
      wait: () => new Promise((resolve) => setTimeout(resolve, 1500)),
      progress: () => {
        if (!mounted.current) return;
        if (isStationSessionChanged(run.error) || !stationSessionMatches(client, role, session)) {
          active.current = null;
          setJob(null);
          setLost(true);
          return;
        }
        render((value) => value + 1);
        if (run.phase !== 'done') return;
        void client.invalidateQueries({ queryKey: charityKeys.root(role) });
        // The catalog and use snapshots have their own account-scoped queries.
        // Refresh once per run, including earlier page groupings of this key.
        const catalog =
          'key_id' in target
            ? donationKeyCatalogKeys.key(role, accountId, target.donation_id, target.key_id)
            : target.donation_id === null
              ? donationKeyCatalogKeys.account(role, accountId)
              : donationKeyCatalogKeys.donation(role, accountId, target.donation_id);
        const uses = managedUseQueries(
          role,
          accountId,
          target.donation_id,
          'key_id' in target ? target.key_id : undefined,
        );
        for (const filter of [{ queryKey: catalog }, uses]) {
          void client.cancelQueries(filter);
          void client.invalidateQueries(filter);
        }
      },
    });
    active.current = run;
    setJob(run);
    setConfirming(false);
    void run.resume();
  };
  if (isAccountChanged(job?.error))
    return <p role="alert">{t('common.checkAccountBeforeRetry')}</p>;
  const denied = role === 'steward' && isStewardPermissionDenied(job?.error);
  if (lost)
    return (
      <p className="field-error" role="alert">
        {t('common.operations.charity.accessLost')}
      </p>
    );
  const single = 'key_id' in target;
  const working = job?.phase === 'running';
  const currentId = job?.current ? `${id}-current` : undefined;
  const pauseHelp = () => {
    if (job?.needsRequestKey) return t('common.donationDiscovery.requestKeyHelp');
    if (job?.awaitingResult) return t('common.donationDiscovery.acceptedHelp');
    if (job?.current) return t('common.donationDiscovery.uncertainHelp');
    return t('common.donationDiscovery.resumeHelp');
  };
  const label = single ? 'one' : target.donation_id === null ? 'all' : 'donation';
  const action = buttonLabel ?? t(`common.donationDiscovery.${label}`);
  return (
    <section className="donation-discovery" aria-label={t('common.donationDiscovery.title')}>
      <DraftLeaveGuard dirty={!denied && (working || job?.phase === 'paused')} />
      <Button
        ref={trigger}
        type="button"
        disabled={disabled || (job !== null && job.phase !== 'done')}
        aria-expanded={single ? undefined : confirming}
        aria-controls={single ? undefined : id}
        onClick={() => {
          if (single) begin();
          else if (confirming) cancel();
          else setConfirming(true);
        }}
      >
        {single ? action : actionLabel(action)}
      </Button>
      {confirming ? (
        <div id={id} className="inline-notice">
          <p ref={notice} onFocus={trackStep} tabIndex={-1}>
            {t(`common.donationDiscovery.${label}Help`)}
          </p>
          <p>{t('common.donationDiscovery.eligibility')}</p>
          <div className="nb-actions">
            <Button type="button" variant="primary" disabled={disabled} onClick={begin}>
              {t('common.donationDiscovery.confirm')}
            </Button>
            <Button type="button" onClick={cancel}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : null}
      {denied ? (
        <div className="donation-discovery-progress">
          <p ref={progress} onFocus={trackStep} className="field-error" role="alert" tabIndex={-1}>
            <StewardPermissionText permission="donations.discover" />
          </p>
          {job?.awaitingResult ? <p>{t('common.donationDiscovery.acceptedDenied')}</p> : null}
        </div>
      ) : job ? (
        <div className="donation-discovery-progress" hidden={confirming}>
          <p ref={progress} onFocus={trackStep} role="status" aria-live="polite" tabIndex={-1}>
            {single && job.results[0] ? (
              <CheckResult item={job.results[0]} />
            ) : job.stopping ? (
              t('common.donationDiscovery.stopping', job.counts)
            ) : (
              t(`common.donationDiscovery.${job.phase}`, job.counts)
            )}
          </p>
          {!single ? (
            <p>
              <BatchCounts text={t('common.donationDiscovery.counts', job.counts)} />
            </p>
          ) : null}
          {job.current ? (
            <p id={currentId} className="donation-discovery-current">
              {t('common.donationDiscovery.current', {
                donation: job.current.donation_id,
                key: job.current.key_id,
              })}
            </p>
          ) : null}
          {working && !single ? (
            <Button
              type="button"
              disabled={job.stopping}
              onClick={() => {
                focusAndReveal(progress.current);
                job.stop();
              }}
            >
              {t('common.donationDiscovery.stop')}
            </Button>
          ) : null}
          {job.phase === 'paused' ? (
            <>
              <p>{pauseHelp()}</p>
              <div className="nb-actions">
                <Button
                  type="button"
                  disabled={disabled}
                  aria-describedby={currentId}
                  onClick={() => {
                    focusAndReveal(progress.current);
                    void job.resume();
                  }}
                >
                  {job.awaitingResult
                    ? t(
                        single
                          ? 'common.donationDiscovery.check'
                          : 'common.donationDiscovery.checkAndResume',
                      )
                    : t('common.donationDiscovery.resume')}
                </Button>
                {job.awaitingResult && job.error ? (
                  <Button
                    type="button"
                    disabled={disabled}
                    aria-describedby={currentId}
                    onClick={() => {
                      focusAndReveal(progress.current);
                      void job.skipResult();
                    }}
                  >
                    {t(
                      single
                        ? 'common.donationDiscovery.endWait'
                        : 'common.donationDiscovery.skipResult',
                    )}
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}
          {job.error && !job.needsRequestKey ? <ErrorState error={job.error} /> : null}
          {!single && job.results.length > 0 ? (
            <Fold plain title={t('common.donationDiscovery.results')}>
              <ol>
                {job.results.map((item) => (
                  <li key={item.key_id}>
                    <CheckResult item={item} />
                  </li>
                ))}
              </ol>
            </Fold>
          ) : null}
          {job.results.some((item) => item.status === 'failed' && item.observedAt !== undefined) ? (
            <p className="nb-sub">{t('common.donationDiscovery.diagnosticHint')}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
