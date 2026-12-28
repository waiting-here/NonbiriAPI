import { useState } from 'react';
import { actionLabel } from '@shared/components/actionLabel';
import { useTranslation } from 'react-i18next';
import { KeyLimitFields } from '@shared/components/KeyRoutingLimits';
import { KeyLimitReview } from '@shared/components/KeyLimitReview';
import { Button, Field, Fields, FormActions } from '@shared/components/ui';
import { keyLimitChanges } from '@shared/operations/keyQueue';
import {
  compareLimits,
  editLimits,
  hasLimitEdits,
  needsReview,
  resolveLimits,
  type LimitFields,
} from '@shared/operations/keyLimitReview';
import { useCoreCopy } from './copy';
import type { EndpointKey, EndpointKeyPatchInput } from './types';

const snapshot = (key: EndpointKey) => ({
  limits: key,
  note: key.note,
  revision: key.revision,
});

export function EndpointKeyLimitsForm({
  keyData,
  conflict,
  busy,
  readFailed,
  onCancel,
  onSave,
  onRefresh,
}: {
  keyData: EndpointKey;
  conflict: boolean;
  busy: boolean;
  readFailed: boolean;
  onCancel: () => void;
  onSave: (input: EndpointKeyPatchInput) => void;
  onRefresh: () => Promise<EndpointKey | undefined>;
}) {
  const { t } = useCoreCopy();
  const { t: text } = useTranslation();
  const [draft, setDraft] = useState(() => editLimits(snapshot(keyData)));
  const [compared, setCompared] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  const { baseline, note, concurrency, rpm, queue } = draft;
  const [observed, setObserved] = useState(keyData.revision);
  if (observed !== keyData.revision) {
    setObserved(keyData.revision);
    if (!hasLimitEdits(draft) && BigInt(keyData.revision) > BigInt(baseline.revision)) {
      setDraft(editLimits(snapshot(keyData)));
      setCompared(false);
    }
  }
  const modify = (delta: Partial<LimitFields>) => {
    setCompared(false);
    setDraft((current) => ({ ...current, ...delta }));
  };
  const limits = keyLimitChanges(draft, baseline.limits);
  const noteChanged = note !== baseline.note;
  const canSave =
    !busy &&
    !readFailed &&
    !conflict &&
    keyData.suspension_state === 'none' &&
    !needsReview(draft) &&
    limits !== null &&
    (noteChanged || Object.keys(limits).length > 0);
  const reread = async () => {
    setCompared(false);
    setReloadFailed(false);
    const key = await onRefresh();
    if (!key) {
      setReloadFailed(true);
      return;
    }
    setDraft((current) => compareLimits(current, snapshot(key)));
    setCompared(true);
  };
  return (
    <form
      className="core-form core-key-limits"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        setCompared(false);
        onSave({
          expected_revision: baseline.revision,
          ...(noteChanged ? { note } : {}),
          ...limits,
        });
      }}
    >
      <Fields>
        <Field label={t('endpoints.keyNote')} size="long">
          {(props) => (
            <input
              {...props}
              value={note}
              maxLength={2048}
              disabled={busy}
              onChange={(event) => modify({ note: event.target.value })}
            />
          )}
        </Field>
      </Fields>
      <KeyLimitFields
        concurrency={concurrency}
        rpm={rpm}
        queue={queue}
        onQueue={(queue) => modify({ queue })}
        onConcurrency={(concurrency) => modify({ concurrency })}
        onRPM={(rpm) => modify({ rpm })}
        disabled={busy}
      />
      <KeyLimitReview
        edit={draft}
        compared={compared && !readFailed}
        reloadFailed={readFailed && reloadFailed}
        conflict={conflict}
        disabled={busy || readFailed}
        onChoose={(group, choice) => {
          setCompared(true);
          setDraft((current) => resolveLimits(current, group, choice));
        }}
      />
      <FormActions>
        <Button type="submit" variant="primary" disabled={!canSave}>
          {t('common.save')}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void reread()}>
          {actionLabel(text('common.keyLimits.refreshKeepDraft'))}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </FormActions>
    </form>
  );
}
