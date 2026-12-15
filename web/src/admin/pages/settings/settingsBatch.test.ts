import { describe, it, expect } from 'vitest';
import { settingsLimit } from './settingsBatch';

describe('atomic settings request boundaries', () => {
  it('includes the revision, keys and JSON escapes in addition to each document', () => {
    const values = {
      legal_privacy_override_zh: 'a'.repeat(65536),
      legal_privacy_override_en: 'b'.repeat(65536),
      legal_terms_override_en: 'c'.repeat(65536),
      legal_terms_override_zh: 'd'.repeat(65536),
    };
    expect(settingsLimit({ expected_revision: '1', values })).toEqual({
      reason: 'request',
      actual: 262300,
      maximum: 262144,
    });
    values.legal_terms_override_zh = values.legal_terms_override_zh.slice(156);
    expect(settingsLimit({ expected_revision: '1', values })).toBeNull();
    expect(settingsLimit({ expected_revision: '10', values })?.actual).toBe(262145);
    values.legal_terms_override_zh = '\n' + values.legal_terms_override_zh.slice(1);
    expect(settingsLimit({ expected_revision: '1', values })?.actual).toBe(262145);
  });
  it('counts the canonical UTF-8 body without treating a literal escape as an HTML character', () => {
    const values = { legal_terms_override_en: '<table>  '.repeat(7222) + '<t' };
    const all = [
      'legal_terms_override_en',
      'legal_terms_override_zh',
      'legal_privacy_override_en',
      'legal_privacy_override_zh',
    ];
    expect(
      settingsLimit({
        expected_revision: '3',
        values: Object.fromEntries(all.map((key) => [key, values.legal_terms_override_en])),
      }),
    ).toEqual({ reason: 'encoded', actual: 549056, maximum: 262144 });
    expect(
      settingsLimit({
        expected_revision: '3',
        values: { legal_terms_override_en: '&'.repeat(43680) },
      })?.reason,
    ).toBe('encoded');
    expect(
      settingsLimit({
        expected_revision: '3',
        values: { legal_terms_override_en: '\\u003c'.repeat(9000) },
      }),
    ).toBeNull();
  });
  it('allows 64 fields in one request', () => {
    const values = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['choice_' + i, false]));
    expect(settingsLimit({ expected_revision: '22', values })).toBeNull();
    expect(
      settingsLimit({ expected_revision: '22', values: { ...values, site_name: 'custom' } }),
    ).toEqual({ reason: 'count', actual: 65, maximum: 64 });
  });
});
