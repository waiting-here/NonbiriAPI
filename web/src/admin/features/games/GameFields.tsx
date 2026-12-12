import { PercentInput } from './PercentInput';
import { useTranslation } from 'react-i18next';
import { Affix, Field, Fields, Fold, Toggle } from '@shared/components/ui';
import type { GamesConfig, RPSModeConfig } from '../operations/economy';
import { useGameAdminText } from './copy';

type Props = {
  draft: GamesConfig;
  disabled: boolean;
  edit: (change: (current: GamesConfig) => GamesConfig) => void;
};
const numeric = (value: number) => (Number.isNaN(value) ? '' : value);
const numberFromInput = (value: string) => (value === '' ? Number.NaN : Number(value));
const pumps = ['platform', 'welfare', 'thursday'] as const;

export function FishingFields({ draft, disabled, edit }: Props) {
  const { t } = useTranslation();
  const text = useGameAdminText();
  const value = draft.fishing;
  const update = (patch: Partial<typeof value>) =>
    edit((current) => ({ ...current, fishing: { ...current.fishing, ...patch } }));
  return (
    <>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <legend>{text('鱼饵价格', 'Bait prices')}</legend>
        <Fields>
          {(['worm', 'lure', 'premium'] as const).map((bait) => (
            <Field size="short" key={bait} label={t(`admin.games.${bait}`)}>
              {(props) => (
                <Affix
                  {...props}
                  unit={text('积分', 'credits')}
                  type="number"
                  inputMode="decimal"
                  min="0.001"
                  max="9000000000000"
                  step="0.001"
                  value={value.bait_prices[bait]}
                  name={`fishing.bait_prices.${bait}`}
                  onChange={(event) =>
                    update({ bait_prices: { ...value.bait_prices, [bait]: event.target.value } })
                  }
                />
              )}
            </Field>
          ))}
        </Fields>
      </fieldset>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <legend>{text('返还率与特别鱼种', 'Returns and special fish')}</legend>
        <p className="nb-fieldset__hint">
          {text(
            '长期平均每投入 100 积分返还多少。',
            'Average return for every 100 credits spent over time.',
          )}
        </p>
        <Fields>
          {(['standard', 'premium'] as const).map((mode) => (
            <Field
              size="short"
              key={mode}
              label={t(mode === 'standard' ? 'admin.games.standardRTP' : 'admin.games.premiumRTP')}
            >
              {(props) => (
                <Affix
                  {...props}
                  unit="%"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  value={numeric(value.rtp_percent[mode])}
                  name={`fishing.rtp_percent.${mode}`}
                  onChange={(event) =>
                    update({
                      rtp_percent: {
                        ...value.rtp_percent,
                        [mode]: numberFromInput(event.target.value),
                      },
                    })
                  }
                />
              )}
            </Field>
          ))}
          <Field
            size="short"
            label={text('蓝色大肥鱼概率', 'Blue-fish probability')}
            help={text(
              '传奇鱼的彩蛋概率；与奶蟹互斥，合计不超过 100%，奖励不变。',
              'Legendary catch chance, mutually exclusive with milk crab. Combined maximum 100%; rewards stay the same.',
            )}
          >
            {(props) => (
              <PercentInput
                {...props}
                unit="%"
                max="100"
                basisPoints={value.blue_fish_chance_bps}
                name="fishing.blue_fish_chance_bps"
                onBasisChange={(points) => update({ blue_fish_chance_bps: points })}
              />
            )}
          </Field>
          <Field size="short" label={text('奶蟹概率', 'Milk-crab probability')}>
            {(props) => (
              <PercentInput
                {...props}
                unit="%"
                max="100"
                basisPoints={value.milk_crab_chance_bps}
                name="fishing.milk_crab_chance_bps"
                onBasisChange={(points) => update({ milk_crab_chance_bps: points })}
              />
            )}
          </Field>
        </Fields>
      </fieldset>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <legend>{text('抽成去向', 'Fee destinations')}</legend>
        <p className="nb-fieldset__hint">
          {text('三项合计须小于 100%。', 'The total must be below 100%.')}
        </p>
        <Fields>
          {pumps.map((pump) => (
            <Field size="short" key={pump} label={t(`admin.games.rps.pumps.${pump}`)}>
              {(props) => (
                <PercentInput
                  {...props}
                  unit="%"
                  max="99.99"
                  basisPoints={value.rake_bp[pump]}
                  name={`fishing.rake_bp.${pump}`}
                  onBasisChange={(points) =>
                    update({ rake_bp: { ...value.rake_bp, [pump]: points } })
                  }
                />
              )}
            </Field>
          ))}
        </Fields>
      </fieldset>
      <Fold plain title={text('宝物倍率', 'Treasure multipliers')}>
        <p className="nb-field__help">
          {text(
            '抽中宝物时，扣费前奖励等于本次鱼饵价格乘以倍率。',
            'A treasure pays the bait price multiplied by this value, before fees.',
          )}
        </p>
        <Fields>
          {(['bottle', 'clover', 'shell'] as const).map((treasure) => (
            <Field size="short" key={treasure} label={t(`admin.games.${treasure}`)}>
              {(props) => (
                <Affix
                  {...props}
                  unit={text('倍', '×')}
                  type="number"
                  min="0"
                  max="1000000"
                  step="1"
                  disabled={disabled}
                  value={numeric(value.treasure_multipliers[treasure])}
                  name={`fishing.treasure_multipliers.${treasure}`}
                  onChange={(event) =>
                    update({
                      treasure_multipliers: {
                        ...value.treasure_multipliers,
                        [treasure]: numberFromInput(event.target.value),
                      },
                    })
                  }
                />
              )}
            </Field>
          ))}
        </Fields>
      </Fold>
    </>
  );
}

