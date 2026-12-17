import { Button } from '@shared/components/ui/Button';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { charityKeys } from '@shared/operations/charity';
import { responseOutcomeUnknown } from '@shared/operations/api';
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
}: {
  value: string;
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

export function FailurePolicyControl({
  role,
  donationID,
  keyID,
  revision,
  threshold,
  refresh,
}: {
  role: 'owner' | 'admin' | 'steward';
  donationID: string;
  keyID: string;
  revision: string;
  threshold: string;
  refresh?: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [draft, setDraft] = useState(threshold);
  const [receipt, setReceipt] = useState<FailurePolicy | null>(null);
  const modelID = useCharityModelScope();
  const root = role === 'owner' ? ['user', 'economy', 'donations'] : charityKeys.root(role);
  const save = useRetainedOperation(
    (input: FailurePolicyInput, key) =>
      saveFailurePolicy(role, donationID, keyID, input, key, modelID),
    () =>
      refresh ? refresh() : client.invalidateQueries({ queryKey: root }, { throwOnError: true }),
    root,
  );
  const unknown = responseOutcomeUnknown(save.error);
  const current =
    receipt && BigInt(receipt.revision) > BigInt(revision)
      ? receipt
      : {
          revision,
          failure_disable_threshold: threshold,
        };
  const valid = validFailureThreshold(draft);
  const refreshFailed = save.outcome === 'refresh-failed';
  return (
    <section className="failure-policy-control">
      <p>{t('common.failurePolicy.saved', { value: current.failure_disable_threshold })}</p>
      {current.failure_disable_threshold === '0' && draft !== '0' ? <FailurePolicyWarning /> : null}
      <FailureThresholdInput
        value={draft}
        onChange={(value) => {
          save.reset();
          setDraft(value);
        }}
        disabled={save.isPending || unknown}
      />
      <p className="muted">{t('common.smartBackoff.automaticHelp')}</p>
      <p className="muted">{t('common.failurePolicy.recalculate')}</p>
      <Button
        type="button"
        disabled={
          save.isPending ||
          refreshFailed ||
          (!unknown && (!valid || draft === current.failure_disable_threshold))
        }
        onClick={() => {
          save.mutate(
            unknown && save.variables
              ? save.variables
              : {
                  expected_revision: current.revision,
                  failure_disable_threshold: draft,
                },
            { onSuccess: setReceipt },
          );
        }}
      >
        {t(unknown ? 'common.failureReset.resume' : 'common.failurePolicy.save')}
      </Button>
      {save.error ? <ErrorState error={save.error} /> : null}
      {refreshFailed ? (
        <OutcomeNote outcome={{ kind: 'savedRefreshFailed', recheck: () => void save.refresh() }} />
      ) : save.isSuccess ? (
        <p role="status">{t('common.failurePolicy.done')}</p>
      ) : null}
    </section>
  );
}
