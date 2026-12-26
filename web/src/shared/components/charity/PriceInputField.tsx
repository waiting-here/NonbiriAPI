import type { Ref, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Button } from '../ui';
import { NumberEntry } from '../ui/NumberEntry';
import { validTokenReserveCredits, focusPriceInput } from './managementFields';
import { validContextThreshold, validPriceInput } from './priceDraft';

export function PriceInputField({
  label,
  value,
  kind = 'amount',
  size,
  scope,
  help,
  inputRef,
  onChange,
}: {
  label: string;
  value: string;
  kind?: 'amount' | 'threshold' | 'reserve';
  size?: 'short';
  scope?: string;
  help?: string;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const error = () => {
    if (kind === 'threshold')
      return validContextThreshold(value)
        ? undefined
        : t('common.operations.charity.validation.contextThreshold');
    if (kind === 'reserve')
      return validTokenReserveCredits(value || null)
        ? undefined
        : t('common.operations.charity.validation.tokenReserveCredits');
    if (validPriceInput(value)) return;
    const message = /^(0|[1-9][0-9]*)\.([0-9]{4,})?$/.test(value)
      ? t('common.workflow.priceDecimals')
      : t('common.operations.charity.validation.modelPrices');
    return scope ? (
      <>
        <strong>{scope}</strong>
        <br />
        {message}
      </>
    ) : (
      message
    );
  };
  return (
    <Field size={size} label={label} help={help} error={error()}>
      {(props) => (
        <NumberEntry
          {...props}
          ref={inputRef}
          data-price-field=""
          inputMode={kind === 'threshold' ? 'numeric' : 'decimal'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

export function PriceErrorLink({ root }: { root: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="secondary"
      type="button"
      onClick={() =>
        focusPriceInput(
          root.current?.querySelector<HTMLInputElement>(
            'input[data-price-field][aria-invalid="true"]',
          ),
        )
      }
    >
      {t('common.workflow.findPriceError')}
    </Button>
  );
}
