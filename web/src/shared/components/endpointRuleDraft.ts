import type { EndpointTagRule } from '@shared/operations/endpoints';

export interface RuleDraft {
  original: EndpointTagRule | null;
  rule: EndpointTagRule;
}

export const openRule = (original: EndpointTagRule | null): RuleDraft => ({
  original,
  rule: original ?? { pattern: '', action: 'add', tags: [] },
});
export const submittedRule = (rule: EndpointTagRule): EndpointTagRule => ({
  pattern: rule.pattern.trim(),
  action: rule.action,
  tags: rule.action === 'remove' ? [] : rule.tags,
});

function sameTags(a: string[], b: string[]) {
  return a.length === b.length && a.every((tag) => b.includes(tag));
}
export function changedRule({ original, rule }: RuleDraft) {
  if (!original) return !!rule.pattern || rule.tags.length > 0 || rule.action !== 'add';
  return original.action !== rule.action || !sameTags(original.tags, rule.tags);
}

// Each tag is a separate yes/no decision only while all three versions add
// tags. Clearing earlier labels changes the meaning of the entire rule.
export function mergeRuleTags({ original, rule }: RuleDraft, current: EndpointTagRule | null) {
  if (original?.action !== 'add' || current?.action !== 'add' || rule.action !== 'add') return null;
  const tags = [...new Set([...current.tags, ...rule.tags])].filter(
    (tag) =>
      !original.tags.includes(tag) || (current.tags.includes(tag) && rule.tags.includes(tag)),
  );
  if (!tags.length || sameTags(tags, rule.tags) || sameTags(tags, current.tags)) return null;
  return { ...current, tags };
}
