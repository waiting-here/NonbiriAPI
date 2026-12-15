import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from '@shared/components/ui';
import type { DriverSettings } from './api';
import { parseDriverNumbers, type DriverNumber, type NumberEdits } from './driverNumbers';

const label = {
  context_window: 'common.agent.contextWindow',
  max_output_tokens: 'common.agent.maxOutput',
  output_reserve_tokens: 'common.agent.drivers.outputReserve',
  timeout_seconds: 'common.agent.timeout',
  temperature: 'common.agent.temperature',
  top_p: 'common.agent.topP',
  concurrency: 'common.agent.concurrency',
} as const;

export function useDriverNumbers<T extends DriverSettings>(draft: T) {
  const { t } = useTranslation();
  const [edits, setEdits] = useState<NumberEdits>({});
  const { values, raw, errors, invalid } = parseDriverNumbers(draft, edits);
  const field = (name: DriverNumber, help?: string) => {
    const optional = name === 'temperature' || name === 'top_p';
    const issue = errors[name];
    return (
      <Field
        label={t(label[name])}
        size="short"
        optional={optional}
        help={help}
        error={
          issue && t(optional ? 'common.agent.decimalRange' : 'common.agent.integerRange', issue)
        }
      >
        {(props) => (
          <input
            {...props}
            type="text"
            inputMode={optional ? 'decimal' : 'numeric'}
            value={raw(name)}
            onChange={(event) => setEdits({ ...edits, [name]: event.target.value })}
          />
        )}
      </Field>
    );
  };
  const firstError = Object.keys(errors)[0] as DriverNumber | undefined;
  return {
    values,
    field,
    invalid,
    setEdits,
    summary: firstError && t('common.agent.checkNumber', { field: t(label[firstError]) }),
  };
}
