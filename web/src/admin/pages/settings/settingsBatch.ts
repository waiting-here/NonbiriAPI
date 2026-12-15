import type { TFunction } from 'i18next';
import { maxSettingsPerSave, type SettingsUpdate } from '../../features/operations/core';
import { discordKey } from './discordRules';
import { utf8Bytes } from './settingValues';

// Match the two independent limits on PATCH /admin/api/site-config.
// An ordinary save is always atomic. Only the administrator may choose a subset.
const maxBytes = 256 * 1024;
export function settingsLimit(input: SettingsUpdate) {
  const count = Object.keys(input.values).length;
  if (count > maxSettingsPerSave)
    return { reason: 'count' as const, actual: count, maximum: maxSettingsPerSave };
  const wire = JSON.stringify(input);
  const bytes = utf8Bytes(wire);
  if (bytes > maxBytes) return { reason: 'request' as const, actual: bytes, maximum: maxBytes };
  // Go escapes these characters into six ASCII bytes in the canonical JSON.
  // Discord rules are parsed and re-serialized separately. Exclude them from
  // this lower bound rather than rejecting an update the server may accept.
  const stable =
    discordKey in input.values
      ? JSON.stringify({
          ...input,
          values: Object.fromEntries(
            Object.entries(input.values).filter(([key]) => key !== discordKey),
          ),
        })
      : wire;
  const encoded = utf8Bytes(stable.replace(/[<>&\u2028\u2029]/g, '\\u0000'));
  if (encoded > maxBytes) return { reason: 'encoded' as const, actual: encoded, maximum: maxBytes };
  return null;
}

export function settingsLimitMessage(
  t: TFunction,
  limit: NonNullable<ReturnType<typeof settingsLimit>>,
) {
  const messages = {
    request: 'admin.settings.batchBytes',
    encoded: 'admin.settings.batchEncoded',
    count: 'admin.settings.batchCount',
  };
  return t(messages[limit.reason], { actual: limit.actual, maximum: limit.maximum });
}
