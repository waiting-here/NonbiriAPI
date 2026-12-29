import { createContext, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { managementResourceID } from '@shared/operations/charityModelPages';
import { oneParam, selectedID } from './managementFields';
import type { CharityRole } from '@shared/operations/charity';

export const DonationKeyDetailRole = createContext<CharityRole | null>(null);

export function donationKeyDetailPath(
  role: CharityRole,
  source: { donation_id: string; donation_key_id: string },
) {
  const params = new URLSearchParams(role === 'steward' ? { tab: 'charity' } : {});
  params.set('charity_section', 'donations');
  params.set('donation_id', source.donation_id);
  params.set('donation_key', source.donation_key_id);
  return `${role === 'admin' ? '/charity' : '/steward'}?${params}`;
}

interface BindingVisit {
  model: string;
  binding: string;
  donation: string;
  key: string;
  page: string;
}

export const BindingNavigation = createContext<BindingVisit | undefined>(undefined);

// Keep only row identifiers and the page in this history entry. Reloading
// the key must not make a repeated source jump to its first binding.
function bindingSource(params: URLSearchParams, visit?: BindingVisit) {
  if (
    visit &&
    oneParam(params, 'donation_from') === 'models' &&
    oneParam(params, 'charity_section') === 'donations' &&
    selectedID(params, 'donation_id') === visit.donation &&
    selectedID(params, 'charity_model') === visit.model &&
    typeof visit.page === 'string' &&
    typeof visit.binding === 'string' &&
    managementResourceID(visit.binding) &&
    typeof visit.key === 'string' &&
    managementResourceID(visit.key)
  )
    return visit;
}

// Only the transition back from this key may request focus. A stale
// history hint on an unrelated model, account or grant cannot select a row.
export function useBindingNavigation(params: URLSearchParams) {
  const location = useLocation();
  const action = useNavigationType();
  const origin = bindingSource(params, location.state?.bindingOrigin);
  const [source, setSource] = useState<BindingVisit>();
  const [target, setTarget] = useState<{ entry: string; visit: BindingVisit }>();
  if (source !== origin) {
    setSource(origin);
    const returning =
      source &&
      !origin &&
      (action === 'POP' || location.state?.bindingOrigin?.binding === source.binding) &&
      oneParam(params, 'charity_section') === 'models' &&
      selectedID(params, 'charity_model') === source.model &&
      !params.has('model_from_key') &&
      !params.has('managed_key');
    setTarget(returning ? { entry: location.key, visit: source } : undefined);
  }
  return target?.entry === location.key ? target.visit : undefined;
}
