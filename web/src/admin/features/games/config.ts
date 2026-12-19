import { amount, boolean, integer, invalidResponse, record } from '@shared/operations/wire';
import { modeLabel, modesFor, type GameID } from './copy';

const MAX_AMOUNT_MILLI = 9_000_000_000_000_000n;

// Bound the whole part before conversion. Input length includes any padding the
// operator pasted, so truncating the raw string can change the amount.
export function amountMilli(value: string): bigint | null {
  const match = /^(0|[1-9][0-9]{0,12})(?:\.([0-9]{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  const result = BigInt(match[1]) * 1_000n + BigInt((match[2] ?? '').padEnd(3, '0'));
  return result <= MAX_AMOUNT_MILLI ? result : null;
}

export interface DuelModeConfig {
  enabled: boolean;
  ticket: string;
  rake_bp: { platform: number; welfare: number; thursday: number };
}
export interface DuelGameConfig {
  enabled: boolean;
  modes: Record<string, DuelModeConfig>;
}
export function normalizeDuelConfig(value: unknown, game: GameID): DuelGameConfig {
  const r = record(value, ['enabled', 'modes'], `${game} configuration`),
    modes = record(r.modes, modesFor(game), `${game} modes`);
  return {
    enabled: boolean(r.enabled, 'game enabled'),
    modes: Object.fromEntries(
      modesFor(game).map((mode) => {
        const m = record(modes[mode], ['enabled', 'ticket', 'rake_bp'], 'mode configuration');
        const bp = record(m.rake_bp, ['platform', 'welfare', 'thursday'], 'mode rake');
        const rates = {
          platform: integer(bp.platform, 'platform percentage', 0, 9999),
          welfare: integer(bp.welfare, 'welfare percentage', 0, 9999),
          thursday: integer(bp.thursday, 'Thursday percentage', 0, 9999),
        };
        const ticket = amount(m.ticket, 'ticket', false, MAX_AMOUNT_MILLI);
        if (ticket === '0' || rates.platform + rates.welfare + rates.thursday >= 10000)
          invalidResponse('mode configuration');
        return [mode, { enabled: boolean(m.enabled, 'mode enabled'), ticket, rake_bp: rates }];
      }),
    ),
  };
}
export function percentBP(value: string): number {
  const match = /^(0|[1-9][0-9]?)(?:\.([0-9]{0,2}))?$/.exec(value);
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : Number.NaN;
}
export function validateDuelConfigurations(
  config: {
    master_enabled: boolean;
    bidding?: DuelGameConfig;
    likes?: DuelGameConfig;
    gwent?: DuelGameConfig;
  },
  t: (zh: string, en: string) => string,
): { game: GameID; message: string; field?: string } | null {
  for (const game of ['bidding', 'likes', 'gwent'] as const) {
    const value = config[game];
    if (!value) continue;
    if (value.enabled && !config.master_enabled)
      return {
        game,
        message: t('请先开启小游戏总开关。', 'Enable the games master switch first.'),
      };
    for (const mode of modesFor(game)) {
      const m = value.modes[mode],
        label = modeLabel(mode, t);
      const invalid = (key: string, message: string) => ({
        game,
        field: game + '.' + mode + '.' + key,
        message: `${label} · ${message}`,
      });
      if (m.enabled && !value.enabled)
        return invalid('ticket', t('请先开启这个游戏。', 'Enable this game first.'));
      if (!amountMilli(m.ticket))
        return invalid(
          'ticket',
          t(
            '票价为 0.001–9,000,000,000,000 积分，最多三位小数。',
            'Enter 0.001–9,000,000,000,000 credits with up to three decimal places.',
          ),
        );
      const rates = Object.entries(m.rake_bp);
      const bad = rates.find(([, rate]) => !Number.isInteger(rate) || rate < 0 || rate > 9999);
      if (bad || rates.reduce((sum, [, rate]) => sum + rate, 0) >= 10000)
        return invalid(
          'rake_bp.' + (bad?.[0] ?? 'platform'),
          t(
            '每项抽成为 0–99.99%，三项合计须低于 100%。',
            'Each cut must be 0–99.99%, with a combined total below 100%.',
          ),
        );
    }
  }
  return null;
}
