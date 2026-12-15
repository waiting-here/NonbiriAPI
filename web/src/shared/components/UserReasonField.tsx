import { useTranslation } from 'react-i18next';
import type { Ref } from 'react';
import { managementReason } from '@shared/utils/textLimits';
import { Field } from './ui/Field';

export function UserReasonField({
  label,
  help,
  value,
  disabled,
  onChange,
  inputRef,
}: {
  label: string;
  help?: string;
  value: string;
  disabled?: boolean;
  onChange: (text: string) => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const { t } = useTranslation();
  const invalid = value !== '' && managementReason(value) === null;
  return (
    <Field
      label={label}
      size="long"
      help={invalid ? undefined : help}
      error={invalid ? t('management.users.reasonInvalid') : undefined}
    >
      {(field) => (
        <textarea
          {...field}
          ref={inputRef}
          required
          rows={2}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}
