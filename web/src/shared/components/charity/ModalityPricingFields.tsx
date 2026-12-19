import { modalityNameKeys, modalityRateKeys } from '@shared/operations/modalityCopy';
import { useTranslation } from 'react-i18next';
import { Fields, Fold, Toggle } from '../ui';
import { PriceInputField } from './PriceInputField';
import { MODALITIES, type TokenPrices } from '@shared/operations/charity';
import {
  configureModality,
  invalidModalities,
  validPriceInput,
  type ModalityDraft,
} from './priceDraft';

export function ModalityPricingFields({
  value,
  disabled = false,
  onChange,
  title,
  registerInput,
}: {
  disabled?: boolean;
  value: ModalityDraft;
  onChange: (value: ModalityDraft) => void;
  title: string;
  registerInput?: (id: string, input: HTMLInputElement | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <Fold
      title={title}
      defaultOpen={value.input_enabled || value.output_enabled}
      summary={invalidModalities(value) ? t('common.workflow.checkPrices') : undefined}
    >
      <div className="nb-form">
        <p className="nb-sub">{t('common.modalityPricing.help')}</p>
        <Toggle
          disabled={disabled}
          label={t('common.modalityPricing.input')}
          checked={value.input_enabled}
          onChange={(input_enabled) => onChange({ ...value, input_enabled })}
        />
        <Toggle
          disabled={disabled}
          label={t('common.modalityPricing.output')}
          checked={value.output_enabled}
          onChange={(output_enabled) => onChange({ ...value, output_enabled })}
        />
        {MODALITIES.map((modality) => {
          const rates = value[modality];
          if (
            !value.input_enabled &&
            !value.output_enabled &&
            !rates &&
            !value.inactive?.[modality]
          )
            return null;
          const fields = rates ? (Object.keys(rates) as (keyof TokenPrices)[]) : [];
          const active = (field: keyof TokenPrices) =>
            field === 'output' ? value.output_enabled : value.input_enabled;
          const enabled = fields.filter(active);
          const unused = fields.filter((field) => !active(field));
          const issue = unused.some((field) => !validPriceInput(rates![field]));
          const renderRate = (field: keyof TokenPrices) => (
            <PriceInputField
              size="short"
              key={field}
              label={t(modalityRateKeys[field])}
              scope={`${title} · ${t(modalityNameKeys[modality])}`}
              value={rates![field]}
              inputRef={
                registerInput ? (node) => registerInput(`${modality}.${field}`, node) : undefined
              }
              onChange={(amount) =>
                onChange({ ...value, [modality]: { ...rates, [field]: amount } })
              }
            />
          );
          return (
            <fieldset key={modality} className="nb-price-fields-section">
              <legend>{t(modalityNameKeys[modality])}</legend>
              <Toggle
                disabled={disabled}
                label={t('common.modalityPricing.configure')}
                description={
                  rates
                    ? t('common.modalityPricing.configureHelp')
                    : value.inactive?.[modality]
                      ? t('common.modalityPricing.reopenHelp')
                      : undefined
                }
                checked={value[modality] !== undefined}
                onChange={(enabled) => onChange(configureModality(value, modality, enabled))}
              />
              {enabled.length > 0 && <Fields>{enabled.map(renderRate)}</Fields>}
              {unused.length > 0 && (
                <Fold
                  plain
                  title={t('common.modalityPricing.unused')}
                  defaultOpen={issue}
                  lazy={!issue}
                  summary={issue ? t('common.workflow.checkPrices') : undefined}
                >
                  <p className="nb-sub">{t('common.modalityPricing.unusedHelp')}</p>
                  <Fields>{unused.map(renderRate)}</Fields>
                </Fold>
              )}
            </fieldset>
          );
        })}
      </div>
    </Fold>
  );
}
