import { NumberEntry } from '@shared/components/ui/NumberEntry';
import { Field } from '@shared/components/ui/Field';
import { amountInput } from './policyDraft';

export function AmountInput({
  label,
  value,
  percent = false,
  onChange,
  zh,
}: {
  label: string;
  value: string;
  percent?: boolean;
  onChange: (value: string) => void;
  zh: boolean;
}) {
  const invalid = value !== '' && amountInput(value, percent) === null;
  const message = zh
    ? percent
      ? '请输入 0.01 到 100 的百分比，最多两位小数。'
      : '请输入非负积分，最多三位小数。'
    : percent
      ? 'Enter a percentage from 0.01 to 100 with at most two decimal places.'
      : 'Enter non-negative credits with at most three decimal places.';
  return (
    <Field label={label} error={invalid ? message : undefined}>
      {(field) => (
        <NumberEntry
          {...field}
          aria-label={label}
          unit={percent ? '%' : zh ? '积分' : 'credits'}
          inputMode="decimal"
          value={value}
          required
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}
