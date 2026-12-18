import type { SetURLSearchParams } from 'react-router';
import { validDiscordID, validUserID } from '@shared/utils/identifiers';
import { validManagementSearch } from '@shared/utils/textLimits';
import { singleFilter, useSearchDraft } from './useSearchDraft';

const searchLimit = { bytes: 512 };

function useText(params: URLSearchParams, name: string, valid: (value: string) => boolean) {
  const raw = singleFilter(params, name);
  // An ID made of spaces cannot silently drop the exact match.
  const applied = raw === null ? null : name === 'q' ? raw.trim() : raw.trim() || raw;
  const [draft, edit] = useSearchDraft(applied, name);
  const value = draft.trim();
  const repeated = applied === null && !value;
  return {
    name,
    draft,
    edit,
    value,
    repeated,
    applied: applied ?? '',
    valid: applied !== null && (!applied || valid(applied)),
    changed: value !== applied,
    invalid: repeated || (name !== 'q' && !!draft && !value) || (!!value && !valid(value)),
  };
}

/** Keep unrecognized links distinct from a deliberate choice of "All". */
export function useDirectoryChoice<const T extends string>(
  params: URLSearchParams,
  name: string,
  label: string,
  options: readonly [readonly [T, string], ...(readonly [T, string])[]],
) {
  const raw = singleFilter(params, name);
  const initial = options[0][0];
  const applied = options.find(([item]) => item === (raw === '' ? initial : raw))?.[0];
  const [draft, edit] = useSearchDraft(applied ?? 'invalid', name);
  const accepts = (value: string) => options.some(([item]) => item === value);
  const invalid = !accepts(draft);
  return {
    name,
    label,
    options,
    initial,
    edit,
    accepts,
    invalid,
    valid: applied !== undefined,
    value: draft,
    applied: applied ?? initial,
    changed: draft !== applied,
  };
}

export function useDirectoryFilters(
  params: URLSearchParams,
  setParams: SetURLSearchParams,
  {
    userField,
    choices,
    close,
    disabled,
  }: {
    userField: 'user_id' | 'actor_user_id';
    choices: ReturnType<typeof useDirectoryChoice>[];
    close: string[];
    disabled?: boolean;
  },
) {
  const query = useText(params, 'q', (value) => validManagementSearch(value, searchLimit));
  const user = useText(params, userField, validUserID);
  const discord = useText(params, 'discord_id', validDiscordID);
  const texts = [query, user, discord];
  const fields = [...texts, ...choices];
  const valid = fields.every((field) => field.valid);
  const changed = fields.some((field) => field.changed);
  const update = (values: [string, string][]) => {
    if (disabled) return;
    setParams((next) => {
      for (const [name, value] of values) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      next.set('page', '1');
      for (const name of close) next.delete(name);
      return next;
    });
  };
  const apply = (choice?: (typeof choices)[number], value?: string) => {
    if (disabled) return;
    if (choice && value !== undefined) choice.edit(value);
    const entries: [string, string][] = [];
    for (const text of texts) {
      if (text.invalid) return;
      entries.push([text.name, text.value]);
    }
    for (const field of choices) {
      const next = field === choice && value !== undefined ? value : field.value;
      if (!field.accepts(next)) return;
      entries.push([field.name, next]);
    }
    update(entries);
  };
  const reset = () => {
    if (disabled) return;
    for (const field of texts) field.edit('');
    for (const choice of choices) choice.edit(choice.initial);
    update(fields.map((field) => [field.name, '']));
  };
  return {
    query,
    user,
    discord,
    valid,
    apply,
    changed,
    reset,
    choices,
    disabled,
    searchLimit,
    showResults: valid && !changed,
    reveal: !user.valid || !discord.valid || choices.some((field) => !field.valid),
    canSubmit: !fields.some((field) => field.invalid),
    activeCount:
      Number(!!user.applied) +
      Number(!!discord.applied) +
      choices.filter((field) => field.applied !== field.initial).length,
    clear: (field: typeof query) => update([[field.name, '']]),
  };
}
