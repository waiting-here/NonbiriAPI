import { ConfirmDialog } from './ConfirmDialog';
import { useDonationActionAccess } from './charity/donationActionAccess';
import { StewardPermissionText } from './StewardPermissionNotice';
import { BatchCounts } from './BatchCounts';
import { actionLabel } from './actionLabel';
import { DraftLeaveGuard } from './charity/DraftLeaveScope';
import { Button } from '@shared/components/ui/Button';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  isManagementForbidden,
  isUnauthorized,
} from '@shared/query/http';
import { charityKeys, type CharityRole } from '@shared/operations/charity';
import {
  resetFailures,
  selectFailureResets,
  type FailureResetTarget,
  type FailureSelection,
} from '@shared/operations/failureReset';
import { focusAndReveal, useBatchStepFocus } from '@shared/operations/useDetailNavigation';
import { FailureResetRun } from '@shared/operations/failureResetRun';
import { ErrorState } from './States';
import './FailureResetControl.css';
import { ChoiceRow, Fold } from './ui';
import { FailureResetList } from './FailureResetList';

const phaseLabel = {
  selecting: 'common.failureReset.selecting',
  confirming: 'common.failureReset.selecting',
  resetting: 'common.failureReset.resetting',
  paused: 'common.failureReset.paused',
  done: 'common.failureReset.done',
} as const;

export interface FailureResetChoice {
  id: string;
  label: string;
  eligible?: boolean;
  failed?: boolean;
  target: FailureResetTarget;
}
interface Props {
  role: CharityRole;
  selection: FailureSelection;
  choices: FailureResetChoice[];
  disabled?: boolean;
  onCapabilityLoss?: () => void;
}
export function FailureResetControl(props: Props) {
  const { manageKeys } = useDonationActionAccess();
  return manageKeys ? <ResetAction {...props} /> : null;
}

