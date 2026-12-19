import type { TFunction } from 'i18next';
import type { SiteConfigCatalogEntry } from '../../features/operations/core';
import { discordDraftError, discordKey, serializeDiscord, type DiscordDraft } from './discordRules';

export const LEGAL_OVERRIDE_KEYS = [
  'legal_privacy_override_zh',
  'legal_privacy_override_en',
  'legal_terms_override_zh',
  'legal_terms_override_en',
] as const;
export const DONATION_NOTICE_KEYS = [
  'charity_donation_notice_zh',
  'charity_donation_notice_en',
] as const;
export const MULTILINE_KEYS = new Set<string>([...LEGAL_OVERRIDE_KEYS, ...DONATION_NOTICE_KEYS]);
const MAX_AMOUNT_MILLI = 9_000_000_000_000_000n;

export type CatalogValue = string | number | boolean | null;
type ParseResult = { value: CatalogValue; error: null } | { value: undefined; error: string };

const CATALOG_LOCALES = { en: 'en', zh: 'zh' } as const;
const SETTING_TYPE_LABEL_KEYS: Record<SiteConfigCatalogEntry['type'], string> = {
  boolean: 'admin.settings.booleanValue',
  integer: 'admin.settings.numberValue',
  amount: 'admin.settings.numberValue',
  string: 'admin.settings.textValue',
  text: 'admin.settings.textValue',
  enum: 'admin.settings.enumValue',
};
const ENUM_VALUE_LABEL_KEYS: Record<string, string> = {
  '': 'admin.settings.enumValues.empty',
  zh: 'admin.settings.enumValues.zh',
  en: 'admin.settings.enumValues.en',
  enabled: 'admin.settings.enumValues.enabled',
  level_gated: 'admin.settings.enumValues.levelGated',
  disabled: 'admin.settings.enumValues.disabled',
};

export const catalogLocale = (language: string) => {
  const base = language.split('-')[0] as keyof typeof CATALOG_LOCALES;
  return CATALOG_LOCALES[base] ?? 'en';
};
export const settingTypeLabel = (t: TFunction, type: SiteConfigCatalogEntry['type']) =>
  t(SETTING_TYPE_LABEL_KEYS[type]);
export const enumValueLabel = (t: TFunction, value: string) =>
  t(ENUM_VALUE_LABEL_KEYS[value] ?? 'admin.settings.enumValues.unknown', { value });

export const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;

// Single-line values were also byte-limited before the catalog named the unit.
export function countsBytes(entry: SiteConfigCatalogEntry) {
  return (
    entry.type === 'text' ||
    (entry.type === 'string' &&
      (entry.unit?.en === 'UTF-8 bytes' ||
        entry.key === 'site_name' ||
        entry.key === 'site_logo_url' ||
        entry.key === discordKey ||
        entry.key.startsWith('alert_prefs_')))
  );
}

function emptyValue(t: TFunction, entry: SiteConfigCatalogEntry): string {
  if (entry.key === 'site_name') return t('app.name');
  if (entry.key === 'site_logo_url') return t('admin.settings.builtInLogo');
  if (LEGAL_OVERRIDE_KEYS.includes(entry.key as never)) return t('admin.settings.builtInDocument');
  if (DONATION_NOTICE_KEYS.includes(entry.key as never)) return t('admin.settings.builtInNotice');
  if (entry.key.startsWith('level_display_name_') && entry.effective_fallback)
    return String(entry.effective_fallback);
  return t('admin.settings.notConfigured');
}

export function settingValue(t: TFunction, entry: SiteConfigCatalogEntry, value: unknown): string {
  if (value === null) return t('admin.settings.notConfigured');
  if (typeof value === 'boolean') return t(value ? 'common.enabled' : 'common.disabled');
  if (entry.type === 'enum') return enumValueLabel(t, String(value));
  if (value === '') return emptyValue(t, entry);
  return String(value);
}

export function settingDefault(t: TFunction, entry: SiteConfigCatalogEntry): string | null {
  const value = entry.raw_default === null ? entry.effective_fallback : entry.raw_default;
  return value === null ? null : settingValue(t, entry, value);
}

// When reviewing a change, distinguish a literal value from reverting to a
// built-in value even when they happen to display the same text today.
export function reviewSettingValue(t: TFunction, entry: SiteConfigCatalogEntry, value: unknown) {
  const label = settingValue(t, entry, value);
  if (value === null && entry.null_writable && entry.effective_fallback !== null)
    return t('admin.settings.useBuiltIn', { value: settingDefault(t, entry) });
  if (value === '' && (entry.key === 'site_name' || entry.key.startsWith('level_display_name_')))
    return t('admin.settings.useBuiltIn', { value: label });
  return label;
}