export function LinklinkFields({ draft, disabled, edit }: Props) {
  const { t } = useTranslation();
  const text = useGameAdminText();
  return (
    <>
      {(['6x8', '8x8', '10x10'] as const).map((spec) => {
        const value = draft.linklink.specs[spec];
        const update = (patch: Partial<typeof value>) =>
          edit((current) => ({
            ...current,
            linklink: {
              ...current.linklink,
              specs: {
                ...current.linklink.specs,
                [spec]: { ...current.linklink.specs[spec], ...patch },
              },
            },
          }));
        return (
          <fieldset key={spec} className="nb-fieldset admin-game-mode" disabled={disabled}>
            <legend>{t(`admin.games.linklink.specs.${spec}`)}</legend>
            <Toggle
              label={t('admin.games.linklink.specEnabled', {
                spec: t(`admin.games.linklink.specs.${spec}`),
              })}
              checked={value.enabled}
              disabled={disabled}
              onChange={(enabled) => update({ enabled })}
            />
            <Field size="short" label={text('入场价格', 'Entry price')}>
              {(props) => (
                <Affix
                  {...props}
                  unit={text('积分', 'credits')}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="9000000000000"
                  step="0.001"
                  value={value.price}
                  name={`linklink.${spec}.price`}
                  onChange={(event) => update({ price: event.target.value })}
                />
              )}
            </Field>
          </fieldset>
        );
      })}
    </>
  );
}

