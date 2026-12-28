import { BreakableIdentifier } from '@shared/components/MessagesView';
import { Field, WrappingSelect } from '@shared/components/ui';
import { useTranslation } from 'react-i18next';

const options = ['max_tokens', 'max_completion_tokens'].map((value) => ({ value, label: value }));

export function OutputTokenParameterField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Field label={t('common.agent.tokenParameter')}>
      {(props) => (
        <WrappingSelect
          {...props}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          options={options}
          renderLabel={(label) => (
            <span>
              <BreakableIdentifier value={label} />
            </span>
          )}
        />
      )}
    </Field>
  );
}
