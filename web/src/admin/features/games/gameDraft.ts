import type { TFunction } from 'i18next';
import { blueWhaleAmountKeys } from '@shared/games/bluewhale';
import { directions, directionUnits, naturalToUnits } from '@shared/lakenotes/api';
import type { GamesConfig } from '../operations/economy';
import { validateDuelConfigurations } from './config';
import { fishingChanceValid } from './fishing';

type GameName = 'fishing' | 'linklink' | 'rps';
type RPSMode = 'quick' | 'standard' | 'deathmatch';
type RPSSeconds = 'queue_seconds' | 'gesture_seconds' | 'dealer_seconds' | 'follower_seconds';

const MAX_AMOUNT_MILLI = 9_000_000_000_000_000n;
const RPS_MODES: readonly RPSMode[] = ['quick', 'standard', 'deathmatch'];
export const GAME_LABEL_KEYS: Record<GameName, string> = {
  fishing: 'admin.games.sections.fishing',
  linklink: 'admin.games.sections.linklink',
  rps: 'admin.games.sections.rps',
};
const BAIT_LABEL_KEYS = {
  worm: 'admin.games.worm',
  lure: 'admin.games.lure',
  premium: 'admin.games.premium',
} as const;
const FISHING_RTP_LABEL_KEYS = {
  standard: 'admin.games.standardRTP',
  premium: 'admin.games.premiumRTP',
} as const;
const TREASURE_LABEL_KEYS = {
  bottle: 'admin.games.bottle',
  clover: 'admin.games.clover',
  shell: 'admin.games.shell',
} as const;
export const LINKLINK_SPEC_LABEL_KEYS: Record<string, string> = {
  '6x8': 'admin.games.linklink.specs.6x8',
  '8x8': 'admin.games.linklink.specs.8x8',
  '10x10': 'admin.games.linklink.specs.10x10',
};
export const RPS_MODE_LABEL_KEYS: Record<RPSMode, string> = {
  quick: 'admin.games.rps.modes.quick',
  standard: 'admin.games.rps.modes.standard',
  deathmatch: 'admin.games.rps.modes.deathmatch',
};
const RPS_PUMP_LABEL_KEYS = {
  platform: 'admin.games.rps.pumps.platform',
  welfare: 'admin.games.rps.pumps.welfare',
  thursday: 'admin.games.rps.pumps.thursday',
} as const;
const RPS_DEADLINE_LABEL_KEYS: Record<RPSSeconds, string> = {
  queue_seconds: 'admin.games.rps.deadlines.queue',
  gesture_seconds: 'admin.games.rps.deadlines.gesture',
  dealer_seconds: 'admin.games.rps.deadlines.dealer',
  follower_seconds: 'admin.games.rps.deadlines.follower',
};
export const RPS_PHASE_LABEL_KEYS: Record<string, string> = {
  gesture: 'admin.games.rps.phases.gesture',
  dealer_raise: 'admin.games.rps.phases.dealerRaise',
  followers: 'admin.games.rps.phases.followers',
  paid_pool_gesture: 'admin.games.rps.phases.paidPoolGesture',
  free_pool_gesture: 'admin.games.rps.phases.freePoolGesture',
  ultimate_gesture: 'admin.games.rps.phases.ultimateGesture',
  terminal_processing: 'admin.games.rps.phases.terminalProcessing',
};

export const enumLabel = (t: TFunction, labels: Readonly<Record<string, string>>, value: string) =>
  t(labels[value] ?? 'admin.games.enums.unknown', { value });

export function amountMilli(value: string): bigint | null {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  try {
    const result = BigInt(match[1]) * 1_000n + BigInt((match[2] ?? '').padEnd(3, '0') || '0');
    return result <= MAX_AMOUNT_MILLI ? result : null;
  } catch {
    return null;
  }
}

const validInteger = (value: number, minimum: number, maximum: number) =>
  Number.isSafeInteger(value) && value >= minimum && value <= maximum;

export type ConfigGame =
  | GameName
  | 'bidding'
  | 'likes'
  | 'blackjack'
  | 'gwent'
  | 'steadycatch'
  | 'bluewhale'
  | 'lakenotes';
export const moduleNames: readonly ConfigGame[] = [
  'fishing',
  'linklink',
  'rps',
  'bidding',
  'likes',
  'blackjack',
  'gwent',
  'steadycatch',
  'bluewhale',
  'lakenotes',
];

