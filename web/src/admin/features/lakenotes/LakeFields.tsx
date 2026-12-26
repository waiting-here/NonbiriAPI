import { formatCount } from '@shared/utils/formatNumber';
import { Money } from '../games/Review';
import { Field, Fields, Toggle } from '@shared/components/ui';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import type { GamesConfig } from '../operations/economy';
import { ButtonLink } from '../operations/ButtonLink';
import {
  directions,
  directionUnits,
  naturalToUnits,
  unitsToNatural,
  type LakeSettings,
  type Direction,
} from '@shared/lakenotes/api';
import { useGameAdminText } from '../games/copy';
import { useLakeAdminCopy } from './copy';
import './periods.css';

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
      <p className="nb-muted nb-small">
        {text(
          '游戏免费。按兑换方向填写每份扣除和获得的数量。每日上限按扣除的币种计算，留空不限，填 0 暂停该方向。',
          'The game is free. Set what each lot costs and pays. Daily limits use the currency paid. Leave blank for unlimited exchanges or enter 0 to pause a direction.',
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
            <section className="lake-exchange-setting" key={d} aria-labelledby={'lake-' + d}>
              <div className="lake-period-heading">
                <h3 id={'lake-' + d}>{lakeText(d)}</h3>
                <Toggle
                  disabled={disabled}
                  label={
                    <>
                      {lakeText('enabled')}
                      <span className="nb-sr"> {lakeText(d)}</span>
                    </>
                  }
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
                      <NumberEntry
                        {...props}
                        inputMode={pair[i] === 'coins' ? 'numeric' : 'decimal'}
                        name={'lakenotes.' + d + '.' + field}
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
                >
                  {(props) => (
                    <NumberEntry
                      {...props}
                      inputMode={pair[0] === 'coins' ? 'numeric' : 'decimal'}
                      placeholder={lakeText('unlimited')}
                      name={'lakenotes.' + d + '.daily_source_limit'}
                      value={value.daily_source_limit ?? ''}
                      onChange={(e) => change('daily_source_limit', e.target.value)}
                    />
                  )}
                </Field>
              </Fields>
              <LimitPreview direction={d} value={value} />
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
function LimitPreview({
  direction,
  value,
}: {
  direction: Direction;
  value: LakeSettings['exchanges'][Direction];
}) {
  const text = useGameAdminText();
  const { t: lakeText } = useLakeAdminCopy();
  const [source, target] = directionUnits[direction];
  if (!value.enabled)
    return <p>{text('兑换关闭，保留汇率。', 'Closed. The rate will be kept.')}</p>;
  if (!value.daily_source_limit)
    return <p>{text('每人每日不限份数。', 'No daily limit per player.')}</p>;
  if (value.daily_source_limit === '0')
    return (
      <p>{text('每日上限为 0，暂停新兑换。', 'The limit is zero. New exchanges are paused.')}</p>
    );
  let count: bigint, total: string;
  try {
    count =
      BigInt(naturalToUnits(value.daily_source_limit, source, true)) /
      BigInt(naturalToUnits(value.source_amount, source));
    total = unitsToNatural(
      String(count * BigInt(naturalToUnits(value.target_amount, target))),
      target,
    );
  } catch {
    return null;
  }
  if (count === 0n)
    return (
      <p>
        {text(
          '上限不足一份，用户无法兑换。',
          'The limit is below one lot. No exchanges are possible.',
        )}
      </p>
    );
  return (
    <p>
      {text('按此上限，每人每日最多 ', 'At this limit, each player can exchange up to ')}
      {formatCount(String(count)).display}
      {text(' 份，合计可得 ', ' lots a day for ')}
      {target === 'coins' ? (
        formatCount(total).display + ' ' + lakeText(target)
      ) : (
        <Money value={total} unit={lakeText(target)} />
      )}
    </p>
  );
}
