import type { TFunction } from 'i18next';
import type { SiteConfigBundle } from '../../features/operations/core';
import { amountMilli } from './settingValues';

export const DANGEROUS_GROUPS = new Set(['access', 'abuse', 'legal']);

// These pairs are declared by the site configuration catalog's check-in bounds.
export const REWARD_PAIRS = [
  ['checkin_award_min_milli', 'checkin_award_max_milli'],
  ['game_checkin_award_min_milli', 'game_checkin_award_max_milli'],
] as const;
export const LEVEL_THRESHOLDS = [
  'level_threshold_2_milli',
  'level_threshold_3_milli',
  'level_threshold_4_milli',
];

export function settingDependency(t: TFunction, values: SiteConfigBundle['values']) {
  if (values.donation_accept_enabled && !values.charity_enabled)
    return { key: 'charity_enabled', message: t('admin.settings.dependencies.donations') };
  if (
    values.site_timezone_offset_minutes === null &&
    [values.checkin_mode, values.game_checkin_mode].some(
      (mode) => typeof mode === 'string' && mode !== 'disabled',
    )
  )
    return {
      key: 'site_timezone_offset_minutes',
      message: t('admin.settings.dependencies.timezone'),
    };
  const amount = (key: string) => {
    const value = values[key];
    return value === undefined || value === null || value === ''
      ? null
      : amountMilli(String(value));
  };
  for (const [minKey, maxKey] of REWARD_PAIRS) {
    const min = amount(minKey),
      max = amount(maxKey);
    if (min !== null && max !== null && min > max)
      return { key: minKey, message: t('admin.settings.dependencies.checkinBounds') };
  }
  let previous = 0n;
  for (const key of LEVEL_THRESHOLDS) {
    const value = amount(key);
    if (value === null || value === 0n) continue;
    if (value <= previous) return { key, message: t('admin.settings.dependencies.levels') };
    previous = value;
  }
  return null;
}
