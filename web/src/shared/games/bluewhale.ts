// Version of the WASM frame and saved voyage read by the harbor.
export const blueWhaleRules = 3;
export const maxBlueWhaleChallenge = 20;
export const blueWhaleRewardKeys = [
  'express_first_clear_reward',
  'express_first_clear_reward_a1',
  'express_first_clear_reward_a4',
  'express_first_clear_reward_a8',
  'express_first_clear_reward_a11',
  'express_first_clear_reward_a14',
  'express_first_clear_reward_a17',
  'voyage_first_clear_reward',
  'voyage_first_clear_reward_a1',
  'voyage_first_clear_reward_a4',
  'voyage_first_clear_reward_a8',
  'voyage_first_clear_reward_a11',
  'voyage_first_clear_reward_a14',
  'voyage_first_clear_reward_a17',
  'endless_first_clear_reward',
  'endless_first_clear_reward_a1',
  'endless_first_clear_reward_a4',
  'endless_first_clear_reward_a8',
  'endless_first_clear_reward_a11',
  'endless_first_clear_reward_a14',
  'endless_first_clear_reward_a17',
  'bossrush_first_clear_reward',
  'escort_first_clear_reward',
] as const;
export const blueWhaleAmountKeys = ['price', ...blueWhaleRewardKeys] as const;
export type BlueWhaleRewards = Record<(typeof blueWhaleRewardKeys)[number], string>;

export function blueWhaleRewards(
  source: Record<string, unknown>,
  read: (value: unknown, key: string) => string,
): BlueWhaleRewards {
  return Object.fromEntries(
    blueWhaleRewardKeys.map((key) => [key, read(source[key], key)]),
  ) as BlueWhaleRewards;
}