export const previousModulesKey = 'nonbiri.admin.games.previous-modules';
export type Modes = Partial<Record<ConfigGame, string[]>>;
export interface PauseReceipt {
  names: ConfigGame[];
  modes: Modes;
}

export function childSettings(
  draft: GamesConfig,
  name: ConfigGame,
): Record<string, { enabled: boolean }> {
  const game = draft[name];
  if ('specs' in game) return game.specs;
  if ('modes' in game) return game.modes;
  // Lake exchange directions stay configured while the game is closed.
  return {};
}

export function enabledModes(config: GamesConfig, name: ConfigGame) {
  return Object.entries(childSettings(config, name))
    .filter(([, item]) => item.enabled)
    .map(([key]) => key);
}

export function snapshotSwitches(config: GamesConfig): PauseReceipt {
  const names = moduleNames.filter((name) => config[name].enabled);
  return {
    names,
    modes: Object.fromEntries(names.map((name) => [name, enabledModes(config, name)])),
  };
}

export function readPause(config: GamesConfig, storageKey: string): PauseReceipt | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (
      !Array.isArray(saved?.names) ||
      typeof saved.revision !== 'string' ||
      !/^\d+$/.test(saved.revision) ||
      BigInt(saved.revision) > BigInt(config.revision)
    )
      return null;
    const names = moduleNames.filter((name) => saved.names.includes(name));
    const modes: Modes = {};
    for (const name of names) {
      const selected = saved.modes?.[name];
      if (Array.isArray(selected))
        modes[name] = Object.keys(childSettings(config, name)).filter((key) =>
          selected.includes(key),
        );
    }
    return names.length ? { names, modes } : null;
  } catch {
    return null;
  }
}

// LinkLink boards and duel modes require their parent to be open even in a full PATCH.
// Clear just those switches. Prices, limits and other editable data must survive the pause.
function setModule(config: GamesConfig, name: ConfigGame, enabled: boolean, restore?: string[]) {
  config[name].enabled = enabled;
  if (!enabled || restore) {
    for (const [key, value] of Object.entries(childSettings(config, name))) {
      value.enabled = enabled && !!restore?.includes(key);
    }
  }
}
export function toggleModule(
  config: GamesConfig,
  name: ConfigGame,
  enabled: boolean,
  restore?: string[],
) {
  const next = structuredClone(config);
  setModule(next, name, enabled, restore);
  return next;
}
export function pauseModules(config: GamesConfig) {
  const paused = structuredClone(config);
  paused.master_enabled = false;
  for (const name of moduleNames) setModule(paused, name, false);
  return paused;
}
export function applySwitches(config: GamesConfig, previous: PauseReceipt) {
  const next = structuredClone(config);
  next.master_enabled = true;
  for (const name of previous.names)
    if (!next[name].enabled) setModule(next, name, true, previous.modes[name]);
  return next;
}

type GameProblem = { game: ConfigGame | null; message: string; field?: string };

