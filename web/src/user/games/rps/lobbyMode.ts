import {
  booleanValue,
  creditsValue,
  invalidResponse,
  responseRecord,
  safeInteger,
} from '../common/strict';
import type { RPSModeConfig } from '../common/types';

/** The lobby shows the buy-in and queue duration. Active sessions carry their own rules. */
export function rpsLobbyMode(value: unknown, field: string): RPSModeConfig {
  const mode = responseRecord(value, ['enabled', 'base', 'queue_seconds'], [], field);
  const enabled = booleanValue(mode.enabled, `${field} enabled`);
  const base = creditsValue(mode.base, {}, `${field} base`);
  if (enabled && base === '0') invalidResponse(`${field} enabled base`);
  return {
    enabled,
    base,
    queueSeconds: safeInteger(
      mode.queue_seconds,
      0,
      Number.MAX_SAFE_INTEGER,
      `${field} queue seconds`,
    ),
  };
}
