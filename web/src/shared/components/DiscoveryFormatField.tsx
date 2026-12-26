import { useTranslation } from 'react-i18next';
import { DISCOVERY_FORMATS, type DiscoveryFormat } from '@shared/connections';
import { Field, WrappingSelect } from './ui';

export function DiscoveryFormatField({
  value,
  disabled,
  onChange,
}: {
  value: DiscoveryFormat;
  disabled: boolean;
  onChange: (format: DiscoveryFormat) => void;
}) {
  const { t } = useTranslation();
  return (
    <Field label={t('common.connections.listFormat')}>
      {(props) => (
        <WrappingSelect
          {...props}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as DiscoveryFormat)}
          options={DISCOVERY_FORMATS.map((format) => ({
            value: format,
            label: t(`common.connections.discoveryFormats.${format}`),
          }))}
        />
      )}
    </Field>
  );
}
