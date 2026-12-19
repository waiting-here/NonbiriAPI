import type { Condition } from './api';

export function conditionReferences(value: Condition): string[] {
  if ('all' in value) return value.all.flatMap(conditionReferences);
  if ('any' in value) return value.any.flatMap(conditionReferences);
  if ('passed' in value) return [value.passed];
  if ('stars' in value) return [value.stars.node];
  return [];
}
type ConditionIssue =
  'cond_too_big' | 'cond_too_deep' | 'cond_group' | 'cond_node' | 'cond_stars' | 'cond_sum';
export function validateCondition(
  value: Condition,
  ids: Set<string>,
  depth = 1,
  budget = { count: 0 },
): ConditionIssue | null {
  if (depth === 1 && new TextEncoder().encode(JSON.stringify(value)).byteLength > 32768)
    return 'cond_too_big';
  budget.count++;
  if (depth > 8 || budget.count > 128) return 'cond_too_deep';
  if ('all' in value || 'any' in value) {
    const children = 'all' in value ? value.all : value.any;
    if (!children.length) return 'cond_group';
    for (const child of children) {
      const error = validateCondition(child, ids, depth + 1, budget);
      if (error) return error;
    }
  } else if ('passed' in value && !ids.has(value.passed)) return 'cond_node';
  else if (
    'stars' in value &&
    (!ids.has(value.stars.node) ||
      !Number.isInteger(value.stars.min) ||
      value.stars.min < 1 ||
      value.stars.min > 3)
  )
    return 'cond_stars';
  else if (
    'passed_count' in value &&
    (!Number.isSafeInteger(value.passed_count) || value.passed_count < 0)
  )
    return 'cond_sum';
  else if (
    'total_stars' in value &&
    (!Number.isSafeInteger(value.total_stars) || value.total_stars < 0)
  )
    return 'cond_sum';
  return null;
}
