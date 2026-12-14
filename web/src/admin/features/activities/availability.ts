import { decoded, idempotentOptions } from '@shared/operations/api';
import { decimal, invalidResponse } from '@shared/operations/wire';
import {
  decodeDetail,
  getAdminConfig,
  normalizePrice,
  updateConfig,
  type ActivityConfigInput,
  type DirectoryActivity,
} from '@shared/limitedactivities/api';

type Key = DirectoryActivity['key'];
const fishPath = '/admin/api/limited-activities/fat-fish';
export const availabilityKey = (id: Key, account: string) =>
  ['admin', 'limited-activities', id, account] as const;
function decodeFish(raw: unknown) {
  const detail = decodeDetail(raw);
  if (detail.key !== 'fat-fish') invalidResponse('fat fish activity');
  return detail;
}
export function getAvailability(id: Key): Promise<DirectoryActivity> {
  return id === 'picture-book' ? getAdminConfig() : decoded(fishPath, decodeFish);
}
export type AvailabilityChange =
  | { activity: 'picture-book'; input: ActivityConfigInput }
  | { activity: 'fat-fish'; input: Omit<ActivityConfigInput, 'module_config'> };
export function updateAvailability(
  request: AvailabilityChange,
  key: string,
): Promise<DirectoryActivity> {
  if (request.activity === 'picture-book') return updateConfig(request.input, key);
  return decoded(
    fishPath,
    decodeFish,
    idempotentOptions(key, { method: 'PUT', json: { ...request.input, module_config: {} } }),
  );
}

export function price(value: string) {
  try {
    return normalizePrice(value);
  } catch {
    return null;
  }
}
export function brushCapacity(value: string, used: string) {
  try {
    const remaining = BigInt(decimal(value, 'brush cap')) - BigInt(used);
    return remaining > 0n ? remaining.toString() : '0';
  } catch {
    return null;
  }
}