export function RPSFields({ draft, disabled, edit }: Props) {
  const { t } = useTranslation();
  const text = useGameAdminText();
  return (
    <>
      {(['quick', 'standard', 'deathmatch'] as const).map((mode) => {
        const value = draft.rps.modes[mode];
        const update = (patch: Partial<RPSModeConfig>) =>
          edit((current) => ({
            ...current,
            rps: {
              ...current.rps,
              modes: { ...current.rps.modes, [mode]: { ...current.rps.modes[mode], ...patch } },
            },
          }));
        return (
          <fieldset key={mode} className="nb-fieldset admin-game-mode" disabled={disabled}>
            <legend>{t(`admin.games.rps.modes.${mode}`)}</legend>
            <Toggle
              label={t('admin.games.rps.modeEnabled', { mode: t(`admin.games.rps.modes.${mode}`) })}
              checked={value.enabled}
              disabled={disabled}
              onChange={(enabled) => update({ enabled })}
            />
            <Field
              size="short"
              label={t('admin.games.rps.base', { mode: t(`admin.games.rps.modes.${mode}`) })}
            >
              {(props) => (
                <Affix
                  {...props}
                  unit={text('积分', 'credits')}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="9000000000000"
                  step="0.001"
                  value={value.base}
                  name={`rps.${mode}.base`}
                  onChange={(event) => update({ base: event.target.value })}
                />
              )}
            </Field>
            <fieldset className="nb-fieldset">
              <legend>{text('抽成去向', 'Fee destinations')}</legend>
              <p className="nb-fieldset__hint">
                {text('三项合计须小于 100%。', 'The total must be below 100%.')}
              </p>
              <Fields>
                {pumps.map((pump) => (
                  <Field size="short" key={pump} label={t(`admin.games.rps.pumps.${pump}`)}>
                    {(props) => (
                      <PercentInput
                        {...props}
                        unit="%"
                        max="99.99"
                        basisPoints={value.pumps_bp[pump]}
                        name={`rps.${mode}.pumps_bp.${pump}`}
                        onBasisChange={(points) =>
                          update({
                            pumps_bp: { ...value.pumps_bp, [pump]: points },
                          })
                        }
                      />
                    )}
                  </Field>
                ))}
              </Fields>
            </fieldset>
            <Fields>
              {(
                ['queue_seconds', 'gesture_seconds', 'dealer_seconds', 'follower_seconds'] as const
              ).map((field) => {
                const labels = {
                  queue_seconds: 'queue',
                  gesture_seconds: 'gesture',
                  dealer_seconds: 'dealerRaise',
                  follower_seconds: 'followers',
                };
                const deadlineKey = {
                  queue_seconds: 'queue',
                  gesture_seconds: 'gesture',
                  dealer_seconds: 'dealer',
                  follower_seconds: 'follower',
                };
                const bounds =
                  field === 'queue_seconds'
                    ? [30, 120]
                    : field === 'gesture_seconds'
                      ? [5, 20]
                      : [5, 15];
                return (
                  <Field
                    size="short"
                    key={labels[field]}
                    label={t(`admin.games.rps.deadlines.${deadlineKey[field]}`)}
                  >
                    {(props) => (
                      <Affix
                        {...props}
                        unit={text('秒', 'seconds')}
                        type="number"
                        min={bounds[0]}
                        max={bounds[1]}
                        step="1"
                        value={numeric(value[field])}
                        name={`rps.${mode}.${field}`}
                        onChange={(event) =>
                          update({ [field]: numberFromInput(event.target.value) })
                        }
                      />
                    )}
                  </Field>
                );
              })}
            </Fields>
          </fieldset>
        );
      })}
    </>
  );
}

export function CatchFields({ draft, disabled, edit }: Props) {
  const t = useGameAdminText();
  return (
    <fieldset className="nb-fieldset" disabled={disabled}>
      <legend>{t('门票与首次通关', 'Entry and first clear')}</legend>
      <p>
        {t(
          '撑完 90 秒，至少剩 1 点耐心并拿到 600 分即可通关。门票填 0 表示免费，首通奖励填 0 表示不发游戏积分。以后再通关都不发奖。',
          'Clear with 600 points and at least 1 health after 90 seconds. Set entry to 0 for free play or the first-clear award to 0 for no payout. Later clears never pay credits.',
        )}
      </p>
      <Fields>
        {(['price', 'first_clear_reward'] as const).map((key) => (
          <Field
            size="short"
            key={key}
            label={
              key === 'price'
                ? t('门票积分', 'Entry credits')
                : t('首通游戏积分', 'First-clear game credits')
            }
          >
            {(props) => (
              <Affix
                {...props}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.001"
                unit={t('积分', 'credits')}
                value={draft.steadycatch[key]}
                onChange={(event) =>
                  edit((current) => ({
                    ...current,
                    steadycatch: { ...current.steadycatch, [key]: event.target.value },
                  }))
                }
              />
            )}
          </Field>
        ))}
      </Fields>
    </fieldset>
  );
}

