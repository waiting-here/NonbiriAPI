import { useId } from 'react';
import { Segmented } from './ui';
import { useTranslation } from 'react-i18next';
import { isTransportRule, transportRules, type TransportRule } from '@shared/transportRule';

const optionKeys = {
  passthrough: 'common.transportRule.options.passthrough',
  force_non_stream: 'common.transportRule.options.force_non_stream',
  force_stream: 'common.transportRule.options.force_stream',
} as const;
const helpKeys = {
  passthrough: 'common.transportRule.help.passthrough',
  force_non_stream: 'common.transportRule.help.force_non_stream',
  force_stream: 'common.transportRule.help.force_stream',
} as const;

export function TransportRuleField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: TransportRule) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="nb-field">
      <span className="nb-field__label">{t('common.transportRule.label')}</span>
      <Segmented
        label={t('common.transportRule.label')}
        value={value}
        disabled={disabled}
        describedBy={`${id}-help`}
        onChange={(rule) => {
          if (isTransportRule(rule)) onChange(rule);
        }}
        options={[
          ...(!isTransportRule(value) ? [{ value, label: value }] : []),
          ...transportRules.map((rule) => ({ value: rule, label: t(optionKeys[rule]) })),
        ]}
      />
      <small id={`${id}-help`} className="nb-field__help">
        {isTransportRule(value) ? t(helpKeys[value]) : null}
      </small>
    </div>
  );
}

export function TransportRuleSummary({ value }: { value: string }) {
  const { t } = useTranslation();
  return (
    <div>
      <dt>{t('common.transportRule.label')}</dt>
      <dd>{isTransportRule(value) ? t(optionKeys[value]) : value}</dd>
    </div>
  );
}
