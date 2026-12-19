import type { AssetRule, Policy } from './api';
import { decimalAmount, scaledAmount } from './amounts';

// Draft numbers are the strings being edited, in days, credits and percent.
// Only a validated request contains milli-credits and basis points.
export interface PolicyDraft {
  enabled: boolean;
  execution_time?: string;
  decay: {
    enabled: boolean;
    inactive_days: string;
    interval_days: string;
    assets: { general: AssetRule | null; game: AssetRule | null };
  };
  protection: { enabled: boolean; inactive_days: string };
}
function editRule(rule: AssetRule | null): AssetRule | null {
  return (
    rule && {
      mode: rule.mode,
      value: decimalAmount(rule.value, rule.mode === 'percent' ? 2 : 3),
      floor: decimalAmount(rule.floor, 3),
    }
  );
}
export function editPolicy({ enabled, execution_time, decay, protection }: Policy): PolicyDraft {
  return {
    enabled,
    execution_time: execution_time || undefined,
    decay: {
      enabled: decay.enabled,
      inactive_days: String(decay.inactive_days ?? ''),
      interval_days: String(decay.interval_days ?? ''),
      assets: { general: editRule(decay.assets.general), game: editRule(decay.assets.game) },
    },
    protection: {
      enabled: protection.enabled,
      inactive_days: String(protection.inactive_days ?? ''),
    },
  };
}
export function validDayInput(s: string) {
  return /^0*[1-9][0-9]{0,4}$/.test(s) && Number(s) <= 36500;
}
export function amountInput(s: string, percent = false) {
  const scaled = scaledAmount(s, percent ? 2 : 3);
  if (scaled === null || (percent && (scaled === '0' || BigInt(scaled) > 10000n))) return null;
  return scaled;
}
function readRule(rule: AssetRule | null): AssetRule | null | undefined {
  if (!rule) return null;
  const value = amountInput(rule.value, rule.mode === 'percent'),
    floor = amountInput(rule.floor);
  if (value === null || floor === null) return undefined;
  return { mode: rule.mode, value, floor };
}

export function readDraft(draft: PolicyDraft, base: Policy) {
  const { enabled, execution_time, decay, protection } = draft;
  const general = readRule(decay.assets.general),
    game = readRule(decay.assets.game);
  const invalidDecay =
    general === undefined ||
    game === undefined ||
    (!!decay.inactive_days && !validDayInput(decay.inactive_days)) ||
    (!!decay.interval_days && !validDayInput(decay.interval_days));
  const invalidProtection = !!protection.inactive_days && !validDayInput(protection.inactive_days);
  const keepDecay = !decay.enabled && invalidDecay,
    keepProtection = !protection.enabled && invalidProtection;
  const value: Policy = {
    enabled,
    ...(execution_time ? { execution_time } : {}),
    decay: keepDecay
      ? { ...base.decay, enabled: false }
      : {
          enabled: decay.enabled,
          inactive_days: validDayInput(decay.inactive_days) ? Number(decay.inactive_days) : null,
          interval_days: validDayInput(decay.interval_days) ? Number(decay.interval_days) : null,
          assets: { general: general ?? null, game: game ?? null },
        },
    protection: {
      enabled: protection.enabled,
      inactive_days: keepProtection
        ? base.protection.inactive_days
        : validDayInput(protection.inactive_days)
          ? Number(protection.inactive_days)
          : null,
    },
  };
  const invalid =
    (decay.enabled && (invalidDecay || !decay.inactive_days || !decay.interval_days)) ||
    (protection.enabled && (invalidProtection || !protection.inactive_days));
  const noAction = enabled && !decay.enabled && !protection.enabled;
  const noAmount = decay.enabled && ![general, game].some((rule) => rule && rule.value !== '0');
  return { value, keepDecay, keepProtection, invalid, noAction, noAmount };
}

type Choice = 'mine' | 'current';
export type PolicyField =
  | 'enabled'
  | 'clock'
  | 'decay'
  | 'days'
  | 'interval'
  | 'general'
  | 'game'
  | 'generalFloor'
  | 'gameFloor'
  | 'protection'
  | 'banDays';
type Value = boolean | string | (Pick<AssetRule, 'mode' | 'value'> & { floor?: string }) | null;
export interface PolicyDifference {
  field: PolicyField;
  mine: Value;
  current: Value;
  conflict: boolean;
  choice?: Choice;
}
export type Choices = Partial<Record<PolicyField, Choice>>;
function sameNumber(a: string, b: string, percent = false) {
  const left = amountInput(a, percent);
  return a === b || (left !== null && left === amountInput(b, percent));
}
function same(field: PolicyField, a: Value, b: Value) {
  if (a === b) return true;
  if (typeof a === 'string' && typeof b === 'string') {
    if (field === 'generalFloor' || field === 'gameFloor') return sameNumber(a, b);
    return field !== 'clock' && validDayInput(a) && validDayInput(b) && Number(a) === Number(b);
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || a.mode !== b.mode) return false;
  return (
    sameNumber(a.value, b.value, a.mode === 'percent') &&
    (a.floor === b.floor ||
      (a.floor !== undefined && b.floor !== undefined && sameNumber(a.floor, b.floor)))
  );
}
export function compareDrafts(
  base: PolicyDraft,
  mine: PolicyDraft,
  current: PolicyDraft,
  choices: Choices = {},
) {
  const differences: PolicyDifference[] = [];
  const pick = <T extends Value>(field: PolicyField, read: (source: PolicyDraft) => T): T => {
    const local = read(mine),
      remote = read(current),
      original = read(base);
    if (same(field, local, remote)) return local;
    const own = !same(field, original, local),
      other = !same(field, original, remote);
    const conflict = own && other;
    const choice = conflict ? choices[field] : own ? 'mine' : 'current';
    differences.push({ field, mine: local, current: remote, conflict, choice });
    return choice === 'mine' ? local : remote;
  };
  // The mode and amount form one charge. A floor can be merged independently
  // only if all three versions keep the currency enabled.
  const chooseRule = (key: 'general' | 'game'): AssetRule | null => {
    const read = (d: PolicyDraft) => d.decay.assets[key];
    if (!read(base) || !read(current) || !read(mine)) return pick(key, read);
    const rate = pick(key, (d) => {
      const { mode, value } = read(d)!;
      return { mode, value };
    });
    const floor = pick(key === 'general' ? 'generalFloor' : 'gameFloor', (d) => read(d)!.floor);
    return { ...rate, floor };
  };
  const combined: PolicyDraft = {
    enabled: pick('enabled', (d) => d.enabled),
    execution_time: pick('clock', (d) => d.execution_time ?? '') || undefined,
    decay: {
      enabled: pick('decay', (d) => d.decay.enabled),
      inactive_days: pick('days', (d) => d.decay.inactive_days),
      interval_days: pick('interval', (d) => d.decay.interval_days),
      assets: {
        general: chooseRule('general'),
        game: chooseRule('game'),
      },
    },
    protection: {
      enabled: pick('protection', (d) => d.protection.enabled),
      inactive_days: pick('banDays', (d) => d.protection.inactive_days),
    },
  };
  return { differences, combined };
}
export function matchesPolicy(a: Policy, b: Policy) {
  const first = editPolicy(a);
  return compareDrafts(first, first, editPolicy(b)).differences.length === 0;
}
