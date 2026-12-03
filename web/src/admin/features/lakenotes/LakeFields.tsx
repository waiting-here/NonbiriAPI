import { Field, Fields, Toggle } from '@shared/components/ui';
import type { GamesConfig } from '../operations/economy';
import { ButtonLink } from '../operations/ButtonLink';
import {
  directions,
  directionUnits,
  naturalToUnits,
  unitsToNatural,
  type LakeSettings,
} from '@shared/lakenotes/api';
import { useGameAdminText } from '../games/copy';
import { useLakeAdminCopy } from './copy';
import './periods.css';

export function lakeDraft(value: LakeSettings): LakeSettings {
  return {
    ...value,
    exchanges: Object.fromEntries(
      directions.map((d) => {
        const v = value.exchanges[d],
          pair = directionUnits[d];
        return [
          d,
          {
            ...v,
            source_amount: v.source_amount ? unitsToNatural(v.source_amount, pair[0]) : '',
            target_amount: v.target_amount ? unitsToNatural(v.target_amount, pair[1]) : '',
            daily_source_limit: v.daily_source_limit
              ? unitsToNatural(v.daily_source_limit, pair[0])
              : '',
          },
        ];
      }),
    ) as LakeSettings['exchanges'],
  };
}
export function lakeWire(value: LakeSettings): LakeSettings {
  return {
    ...value,
    exchanges: Object.fromEntries(
      directions.map((d) => {
        const v = value.exchanges[d],
          pair = directionUnits[d];
        const daily_source_limit = v.daily_source_limit
          ? naturalToUnits(v.daily_source_limit, pair[0], true)
          : '';
        if (!v.enabled && !v.source_amount && !v.target_amount)
          return [d, { ...v, daily_source_limit }];
        return [
          d,
          {
            ...v,
            source_amount: naturalToUnits(v.source_amount, pair[0]),
            target_amount: naturalToUnits(v.target_amount, pair[1]),
            daily_source_limit,
          },
        ];
      }),
    ) as LakeSettings['exchanges'],
  };
}
export function LakeFields({
  draft,
  edit,
  disabled,
}: {
  draft: GamesConfig;
  edit: (fn: (current: GamesConfig) => GamesConfig) => void;
  disabled: boolean;
}) {
  const text = useGameAdminText(),
    { t: lakeText } = useLakeAdminCopy();
  return (
    <fieldset className="lake-period-form" disabled={disabled}>
      <Toggle
        disabled={disabled}
        label={lakeText('enabled')}
        checked={draft.lakenotes.enabled}
        onChange={(enabled) => edit((c) => ({ ...c, lakenotes: { ...c.lakenotes, enabled } }))}
      />
      <p>
        {text(
          '免费游玩。每个兑换方向可分别开启；先填写每份扣除和获得的数量。',
          'Free to play. Enable each exchange direction independently and set the amounts paid and received per lot.',
        )}
      </p>
      <div className="lake-period-grid">
        {directions.map((d) => {
          const value = draft.lakenotes.exchanges[d],
            pair = directionUnits[d];
          const change = (
            field: 'enabled' | 'source_amount' | 'target_amount' | 'daily_source_limit',
            v: string | boolean,
          ) =>
            edit((c) => ({
              ...c,
              lakenotes: {
                ...c.lakenotes,
                exchanges: {
                  ...c.lakenotes.exchanges,
                  [d]: { ...c.lakenotes.exchanges[d], [field]: v },
                },
              },
            }));
          return (
            <section className="lake-exchange-setting" key={d}>
              <div className="lake-period-heading">
                <h3>{lakeText(d)}</h3>
                <Toggle
                  disabled={disabled}
                  label={lakeText('enabled')}
                  checked={value.enabled}
                  onChange={(enabled) => change('enabled', enabled)}
                />
              </div>
              <Fields>
                {(['source_amount', 'target_amount'] as const).map((field, i) => (
                  <Field
                    size="short"
                    key={field}
                    label={
                      <>
                        {lakeText(i === 0 ? 'source' : 'target')} · {lakeText(pair[i])}
                      </>
                    }
                  >
                    {(props) => (
                      <input
                        {...props}
                        inputMode={pair[i] === 'coins' ? 'numeric' : 'decimal'}
                        value={value[field]}
                        required={value.enabled}
                        onChange={(e) => change(field, e.target.value)}
                      />
                    )}
                  </Field>
                ))}
                <Field
                  size="short"
                  optional
                  label={
                    <>
                      {lakeText('dailySourceLimit')} · {lakeText(pair[0])}
                    </>
                  }
                  help={lakeText('dailySourceLimitHelp')}
                >
                  {(props) => (
                    <input
                      {...props}
                      inputMode={pair[0] === 'coins' ? 'numeric' : 'decimal'}
                      placeholder={lakeText('unlimited')}
                      value={value.daily_source_limit ?? ''}
                      onChange={(e) => change('daily_source_limit', e.target.value)}
                    />
                  )}
                </Field>
              </Fields>
            </section>
          );
        })}
      </div>
      <div className="nb-actions">
        <ButtonLink variant="secondary" size="sm" to="/games/lake-notes/periods">
          {text('查看历史活动期次', 'View past activity periods')}
        </ButtonLink>
      </div>
    </fieldset>
  );
}