function validateGamesDraft(draft: GamesConfig, t: TFunction): GameProblem | null {
  let game: ConfigGame | null = null;
  let field: string | undefined;
  const invalid = (message: string): GameProblem => ({ game, message, field });
  if (
    !draft.master_enabled &&
    (draft.fishing.enabled || draft.linklink.enabled || draft.rps.enabled)
  )
    return invalid(t('admin.games.validation.masterRequired'));
  game = 'fishing';
  for (const bait of ['worm', 'lure', 'premium'] as const) {
    field = `fishing.bait_prices.${bait}`;
    const value = amountMilli(draft.fishing.bait_prices[bait]);
    if (value === null || value < 1n)
      return invalid(
        t('admin.games.validation.amountMinimum', {
          field: t(BAIT_LABEL_KEYS[bait]),
          minimum: '0.001',
        }),
      );
  }
  for (const mode of ['standard', 'premium'] as const) {
    field = `fishing.rtp_percent.${mode}`;
    if (!validInteger(draft.fishing.rtp_percent[mode], 0, 100))
      return invalid(
        t('admin.games.validation.integerRange', {
          field: t(FISHING_RTP_LABEL_KEYS[mode]),
          minimum: 0,
          maximum: 100,
        }),
      );
  }
  for (const pump of ['platform', 'welfare', 'thursday'] as const) {
    field = `fishing.rake_bp.${pump}`;
    if (!validInteger(draft.fishing.rake_bp[pump], 0, 9_999))
      return invalid(
        t('admin.games.validation.feeRange', {
          field: t('admin.games.fishingRake', { pump: t(RPS_PUMP_LABEL_KEYS[pump]) }),
        }),
      );
  }
  field = 'fishing.rake_bp.platform';
  if (
    draft.fishing.rake_bp.platform +
      draft.fishing.rake_bp.welfare +
      draft.fishing.rake_bp.thursday >=
    10_000
  )
    return invalid(
      t('admin.games.validation.totalCuts', {
        mode: t('admin.games.sections.fishing'),
        maximum: 100,
      }),
    );
  for (const treasure of ['bottle', 'clover', 'shell'] as const) {
    field = `fishing.treasure_multipliers.${treasure}`;
    if (!validInteger(draft.fishing.treasure_multipliers[treasure], 0, 1_000_000)) {
      return invalid(
        t('admin.games.validation.integerRange', {
          field: t(TREASURE_LABEL_KEYS[treasure]),
          minimum: 0,
          maximum: 1_000_000,
        }),
      );
    }
  }
  game = 'linklink';
  for (const spec of ['6x8', '8x8', '10x10'] as const) {
    field = `linklink.${spec}.price`;
    if (
      draft.linklink.specs[spec].enabled &&
      (!draft.linklink.enabled || amountMilli(draft.linklink.specs[spec].price) === 0n)
    )
      return invalid(t('admin.games.validation.specRequiresPrice', { spec }));
    if (amountMilli(draft.linklink.specs[spec].price) === null)
      return invalid(
        t('admin.games.validation.amountNonNegative', {
          field: enumLabel(t, LINKLINK_SPEC_LABEL_KEYS, spec),
        }),
      );
  }
  game = 'rps';
  for (const mode of RPS_MODES) {
    field = `rps.${mode}.base`;
    const value = draft.rps.modes[mode];
    if (value.enabled && (!draft.rps.enabled || amountMilli(value.base) === 0n))
      return invalid(
        t('admin.games.validation.modeRequiresStake', { mode: t(RPS_MODE_LABEL_KEYS[mode]) }),
      );
    if (amountMilli(value.base) === null)
      return invalid(
        t('admin.games.validation.amountNonNegative', {
          field: t('admin.games.rps.base', { mode: t(RPS_MODE_LABEL_KEYS[mode]) }),
        }),
      );
    for (const pump of ['platform', 'welfare', 'thursday'] as const) {
      field = `rps.${mode}.pumps_bp.${pump}`;
      if (!validInteger(value.pumps_bp[pump], 0, 9_999))
        return invalid(
          t('admin.games.validation.feeRange', {
            field: t('admin.games.rps.cut', {
              mode: t(RPS_MODE_LABEL_KEYS[mode]),
              pump: t(RPS_PUMP_LABEL_KEYS[pump]),
            }),
          }),
        );
    }
    field = `rps.${mode}.pumps_bp.platform`;
    if (value.pumps_bp.platform + value.pumps_bp.welfare + value.pumps_bp.thursday >= 10_000) {
      return invalid(
        t('admin.games.validation.totalCuts', {
          mode: t(RPS_MODE_LABEL_KEYS[mode]),
          maximum: 100,
        }),
      );
    }
    field = `rps.${mode}.queue_seconds`;
    if (!validInteger(value.queue_seconds, 30, 120))
      return invalid(
        t('admin.games.validation.integerRange', {
          field: t('admin.games.rps.deadline', {
            mode: t(RPS_MODE_LABEL_KEYS[mode]),
            deadline: t(RPS_DEADLINE_LABEL_KEYS.queue_seconds),
          }),
          minimum: 30,
          maximum: 120,
        }),
      );
    field = `rps.${mode}.gesture_seconds`;
    if (!validInteger(value.gesture_seconds, 5, 20))
      return invalid(
        t('admin.games.validation.integerRange', {
          field: t('admin.games.rps.deadline', {
            mode: t(RPS_MODE_LABEL_KEYS[mode]),
            deadline: t(RPS_DEADLINE_LABEL_KEYS.gesture_seconds),
          }),
          minimum: 5,
          maximum: 20,
        }),
      );
    field = `rps.${mode}.dealer_seconds`;
    if (!validInteger(value.dealer_seconds, 5, 15))
      return invalid(
        t('admin.games.validation.integerRange', {
          field: t('admin.games.rps.deadline', {
            mode: t(RPS_MODE_LABEL_KEYS[mode]),
            deadline: t(RPS_DEADLINE_LABEL_KEYS.dealer_seconds),
          }),
          minimum: 5,
          maximum: 15,
        }),
      );
    field = `rps.${mode}.follower_seconds`;
    if (!validInteger(value.follower_seconds, 5, 15))
      return invalid(
        t('admin.games.validation.integerRange', {
          field: t('admin.games.rps.deadline', {
            mode: t(RPS_MODE_LABEL_KEYS[mode]),
            deadline: t(RPS_DEADLINE_LABEL_KEYS.follower_seconds),
          }),
          minimum: 5,
          maximum: 15,
        }),
      );
  }
  return null;
}

