import { useTranslation } from 'react-i18next';
import { KEY_STATES, type KeyStateFilter as KeyState } from '@shared/operations/keyState';
import { Field, WrappingSelect } from '../ui';

const stateKeys = {
  available: 'common.operations.charity.charityState.available',
  disabled: 'common.operations.charity.charityState.disabled',
  suspended: 'common.operations.charity.charityState.suspended',
  exhausted: 'common.operations.charity.charityState.exhausted',
  rate_limited: 'common.operations.charity.charityState.rate_limited',
  pending: 'common.operations.charity.charityState.pending',
  expired: 'common.operations.charity.charityState.expired',
  ended: 'common.operations.charity.charityState.ended',
  all: 'common.all',
} as const;

export function KeyStateFilter({
  value,
  onChange,
  disabled,
}: {
  value: KeyState | null;
  onChange: (value: KeyState) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Field
      label={t('common.workflow.keyState')}
      error={value === null ? t('common.invalidFilterChoice') : undefined}
    >
      {(props) => (
        <WrappingSelect
          {...props}
          value={value ?? 'invalid'}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as KeyState)}
          options={[
            ...(value === null
              ? [{ value: 'invalid', label: t('common.chooseFilter'), disabled: true }]
              : []),
            ...KEY_STATES.map((state) => ({ value: state, label: t(stateKeys[state]) })),
          ]}
        />
      )}
    </Field>
  );
}
