import {
  parseDriverNumbers,
  type DriverSource,
  type DriverNumber,
  type NumberEdits,
} from './driverNumbers';
import { compareSettings, type SettingChoice } from './settingsRevision';

export interface DriverInput {
  edits: NumberEdits;
  extra: string;
  keyEdited: boolean;
  name?: { before: string; mine: string };
}
const sourceNumbers = ['max_output_tokens', 'temperature', 'top_p'] as const;
const sourceFields = [
  'base_url',
  'model',
  'output_token_parameter',
  'extra_parameters',
  ...sourceNumbers,
];
const savedExtra = (source: DriverSource) => JSON.stringify(source.extra_parameters ?? {}, null, 2);

// Settings contain server metadata. Only compare editable inputs, never credentials.
// URL and protocol changes must not silently remap an edited model or its parameters.
export function mergeDriverSettings<T extends DriverSource>(
  base: T,
  draft: T,
  saved: T,
  input: DriverInput,
  pending: readonly string[],
  savedName?: string,
  choice?: SettingChoice,
) {
  const parsed = parseDriverNumbers(draft, input.edits);
  const mine = (key: DriverNumber) =>
    parsed.errors[key] && input.edits[key] !== undefined ? parsed.raw(key) : parsed.values[key];
  const reviewKey =
    input.keyEdited && (base.revision !== saved.revision || pending.includes('driver_source'));
  const together =
    base.provider !== saved.provider ||
    base.provider !== draft.provider ||
    base.base_url !== saved.base_url ||
    base.base_url !== draft.base_url ||
    pending.includes('driver_source') ||
    reviewKey;
  const { conflicts, preferSaved } = compareSettings(
    together && pending.some((key) => sourceFields.includes(key))
      ? [...pending, 'driver_source']
      : pending,
    choice,
  );
  const values = { ...saved };
  const edits: NumberEdits = {};
  const takeLocal = (key: DriverNumber) => {
    edits[key] = parsed.raw(key);
  };
  const number = (key: DriverNumber) => {
    if (!preferSaved(key, base[key], mine(key), saved[key])) takeLocal(key);
  };
  let name = savedName;
  if (input.name && !preferSaved('name', input.name.before, input.name.mine, savedName))
    name = input.name.mine;
  number('timeout_seconds');
  number('context_window');
  number(base.provider ? 'output_reserve_tokens' : 'concurrency');

  let extra = savedExtra(saved);
  let clearKey = false;
  if (together) {
    function source(s: T, local = false) {
      return {
        provider: s.provider,
        base_url: s.base_url,
        model: s.model,
        output_token_parameter: s.output_token_parameter,
        max_output_tokens: local ? mine('max_output_tokens') : s.max_output_tokens,
        temperature: local ? mine('temperature') : s.temperature,
        top_p: local ? mine('top_p') : s.top_p,
        extra_parameters: local ? input.extra : savedExtra(s),
      };
    }
    if (preferSaved('driver_source', source(base), source(draft, true), source(saved), reviewKey)) {
      clearKey = input.keyEdited && choice?.id === 'driver_source';
    } else {
      if (draft.provider) values.provider = draft.provider;
      values.base_url = draft.base_url;
      values.model = draft.model;
      values.output_token_parameter = draft.output_token_parameter;
      extra = input.extra;
      if (draft.provider === 'chatgpt' || draft.provider === 'codex') {
        values.max_output_tokens = draft.max_output_tokens;
        delete values.temperature;
        delete values.top_p;
      } else for (const key of sourceNumbers) takeLocal(key);
    }
  } else {
    for (const key of ['model', 'output_token_parameter'] as const) {
      if (!preferSaved(key, base[key], draft[key], saved[key])) values[key] = draft[key];
    }
    if (!preferSaved('extra_parameters', savedExtra(base), input.extra, extra)) extra = input.extra;
    for (const key of sourceNumbers) number(key);
  }
  return { values, edits, name, extra, conflicts, clearKey };
}
