import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { EditVersions } from '@shared/components/EditVersions';
import { Button, Field, FormActions, Note } from '@shared/components/ui';
import { validDonationDescription } from './api';
import type { Donation } from './types';

type Draft = { base: string; value: string };

export function DonationEditor({
  donation,
  retryValue,
  busy,
  feedback,
  onCancel,
  onSave,
}: {
  donation: Donation;
  retryValue?: string;
  busy: boolean;
  feedback: ReactNode;
  onCancel: () => void;
  onSave: (value: string) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const saved = donation.description;
  const value = draft?.value ?? saved;
  const closed = donation.status !== 'pending';
  const review = draft && draft.base !== saved && value !== saved && !closed;
  const invalid = !validDonationDescription(value);
  const canSave = !busy && !closed && !invalid && !review && value !== saved;
  if (draft && value === saved && !busy) setDraft(null);

  useEffect(() => {
    input.current?.focus();
  }, []);
  const choose = (keep: boolean) => {
    setDraft(keep ? { base: saved, value } : null);
    input.current?.focus();
  };

  return (
    <form
      className="economy-description-editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave(value);
      }}
    >
      <Field
        label={t('user.charity.donationDescription')}
        size="long"
        error={invalid && !closed ? t('user.charity.descriptionInvalid') : undefined}
      >
        {(field) => (
          <textarea
            {...field}
            ref={input}
            value={value}
            required
            readOnly={closed || busy}
            aria-invalid={invalid && !closed}
            onChange={(event) => {
              const text = event.target.value;
              setDraft(text === saved ? null : { base: draft?.base ?? saved, value: text });
            }}
          />
        )}
      </Field>
      {closed ? (
        <Note tone="warn">{t('user.charity.descriptionClosed')}</Note>
      ) : (
        <p className="muted">{t('user.charity.pendingDescriptionOnly')}</p>
      )}
      {review && !busy ? (
        <Note tone="warn">
          <div className="nb-stack">
            <p>{t('user.charity.descriptionConflict')}</p>
            <EditVersions
              values={[draft.base, saved, value || t('common.keyLimits.blank')]}
              expandLabel={t('user.charity.showDescriptions')}
            />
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
      ) : (
        feedback
      )}
      {!busy && !closed && retryValue !== undefined && !review && (
        <Note tone="warn">
          {t(value === retryValue ? 'user.charity.retryEditHelp' : 'user.charity.newEditHelp')}
        </Note>
      )}
      <FormActions>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          {t(closed ? 'common.close' : 'common.cancel')}
        </Button>
        {!closed && (
          <Button type="submit" variant="primary" disabled={!canSave}>
            {busy
              ? t('common.working')
              : value === retryValue
                ? t('user.charity.retryEdit')
                : t('common.save')}
          </Button>
        )}
      </FormActions>
    </form>
  );
}

export type DonationDecision = Pick<Donation, 'id' | 'description' | 'revision'> & {
  operation: 'withdraw' | 'terminate';
};

export function DonationDecisionDialog({
  decision,
  retry,
  changed,
  disabled,
  busy,
  onCancel,
  onConfirm,
}: {
  decision: DonationDecision;
  retry: boolean;
  changed: boolean;
  disabled: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const { operation, id, description } = decision;
  return (
    <ConfirmDialog
      open
      title={t(
        operation === 'withdraw' ? 'user.charity.withdrawTitle' : 'user.charity.terminateTitle',
      )}
      description={
        <>
          <strong>{t('user.charity.donationNumber', { id })}</strong>
          <p>
            {t(
              operation === 'withdraw' ? 'user.charity.withdrawBody' : 'user.charity.terminateBody',
            )}
          </p>
          {(changed || retry) && !busy ? (
            <Note tone="warn">
              {t(changed ? 'user.charity.decisionChanged' : 'user.charity.retryDecisionHelp')}
            </Note>
          ) : null}
        </>
      }
      confirmLabel={t(
        operation === 'withdraw'
          ? retry
            ? 'user.charity.retryWithdraw'
            : 'user.charity.withdraw'
          : retry
            ? 'user.charity.retryTerminate'
            : 'user.charity.terminate',
      )}
      danger
      busy={busy}
      confirmDisabled={disabled || changed}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <strong>{t('user.charity.savedDescription')}</strong>
      <p className="economy-saved-description">{description}</p>
    </ConfirmDialog>
  );
}
