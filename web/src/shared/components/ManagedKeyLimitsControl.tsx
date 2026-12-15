import type { LimitsRefresh } from '@shared/operations/refreshKeyLimits';
import { DraftLeaveGuard } from './charity/DraftLeaveScope';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CharityRole, type ManagedDonationKey } from '@shared/operations/charity';
import { useKeyManagementSave } from './charity/useKeyManagementSave';
import { KeyManagementReceiptView } from './charity/KeyManagementReceiptView';
import { ApiError, isForbidden, isUnauthorized } from '@shared/query/http';
import { useCharityModelScope } from './charityModelScopeContext';
import { KeyLimitFields, KeyLimitSummary } from './KeyRoutingLimits';
import { ErrorState } from './States';
import { Button } from './ui/Button';
import {
  keyQueueDraft,
  keyLimitChanges,
  type KeyQueueConfig,
  type KeyLimitsDraft,
  type KeyLimitsProjection,
} from '@shared/operations/keyQueue';

interface LimitsChange extends Partial<KeyQueueConfig> {
  expected_revision: string;
  expected_key_limits_revision: string;
  max_concurrency?: number;
  max_rpm?: number;
}

interface LimitsBaseline {
  donationRevision: string;
  keyRevision: string | null;
  limits: KeyLimitsProjection;
}

export interface ManagedKeyLimitsAuthority {
  item: ManagedDonationKey;
  donationRevision: string;
}

const authorityBaseline = ({
  item,
  donationRevision,
}: ManagedKeyLimitsAuthority): LimitsBaseline => ({
  donationRevision,
  keyRevision: item.key_limits_revision,
  limits: item,
});

interface LimitsDraft extends KeyLimitsDraft {
  baseline: LimitsBaseline;
}

const newDraft = (baseline: LimitsBaseline): LimitsDraft => ({
  baseline,
  concurrency: baseline.limits.max_concurrency?.toString() ?? '',
  rpm: baseline.limits.max_rpm?.toString() ?? '',
  queue: keyQueueDraft(baseline.limits),
});

function isDirty(draft: LimitsDraft) {
  const baseline = draft.baseline.limits;
  if (baseline.max_concurrency == null || baseline.max_rpm == null) return false;
  const changes = keyLimitChanges(draft, baseline);
  return !changes || Object.keys(changes).length > 0;
}

