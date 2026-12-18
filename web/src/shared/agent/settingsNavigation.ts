import type { BlockerFunction } from 'react-router';
import { singleFilter } from '@shared/operations/useSearchDraft';

export function settingsSection(params: URLSearchParams) {
  const section = singleFilter(params, 'ai_settings');
  return section === 'tools' || section === 'conversation' || section === 'accounts'
    ? section
    : 'drivers';
}

function editor(search: string) {
  const params = new URLSearchParams(search);
  if (singleFilter(params, 'ai_tab') !== 'settings') return null;
  const section = settingsSection(params);
  // Conversation and tool settings share a mounted editor and retain each other's fields.
  return section === 'tools' ? 'conversation' : section;
}

export const keepsSettingsEditor: BlockerFunction = ({ currentLocation, nextLocation }) => {
  const current = editor(currentLocation.search);
  return (
    current !== null &&
    currentLocation.pathname === nextLocation.pathname &&
    current === editor(nextLocation.search)
  );
};
