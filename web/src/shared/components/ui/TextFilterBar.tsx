import type { ComponentProps, ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchError } from '@shared/operations/useSearchError';
import type { SearchLimit } from '@shared/utils/textLimits';
import { Field } from './Field';
import { FilterBar } from './FilterBar';

type Props = Omit<ComponentProps<typeof FilterBar>, 'search' | 'onSubmit'> & {
  label: ReactNode;
  placeholder?: string;
  searchHelp?: ReactNode;
  value: string;
  appliedValue: string;
  otherFiltersChanged?: boolean;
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
  searchHelp,
  value,
  appliedValue,
  otherFiltersChanged = false,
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
  const inputError = useSearchError(query, limit);
  const error = searchError ?? inputError;
  const changed = otherFiltersChanged || query !== appliedValue;
  return (
    <FilterBar
      {...filters}
      footer={
        <>
          {changed && !error && !disabled && !filters.submitDisabled && (
            <p className="nb-small" role="status">
              {t('common.searchNotApplied')}
            </p>
          )}
          {filters.footer}
        </>
      }
      submitDisabled={disabled || filters.submitDisabled || Boolean(error)}
      resetDisabled={disabled || filters.resetDisabled}
      onSubmit={() => onSubmit(query)}
      search={
        <>
          <Field label={label} help={searchHelp} error={error}>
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