export function ManagedKeyLimitsControl({
  item,
  donation,
  role,
  refresh,
  onCapabilityLoss,
}: {
  item: ManagedDonationKey;
  donation: { id: string; revision: string; status: string };
  role: CharityRole;
  refresh: (reason: LimitsRefresh) => Promise<ManagedKeyLimitsAuthority | null>;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const modelID = useCharityModelScope();
  const incoming = useMemo<LimitsBaseline>(
    () => authorityBaseline({ item, donationRevision: donation.revision }),
    [donation.revision, item],
  );
  const [draft, setDraft] = useState(() => newDraft(incoming));
  const [observed, setObserved] = useState(incoming);
  if (observed !== incoming) {
    setObserved(incoming);
    if (!isDirty(draft)) setDraft(newDraft(incoming));
  }
  const { baseline, concurrency, rpm, queue } = draft;
  const [readError, setReadError] = useState<unknown>(null);
  const [reading, setReading] = useState(false);
  const save = useKeyManagementSave<LimitsChange>(
    role,
    modelID,
    donation.id,
    item.id,
    async (_input, error) => {
      if (error instanceof ApiError && error.status === 409) return;
      setReading(true);
      try {
        const authority = await refresh('reconcile');
        if (error === null && authority) setDraft(newDraft(authorityBaseline(authority)));
      } finally {
        setReading(false);
      }
    },
  );
  const error = save.error ?? readError;
  const lost = [error, save.refreshError].some(
    (failure) =>
      isUnauthorized(failure) ||
      isForbidden(failure) ||
      (failure instanceof ApiError && failure.status === 404),
  );
  useEffect(() => {
    if (lost) onCapabilityLoss?.();
  }, [lost, onCapabilityLoss]);
  const unavailable =
    donation.status !== 'approved' ||
    item.charity_state === 'ended' ||
    item.charity_state === 'expired' ||
    item.key_limits_revision === null ||
    baseline.keyRevision === null ||
    item.max_concurrency == null ||
    item.max_rpm == null;
  const unknown = save.outcome === 'unknown';
  const conflict = save.outcome === 'conflict';
  const refreshFailed = save.outcome === 'refresh-failed';
  const locked = unavailable || lost || reading || save.isPending || unknown || refreshFailed;
  const changes = keyLimitChanges(draft, baseline.limits);
  const changed = changes !== null && Object.keys(changes).length > 0;
  const reread = async () => {
    setReading(true);
    setReadError(null);
    try {
      const authority = await refresh('compare');
      if (!authority) return;
      setDraft((current) => ({ ...current, baseline: authorityBaseline(authority) }));
      save.reset();
    } catch (error) {
      setReadError(error);
    } finally {
      setReading(false);
    }
  };
  if (lost) return <p role="alert">{t('common.operations.charity.accessLost')}</p>;
  return (
    <section className="nb-stack">
      <DraftLeaveGuard dirty={isDirty(draft) && !lost} />
      <KeyLimitSummary concurrency={item.max_concurrency} rpm={item.max_rpm} queue={item} />
      <p className="muted">{t('common.keyLimits.managedHint')}</p>
      <KeyLimitFields
        concurrency={concurrency}
        rpm={rpm}
        queue={queue}
        onQueue={(value) => {
          if (!conflict) save.reset();
          setDraft((current) => ({ ...current, queue: value }));
        }}
        disabled={locked}
        onConcurrency={(value) => {
          if (!conflict) save.reset();
          setDraft((current) => ({ ...current, concurrency: value }));
        }}
        onRPM={(value) => {
          if (!conflict) save.reset();
          setDraft((current) => ({ ...current, rpm: value }));
        }}
      />
      {unavailable ? <p>{t('common.keyLimits.unavailable')}</p> : null}
      {conflict ? <p role="status">{t('common.keyLimits.conflict')}</p> : null}
      {error ? <ErrorState error={error} /> : null}
      {save.refreshError ? (
        <ErrorState
          error={save.refreshError}
          onRetry={() => {
            if (refreshFailed) void save.refresh();
            else void reread();
          }}
        />
      ) : null}
      {save.receipt ? (
        <KeyManagementReceiptView
          receipt={save.receipt}
          item={item}
          revision={donation.revision}
          loading={save.isPending || reading}
          refreshFailed={refreshFailed}
        />
      ) : save.isSuccess ? (
        <p role="status">{t('common.keyLimits.saved')}</p>
      ) : null}
      <div className="nb-actions">
        <Button
          type="button"
          variant="primary"
          disabled={
            save.isPending ||
            reading ||
            refreshFailed ||
            (!unknown && (unavailable || conflict || !changed))
          }
          onClick={() => {
            if (unknown && save.variables) {
              save.mutate(save.variables);
              return;
            }
            if (!changed || !baseline.keyRevision) return;
            save.mutate({
              expected_revision: baseline.donationRevision,
              expected_key_limits_revision: baseline.keyRevision,
              ...changes,
            });
          }}
        >
          {t(unknown ? 'common.donationReview.retrySame' : 'common.keyLimits.save')}
        </Button>
        {isDirty(draft) && !locked && (
          <Button
            type="button"
            onClick={() => {
              setDraft(newDraft(incoming));
              save.reset();
            }}
          >
            {t('common.localDraftDiscard')}
          </Button>
        )}
        {!unknown && !save.isPending ? (
          <Button
            type="button"
            variant="secondary"
            disabled={reading || refreshFailed}
            onClick={() => void reread()}
          >
            {t('common.keyLimits.refreshKeepDraft')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
