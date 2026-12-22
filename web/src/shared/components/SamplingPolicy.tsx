import { useTranslation } from 'react-i18next';
import { OPTIONAL_SAMPLING_PARAMETERS } from '@shared/requestParameters';
import { Note, Toggle } from './ui';

function fields(locale: string) {
  return OPTIONAL_SAMPLING_PARAMETERS.join(locale.startsWith('zh') ? '、' : ', ');
}

export function SamplingPolicyField({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Toggle
      label={t('samplingPolicy.label')}
      description={
        <span className="nb-wrap-anywhere">
          {t('samplingPolicy.help', { names: fields(i18n.language) })}
        </span>
      }
      checked={checked}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

export function SamplingPolicySummary({
  enabled,
  types,
}: {
  enabled?: boolean;
  types: readonly string[];
}) {
  const { t } = useTranslation();
  if (!enabled || !types.some((type) => type === 'chat_completions' || type === 'responses'))
    return null;
  return <span className="nb-sub nb-wrap-anywhere">{t('samplingPolicy.summary')}</span>;
}

export function SamplingPolicyNotice({ enabled }: { enabled?: boolean }) {
  const { t, i18n } = useTranslation();
  if (enabled === undefined) return null;
  if (!enabled) return <p className="nb-small">{t('samplingPolicy.off')}</p>;
  return (
    <Note tone="info" title={t('samplingPolicy.summary')}>
      <span className="nb-wrap-anywhere">
        {t('samplingPolicy.caller', { names: fields(i18n.language) })}
      </span>
    </Note>
  );
}
