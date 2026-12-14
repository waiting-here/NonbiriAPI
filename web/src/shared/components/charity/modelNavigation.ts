import { oneParam, selectedID } from './managementFields';

export const modelOriginParams = [
  'model_from_key',
  'model_from_donation',
  'model_from_scope',
  'model_from_parent',
] as const;

// A key opened from a log can be scoped to a different model than the one
// being inspected. Only the original key view should use that scope.
export function openRelatedModel(
  current: URLSearchParams,
  model: string,
  donation: string,
  key: string,
) {
  const next = new URLSearchParams(current);
  const parent = selectedID(current, 'charity_model');
  for (const name of [
    ...modelOriginParams,
    'managed_donation',
    'managed_key',
    'model_workspace',
    'model_tab',
  ])
    next.delete(name);
  if (parent && oneParam(current, 'charity_section') === 'models')
    next.set('model_from_scope', parent);
  else if (parent && oneParam(current, 'donation_from') === 'models')
    next.set('model_from_parent', parent);
  next.set('charity_section', 'models');
  next.set('charity_model', model);
  next.set('model_from_key', key);
  next.set('model_from_donation', donation);
  return next;
}

export function modelOrigin(params: URLSearchParams) {
  const key = selectedID(params, 'model_from_key');
  const donation = selectedID(params, 'model_from_donation');
  if (!key || !donation) return;
  return {
    key,
    donation,
    scope: selectedID(params, 'model_from_scope'),
    parent: selectedID(params, 'model_from_parent'),
  };
}

export function restoreModelOrigin(
  next: URLSearchParams,
  origin: NonNullable<ReturnType<typeof modelOrigin>>,
) {
  if (origin.scope) {
    next.set('charity_section', 'models');
    next.set('charity_model', origin.scope);
    next.set('managed_donation', origin.donation);
    next.set('managed_key', origin.key);
  } else {
    next.set('charity_section', 'donations');
    next.set('donation_id', origin.donation);
    next.set('donation_key', origin.key);
    if (origin.parent) next.set('charity_model', origin.parent);
  }
}
