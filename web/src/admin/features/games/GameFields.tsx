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
          '坚持 90 秒、保有生命且达到 600 分即可通关。仅首次通关发放游戏积分；金额为 0 时免费或不发奖。',
          'Survive 90 seconds with 600 points to clear. Only the first clear awards game credits. Zero means free entry or no reward.',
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
  const field = (
    key: Exclude<keyof GamesConfig['bluewhale'], 'enabled'>,
    label: string,
    group?: string,
  ) => (
    <Field key={key} label={label} size="short">
      {(props) => (
        <Affix
          {...props}
          aria-label={group ? group + ' ' + label : label}
          name={'bluewhale.' + key}
          type="number"
          inputMode="decimal"
          min="0"
          step="0.001"
          unit={t('积分', 'credits')}
          value={draft.bluewhale[key]}
          onChange={(event) => {
            const value = event.target.value;
            edit((current) => ({ ...current, bluewhale: { ...current.bluewhale, [key]: value } }));
          }}
        />
      )}
    </Field>
  );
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
        <Fields>
          {field('price', t('每局门票', 'Entry per voyage'))}
          {field('bossrush_first_clear_reward', t('首领连战 · 首王击破', 'Boss rush · first boss'))}
          {field(
            'escort_first_clear_reward',
            t('护航救援 · 首次救援成功', 'Escort · first rescue'),
          )}
        </Fields>
        <p>
          {t(
            '首次护送至少一批抵港即可获得救援奖励。以下通用积分按每级首次达标发放。标准通关后续潜免门票，同一局可领取两份奖励。',
            'Deliver at least one group to earn the rescue reward. Each level below pays general credits once. Continuing into Endless costs no extra entry and can earn both rewards.',
          )}
        </p>
      </fieldset>
      {groups.map(([mode, name, goal]) => (
        <fieldset key={mode} className="nb-fieldset" disabled={disabled}>
          <legend>
            {name} · {goal}
          </legend>
          <Fields>
            {field(`${mode}_first_clear_reward`, t('A0 基础', 'A0 base'), name)}
            {field(`${mode}_first_clear_reward_a1`, t('A1～A3 每级', 'A1–A3 per level'), name)}
            {field(`${mode}_first_clear_reward_a4`, t('A4～A7 每级', 'A4–A7 per level'), name)}
            {field(`${mode}_first_clear_reward_a8`, t('A8～A10 每级', 'A8–A10 per level'), name)}
          </Fields>
        </fieldset>
      ))}
    </>
  );
}
