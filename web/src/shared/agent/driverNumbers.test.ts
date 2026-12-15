import { describe, expect, it } from 'vitest';
import { parseDriverNumbers } from './driverNumbers';
import { newProfile } from './driversApi';

const chat = newProfile().settings;
const responses = { ...chat, provider: 'responses' as const, temperature: 0.5, top_p: 0.7 };
describe('assistant source numbers', () => {
  it.each(['', ' ', '1e', '0x2', '1e-999', '1.0000000000000000000001', '-1', '1.5', '32768'])(
    'does not silently use a different output limit for %j',
    (value) => {
      const result = parseDriverNumbers(responses, { max_output_tokens: value });
      expect(result.errors.max_output_tokens).toEqual({ min: 0, max: 32767 });
      expect(result.raw('max_output_tokens')).toBe(value);
    },
  );
  it('keeps a deliberate zero for Responses only and allows omitted sampling parameters', () => {
    const result = parseDriverNumbers(responses, {
      max_output_tokens: '0',
      temperature: '',
      top_p: '0',
    });
    expect(result.invalid).toBe(false);
    expect(result.values.max_output_tokens).toBe(0);
    expect(result.values.temperature).toBeUndefined();
    expect(result.values.top_p).toBe(0);
    expect(parseDriverNumbers(chat, { max_output_tokens: '0' }).invalid).toBe(true);
  });
  it('respects the entered window for both the local reserve and the remote output', () => {
    const result = parseDriverNumbers(responses, { context_window: '1024' });
    expect(result.errors).toEqual({
      output_reserve_tokens: { min: 1, max: 1023 },
      max_output_tokens: { min: 0, max: 1023 },
    });
  });
  it('accepts exact integer and decimal forms and distinguishes sampling from a partial exponent', () => {
    const result = parseDriverNumbers(responses, {
      timeout_seconds: '01.20e+3',
      max_output_tokens: '123.000',
      top_p: '.98',
      temperature: '2.0',
    });
    expect(result.invalid).toBe(false);
    expect(result.values).toMatchObject({
      timeout_seconds: 1200,
      max_output_tokens: 123,
      top_p: 0.98,
      temperature: 2,
    });
    expect(parseDriverNumbers(responses, { top_p: '1e', temperature: '3' }).errors).toEqual({
      top_p: { min: 0, max: 1 },
      temperature: { min: 0, max: 2 },
    });
  });
  it('does not validate hidden protocol fields or the default driver limit on named sources', () => {
    const result = parseDriverNumbers(
      { ...chat, provider: 'codex', max_output_tokens: 0 },
      { max_output_tokens: '', top_p: '-', concurrency: '0' },
    );
    expect(result.invalid).toBe(false);
  });
});