export function canonicalGamesDraft(draft: GamesConfig): GamesConfig {
  const result = structuredClone(draft);
  const canonical = (value: string) => {
    const milli = amountMilli(value);
    if (milli === null) return value;
    return `${milli / 1000n}${milli % 1000n ? '.' + (milli % 1000n).toString().padStart(3, '0').replace(/0+$/, '') : ''}`;
  };
  for (const key of blueWhaleAmountKeys) result.bluewhale[key] = canonical(result.bluewhale[key]);
  result.steadycatch.price = canonical(result.steadycatch.price);
  result.steadycatch.first_clear_reward = canonical(result.steadycatch.first_clear_reward);
  for (const bait of ['worm', 'lure', 'premium'] as const)
    result.fishing.bait_prices[bait] = canonical(result.fishing.bait_prices[bait]);
  for (const spec of ['6x8', '8x8', '10x10'] as const)
    result.linklink.specs[spec].price = canonical(result.linklink.specs[spec].price);
  for (const mode of RPS_MODES)
    result.rps.modes[mode].base = canonical(result.rps.modes[mode].base);
  for (const game of ['bidding', 'likes', 'gwent'] as const) {
    const config = result[game];
    if (config)
      for (const mode of Object.values(config.modes)) mode.ticket = canonical(mode.ticket);
  }
  for (const field of ['min_stake', 'max_stake', 'stake_step', 'default_stake'] as const)
    result.blackjack[field] = canonical(result.blackjack[field]);
  result.blackjack.quick_stakes = result.blackjack.quick_stakes.map(canonical);
  for (const direction of directions) {
    const current = result.lakenotes.exchanges[direction];
    const [source, target] = directionUnits[direction];
    if (source !== 'coins') {
      current.source_amount = canonical(current.source_amount);
      if (current.daily_source_limit)
        current.daily_source_limit = canonical(current.daily_source_limit);
    }
    if (target !== 'coins') current.target_amount = canonical(current.target_amount);
  }
  return result;
}

type Text = (zh: string, en: string) => string;

