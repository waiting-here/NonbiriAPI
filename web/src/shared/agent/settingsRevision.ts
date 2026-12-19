import type { AgentSettings } from './api';

export interface SettingChange {
  id: string;
  mine: unknown;
  saved: unknown;
  keyEdited: boolean;
}
export interface SettingChoice {
  id: string;
  useSaved: boolean;
}

// The baseline advances on every read. Remember a disputed field until
// both sides agree or the administrator explicitly chooses a value.
export function compareSettings(pending: readonly string[], choice?: SettingChoice) {
  const conflicts: SettingChange[] = [];
  const preferSaved = (
    id: string,
    before: unknown,
    mine: unknown,
    saved: unknown,
    keyEdited = false,
  ) => {
    if (choice?.id === id) return choice.useSaved;
    const a = JSON.stringify(before),
      b = JSON.stringify(mine),
      c = JSON.stringify(saved);
    if (!keyEdited && b === c) return true;
    if (!keyEdited && !pending.includes(id)) {
      if (b === a) return true;
      if (a === c) return false;
    }
    conflicts.push({ id, mine, saved, keyEdited });
    return false;
  };
  return { conflicts, preferSaved };
}

const conversationFields = [
  'chat_enabled',
  'mode',
  'auto_template',
  'chat_template',
  'auto_prefill',
  'chat_prefill',
] as const;
export function isToolSetting(id: string) {
  return id === 'search_url' || id.startsWith('tools.') || id.startsWith('tool_descriptions.');
}

export function mergeAgentSettings(
  base: AgentSettings,
  draft: AgentSettings,
  saved: AgentSettings,
  pending: readonly string[],
  keyEdited: boolean,
  choice?: SettingChoice,
) {
  const { conflicts, preferSaved } = compareSettings(pending, choice);
  const value: AgentSettings = {
    ...saved,
    tools: { ...saved.tools },
    tool_descriptions: saved.tool_descriptions && { ...saved.tool_descriptions },
  };
  function copyConversation<K extends (typeof conversationFields)[number]>(name: K) {
    if (!preferSaved(name, base[name], draft[name], saved[name])) value[name] = draft[name];
  }
  for (const name of conversationFields) copyConversation(name);
  for (const group of ['tools', 'tool_descriptions'] as const) {
    const fields = new Set([
      ...Object.keys(base[group] ?? {}),
      ...Object.keys(draft[group] ?? {}),
      ...Object.keys(saved[group] ?? {}),
    ]);
    for (const name of fields) {
      if (
        preferSaved(
          group + '.' + name,
          base[group]?.[name],
          draft[group]?.[name],
          saved[group]?.[name],
        )
      )
        continue;
      if (group === 'tools') value.tools[name] = draft.tools[name];
      else {
        value.tool_descriptions ??= {};
        const input = draft.tool_descriptions?.[name];
        if (input === undefined) delete value.tool_descriptions[name];
        else value.tool_descriptions[name] = input;
      }
    }
  }
  // Revisions can change without revealing whether a stored key was replaced.
  // Never put either key in a comparison or pair an edit with a different URL.
  const reviewKey =
    keyEdited && (base.revision !== saved.revision || pending.includes('search_url'));
  const useSavedEndpoint = preferSaved(
    'search_url',
    base.search_url,
    draft.search_url,
    saved.search_url,
    reviewKey,
  );
  if (!useSavedEndpoint) value.search_url = draft.search_url;
  return {
    value,
    conflicts,
    clearKey: keyEdited && useSavedEndpoint && (reviewKey || choice?.id === 'search_url'),
  };
}
