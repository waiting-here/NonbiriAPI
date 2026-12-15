import { modalityNameKeys, modalityRateKeys } from '@shared/operations/modalityCopy';
import { useTranslation } from 'react-i18next';
import { Field, Fields, Fold, Toggle } from '../ui';
import { MODALITIES, type TokenPrices } from '@shared/operations/charity';
import { configureModality, type ModalityDraft } from './priceDraft';

export function ModalityPricingFields({
  value,
  disabled = false,
  onChange,
  title,
}: {
  disabled?: boolean;
  value: ModalityDraft;
  onChange: (value: ModalityDraft) => void;
  title: string;
}) {
  const { t } = useTranslation();
  return (
    <Fold title={title} defaultOpen={value.input_enabled || value.output_enabled}>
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
        {(value.input_enabled || value.output_enabled) &&
          MODALITIES.map((modality) => (
            <fieldset key={modality} className="nb-price-fields-section">
              <legend>{t(modalityNameKeys[modality])}</legend>
              <Toggle
                disabled={disabled}
                label={t('common.modalityPricing.configure')}
                description={t('common.modalityPricing.configureHelp')}
                checked={value[modality] !== undefined}
                onChange={(enabled) => onChange(configureModality(value, modality, enabled))}
              />
              {value[modality] && (
                <Fields>
                  {(Object.keys(value[modality]) as (keyof TokenPrices)[])
                    .filter((field) =>
                      field === 'output' ? value.output_enabled : value.input_enabled,
                    )
                    .map((field) => (
                      <Field size="short" key={field} label={t(modalityRateKeys[field])}>
                        {(props) => (
                          <input
                            {...props}
                            inputMode="decimal"
                            value={value[modality]![field]}
                            onChange={(e) =>
                              onChange({
                                ...value,
                                [modality]: { ...value[modality], [field]: e.target.value },
                              })
                            }
                          />
                        )}
                      </Field>
                    ))}
                </Fields>
              )}
            </fieldset>
          ))}
      </div>
    </Fold>
  );
}