function ResetAction({ role, selection, choices, disabled, onCapabilityLoss }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const trackStep = useBatchStepFocus();
  const [chosen, setChosen] = useState(new Map<string, FailureResetChoice>());
  const eligible = choices.filter((row) => row.eligible !== false);
  const unavailable = choices.filter((row) => row.eligible === false);
  const offPage = chosen.size - choices.filter((row) => chosen.has(row.id)).length;
  // Keep earlier pages and their original revisions. A current read can
  // explicitly retire a key, but a different page cannot do so by omission.
  if (!disabled && unavailable.some((row) => chosen.has(row.id))) {
    const next = new Map(chosen);
    for (const row of unavailable) next.delete(row.id);
    setChosen(next);
  }
  const choosePage = (failuresOnly: boolean) => {
    const next = new Map(chosen);
    for (const row of eligible) {
      if (failuresOnly && !row.failed) next.delete(row.id);
      else if (!next.has(row.id)) next.set(row.id, row);
    }
    setChosen(next);
  };
  const [job, setJob] = useState<FailureResetRun | null>(null);
  const step = useRef<HTMLParagraphElement>(null);
  const reselecting = useRef(false);
  // The previous action is removed as soon as the next step starts. Only move
  // focus on user actions, never on later progress or a background response.
  useLayoutEffect(() => {
    if (reselecting.current || (job && job.phase !== 'confirming')) focusAndReveal(step.current);
    reselecting.current = false;
  }, [job]);
  const [, render] = useState(0);
  const [lost, setLost] = useState(false);
  const active = useRef<FailureResetRun | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.stop();
    };
  }, []);
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: charityKeys.root(role) }),
      client.invalidateQueries({
        queryKey:
          role === 'admin' ? ['admin', 'operations', 'donation-uses'] : ['user', 'donation-uses'],
      }),
    ]);
  const begin = (targets: FailureResetTarget[]) => {
    let snapshot: ReturnType<typeof captureStationSession>;
    try {
      snapshot = captureStationSession(client, role);
    } catch {
      setLost(true);
      onCapabilityLoss?.();
      return;
    }
    const guard = () => {
      if (!mounted.current || !stationSessionMatches(client, role, snapshot))
        throw new StationSessionChangedError();
    };
    const request = async <T,>(send: () => Promise<T>) => {
      guard();
      try {
        const result = await send();
        guard();
        return result;
      } catch (error) {
        guard();
        if (role === 'steward' && isStewardPermissionDenied(error)) {
          void client.invalidateQueries({ queryKey: ['user', 'session'], exact: true });
        } else if (isUnauthorized(error) || isManagementForbidden(error)) {
          if (isUnauthorized(error)) clearStationSession(client, role);
          setLost(true);
          onCapabilityLoss?.();
        }
        throw error;
      }
    };
    const run = new FailureResetRun(
      targets,
      {
        select: (query, cursor) => request(() => selectFailureResets(role, query, cursor)),
        reset: (items, key) => request(() => resetFailures(role, items, key)),
        guard,
        deferConfirmation: () => {
          // A portal can cover unrelated work even if the batch panel is hidden.
          const panel = step.current?.closest('.failure-reset-control');
          return (
            !panel ||
            Boolean(panel.closest('[hidden], details:not([open])')) ||
            !panel.contains(panel.ownerDocument.activeElement)
          );
        },
        yield: () => new Promise((resolve) => setTimeout(resolve, 0)),
        progress: () => {
          if (!mounted.current) return;
          if (
            isStationSessionChanged(run.error) ||
            !stationSessionMatches(client, role, snapshot)
          ) {
            active.current = null;
            setJob(null);
            setChosen(new Map());
            return;
          }
          render((n) => n + 1);
          if (isAccountChanged(run.error) || isStewardPermissionDenied(run.error)) return;
          if (run.phase === 'done' || run.phase === 'paused') void refresh();
        },
      },
      true,
    );
    active.current = run;
    setJob(run);
    void run.resume();
  };
  const working = job?.phase === 'selecting' || job?.phase === 'resetting';
  const counts = job?.counts;
  const resumeHelp = (run: FailureResetRun) => {
    if (run.readyForReview) return t('common.failureReset.resumeReview');
    if (run.needsConfirmation) return t('common.failureReset.resumeSelection');
    if (run.unconfirmed) return t('common.failureReset.resumePending', { count: run.unconfirmed });
    return t('common.failureReset.resumeHelp');
  };
  if (isAccountChanged(job?.error))
    return <p role="alert">{t('common.checkAccountBeforeRetry')}</p>;
  const denied = role === 'steward' && isStewardPermissionDenied(job?.error);
  if (lost) return <p role="alert">{t('common.operations.charity.accessLost')}</p>;
  return (
    <Fold className="failure-reset-control" title={actionLabel(t('common.failureReset.title'))}>
      <DraftLeaveGuard dirty={!denied && (working || job?.phase === 'paused')} />
      <p ref={job ? undefined : step} onFocus={trackStep} tabIndex={-1}>
        {t('common.failureReset.help')}
      </p>
      {!job ? (
        <>
          <div className="form-actions">
            <Button
              type="button"
              variant="ghost"
              disabled={disabled || !eligible.length}
              onClick={() => choosePage(false)}
            >
              {t('common.failureReset.selectPage')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={!chosen.size}
              onClick={() => setChosen(new Map())}
            >
              {t('common.failureReset.clear')}
            </Button>
          </div>
          {choices.some((row) => row.failed !== undefined) && (
            <Button
              type="button"
              disabled={disabled || !eligible.some((row) => row.failed)}
              onClick={() => choosePage(true)}
            >
              {actionLabel(t('common.governance.selectFailed'))}
            </Button>
          )}
          {offPage > 0 ? (
            <p aria-live="polite">{t('common.failureReset.otherPages', { count: offPage })}</p>
          ) : null}
          {unavailable.length > 0 ? (
            <p>{t('common.failureReset.unavailable', { count: unavailable.length })}</p>
          ) : null}
          <div className="failure-reset-choices">
            {choices.map((choice) => (
              <ChoiceRow
                key={choice.id}
                label={choice.label}
                checked={chosen.has(choice.id) && choice.eligible !== false}
                disabled={disabled || choice.eligible === false}
                onChange={(checked) =>
                  setChosen((previous) => {
                    const next = new Map(previous);
                    if (checked) next.set(choice.id, choice);
                    else next.delete(choice.id);
                    return next;
                  })
                }
              />
            ))}
          </div>
          <div className="form-actions">
            <Button
              type="button"

              disabled={disabled || !chosen.size}
              onClick={() => begin(Array.from(chosen.values(), (choice) => choice.target))}
            >
              {t('common.failureReset.selected', { count: chosen.size })}
            </Button>
            <Button
              type="button"

              disabled={disabled}
              onClick={() => begin([selection])}
            >
              {actionLabel(t('common.failureReset.all'))}
            </Button>
          </div>
        </>
      ) : (
        <>
          <ConfirmDialog
            open={job.phase === 'confirming'}
            returnFocusRef={step}
            title={t('common.failureReset.title')}
            description={t('common.governance.resetScope', {
              count: counts ? counts.selected - counts.skipped : 0,
            })}
            confirmLabel={t('common.failureReset.title')}
            onCancel={() => {
              active.current = null;
              setJob(null);
            }}
            onConfirm={() => void job.confirm()}
          >
            <FailureResetList run={job} preview />
          </ConfirmDialog>
          <p
            ref={step}
            onFocus={trackStep}
            role={denied ? 'alert' : 'status'}
            aria-live={denied ? 'assertive' : 'polite'}
            className={denied ? 'field-error' : undefined}
            tabIndex={-1}
          >
            {denied ? (
              <StewardPermissionText permission="donations.manage_keys" />
            ) : job.pausing ? (
              t('common.failureReset.pausing')
            ) : (
              <BatchCounts text={t(phaseLabel[job.phase], counts!)} />
            )}
          </p>
          {!denied ? (
            <>
              {counts && !working && counts.recovered + counts.alreadyClear > 0 ? (
                <p>
                  <BatchCounts text={t('common.failureReset.recoveryCounts', counts)} />
                </p>
              ) : null}
              {job.error ? <ErrorState error={job.error} /> : null}
              {job.phase === 'paused' ? <p>{resumeHelp(job)}</p> : null}
              <div className="form-actions">
                {working ? (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={job.pausing}
                    onClick={() => {
                      focusAndReveal(step.current);
                      job.stop();
                    }}
                  >
                    {t('common.failureReset.pause')}
                  </Button>
                ) : null}
                {job.phase === 'paused' ? (
                  <Button
                    type="button"
                    onClick={() => {
                      focusAndReveal(step.current);
                      void job.resume();
                    }}
                  >
                    {t('common.failureReset.resume')}
                  </Button>
                ) : null}
                {!working ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      active.current = null;
                      reselecting.current = true;
                      setJob(null);
                      setChosen(new Map());
                      void refresh();
                    }}
                  >
                    {t('common.failureReset.newSelection')}
                  </Button>
                ) : null}
              </div>
              {counts && counts.skipped > 0 ? (
                <p>{t('common.failureReset.skippedHelp', { count: counts.skipped })}</p>
              ) : null}
              {job.phase === 'paused' || job.phase === 'done' ? (
                <FailureResetList run={job} />
              ) : null}
            </>
          ) : null}
        </>
      )}
    </Fold>
  );
}