export function validateDraft(draft: GamesConfig, t: TFunction, text: Text): GameProblem | null {
  const missingMaster = moduleNames.find((key) => draft[key].enabled && !draft.master_enabled);
  if (missingMaster)
    return { game: missingMaster, message: t('admin.games.validation.masterRequired') };
  for (const direction of directions) {
    const settings = draft.lakenotes.exchanges[direction];
    const [source, target] = directionUnits[direction];
    for (const key of ['source_amount', 'target_amount', 'daily_source_limit'] as const) {
      const limit = key === 'daily_source_limit';
      if (
        limit
          ? !settings[key]
          : !settings.enabled && !settings.source_amount && !settings.target_amount
      )
        continue;
      const unit = key === 'target_amount' ? target : source;
      try {
        naturalToUnits(settings[key] ?? '', unit, limit);
      } catch {
        const field = 'lakenotes.' + direction + '.' + key;
        const message = limit
          ? text(
              '每日扣除上限可留空或填 0。金币填整数，积分最多三位小数。',
              'A daily limit may be blank or zero. Use whole coins or credits with up to three decimal places.',
            )
          : text(
              '每份扣除和获得的数量须一起填写。金币填正整数，积分最多三位小数且须大于 0。',
              'Fill in both amounts per lot. Use positive whole coins or positive credits with up to three decimal places.',
            );
        return { game: 'lakenotes', field, message };
      }
    }
  }
  for (const game of ['bluewhale', 'steadycatch'] as const) {
    for (const [key, value] of Object.entries(draft[game])) {
      if (typeof value === 'string' && amountMilli(value) === null)
        return {
          game,
          field: game + '.' + key,
          message: text(
            '请输入 0–9,000,000,000,000 积分，最多三位小数。',
            'Enter 0–9,000,000,000,000 credits, up to three decimal places.',
          ),
        };
    }
  }
  const basic = validateGamesDraft(draft, t);
  if (basic) return basic;
  for (const game of ['bidding', 'likes', 'gwent'] as const) {
    const message = validateDuelConfigurations(
      { master_enabled: draft.master_enabled, [game]: draft[game] },
      text,
    );
    if (message) {
      const modes = Object.entries(draft[game].modes);
      for (const [mode, current] of modes) {
        if ((current.enabled && !draft[game].enabled) || !amountMilli(current.ticket))
          return { game, message, field: game + '.' + mode + '.ticket' };
        const rates = Object.entries(current.rake_bp);
        const invalid = rates.find(([, rate]) => !validInteger(rate, 0, 9999));
        if (invalid || rates.reduce((sum, [, rate]) => sum + rate, 0) >= 10000)
          return {
            game,
            message,
            field: game + '.' + mode + '.rake_bp.' + (invalid?.[0] ?? 'platform'),
          };
      }
      return { game, message };
    }
  }
  const blackjack = blackjackProblem(draft.blackjack, text);
  if (blackjack) return blackjack;
  return fishingChanceValid(draft.fishing.blue_fish_chance_bps) &&
    fishingChanceValid(draft.fishing.milk_crab_chance_bps) &&
    draft.fishing.blue_fish_chance_bps + draft.fishing.milk_crab_chance_bps <= 10_000
    ? null
    : {
        game: 'fishing',
        field: !fishingChanceValid(draft.fishing.milk_crab_chance_bps)
          ? 'fishing.milk_crab_chance_bps'
          : 'fishing.blue_fish_chance_bps',
        message: text(
          '蓝色大肥鱼和奶蟹的概率各为 0% 至 100%，最多两位小数，合计不超过 100%。',
          'Each blue-fish and milk-crab chance must be between 0% and 100%, with at most two decimal places and a combined maximum of 100%.',
        ),
      };
}

function blackjackProblem(value: GamesConfig['blackjack'], text: Text): GameProblem | null {
  const invalid = (key: string, message: string): GameProblem => ({
    game: 'blackjack',
    field: 'blackjack.' + key,
    message,
  });
  const min = amountMilli(value.min_stake),
    max = amountMilli(value.max_stake),
    step = amountMilli(value.stake_step),
    initial = amountMilli(value.default_stake);
  const bounds = text(
    '投入金额应为正数，最多三位小数。最大投入不超过 140,625,000,000 积分。默认和最大投入都须从最小投入按步长递增。',
    'Use positive stakes up to 140,625,000,000 credits, with up to three decimal places. The maximum and default must align with the step from the minimum.',
  );
  const limit = 140625000000000n;
  if (!min || min > limit) return invalid('min_stake', bounds);
  if (!step || step > limit) return invalid('stake_step', bounds);
  if (!max || max > limit || max < min || (max - min) % step !== 0n)
    return invalid('max_stake', bounds);
  if (!initial || initial < min || initial > max || (initial - min) % step !== 0n)
    return invalid('default_stake', bounds);
  const seen = new Set<bigint>();
  for (const [index, amount] of value.quick_stakes.entries()) {
    const n = amountMilli(amount);
    if (!n || index >= 8 || seen.has(n) || n < min || n > max || (n - min) % step !== 0n)
      return invalid(
        'quick_stakes.' + index,
        text(
          `请检查快捷金额 ${index + 1}。最多添加 8 个不同的金额，每个都要在投入范围内并符合步长。`,
          `Check quick amount ${index + 1}. Use up to eight distinct amounts within the stake limits and step.`,
        ),
      );
    seen.add(n);
  }
  const rates = Object.entries(value.rake_bp);
  const bad = rates.find(([, rate]) => !validInteger(rate, 0, 9999));
  if (bad || rates.reduce((sum, [, rate]) => sum + rate, 0) >= 10000)
    return invalid(
      'rake_bp.' + (bad?.[0] ?? 'platform'),
      text(
        '每项抽成为 0–99.99%，三项合计须低于 100%。',
        'Each cut must be 0–99.99%, with a combined total below 100%.',
      ),
    );
  return null;
}