export function amountMilli(value: string): bigint | null {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,3}))?$/.exec(value);
  if (!match) return null;
  try {
    const result = BigInt(match[1]) * 1_000n + BigInt((match[2] ?? '').padEnd(3, '0') || '0');
    return result <= MAX_AMOUNT_MILLI ? result : null;
  } catch {
    return null;
  }
}

const catalogInteger = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

function hasForbiddenControl(value: string, multiline: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code === 127 || (code >= 128 && code <= 159)) return true;
    if (code < 32 && !(multiline && (code === 9 || code === 10 || code === 13))) return true;
  }
  return false;
}

function parseSetting(
  entry: SiteConfigCatalogEntry,
  draft: string,
  explicitNull: boolean,
  t: TFunction,
): ParseResult {
  const invalid = (detail: string): ParseResult => ({
    value: undefined,
    error: t('admin.settings.validation.canonical', {
      type: settingTypeLabel(t, entry.type),
      detail,
    }),
  });
  if (explicitNull)
    return entry.null_writable
      ? { value: null, error: null }
      : invalid(t('admin.settings.validation.notNull'));
  if (entry.type === 'boolean') {
    return draft === 'true'
      ? { value: true, error: null }
      : draft === 'false'
        ? { value: false, error: null }
        : invalid(t('admin.settings.validation.boolean'));
  }
  if (entry.type === 'integer') {
    if (!/^-?(0|[1-9][0-9]*)$/.test(draft))
      return invalid(t('admin.settings.validation.integerSyntax'));
    const value = Number(draft);
    const min = catalogInteger(entry.minimum);
    const max = catalogInteger(entry.maximum);
    const step = catalogInteger(entry.step);
    if (
      !Number.isSafeInteger(value) ||
      min === null ||
      max === null ||
      step === null ||
      step <= 0 ||
      value < min ||
      value > max ||
      (value - min) % step !== 0
    ) {
      return invalid(
        t('admin.settings.validation.rangeStep', {
          minimum: String(entry.minimum),
          maximum: String(entry.maximum),
          step: String(entry.step),
        }),
      );
    }
    return { value, error: null };
  }
  if (entry.type === 'amount') {
    const value = amountMilli(draft);
    const min = typeof entry.minimum === 'string' ? amountMilli(entry.minimum) : null;
    const max = typeof entry.maximum === 'string' ? amountMilli(entry.maximum) : null;
    const step = typeof entry.step === 'string' ? amountMilli(entry.step) : null;
    if (
      value === null ||
      min === null ||
      max === null ||
      step === null ||
      step <= 0n ||
      value < min ||
      value > max ||
      (value - min) % step !== 0n
    ) {
      return invalid(
        t('admin.settings.validation.amountRangeStep', {
          minimum: String(entry.minimum),
          maximum: String(entry.maximum),
          step: String(entry.step),
        }),
      );
    }
    return {
      value: `${value / 1000n}${value % 1000n ? '.' + (value % 1000n).toString().padStart(3, '0').replace(/0+$/, '') : ''}`,
      error: null,
    };
  }
  if (entry.type === 'enum')
    return entry.allowed_values.includes(draft)
      ? { value: draft, error: null }
      : invalid(t('admin.settings.validation.allowedChoice'));
  if (hasForbiddenControl(draft, entry.type === 'text'))
    return invalid(t('admin.settings.validation.noControlCharacters'));
  const min = catalogInteger(entry.minimum);
  const max = catalogInteger(entry.maximum);
  const bytes = countsBytes(entry);
  const length = bytes ? utf8Bytes(draft) : [...draft].length;
  if (bytes && (max === null || length > max))
    return {
      value: undefined,
      error: t('admin.settings.validation.maxUtf8Bytes', { maximum: String(entry.maximum) }),
    };
  return min !== null && max !== null && length >= min && length <= max
    ? { value: draft, error: null }
    : invalid(
        t('admin.settings.validation.unicodeLength', {
          minimum: String(entry.minimum),
          maximum: String(entry.maximum),
        }),
      );
}

export type SettingDraft = {
  discord?: DiscordDraft;
  text: string;
  isNull: boolean;
  original: CatalogValue;
};

export function parsedDraft(entry: SiteConfigCatalogEntry, draft: SettingDraft, t: TFunction) {
  if (entry.key === discordKey && draft.discord) {
    const error = discordDraftError(draft.discord, t);
    if (error !== null) return { value: undefined, error };
    const raw = serializeDiscord(draft.discord);
    return parseSetting(entry, raw, false, t);
  }
  const text =
    entry.type === 'text'
      ? draft.text.replace(/\r\n|\r/g, '\n')
      : entry.type === 'amount' || entry.type === 'integer'
        ? draft.text.trim()
        : draft.text;
  return parseSetting(entry, text, draft.isNull, t);
}
