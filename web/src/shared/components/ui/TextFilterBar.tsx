import type { ComponentProps, ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import {
  exceedsSearchLimit,
  validManagementSearch,
  type SearchLimit,
} from '@shared/utils/textLimits';
import { Field } from './Field';
import { FilterBar } from './FilterBar';

type Props = Omit<ComponentProps<typeof FilterBar>, 'search' | 'onSubmit'> & {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (query: string) => void;
  searchError?: ReactNode;
  limit?: SearchLimit;
  trim?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  children?: ReactNode;
};

export function RepeatedFilterError({ onClear }: { onClear: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      {t('common.repeatedFilter')}{' '}
      <button type="button" className="nb-btn nb-btn--ghost nb-btn--sm" onClick={onClear}>
        {t('common.clearSingleFilter')}
      </button>
    </>
  );
}

/** Keep a pasted query intact. Native maxLength counts UTF-16 units and can submit a prefix. */
export function TextFilterBar({
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  searchError,
  limit = 128,
  trim = false,
  disabled,
  inputRef,
  children,
  ...filters
}: Props) {
  const { t } = useTranslation();
  const query = trim ? value.trim() : value;
  const error =
    searchError ??
    (validManagementSearch(query, limit)
      ? undefined
      : exceedsSearchLimit(query, limit)
        ? typeof limit === 'number'
          ? t('common.searchTooLong', { limit })
          : t('common.searchTooManyBytes', { limit: limit.bytes })
        : t('common.searchCharacters'));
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
