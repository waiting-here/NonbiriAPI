import type { DriverSettings } from './api';
import type { DriverProvider } from './driversApi';

export const driverNumberLabels = {
  context_window: 'common.agent.contextWindow',
  max_output_tokens: 'common.agent.maxOutput',
  output_reserve_tokens: 'common.agent.drivers.outputReserve',
  timeout_seconds: 'common.agent.timeout',
  temperature: 'common.agent.temperature',
  top_p: 'common.agent.topP',
  concurrency: 'common.agent.concurrency',
} as const;

export type DriverSource = DriverSettings & {
  provider?: DriverProvider;
  output_reserve_tokens?: number;
};

export type DriverNumber =
  | 'context_window'
  | 'output_reserve_tokens'
  | 'max_output_tokens'
  | 'concurrency'
  | 'timeout_seconds'
  | 'temperature'
  | 'top_p';
export type NumberEdits = Partial<Record<DriverNumber, string>>;

// Keep decimal and exponent forms accepted by the native input. Neither a
// partial exponent nor a nonzero number below double precision means zero.
function numeric(text: string, whole: boolean): number | null {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const [mantissa = '', exponent = '0'] = text.split(/[eE]/);
  if (value === 0 && /[1-9]/.test(mantissa)) return null;
  if (whole && value !== 0) {
    if (!Number.isSafeInteger(value)) return null;
    // Check the original digits as a tiny fraction can round to an integer.
    const digits = mantissa.replace('.', '');
    const fraction = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent);
    if (fraction > 0 && /[1-9]/.test(digits.slice(-fraction))) return null;
  }
  return value;
}

export function parseDriverNumbers<T extends DriverSource>(source: T, edits: NumberEdits) {
  const values = { ...source };
  const errors: Partial<Record<DriverNumber, { min: number; max: number }>> = {};
  const raw = (name: DriverNumber) => edits[name] ?? String(source[name] ?? '');
  function count(name: Exclude<DriverNumber, 'temperature' | 'top_p'>, min: number, max: number) {
    const value = numeric(raw(name).trim(), true);
    if (value === null || value < min || value > max) errors[name] = { min, max };
    else values[name] = value;
  }
  count('context_window', 1024, 10_000_000);
  const upper = errors.context_window ? 9_999_999 : values.context_window - 1;
  if (source.provider) count('output_reserve_tokens', 1, upper);
  else count('concurrency', 1, 128);
  if (source.provider !== 'chatgpt' && source.provider !== 'codex') {
    count('max_output_tokens', source.provider === 'responses' ? 0 : 1, upper);
    for (const name of ['temperature', 'top_p'] as const) {
      const text = raw(name).trim();
      const max = name === 'temperature' ? 2 : 1;
      if (!text) {
        delete values[name];
        continue;
      }
      const value = numeric(text, false);
      if (value === null || value < 0 || value > max) errors[name] = { min: 0, max };
      else values[name] = value;
    }
  }
  count('timeout_seconds', 1, 1200);
  return { values, errors, raw, invalid: Object.keys(errors).length > 0 };
}
