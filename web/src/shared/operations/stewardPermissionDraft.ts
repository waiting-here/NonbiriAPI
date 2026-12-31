import { hasOwn } from '../utils/hasOwn';
import {
  defaultStewardPermissions,
  STEWARD_LIMIT_MAXIMUMS,
  stewardLimitKeys,
  type StewardPermissions,
  type StewardLimit,
  type StewardPermission,
  type DonationScope,
} from './stewardPermissions';
import { permissionGroups } from './stewardPermissionGroups';

export type PermissionDraft = {
  permissions: StewardPermissions['permissions'];
  donation_scope: DonationScope;
  inputs: Record<StewardLimit, string>;
};
export type SettingKey = StewardLimit | StewardPermission | 'donation_scope';
export type ConflictKey = StewardLimit | 'donation_scope';
export const editableKeys = permissionGroups.flatMap((group) => group.keys);
export const limitGrants: Record<StewardLimit, StewardPermission> = {
  'users.endpoint_limit_max': 'users.profile',
  'users.rpm_limit_max': 'users.limits',
  'users.concurrency_limit_max': 'users.limits',
  'users.balance_adjustment_max_milli': 'users.balance',
  'users.game_balance_adjustment_max_milli': 'users.game_balance',
  'users.ban_duration_max_seconds': 'users.ban',
};

export const isMoney = (key: StewardLimit) => key.endsWith('_milli');
export function displayLimit(key: StewardLimit, value: string) {
  if (!isMoney(key)) return value;
  const amount = BigInt(value);
  const fraction = (amount % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return String(amount / 1000n) + (fraction ? '.' + fraction : '');
}

export function parseStewardLimitInput(key: StewardLimit, value: string): string | null {
  if (value.length > 32 || !(isMoney(key) ? /^\d+(?:\.\d{1,3})?$/ : /^\d+$/).test(value))
    return null;
  const [whole, fraction = ''] = value.split('.');
  const amount = isMoney(key)
    ? BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'))
    : BigInt(whole);
  return amount <= BigInt(STEWARD_LIMIT_MAXIMUMS[key]) ? amount.toString() : null;
}

export function draftFor(policy: StewardPermissions): PermissionDraft {
  const inputs = Object.fromEntries(
    stewardLimitKeys.map((key) => [key, displayLimit(key, policy.limits[key])]),
  ) as PermissionDraft['inputs'];
  return { inputs, permissions: { ...policy.permissions }, donation_scope: policy.donation_scope };
}

export function presetFor(policy: StewardPermissions, level: number) {
  const draft = draftFor(defaultStewardPermissions(level));
  draft.permissions['ai.memory.edit'] = policy.permissions['ai.memory.edit'];
  return draft;
}

export function compareDraft(draft: PermissionDraft, policy: StewardPermissions) {
  const changed = new Set<SettingKey>();
  const invalid: StewardLimit[] = [];
  const limits = { ...policy.limits };
  for (const key of editableKeys)
    if (draft.permissions[key] !== policy.permissions[key]) changed.add(key);
  if (draft.donation_scope !== policy.donation_scope) changed.add('donation_scope');
  for (const key of stewardLimitKeys) {
    const value = parseStewardLimitInput(key, draft.inputs[key]);
    if (value !== policy.limits[key]) changed.add(key);
    if (value === null) invalid.push(key);
    else limits[key] = value;
  }
  const payload = invalid.length
    ? null
    : {
        revision: policy.revision,
        permissions: draft.permissions,
        donation_scope: draft.donation_scope,
        limits,
      };
  return { changed, invalid, payload };
}

// Keep the editor's intent while accepting unrelated edits saved elsewhere.
// Two different changes to a boolean necessarily converge. Only the scope and the
// amounts can require a choice. Compare normalized milli-units, not typed strings.
export function rebaseDraft(
  draft: PermissionDraft,
  before: StewardPermissions,
  latest: StewardPermissions,
  unresolved: ReadonlySet<ConflictKey>,
) {
  const next = draftFor(latest);
  const conflicts = new Set<ConflictKey>();
  for (const key of editableKeys)
    if (draft.permissions[key] !== before.permissions[key])
      next.permissions[key] = draft.permissions[key];
  if (
    draft.donation_scope !== before.donation_scope &&
    draft.donation_scope !== latest.donation_scope
  ) {
    next.donation_scope = draft.donation_scope;
    if (unresolved.has('donation_scope') || latest.donation_scope !== before.donation_scope)
      conflicts.add('donation_scope');
  }
  for (const key of stewardLimitKeys) {
    const value = parseStewardLimitInput(key, draft.inputs[key]);
    if (value === before.limits[key] || value === latest.limits[key]) continue;
    next.inputs[key] = draft.inputs[key];
    if (unresolved.has(key) || latest.limits[key] !== before.limits[key]) conflicts.add(key);
  }
  return { draft: next, conflicts };
}

export function restoreSetting(
  draft: PermissionDraft,
  policy: StewardPermissions,
  key: SettingKey,
): PermissionDraft {
  if (key === 'donation_scope') return { ...draft, donation_scope: policy.donation_scope };
  if (hasOwn(policy.limits, key)) {
    const limit = key as StewardLimit;
    return {
      ...draft,
      inputs: { ...draft.inputs, [limit]: displayLimit(limit, policy.limits[limit]) },
    };
  }
  const grant = key as StewardPermission;
  return { ...draft, permissions: { ...draft.permissions, [grant]: policy.permissions[grant] } };
}
