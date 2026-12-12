import { useTranslation } from 'react-i18next';
import { Field, Fields } from '@shared/components/ui';
import { PercentInput } from './PercentInput';
import { useGameAdminText } from './copy';

const keys = ['platform', 'welfare', 'thursday'] as const;
type Rates = Record<(typeof keys)[number], number>;

export function FeeFields({
  prefix,
  rates,
  onChange,
}: {
  prefix: string;
  rates: Rates;
  onChange: (next: Rates) => void;
}) {
  const { t } = useTranslation();
  const text = useGameAdminText();
  const total = keys.reduce((sum, key) => sum + rates[key], 0);
  return (
    <fieldset className="nb-fieldset">
      <legend>{text('抽成去向', 'Fee destinations')}</legend>
      <div className="admin-game-recap">
        {Number.isFinite(total) && (
          <strong>
            {text('合计 ', 'Total ')}
            {total / 100}%
          </strong>
        )}
        <span>{text('三项合计须低于 100%。', 'The total must be below 100%.')}</span>
      </div>
      <Fields>
        {keys.map((key) => (
          <Field size="short" key={key} label={t(`admin.games.rps.pumps.${key}`)}>
            {(props) => (
              <PercentInput
                {...props}
                name={prefix + '.' + key}
                unit="%"
                max="99.99"
                basisPoints={rates[key]}
                onBasisChange={(points) => onChange({ ...rates, [key]: points })}
              />
            )}
          </Field>
        ))}
      </Fields>
    </fieldset>
  );
}
