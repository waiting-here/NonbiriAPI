import { describe, expect, it } from 'vitest';
import type { AgentSettings } from './api';
import { mergeAgentSettings } from './settingsRevision';

const old: AgentSettings = {
  revision: '1',
  mode: 'off',
  chat_enabled: false,
  auto_template: [{ role: 'user', content: 'Prior' }],
  chat_template: [],
  auto_prefill: '',
  chat_prefill: '',
  tools: { users: true },
  search_url: 'https://example.test/one',
  search_has_key: true,
};

describe('assistant configuration review', () => {
  it('keeps the whole message sequence and accepts independent edits across sections', () => {
    const local = {
      ...old,
      auto_template: [{ ...old.auto_template[0], content: 'Local' }],
      tools: { users: false },
    };
    const current = {
      ...old,
      revision: '2',
      auto_template: [...old.auto_template, ...old.auto_template],
      chat_prefill: 'Saved',
      tools: { ...old.tools, unlisted: true },
    };
    const result = mergeAgentSettings(old, local, current, [], false);
    expect(result.value).toMatchObject({
      auto_template: local.auto_template,
      chat_prefill: 'Saved',
      tools: { users: false, unlisted: true },
    });
    expect(result.conflicts.map((c) => c.id)).toEqual(['auto_template']);
    const decided = mergeAgentSettings(current, result.value, current, ['auto_template'], false, {
      id: 'auto_template',
      useSaved: true,
    });
    expect(decided.value.auto_template).toEqual(current.auto_template);
    expect(decided.conflicts).toEqual([]);
  });
  it('retains an unreviewed search connection without storing its key in a comparison', () => {
    const saved = { ...old, revision: '2', search_url: 'https://example.test/two' };
    const result = mergeAgentSettings(old, old, saved, [], true);
    expect(result.value.search_url).toBe(old.search_url);
    expect(result.conflicts).toEqual([
      { id: 'search_url', mine: old.search_url, saved: saved.search_url, keyEdited: true },
    ]);
    const discard = mergeAgentSettings(saved, result.value, saved, ['search_url'], true, {
      id: 'search_url',
      useSaved: true,
    });
    expect(discard.value.search_url).toBe(saved.search_url);
    expect(discard.clearKey).toBe(true);
    const keep = mergeAgentSettings(saved, result.value, saved, ['search_url'], true, {
      id: 'search_url',
      useSaved: false,
    });
    expect(keep.value.search_url).toBe(old.search_url);
    expect(keep.clearKey).toBe(false);
  });
  it('clears an unresolved choice only when both edits agree and never mutates the saved values', () => {
    const oldDesc = { ...old, tool_descriptions: { users: 'a' } };
    const local = { ...oldDesc, tool_descriptions: { users: 'b' } };
    const external = { ...oldDesc, revision: '2', tool_descriptions: { users: 'c' } };
    const a = mergeAgentSettings(oldDesc, local, external, [], false);
    expect(external.tool_descriptions.users).toBe('c');
    const b = mergeAgentSettings(
      external,
      a.value,
      { ...external, revision: '3', tool_descriptions: { users: 'b' } },
      ['tool_descriptions.users'],
      false,
    );
    expect(b.conflicts).toEqual([]);
    expect(b.value.tool_descriptions?.users).toBe('b');
  });
});
