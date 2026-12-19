import { Button } from '@shared/components/ui/Button';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { charityKeys } from '@shared/operations/charity';
import { ApiError } from '@shared/query/http';
import { EditVersions } from './EditVersions';
import { U128_MAX } from '@shared/operations/wire';
import {
  saveFailurePolicy,
  validFailureThreshold,
  type FailurePolicy,
  type FailurePolicyInput,
} from '@shared/operations/failurePolicy';
import { Field } from './ui/Field';
import { Note } from './ui/Note';
import { OutcomeNote } from './ui/OutcomeNote';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ErrorState } from './States';
import { useCharityModelScope } from './charityModelScopeContext';
import './FailurePolicyControl.css';

export function FailurePolicyWarning() {
  const { t } = useTranslation();
  return (
    <Note tone="warn">
      <p className="failure-policy-warning">{t('common.failurePolicy.zeroWarning')}</p>
    </Note>
  );
}
export function FailureThresholdInput({
  value,
  onChange,
  disabled,
  inputRef,
}: {
  value: string;
  inputRef?: React.Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const valid = validFailureThreshold(value);
  const error = valid
    ? undefined
    : /^[1-9]\d{38,}$/.test(value)
      ? t('common.failurePolicy.tooLarge', { maximum: U128_MAX.toString() })
      : t('common.failurePolicy.invalid');
  return (
    <div className="failure-policy-input">
      <Field
        label={t('common.failurePolicy.label')}
        help={t('common.failurePolicy.help')}
        error={error}
      >
        {(props) => (
          <input
            {...props}
            ref={inputRef}
            type="text"
            inputMode="numeric"
            value={value}
            disabled={disabled}
            aria-invalid={!valid}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </Field>
      {value === '0' ? <FailurePolicyWarning /> : null}
    </div>
  );
}

interface PolicyProps {
  role: 'owner' | 'admin' | 'steward';
  donationID: string;
  keyID: string;
  revision: string;
  threshold: string;
  ended?: boolean;
  /** Reconcile visible views and return the fresh revision for this specific key. */
  refresh: () => Promise<string | undefined>;
}

export function FailurePolicyControl(props: PolicyProps) {
  const modelID = useCharityModelScope();
  return (
    <PolicyEditor
      key={JSON.stringify([props.role, props.donationID, props.keyID, modelID])}
      {...props}
      modelID={modelID}
    />
  );
}

function PolicyEditor({
  role,
  donationID,
  keyID,
  revision,
  threshold,
  ended = false,
  refresh,
  modelID,
}: PolicyProps & { modelID?: string }) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<{ base: string; value: string } | null>(null);
  const [receipt, setReceipt] = useState<FailurePolicy | null>(null);
  const [reading, setReading] = useState(false);
  const root = role === 'owner' ? ['user', 'economy', 'donations'] : charityKeys.root(role);
  const save = useRetainedOperation(
    (input: FailurePolicyInput, key) =>
      saveFailurePolicy(role, donationID, keyID, input, key, modelID),
    async (input, error, context) => {
      const fresh = await refresh();
      context.assertCurrent();
      // A policy write always advances the donation revision. A later version
      // rules out another write with this intent, but cannot prove who edited it.
      if (
        !fresh ||
        BigInt(fresh) < BigInt(input.expected_revision) ||
        (!error && fresh === input.expected_revision)
      ) {
        throw new ApiError(
          'service_unavailable',
          'Could not read the current failure policy.',
          503,
        );
      }
      if (error)
        return fresh === input.expected_revision
          ? { retryAllowed: true }
          : { operationSuperseded: true };
    },
    root,
  );
  const current =
    receipt && BigInt(receipt.revision) > BigInt(revision)
      ? receipt
      : { revision, failure_disable_threshold: threshold };
  const saved = current.failure_disable_threshold;
  const unknown = save.outcome === 'unknown';
  const refreshFailed =
    save.outcome === 'refresh-failed' && (!receipt || BigInt(revision) < BigInt(receipt.revision));
  const busy = reading || save.isPending || save.isChecking;
  const changed = save.outcome === 'conflict';
  const stale =
    changed && Boolean(save.refreshError) && save.variables?.expected_revision === current.revision;
  const locked = busy || unknown || refreshFailed || stale;
  const draft = edit?.value ?? saved;
  const review = !ended && edit && edit.base !== saved && draft !== saved && !locked;
  if (edit && draft === saved && !locked) setEdit(null);
  const submit = (input: FailurePolicyInput) =>
    save.mutate(input, {
      onSuccess: (result) => {
        setReceipt(result);
        setEdit(null);
      },
    });
  const choose = (keepMine: boolean) => {
    save.reset();
    setEdit(keepMine ? { base: saved, value: draft } : null);
    field.current?.focus();
  };
  const retry = async () => {
    const input = save.variables;
    if (input && !busy && unknown && (await save.checkForRetry())) submit(input);
  };
  const reread = async () => {
    if (busy) return;
    setReading(true);
    try {
      await save.refresh();
    } finally {
      setReading(false);
    }
  };
  return (
    <section className="failure-policy-control">
      {ended ? (
        <>
          <p>{t('common.failurePolicy.atEnd', { value: saved })}</p>
          {saved === '0' ? (
            <Note tone="warn">
              <p className="failure-policy-warning">{t('common.failurePolicy.zeroAtEnd')}</p>
            </Note>
          ) : null}
          {edit && draft && draft !== saved ? (
            <p role="status">{t('common.failurePolicy.lastInput', { value: draft })}</p>
          ) : null}
        </>
      ) : (
        <>
          <p>{t('common.failurePolicy.saved', { value: saved })}</p>
          {saved === '0' && draft !== '0' ? <FailurePolicyWarning /> : null}
          <FailureThresholdInput
            inputRef={field}
            value={draft}
            onChange={(value) => {
              save.reset();
              setEdit(value === saved ? null : { base: edit?.base ?? saved, value });
            }}
            disabled={locked}
          />
          <p className="muted">{t('common.smartBackoff.automaticHelp')}</p>
          <p className="muted">{t('common.failurePolicy.recalculate')}</p>
        </>
      )}
      {review ? (
        <Note tone="warn">
          <div className="nb-stack">
            <p>{t('common.keyLimits.chooseHelp')}</p>
            <EditVersions values={[edit.base, saved, draft || t('common.keyLimits.blank')]} />
            <div className="nb-actions">
              <Button type="button" size="sm" onClick={() => choose(false)}>
                {t('common.keyLimits.useSaved')}
              </Button>
              <Button type="button" size="sm" onClick={() => choose(true)}>
                {t('common.keyLimits.keepMine')}
              </Button>
            </div>
          </div>
        </Note>
      ) : null}
      {unknown ? (
        <>
          <OutcomeNote
            busy={busy}
            outcome={{ kind: 'unknown', recheck: () => void save.check() }}
            body={t(
              save.refreshError
                ? 'common.failurePolicy.readFailed'
                : 'common.failurePolicy.retryHelp',
            )}
          />
          <Button
            type="button"
            onClick={() => void retry()}
            disabled={busy || Boolean(save.refreshError)}
          >
            {t('common.failurePolicy.retry')}
          </Button>
        </>
      ) : !ended ? (
        <Button
          type="button"
          disabled={locked || Boolean(review) || !validFailureThreshold(draft) || draft === saved}
          onClick={() =>
            submit({ expected_revision: current.revision, failure_disable_threshold: draft })
          }
        >
          {t('common.failurePolicy.save')}
        </Button>
      ) : null}
      {stale ? (
        <OutcomeNote
          busy={busy}
          outcome={{ kind: 'conflict', inputPreserved: true, reload: () => void save.check() }}
        />
      ) : !ended &&
        changed &&
        !busy &&
        !review &&
        (edit || saved === save.variables?.failure_disable_threshold) ? (
        <p role="status">
          {t(draft === saved ? 'common.keyLimits.matched' : 'common.keyLimits.compared')}
        </p>
      ) : save.outcome === 'failed' ? (
        <ErrorState error={save.error} />
      ) : null}
      {refreshFailed ? (
        <OutcomeNote
          busy={busy}
          outcome={{ kind: 'savedRefreshFailed', recheck: () => void reread() }}
        />
      ) : save.isSuccess && receipt ? (
        <p role="status">
          {t(
            saved === receipt.failure_disable_threshold
              ? 'common.failurePolicy.done'
              : 'common.failurePolicy.changedAgain',
          )}
        </p>
      ) : null}
    </section>
  );
}
