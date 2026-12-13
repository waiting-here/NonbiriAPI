import { describe, expect, test } from 'vitest';
import {
  isPublicLogoURL,
  normalizePublicConfig,
  normalizeSiteConfig,
} from '../../src/shared/query/publicConfig';

const VALID_CONFIG = {
  site_name: 'NonbiriAPI',
  site_logo_url: '',
  charity_donation_notice_zh: '',
  charity_donation_notice_en: '',
  legal_privacy_override_zh: '',
  legal_privacy_override_en: '',
  legal_terms_override_zh: '',
  legal_terms_override_en: '',
  legal_authoritative_locale: '',
  maintenance_mode: false,
  registration_open: true,
  artwork_r18_disabled: true,
  announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
} as const;

describe('public bootstrap contract', () => {
  test('allows missing legal documents only in the site view and still requires its fields', () => {
    const site = Object.fromEntries(
      Object.entries(VALID_CONFIG).filter(([key]) => !key.includes('_override_')),
    );
    expect(normalizeSiteConfig(site)).toEqual(normalizeSiteConfig(VALID_CONFIG));
    expect(normalizeSiteConfig(site)).not.toHaveProperty('legalTermsOverrideEn');
    expect(() => normalizePublicConfig(site)).toThrow(/invalid public configuration/i);
    for (const key of Object.keys(site)) {
      expect(() => normalizeSiteConfig({ ...site, [key]: undefined })).toThrow();
    }
  });

  test('normalizes the known fields, including the announcement epoch', () => {
    expect(normalizePublicConfig(VALID_CONFIG)).toEqual({
      siteName: 'NonbiriAPI',
      siteLogoURL: '',
      charityDonationNoticeZh: '',
      charityDonationNoticeEn: '',
      legalPrivacyOverrideZh: '',
      legalPrivacyOverrideEn: '',
      legalTermsOverrideZh: '',
      legalTermsOverrideEn: '',
      legalAuthoritativeLocale: '',
      maintenanceMode: false,
      registrationOpen: true,
      artworkR18Disabled: true,
      announcementEpoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
    });
  });

  test.each([['unknown field', { ...VALID_CONFIG, default_locale: 'en' }]])(
    'ignores response extension: %s',
    (_label, payload) => {
      expect(normalizePublicConfig(payload)).toEqual(normalizePublicConfig(VALID_CONFIG));
    },
  );

  test.each([
    ['null', null],
    ['array', []],
    ['missing field', { ...VALID_CONFIG, registration_open: undefined }],
    ['missing artwork policy', { ...VALID_CONFIG, artwork_r18_disabled: undefined }],
    ['invalid artwork policy', { ...VALID_CONFIG, artwork_r18_disabled: 0 }],
    ['wrong boolean type', { ...VALID_CONFIG, maintenance_mode: 'false' }],
    ['invalid authoritative locale', { ...VALID_CONFIG, legal_authoritative_locale: 'fr' }],
    [
      'invalid announcement prefix',
      { ...VALID_CONFIG, announcement_epoch: 'ann_AAAAAAAAAAAAAAAAAAAAAA' },
    ],
    [
      'invalid announcement length',
      { ...VALID_CONFIG, announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAA' },
    ],
    [
      'invalid announcement tail bits',
      { ...VALID_CONFIG, announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAB' },
    ],
  ])('rejects malformed bootstrap: %s', (_label, payload) => {
    expect(() => normalizePublicConfig(payload)).toThrow(/invalid public configuration/i);
  });

  test('rejects control characters and overlong bounded text', () => {
    expect(() => normalizePublicConfig({ ...VALID_CONFIG, site_name: 'bad\u0001name' })).toThrow();
    expect(() =>
      normalizePublicConfig({ ...VALID_CONFIG, charity_donation_notice_zh: 'bad\u0085notice' }),
    ).toThrow();
    expect(() =>
      normalizePublicConfig({ ...VALID_CONFIG, legal_terms_override_en: 'x'.repeat(65537) }),
    ).toThrow();
    expect(() =>
      normalizePublicConfig({ ...VALID_CONFIG, charity_donation_notice_en: 'x'.repeat(8193) }),
    ).toThrow();
  });
});

describe('public logo URL policy', () => {
  test('rejects same-origin branding so it cannot carry site credentials', () => {
    expect(isPublicLogoURL('https://app.example/logo.svg', 'https://app.example')).toBe(false);
    expect(isPublicLogoURL('https://cdn.example/logo.svg', 'https://app.example')).toBe(true);
  });

  test('requires cross-origin HTTPS without URL credentials', () => {
    expect(isPublicLogoURL('http://cdn.example/logo.svg', 'https://app.example')).toBe(false);
    expect(isPublicLogoURL('https://user:pass@cdn.example/logo.svg', 'https://app.example')).toBe(
      false,
    );
    expect(isPublicLogoURL('https://cdn.example/logo.svg', 'https://app.example')).toBe(true);
  });
});
