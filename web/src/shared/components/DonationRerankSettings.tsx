import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useControlChange } from '@shared/operations/useControlChange';
import {
  checkDonationUse,
  mutateDonationUse,
  type DonationUse,
  type UseRole,
} from '@shared/operations/donationUses';
import { DonationActionFeedback } from './DonationActionFeedback';
import { Field, Fields, FormActions } from './ui';
import { RerankPathField, RerankURL } from './RerankPathField';
import { rerankURLPreview } from '@shared/rerankPath';

type Input = { expected_revision: string; rerank_path_override: string | null };

export function DonationRerankSettings({
  role,
  donationId,
  use,
  refresh,
  disabled = false,
}: {
  role: UseRole;
  donationId: string;
  use: DonationUse;
  refresh: () => Promise<void>;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [baseline, setBaseline] = useState(use);
  const [override, setOverride] = useState(use.rerank_path_override ?? null);
  const selected = override === null ? null : override.trim();
  const dirty = selected !== (baseline.rerank_path_override ?? null);
  const operation = useControlChange({
    role,
    write: (input: Input, key, context) =>
      mutateDonationUse(role, donationId, use.id, 'patch', input, key, context.signal),
    check: async (input, key, context) =>
      (await checkDonationUse(role, donationId, use.id, 'patch', input, key, context.signal))
        .status,
    refresh,
    onConflict: refresh,
    refreshOnRejection: true,
  });
  if (
    use.revision !== baseline.revision &&
    !operation.isPending &&
    operation.outcome !== 'unknown' &&
    (operation.isSuccess || !dirty)
  ) {
    setBaseline(use);
    setOverride(use.rerank_path_override ?? null);
  }
  if (use.native_service !== 'rerank' || !use.effective_rerank_url) return null;
  if (role === 'owner' || !use.capabilities.can_edit_rerank_path)
    return <RerankURL value={use.effective_rerank_url} />;

  const snapshot = use.approved ?? use.pending;
  const locked =
    disabled ||
    operation.isPending ||
    operation.isChecking ||
    operation.unknown ||
    operation.needsRead ||
    Boolean(operation.refreshError);
  const change = (value: string | null) => {
    setOverride(value);
    operation.reset();
  };
  const preview =
    selected === null
      ? (snapshot?.rerank_url ?? '')
      : selected === ''
        ? (use.default_rerank_url ?? '')
        : rerankURLPreview(use.effective_rerank_url, selected);
  return (
    <form
      className="nb-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && dirty && operation.outcome !== 'conflict')
          operation.submit({
            expected_revision: baseline.revision,
            rerank_path_override: selected,
          });
      }}
    >
      <Fields columns={1} legend={t('common.nativeServices.charityRerankSettings')}>
        <Field
          label={t('common.nativeServices.charityRerankSource')}
          help={t('common.nativeServices.charityRerankHelp')}
        >
          {(props) => (
            <select
              {...props}
              value={override === null ? 'inherit' : 'custom'}
              disabled={locked}
              onChange={(event) =>
                change(event.target.value === 'inherit' ? null : (use.effective_rerank_path ?? ''))
              }
            >
              <option value="inherit">{t('common.nativeServices.inheritDonatedRerank')}</option>
              <option value="custom">{t('common.nativeServices.overrideCharityRerank')}</option>
            </select>
          )}
        </Field>
        {override !== null ? (
          <RerankPathField value={override} onChange={change} baseURL="" disabled={locked} />
        ) : null}
        <RerankURL value={preview} />
      </Fields>
      <DonationActionFeedback
        operation={operation}
        disabled={disabled}
        title={t('common.nativeServices.saveCharityRerank')}
        details={
          <>
            <p>{t('common.connections.retryKey', { id: donationId, key: use.donation_key_id })}</p>
            <RerankURL value={preview} />
          </>
        }
      />
      {operation.outcome === 'conflict' ? (
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          disabled={locked}
          onClick={() => {
            setBaseline(use);
            operation.reset();
          }}
        >
          {t('common.connections.useCurrentRevision')}
        </button>
      ) : null}
      <FormActions>
        <button
          type="submit"
          className="nb-btn nb-btn--primary"
          disabled={locked || !dirty || operation.outcome === 'conflict'}
        >
          {t('common.nativeServices.saveCharityRerank')}
        </button>
      </FormActions>
    </form>
  );
}
