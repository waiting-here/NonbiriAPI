import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field } from '../ui';

interface BindingSelectionSearchProps {
  value: string;
  onChange: (next: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  noMatches: boolean;
  includeTargets?: boolean;
}

export function BindingSelectionSearch({
  value,
  onChange,
  inputRef,
  noMatches,
  includeTargets,
}: BindingSelectionSearchProps) {
  const { t } = useTranslation();
  return (
    <>
      <Field
        label={
          includeTargets
            ? t('common.bindingBatch.searchSelected')
            : t('common.workflow.searchSelected')
        }
      >
        {(props) => (
          <input
            {...props}
            type="search"
            placeholder={
              includeTargets
                ? t('common.bindingBatch.searchPlaceholder')
                : t('common.workflow.upstreamSearch')
            }
            ref={inputRef}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </Field>
      {noMatches ? (
        <p role="status" className="nb-stack nb-stack--xs">
          <strong>{t('common.bindingBatch.noSelectedMatches')}</strong>
          <span>{t('common.bindingBatch.noSelectedMatchesHelp')}</span>
        </p>
      ) : null}
      {value ? (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            onChange('');
            inputRef.current?.focus();
          }}
        >
          {t('common.bindingBatch.showSelected')}
        </Button>
      ) : null}
    </>
  );
}
