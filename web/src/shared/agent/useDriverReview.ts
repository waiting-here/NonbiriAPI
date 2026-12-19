import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { driverNumberLabels, type DriverSource } from './driverNumbers';
import { mergeDriverSettings, type DriverInput } from './driverRevision';
import type { SettingChoice } from './settingsRevision';

const labels: Record<string, string> = {
  ...driverNumberLabels,
  name: 'common.agent.drivers.name',
  driver_source: 'common.agent.driverSourceReview',
  provider: 'common.agent.drivers.provider',
  base_url: 'common.connections.entryURL',
  model: 'common.connections.model',
  output_token_parameter: 'common.agent.tokenParameter',
  extra_parameters: 'common.agent.extraParameters',
};

export function useDriverReview<T extends DriverSource>(base: T, draft: T, input: DriverInput) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<string[]>([]);
  const [read, setRead] = useState(false);
  const changes = pending.length
    ? mergeDriverSettings(base, draft, base, input, pending, input.name?.before).conflicts
    : [];
  const merge = (saved: T, savedName?: string, choice?: SettingChoice) => {
    const result = mergeDriverSettings(base, draft, saved, input, pending, savedName, choice);
    setPending(result.conflicts.map((item) => item.id));
    setRead(true);
    return result;
  };
  const label = (id: string) => t(labels[id]);
  const source = (value: unknown) =>
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .map(
        ([key, item]) =>
          label(key) + ' · ' + (item === '' ? t('common.keyLimits.blank') : String(item)),
      )
      .join('\n');
  return {
    merge,
    fields: {
      label,
      changes: changes.map((change) =>
        change.id === 'driver_source'
          ? { ...change, mine: source(change.mine), saved: source(change.saved) }
          : change,
      ),
    },
    blocked: changes.length > 0,
    compared: read && !changes.length,
    reset: () => {
      setPending([]);
      setRead(false);
    },
  };
}
