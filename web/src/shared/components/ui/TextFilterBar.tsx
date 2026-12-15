import type { ComponentProps, ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { exceedsCodePointLimit, validManagementSearch } from '@shared/utils/textLimits';
import { Field } from './Field';
import { FilterBar } from './FilterBar';

type Props = Omit<ComponentProps<typeof FilterBar>, 'search' | 'onSubmit'> & {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (query: string) => void;
  limit?: number;
  trim?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  children?: ReactNode;
};

/** Keep a pasted query intact. Native maxLength counts UTF-16 units and can submit a prefix. */
export function TextFilterBar({
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  limit = 128,
  trim = false,
  disabled,
  inputRef,
  children,
  ...filters
}: Props) {
  const { t } = useTranslation();
  const query = trim ? value.trim() : value;
  const error = validManagementSearch(query, limit)
    ? undefined
    : exceedsCodePointLimit(query, limit)
      ? t('common.searchTooLong', { limit })
      : t('common.searchCharacters');
  return (
    <FilterBar
      {...filters}
      submitDisabled={disabled || filters.submitDisabled || Boolean(error)}
      resetDisabled={disabled || filters.resetDisabled}
      onSubmit={() => onSubmit(query)}
      search={
        <>
          <Field label={label} error={error}>
            {(field) => (
              <input
                {...field}
                ref={inputRef}
                type="search"
                value={value}
                placeholder={placeholder}
                disabled={disabled}
                aria-invalid={Boolean(error)}
                onChange={(event) => onChange(event.target.value)}
              />
            )}
          </Field>
          {children}
        </>
      }
    />
  );
}
