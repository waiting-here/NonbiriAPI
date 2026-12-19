import { useTranslation } from 'react-i18next';
import { PriceInputField } from './PriceInputField';
import { Fields } from '@shared/components/ui/Fields';
import { Toggle } from '@shared/components/ui/Toggle';
import { Fold } from '@shared/components/ui/Fold';
import type { CharityRole, TokenPrices } from '@shared/operations/charity';
import { tokenPriceCopyKey } from './managementFields';

import { contextPriceError, type PriceDraft } from './priceDraft';
import { ModalityPricingFields } from './ModalityPricingFields';
type ContextDraft = PriceDraft;

export function ContextPricingFields({
  value,
  disabled = false,
  role,
  onChange,
}: {
  disabled?: boolean;
  value: ContextDraft;
  role: CharityRole;
  onChange: (fields: Partial<ContextDraft>) => void;
}) {
  const { t } = useTranslation();
  return (
    <Fold
      title={t('common.operations.charity.context.settings')}
      summary={contextPriceError(value) ? t('common.workflow.checkPrices') : undefined}
      defaultOpen={value.longEnabled || value.penaltyEnabled}
    >
      <div className="nb-form">
        <p className="nb-sub">{t('common.operations.charity.context.help')}</p>
        {value.mode !== 'per_search_unit' && (
          <Toggle
            disabled={disabled}
            label={t('common.operations.charity.context.long')}
            description={t('common.operations.charity.context.longHelp')}
            checked={value.longEnabled}
            onChange={(longEnabled) => onChange({ longEnabled })}
          />
        )}
        {value.longEnabled && value.mode !== 'per_search_unit' && (
          <Fields>
            <PriceInputField
              size="short"
              label={t('common.operations.charity.context.longThreshold')}
              kind="threshold"
              value={value.longThreshold}
              onChange={(longThreshold) => onChange({ longThreshold })}
            />
            {value.mode === 'per_request' ? (
              <PriceInputField
                label={t('common.operations.charity.context.requestPrice')}
                value={value.longRequest}
                onChange={(longRequest) => onChange({ longRequest })}
              />
            ) : (
              (Object.keys(value.longPrices) as (keyof TokenPrices)[]).map((field) => (
                <PriceInputField
                  key={field}
                  label={t('common.workflow.longPriceField', {
                    field: t(tokenPriceCopyKey(role, 'userPrices', field)),
                  })}
                  value={value.longPrices[field]}
                  onChange={(price) =>
                    onChange({ longPrices: { ...value.longPrices, [field]: price } })
                  }
                />
              ))
            )}
          </Fields>
        )}
        {value.longEnabled && value.mode !== 'per_search_unit' && (
          <>
            <Toggle
              disabled={disabled}
              label={t('common.modalityPricing.longReward')}
              description={t('common.modalityPricing.longRewardHelp')}
              checked={value.longDonorOverride}
              onChange={(longDonorOverride) => onChange({ longDonorOverride })}
            />
            {value.longDonorOverride &&
              (value.mode === 'per_request' ? (
                <PriceInputField
                  label={t('common.modalityPricing.longRequestReward')}
                  value={value.longDonorRequest}
                  onChange={(longDonorRequest) => onChange({ longDonorRequest })}
                />
              ) : (
                <Fields>
                  {(Object.keys(value.longDonorRewards) as (keyof TokenPrices)[]).map((field) => (
                    <PriceInputField
                      key={field}
                      label={t(tokenPriceCopyKey(role, 'donorRewards', field))}
                      value={value.longDonorRewards[field]}
                      onChange={(price) =>
                        onChange({
                          longDonorRewards: { ...value.longDonorRewards, [field]: price },
                        })
                      }
                    />
                  ))}
                </Fields>
              ))}
            {value.mode === 'per_token' && (
              <>
                <ModalityPricingFields
                  disabled={disabled}
                  title={t('common.modalityPricing.longUser')}
                  value={value.longUserModalities}
                  onChange={(longUserModalities) => onChange({ longUserModalities })}
                />
                <Toggle
                  disabled={disabled}
                  label={t('common.modalityPricing.longDonorOverride')}
                  description={t('common.modalityPricing.longDonorHelp')}
                  checked={value.longDonorModalitiesEnabled}
                  onChange={(longDonorModalitiesEnabled) =>
                    onChange({ longDonorModalitiesEnabled })
                  }
                />
                {value.longDonorModalitiesEnabled && (
                  <ModalityPricingFields
                    disabled={disabled}
                    title={t('common.modalityPricing.longDonor')}
                    value={value.longDonorModalities}
                    onChange={(longDonorModalities) => onChange({ longDonorModalities })}
                  />
                )}
              </>
            )}
          </>
        )}
        <Toggle
          disabled={disabled}
          label={t('common.operations.charity.context.penalty')}
          description={t('common.operations.charity.context.penaltyHelp')}
          checked={value.penaltyEnabled}
          onChange={(penaltyEnabled) => onChange({ penaltyEnabled })}
        />
        {value.penaltyEnabled && (
          <Fields>
            <PriceInputField
              size="short"
              label={t('common.operations.charity.context.penaltyThreshold')}
              kind="threshold"
              value={value.penaltyThreshold}
              onChange={(penaltyThreshold) => onChange({ penaltyThreshold })}
            />
            <PriceInputField
              label={t('common.operations.charity.context.fine')}
              value={value.penaltyFine}
              onChange={(penaltyFine) => onChange({ penaltyFine })}
            />
          </Fields>
        )}
      </div>
    </Fold>
  );
}