export function BluewhaleFields({ draft, disabled, edit }: Props) {
  const t = useGameAdminText();
  type Amount = Exclude<keyof GamesConfig['bluewhale'], 'enabled'>;
  const amount = (key: Amount) => ({
    name: 'bluewhale.' + key,
    type: 'number',
    inputMode: 'decimal' as const,
    min: '0',
    step: '0.001',
    value: draft.bluewhale[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      edit((current) => ({ ...current, bluewhale: { ...current.bluewhale, [key]: value } }));
    },
  });
  const field = (key: Amount, label: string) => (
    <Field key={key} label={label}>
      {(props) => <Affix {...props} {...amount(key)} unit={t('积分', 'credits')} />}
    </Field>
  );
  const levels = [
    ['', 'A0'],
    ['_a1', t('A1～A3', 'A1–A3')],
    ['_a4', t('A4～A7', 'A4–A7')],
    ['_a8', t('A8～A10', 'A8–A10')],
    ['_a11', t('A11～A13', 'A11–A13')],
    ['_a14', t('A14～A16', 'A14–A16')],
    ['_a17', t('A17～A20', 'A17–A20')],
  ] as const;
  const groups = [
    ['express', t('急速航次', 'Express'), t('通关第一班', 'Clear the first watch')],
    ['voyage', t('标准航次', 'Standard'), t('通关第四班', 'Clear the fourth watch')],
    [
      'endless',
      t('无尽深潜', 'Endless'),
      t('击破第五班全部精英', 'Defeat every elite in the fifth watch'),
    ],
  ] as const;
  return (
    <>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <legend>{t('门票与单次奖励', 'Entry and one-time rewards')}</legend>
        <Fields className="whale-entry">
          {field('price', t('每局门票', 'Entry per voyage'))}
          {field('bossrush_first_clear_reward', t('首领连战 · 首王击破', 'Boss rush · first boss'))}
          {field(
            'escort_first_clear_reward',
            t('护航救援 · 首次救援成功', 'Escort · first rescue'),
          )}
        </Fields>
        <p className="nb-fieldset__hint">
          {t(
            '护航至少一批抵港即可获奖。标准通关后可免费续潜，同一局也能领取无尽奖励。',
            'Escort at least one group to port. After a Standard clear, continue into Endless for free and earn both rewards in one run.',
          )}
        </p>
      </fieldset>
      <fieldset className="nb-fieldset whale-rewards" disabled={disabled}>
        <legend>
          {t('每级首次达标 · 通用积分', 'First clear at each level · general credits')}
        </legend>
        <div className="whale-rewards__grid">
          {groups.map(([mode, name, goal]) => (
            <div className="whale-rewards__mode" key={mode} role="group" aria-label={name}>
              <div className="whale-rewards__goal">
                <strong>{name}</strong>
                <span>{goal}</span>
              </div>
              {levels.map(([suffix, level]) => (
                <label key={level}>
                  <span>{level}</span>
                  <input
                    className="nb-input"
                    aria-label={
                      name + ' ' + level + (suffix ? t(' 每级', ' per level') : t(' 基础', ' base'))
                    }
                    {...amount(`${mode}_first_clear_reward${suffix}`)}
                  />
                </label>
              ))}
            </div>
          ))}
        </div>
      </fieldset>
    </>
  );
}
