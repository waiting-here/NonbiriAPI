import {
  booleanValue,
  creditsValue,
  invalidResponse,
  responseRecord,
  safeInteger,
} from '../common/strict';
import type { RPSModeConfig } from '../common/types';

export function rpsModeRules(mode: Record<string, unknown>) {
  const record = responseRecord(
    mode.pumps_bp,
    ['platform', 'welfare', 'thursday'],
    [],
    'RPS pumps',
  );
  const pumpsBP = {
    platform: safeInteger(record.platform, 0, 9_999, 'RPS pumps platform'),
    welfare: safeInteger(record.welfare, 0, 9_999, 'RPS pumps welfare'),
    thursday: safeInteger(record.thursday, 0, 9_999, 'RPS pumps Thursday'),
  };
  if (pumpsBP.platform + pumpsBP.welfare + pumpsBP.thursday >= 10_000)
    invalidResponse('RPS pumps total');
  return {
    pumpsBP,
    gestureSeconds: safeInteger(mode.gesture_seconds, 5, 20, 'RPS gesture seconds'),
    dealerSeconds: safeInteger(mode.dealer_seconds, 5, 15, 'RPS dealer seconds'),
    followerSeconds: safeInteger(mode.follower_seconds, 5, 15, 'RPS follower seconds'),
  };
}

export function rpsLobbyMode(value: unknown, field: string): RPSModeConfig {
  const mode = responseRecord(
    value,
    ['enabled', 'base', 'queue_seconds'],
    ['pumps_bp', 'gesture_seconds', 'dealer_seconds', 'follower_seconds'],
    field,
  );
  const enabled = booleanValue(mode.enabled, `${field} enabled`);
  const base = creditsValue(mode.base, {}, `${field} base`);
  if (enabled && base === '0') invalidResponse(`${field} enabled base`);
  const config = {
    enabled,
    base,
    queueSeconds: safeInteger(
      mode.queue_seconds,
      0,
      Number.MAX_SAFE_INTEGER,
      `${field} queue seconds`,
    ),
  };
  // Missing preview details must not hide the lobby or block an active session.
  try {
    return { ...config, rules: rpsModeRules(mode) };
  } catch {
    return config;
  }
}
