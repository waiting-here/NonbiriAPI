import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { ApiError } from '@shared/query/http';
import { publicConfigOptions } from '@shared/query/publicConfig';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import {
  Affix,
  Button,
  Field,
  Fields,
  FilterBar,
  Fold,
  Panel,
  PanelHead,
  PanelBody,
  SaveBar,
  Segmented,
  Toggle,
} from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Icon } from '@shared/components/Icon';
import { MarkdownText } from '@shared/components/MarkdownText';
import { MemoryDiff } from '@shared/agent/AgentParts';
import './settings/settings.css';
import { DiscordEditor } from './settings/DiscordEditor';
import {
  clearsDiscordChecks,
  discordDraftError,
  discordKey,
  discordStatusKey,
  discordSummary,
  readDiscordDraft,
  serializeDiscord,
  type DiscordDraft,
} from './settings/discordRules';
import { MaintenancePanel } from '@shared/operations/MaintenancePanel';
import {
  adminCoreKeys,
  getSiteConfigBundle,
  patchSiteSettings,
  type SiteConfigBundle,
  type SiteConfigCatalogEntry,
} from '../features/operations/core';
import { LegalHoldPanel } from '../features/operations/LegalHoldPanel';
import { useRetainedOperation } from '../features/operations/useRetainedOperation';
import { humanReadableSeconds } from '@shared/utils/humanReadableSeconds';

const DANGEROUS_GROUPS = new Set(['access', 'abuse', 'legal']);
const LEGAL_OVERRIDE_KEYS = [
  'legal_privacy_override_zh',
  'legal_privacy_override_en',
  'legal_terms_override_zh',
  'legal_terms_override_en',
] as const;
const DONATION_NOTICE_KEYS = ['charity_donation_notice_zh', 'charity_donation_notice_en'] as const;
const MULTILINE_KEYS = new Set<string>([...LEGAL_OVERRIDE_KEYS, ...DONATION_NOTICE_KEYS]);
const MAX_AMOUNT_MILLI = 9_000_000_000_000_000n;

type CatalogValue = string | number | boolean | null;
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
const GROUP_LABEL_KEYS: Record<string, string> = {
  identity: 'admin.settings.groups.identity',
  legal: 'admin.settings.groups.legal',
  limits: 'admin.settings.groups.limits',
  access: 'admin.settings.groups.access',
  economy: 'admin.settings.groups.economy',
  charity: 'admin.settings.groups.charity',
  abuse: 'admin.settings.groups.abuse',
  connector: 'admin.settings.groups.connector',
  games: 'admin.settings.groups.games',
  announcements: 'admin.settings.groups.announcements',
  activities: 'admin.settings.groups.activities',
  reports: 'admin.settings.groups.reports',
  alerts: 'admin.settings.groups.alerts',
};
const ENUM_VALUE_LABEL_KEYS: Record<string, string> = {
  '': 'admin.settings.enumValues.empty',
  zh: 'admin.settings.enumValues.zh',
  en: 'admin.settings.enumValues.en',
  enabled: 'admin.settings.enumValues.enabled',
  level_gated: 'admin.settings.enumValues.levelGated',
  disabled: 'admin.settings.enumValues.disabled',
};

const catalogLocale = (language: string) => {
  const base = language.split('-')[0] as keyof typeof CATALOG_LOCALES;
  return CATALOG_LOCALES[base] ?? 'en';
};
const settingTypeLabel = (t: TFunction, type: SiteConfigCatalogEntry['type']) =>
  t(SETTING_TYPE_LABEL_KEYS[type]);
const groupLabel = (t: TFunction, group: string) =>
  t(GROUP_LABEL_KEYS[group] ?? 'admin.settings.groups.unknown', { group });
const enumValueLabel = (t: TFunction, value: string) =>
  t(ENUM_VALUE_LABEL_KEYS[value] ?? 'admin.settings.enumValues.unknown', { value });

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;

function amountMilli(value: string): bigint | null {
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
  if (entry.type === 'text') {
    const maximum = catalogInteger(entry.maximum);
    return maximum !== null && utf8Bytes(draft) <= maximum
      ? { value: draft, error: null }
      : {
          value: undefined,
          error: t('admin.settings.validation.maxUtf8Bytes', { maximum: String(entry.maximum) }),
        };
  }
  const min = catalogInteger(entry.minimum);
  const max = catalogInteger(entry.maximum);
  const length = [...draft].length;
  return min !== null && max !== null && length >= min && length <= max
    ? { value: draft, error: null }
    : invalid(
        t('admin.settings.validation.unicodeLength', {
          minimum: String(entry.minimum),
          maximum: String(entry.maximum),
        }),
      );
}

const scalar = (value: unknown) => (value === null ? 'null' : value === '' ? '""' : String(value));
const attribute = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
const timezonePreview = (minutes: number) => {
  const absolute = Math.abs(minutes);
  return `UTC${minutes < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
};
type SettingDraft = {
  discord?: DiscordDraft;
  text: string;
  isNull: boolean;
  original: CatalogValue;
};
type EditorProps = {
  values: Record<string, CatalogValue>;
  drafts: Record<string, SettingDraft>;
  language: string;
  catalogLabels: Readonly<Record<string, string>>;
  busy: boolean;
  onEdit: (key: string, draft: SettingDraft) => void;
  onReset: (key: string) => void;
};

function parsedDraft(entry: SiteConfigCatalogEntry, draft: SettingDraft, t: TFunction) {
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

function SettingField({
  entry,
  values,
  drafts,
  language,
  catalogLabels,
  busy,
  onEdit,
  onReset,
}: EditorProps & { entry: SiteConfigCatalogEntry }) {
  const { t } = useTranslation();
  const value = values[entry.key];
  const draft = drafts[entry.key] ?? {
    text: value === null ? '' : String(value),
    isNull: value === null && entry.null_writable,
    original: value,
  };
  const parsed = parsedDraft(entry, draft, t);
  const dirty = Boolean(drafts[entry.key]) && (parsed.error !== null || parsed.value !== value);
  const differsFromDefault = (parsed.error === null ? parsed.value : value) !== entry.raw_default;
  const locale = catalogLocale(language);
  const levelThreshold = /^level_threshold_([234])_milli$/.exec(entry.key);
  const title = levelThreshold
    ? t('admin.settings.levelThreshold', { level: levelThreshold[1] })
    : entry.title[locale];
  const change = (text: string) => onEdit(entry.key, { ...draft, text });
  let preview: string | null = null;
  if (
    parsed.error === null &&
    typeof parsed.value === 'number' &&
    entry.key === 'site_timezone_offset_minutes'
  ) {
    preview = t('admin.settings.timezonePreview', { value: timezonePreview(parsed.value) });
  } else if (
    parsed.error === null &&
    typeof parsed.value === 'number' &&
    entry.unit?.en === 'seconds'
  ) {
    preview = t('admin.settings.catalogDurationPreview', {
      value: humanReadableSeconds(parsed.value, language),
    });
  }
  const inputProps = {
    type: entry.type === 'integer' ? 'number' : 'text',
    inputMode:
      entry.type === 'integer'
        ? ('numeric' as const)
        : entry.type === 'amount'
          ? ('decimal' as const)
          : undefined,
    min: attribute(entry.minimum),
    max: attribute(entry.maximum),
    step: attribute(entry.step),
    value: draft.text,
    disabled: busy || draft.isNull,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(event.target.value),
  };
  const control = (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) =>
    entry.type === 'enum' && entry.allowed_values.length <= 4 ? (
      <Segmented
        label={title}
        describedBy={props['aria-describedby']}
        value={draft.text}
        disabled={busy || draft.isNull}
        options={entry.allowed_values.map((value) => ({ value, label: enumValueLabel(t, value) }))}
        onChange={change}
      />
    ) : entry.type === 'enum' ? (
      <select
        {...props}
        value={draft.text}
        disabled={busy || draft.isNull}
        onChange={(event) => change(event.target.value)}
      >
        {entry.allowed_values.map((allowed) => (
          <option key={allowed || 'empty'} value={allowed}>
            {enumValueLabel(t, allowed)}
          </option>
        ))}
      </select>
    ) : entry.type === 'text' ? (
      <textarea
        {...props}
        className={MULTILINE_KEYS.has(entry.key) ? 'settings-multiline-textarea' : undefined}
        rows={MULTILINE_KEYS.has(entry.key) ? 16 : 4}
        spellCheck={false}
        value={draft.text}
        disabled={busy || draft.isNull}
        onChange={(event) => change(event.target.value)}
      />
    ) : entry.type === 'amount' || (entry.type === 'integer' && entry.unit) ? (
      <Affix {...props} {...inputProps} unit={entry.unit?.[locale] ?? ''} />
    ) : (
      <input {...props} {...inputProps} />
    );
  const size =
    entry.key === discordKey ||
    entry.type === 'text' ||
    /url|origin|override|notice/.test(entry.key)
      ? 'long'
      : entry.type === 'integer' || entry.type === 'amount'
        ? 'short'
        : 'medium';
  const isMultiline = MULTILINE_KEYS.has(entry.key);
  const longOriginal =
    entry.key === discordKey ||
    isMultiline ||
    (typeof draft.original === 'string' &&
      (draft.original.includes('\n') || draft.original.length > 80));
  return (
    <div
      id={`site-setting-${entry.key}`}
      className={`nb-setting${size === 'long' ? ' nb-field--span' : ''}${dirty ? ' is-dirty' : ''}`}
    >
      {entry.key === discordKey ? (
        <DiscordEditor
          draft={draft.discord ?? readDiscordDraft(draft.text)}
          title={title}
          help={entry.description[locale]}
          disabled={busy}
          error={dirty ? parsed.error : null}
          onChange={(discord) => onEdit(entry.key, { ...draft, discord })}
        />
      ) : entry.type === 'boolean' ? (
        <Toggle
          label={title}
          description={entry.description[locale]}
          checked={draft.text === 'true'}
          disabled={busy || draft.isNull}
          onChange={(checked) => change(String(checked))}
        />
      ) : (
        <Field
          label={title}
          help={entry.description[locale]}
          error={dirty ? parsed.error : null}
          size={size}
        >
          {control}
        </Field>
      )}
      <div className="nb-setting__metadata">
        {dirty ? (
          <span className="nb-badge nb-badge--warn">{t('admin.settings.unsaved')}</span>
        ) : differsFromDefault ? (
          <span className="nb-badge">{t('admin.settings.customValue')}</span>
        ) : null}
        <div className="setting-meta-line">
          <p className="nb-setting__meta">
            {t('admin.settings.catalogDefault')}{' '}
            {entry.raw_default === null
              ? t('admin.settings.notConfigured')
              : entry.type === 'boolean'
                ? t(entry.raw_default ? 'common.enabled' : 'common.disabled')
                : entry.type === 'enum'
                  ? enumValueLabel(t, String(entry.raw_default))
                  : entry.raw_default === ''
                    ? t('admin.settings.enumValues.empty')
                    : scalar(entry.raw_default)}
          </p>
          {preview ? <p className="muted">{preview}</p> : null}
          {entry.type === 'text' && entry.key !== discordKey ? (
            <p className="muted">
              {t('admin.settings.legalBytes', {
                count: utf8Bytes(draft.text),
                max: entry.maximum,
              })}
            </p>
          ) : null}
          <Fold
            plain
            className="setting-info"
            summaryLabel={t('admin.settings.fieldDetails')}
            title={
              <span className="setting-info__trigger">
                <Icon name="info" />
                <span>{t('admin.settings.fieldDetails')}</span>
              </span>
            }
          >
            <small>
              {entry.key} · {settingTypeLabel(t, entry.type)}
              {entry.unit ? ' · ' + entry.unit[locale] : ''}
            </small>
            <p className="muted">
              {t('admin.settings.catalogDefault')} {scalar(entry.raw_default)} ·{' '}
              {t('admin.settings.catalogEffective')} {scalar(entry.effective_fallback)}
            </p>
            {entry.minimum !== null || entry.maximum !== null ? (
              <p className="muted">
                {t('admin.settings.catalogRange')} {scalar(entry.minimum)}–{scalar(entry.maximum)}
                {entry.step !== null
                  ? ' · ' + t('admin.settings.catalogStep') + ' ' + scalar(entry.step)
                  : ''}
              </p>
            ) : null}

            {entry.independent_gates.length ? (
              <p className="muted">
                {t('admin.settings.catalogIndependentGate')}:{' '}
                {entry.independent_gates
                  .map(
                    (gate) =>
                      catalogLabels[gate] ?? t('admin.settings.unknownCatalogGate', { key: gate }),
                  )
                  .join(', ')}
              </p>
            ) : null}
            {value === null && !entry.null_writable ? (
              <p className="muted">{t('admin.settings.notConfigured')}</p>
            ) : null}

            {draft.text === '0' ? <p className="muted">{entry.zero_semantics[locale]}</p> : null}
            {draft.isNull ? <p className="muted">{entry.null_semantics[locale]}</p> : null}
            {!draft.discord && !draft.isNull && draft.text === '' ? (
              <p className="muted">{entry.empty_semantics[locale]}</p>
            ) : null}
          </Fold>
        </div>

        {differsFromDefault && (entry.raw_default !== null || entry.null_writable) ? (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              onEdit(entry.key, {
                ...draft,
                discord: undefined,
                text: entry.raw_default === null ? '' : String(entry.raw_default),
                isNull: entry.raw_default === null,
              })
            }
          >
            {entry.key === discordKey
              ? t('admin.discord.clear')
              : t('admin.settings.restoreDefault')}
          </Button>
        ) : null}

        {entry.null_writable ? (
          <Toggle
            label={t('admin.settings.restoreFallback')}
            checked={draft.isNull}
            disabled={busy}
            onChange={(checked) => onEdit(entry.key, { ...draft, isNull: checked })}
          />
        ) : null}
        {entry.key === 'site_logo_url' ? (
          <p className="inline-notice">{t('admin.settings.remoteLogoWarning')}</p>
        ) : null}
        {dirty ? (
          <Button variant="ghost" disabled={busy} onClick={() => onReset(entry.key)}>
            {longOriginal
              ? t('admin.settings.restoreAuthorityValue')
              : `${t('admin.settings.original', {
                  defaultValue: 'Previously {{value}}',
                  value: scalar(draft.original),
                })} · ${t('admin.settings.restoreAuthorityValue')}`}
          </Button>
        ) : null}
      </div>
      {isMultiline && !draft.isNull && draft.text.trim() ? (
        <Fold
          plain
          lazy
          className="settings-markdown-preview"
          title={t('admin.settings.markdownPreview')}
        >
          <MarkdownText>{draft.text}</MarkdownText>
        </Fold>
      ) : null}
    </div>
  );
}

// These pairs are declared by the site configuration catalog's check-in bounds.
const REWARD_PAIRS = [
  ['checkin_award_min_milli', 'checkin_award_max_milli'],
  ['game_checkin_award_min_milli', 'game_checkin_award_max_milli'],
] as const;
const LEVEL_THRESHOLDS = [
  'level_threshold_2_milli',
  'level_threshold_3_milli',
  'level_threshold_4_milli',
];
const LEVEL_NAMES = Array.from({ length: 6 }, (_, index) => `level_display_name_${index + 1}`);
const GROUP_ORDER = [
  'economy',
  'charity',
  'connector',
  'identity',
  'limits',
  'reports',
  'access',
  'abuse',
  'legal',
  'legal-hold',
  'maintenance',
];
const EXTRA_GROUP_LABELS: Record<string, string> = {
  'legal-hold': 'admin.settings.legalHoldGroup',
  maintenance: 'admin.settings.maintenanceGroup',
};
const extraGroupDefaults: Record<string, string> = {
  'legal-hold': 'Legal holds',
  maintenance: 'Maintenance mode',
};
type MultilineSelection = {
  searching: boolean;
  legalDoc: 'privacy' | 'terms';
  setLegalDoc: (doc: 'privacy' | 'terms') => void;
  legalLang: 'zh' | 'en';
  setLegalLang: (lang: 'zh' | 'en') => void;
  noticeLang: 'zh' | 'en';
  setNoticeLang: (lang: 'zh' | 'en') => void;
};
function navigationLabel(t: TFunction, name: string) {
  return EXTRA_GROUP_LABELS[name]
    ? t(EXTRA_GROUP_LABELS[name], { defaultValue: extraGroupDefaults[name] })
    : groupLabel(t, name);
}
function Group({
  name,
  entries,
  multiline,
  ...editor
}: EditorProps & {
  name: string;
  entries: SiteConfigCatalogEntry[];
  multiline: MultilineSelection;
}) {
  const { t } = useTranslation();
  const field = (entry: SiteConfigCatalogEntry) => (
    <SettingField key={entry.key} entry={entry} {...editor} />
  );
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const used = new Set<string>();
  const pairs = REWARD_PAIRS.filter((pair) => pair.every((key) => byKey.has(key)));
  const thresholds = LEVEL_THRESHOLDS.map((key) => byKey.get(key)).filter(
    (entry): entry is SiteConfigCatalogEntry => Boolean(entry),
  );
  const names = LEVEL_NAMES.map((key) => byKey.get(key)).filter(
    (entry): entry is SiteConfigCatalogEntry => Boolean(entry),
  );
  const legalEntries = LEGAL_OVERRIDE_KEYS.map((key) => byKey.get(key)).filter(
    (entry): entry is SiteConfigCatalogEntry => Boolean(entry),
  );
  const noticeEntries = DONATION_NOTICE_KEYS.map((key) => byKey.get(key)).filter(
    (entry): entry is SiteConfigCatalogEntry => Boolean(entry),
  );
  const isEntryDirty = (key: string) => {
    const entry = byKey.get(key);
    const draft = editor.drafts[key];
    if (!entry || !draft) return false;
    const parsed = parsedDraft(entry, draft, t);
    return parsed.error !== null || parsed.value !== editor.values[key];
  };
  return (
    <Panel tone={DANGEROUS_GROUPS.has(name) ? 'danger' : undefined}>
      <PanelHead
        title={groupLabel(t, name)}
        description={t('admin.settings.groupCount', { count: entries.length })}
      />
      <PanelBody>
        <Fields columns={2}>
          {entries.map((entry) => {
            if (used.has(entry.key)) return null;
            if (
              !multiline.searching &&
              legalEntries.length >= 2 &&
              LEGAL_OVERRIDE_KEYS.includes(entry.key as never)
            ) {
              legalEntries.forEach((item) => used.add(item.key));
              const hasPrivacy =
                byKey.has('legal_privacy_override_zh') || byKey.has('legal_privacy_override_en');
              const hasTerms =
                byKey.has('legal_terms_override_zh') || byKey.has('legal_terms_override_en');
              const doc =
                (multiline.legalDoc === 'privacy' && hasPrivacy) || !hasTerms ? 'privacy' : 'terms';
              const zhEntry = byKey.get(`legal_${doc}_override_zh`);
              const enEntry = byKey.get(`legal_${doc}_override_en`);
              const lang = (multiline.legalLang === 'zh' && zhEntry) || !enEntry ? 'zh' : 'en';
              const activeEntry = (lang === 'zh' ? zhEntry : enEntry)!;
              const privacyDirty =
                isEntryDirty('legal_privacy_override_zh') ||
                isEntryDirty('legal_privacy_override_en');
              const termsDirty =
                isEntryDirty('legal_terms_override_zh') || isEntryDirty('legal_terms_override_en');
              return (
                <div key="legal-overrides" className="settings-multiline-editor nb-field--span">
                  <div className="settings-multiline-toolbar">
                    {hasPrivacy && hasTerms ? (
                      <Segmented
                        label={t('admin.settings.legalDocument')}
                        value={doc}
                        onChange={multiline.setLegalDoc}
                        options={[
                          {
                            value: 'privacy',
                            label: `${t('admin.settings.privacyPolicy')}${privacyDirty ? ` · ${t('admin.settings.unsaved')}` : ''}`,
                          },
                          {
                            value: 'terms',
                            label: `${t('admin.settings.termsOfService')}${termsDirty ? ` · ${t('admin.settings.unsaved')}` : ''}`,
                          },
                        ]}
                      />
                    ) : null}
                    {zhEntry && enEntry ? (
                      <Segmented
                        label={t('admin.settings.documentLanguage')}
                        value={lang}
                        onChange={multiline.setLegalLang}
                        options={[
                          {
                            value: 'zh',
                            label: `${t('admin.settings.enumValues.zh')}${isEntryDirty(zhEntry.key) ? ` · ${t('admin.settings.unsaved')}` : ''}`,
                          },
                          {
                            value: 'en',
                            label: `${t('admin.settings.enumValues.en')}${isEntryDirty(enEntry.key) ? ` · ${t('admin.settings.unsaved')}` : ''}`,
                          },
                        ]}
                      />
                    ) : null}
                  </div>
                  {field(activeEntry)}
                </div>
              );
            }
            if (
              !multiline.searching &&
              noticeEntries.length === 2 &&
              DONATION_NOTICE_KEYS.includes(entry.key as never)
            ) {
              noticeEntries.forEach((item) => used.add(item.key));
              const zhEntry = byKey.get('charity_donation_notice_zh')!;
              const enEntry = byKey.get('charity_donation_notice_en')!;
              const activeEntry = multiline.noticeLang === 'zh' ? zhEntry : enEntry;
              return (
                <div key="donation-notices" className="settings-multiline-editor nb-field--span">
                  <div className="settings-multiline-toolbar">
                    <Segmented
                      label={t('admin.settings.documentLanguage')}
                      value={multiline.noticeLang}
                      onChange={multiline.setNoticeLang}
                      options={[
                        {
                          value: 'zh',
                          label: `${t('admin.settings.enumValues.zh')}${isEntryDirty(zhEntry.key) ? ` · ${t('admin.settings.unsaved')}` : ''}`,
                        },
                        {
                          value: 'en',
                          label: `${t('admin.settings.enumValues.en')}${isEntryDirty(enEntry.key) ? ` · ${t('admin.settings.unsaved')}` : ''}`,
                        },
                      ]}
                    />
                  </div>
                  {field(activeEntry)}
                </div>
              );
            }
            const pair = pairs.find((keys) => keys.includes(entry.key as never));
            if (pair) {
              pair.forEach((key) => used.add(key));
              return (
                <Fields
                  columns={2}
                  className="settings-composite nb-field--span"
                  key={pair[0]}
                  legend={t(
                    pair[0].startsWith('game_')
                      ? 'admin.settings.gameRewardRange'
                      : 'admin.settings.rewardRange',
                  )}
                  hint={t('admin.settings.rewardRangeHelp')}
                >
                  {pair.map((key) => field(byKey.get(key)!))}
                </Fields>
              );
            }
            if (thresholds.length === 3 && LEVEL_THRESHOLDS.includes(entry.key)) {
              thresholds.forEach((item) => used.add(item.key));
              return (
                <Fields
                  columns={2}
                  className="settings-composite nb-field--span"
                  key="level-thresholds"
                  legend={t('admin.settings.levelThresholds')}
                >
                  {thresholds.map(field)}
                </Fields>
              );
            }
            if (names.length === 6 && LEVEL_NAMES.includes(entry.key)) {
              names.forEach((name) => used.add(name.key));
              return (
                <Fields
                  columns={2}
                  className="settings-composite nb-field--span"
                  key="level-names"
                  legend={t('admin.settings.levelNames')}
                  hint={t('admin.settings.levelNamesHelp')}
                >
                  {names.map(field)}
                </Fields>
              );
            }
            return field(entry);
          })}
        </Fields>
      </PanelBody>
    </Panel>
  );
}

function RetainedSettingsPanel({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  return <div hidden={!active}>{active || visited ? children : null}</div>;
}

export function SettingsPage() {
  const authority = useQuery({
    queryKey: adminCoreKeys.settings,
    queryFn: getSiteConfigBundle,
    retry: false,
  });
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, SettingDraft>>({});
  const [params, setParams] = useSearchParams();
  const [confirmation, setConfirmation] = useState<{
    expected_revision: string;
    values: Record<string, CatalogValue>;
  } | null>(null);
  const resetField = (key: string) => {
    save.reset();
    setDrafts((current) =>
      Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)),
    );
  };
  const editField = (key: string, draft: SettingDraft) => {
    save.reset();
    setDrafts((current) => ({ ...current, [key]: draft }));
  };
  const save = useRetainedOperation(
    async (
      input: { expected_revision: string; values: Record<string, CatalogValue> },
      key,
      context,
    ) => {
      const result = await patchSiteSettings(input, key);
      context.assertCurrent();
      await client.cancelQueries({ queryKey: adminCoreKeys.settings });
      const refreshDiscord =
        discordKey in input.values || 'discord_registered_user_gate_exempt' in input.values;
      if (refreshDiscord) await client.cancelQueries({ queryKey: discordStatusKey });
      const artworkR18Disabled = input.values.artwork_r18_disabled;
      const adminConfig = publicConfigOptions('/admin/api/config').queryKey;
      if (typeof artworkR18Disabled === 'boolean')
        await client.cancelQueries({ queryKey: adminConfig });
      context.commit(() => {
        client.setQueryData<SiteConfigBundle>(adminCoreKeys.settings, (current) =>
          current
            ? {
                ...current,
                revision: result.revision,
                values: { ...current.values, ...input.values },
              }
            : current,
        );
        if (refreshDiscord)
          void client.invalidateQueries({ queryKey: discordStatusKey, exact: true });
        if (typeof artworkR18Disabled === 'boolean') {
          // The pool editor reads this projection even when the settings page has unmounted.
          client.setQueryData(
            adminConfig,
            (current) => current && { ...current, artworkR18Disabled },
          );
          void client.invalidateQueries({ queryKey: adminConfig });
        }
        setDrafts({});
      });
      return result;
    },
    () => authority.refetch(),
  );
  const pending: Record<string, CatalogValue> = {};
  const changedElsewhere: string[] = [];
  const invalidDrafts: { entry: SiteConfigCatalogEntry; message: string }[] = [];
  let pendingCount = 0;
  for (const entry of authority.data?.catalog ?? []) {
    const draft = drafts[entry.key];
    if (!draft) continue;
    const parsed = parsedDraft(entry, draft, t);
    if (parsed.error !== null) {
      invalidDrafts.push({ entry, message: parsed.error });
      pendingCount += 1;
      continue;
    }
    const current = authority.data?.values[entry.key];
    if (parsed.value !== current) {
      pendingCount += 1;
      pending[entry.key] = parsed.value;
      if (draft.original !== current)
        changedElsewhere.push(entry.title[catalogLocale(i18n.language)]);
    }
  }
  const proposed = { ...authority.data?.values, ...pending };
  const configuredAmount = (key: string) => {
    const value = proposed[key];
    return value === undefined || value === null || value === ''
      ? null
      : amountMilli(String(value));
  };
  const invalidAward = REWARD_PAIRS.some(([minKey, maxKey]) => {
    const min = configuredAmount(minKey),
      max = configuredAmount(maxKey);
    return min !== null && max !== null && min > max;
  });
  const levels = LEVEL_THRESHOLDS.map(configuredAmount).filter(
    (value): value is bigint => value !== null && value > 0n,
  );
  const invalidLevels = levels.some((value, index) => index > 0 && levels[index - 1] >= value);
  const dependencyError =
    proposed.donation_accept_enabled && !proposed.charity_enabled
      ? t('admin.settings.dependencies.donations')
      : typeof proposed.checkin_mode === 'string' &&
          proposed.checkin_mode !== 'disabled' &&
          proposed.site_timezone_offset_minutes === null
        ? t('admin.settings.dependencies.timezone')
        : invalidAward
          ? t('admin.settings.dependencies.checkinBounds')
          : invalidLevels
            ? t('admin.settings.dependencies.levels')
            : null;
  const errorMessages: Record<string, string> = {
    'Enable shared models before accepting donations.': t('admin.settings.dependencies.donations'),
    'The minimum check-in reward must not exceed the maximum.': t(
      'admin.settings.dependencies.checkinBounds',
    ),
    'Enabled level thresholds must increase from level 2 to level 4.': t(
      'admin.settings.dependencies.levels',
    ),
    'Set the site timezone before enabling check-in.': t('admin.settings.dependencies.timezone'),
    'The site timezone is locked because daily activity records already exist.': t(
      'admin.settings.dependencies.timezoneLocked',
    ),
  };
  // A link from the sidebar must show its group even if a local filter was active.
  const { key: locationKey } = useLocation();
  const [lookup, setLookup] = useState({ locationKey, value: '' });
  const searchDraft = lookup.locationKey === locationKey ? lookup.value : '';
  const search = searchDraft.trim();
  const setSearch = (value: string) => setLookup({ locationKey, value });
  const [legalDoc, setLegalDoc] = useState<'privacy' | 'terms'>('privacy');
  const [legalLang, setLegalLang] = useState<'zh' | 'en'>(() =>
    catalogLocale(i18n.resolvedLanguage ?? i18n.language),
  );
  const [noticeLang, setNoticeLang] = useState<'zh' | 'en'>(() =>
    catalogLocale(i18n.resolvedLanguage ?? i18n.language),
  );
  const saveErrorMessage =
    save.error instanceof ApiError ? save.error.message.replace(/^\[NonbiriAPI\]\s*/, '') : '';
  const locale = catalogLocale(i18n.resolvedLanguage ?? i18n.language);
  const groups = useMemo(() => {
    if (!authority.data) return new Map<string, SiteConfigCatalogEntry[]>();
    const needle = search.trim().toLocaleLowerCase();
    const result = new Map<string, SiteConfigCatalogEntry[]>();
    for (const entry of authority.data.catalog) {
      if (
        entry.key === 'default_locale' ||
        !entry.write_endpoint.startsWith('/admin/api/site-config/')
      )
        continue;
      const searchable = `${entry.key} ${entry.title.en} ${entry.title.zh} ${entry.description.en} ${entry.description.zh}`;
      if (needle && !searchable.toLocaleLowerCase().includes(needle)) continue;
      const list = result.get(entry.group) ?? [];
      list.push(entry);
      result.set(entry.group, list);
    }
    return result;
  }, [authority.data, search]);
  const catalogLabels = useMemo<Readonly<Record<string, string>>>(
    () => ({
      charity_model_pricing: t('admin.settings.charityModelPricing'),
      ...Object.fromEntries(
        (authority.data?.catalog ?? []).map((entry) => {
          const threshold = /^level_threshold_([234])_milli$/.exec(entry.key);
          return [
            entry.key,
            threshold
              ? t('admin.settings.levelThreshold', { level: threshold[1] })
              : entry.title[locale],
          ];
        }),
      ),
    }),
    [authority.data, locale, t],
  );
  const allGroups = [
    ...new Set(
      (authority.data?.catalog ?? [])
        .filter(
          (entry) =>
            entry.key !== 'default_locale' &&
            entry.write_endpoint.startsWith('/admin/api/site-config/'),
        )
        .map((entry) => entry.group),
    ),
  ];
  const navigationGroups = [
    ...GROUP_ORDER.filter((name) => allGroups.includes(name) || EXTRA_GROUP_LABELS[name]),
    ...allGroups.filter((name) => !GROUP_ORDER.includes(name)),
  ];
  const matchedTools = Object.keys(EXTRA_GROUP_LABELS).filter(
    (group) =>
      search.trim() &&
      [group, navigationLabel(t, group), extraGroupDefaults[group]].some((term) =>
        term.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
      ),
  );
  const requestedGroup = params.get('group');
  const activeGroup =
    requestedGroup && navigationGroups.includes(requestedGroup)
      ? requestedGroup
      : (navigationGroups[0] ?? 'economy');
  const hiddenErrors = invalidDrafts.filter(({ entry }) => {
    if (search.trim())
      return !groups.get(entry.group)?.some((visible) => visible.key === entry.key);
    if (entry.group !== activeGroup) return true;
    const groupEntries = groups.get(entry.group) ?? [];
    if (
      LEGAL_OVERRIDE_KEYS.includes(entry.key as never) &&
      groupEntries.filter((item) => LEGAL_OVERRIDE_KEYS.includes(item.key as never)).length >= 2
    ) {
      return entry.key !== `legal_${legalDoc}_override_${legalLang}`;
    }
    if (
      DONATION_NOTICE_KEYS.includes(entry.key as never) &&
      groupEntries.filter((item) => DONATION_NOTICE_KEYS.includes(item.key as never)).length === 2
    ) {
      return entry.key !== `charity_donation_notice_${noticeLang}`;
    }
    return false;
  });
  const editedGroups = [
    ...new Set(
      (authority.data?.catalog ?? [])
        .filter((entry) => {
          const draft = drafts[entry.key];
          if (!draft) return false;
          const parsed = parsedDraft(entry, draft, t);
          return parsed.error !== null || parsed.value !== authority.data?.values[entry.key];
        })
        .map((entry) => entry.group),
    ),
  ];
  const pendingFocus = useRef<{ key: string; group: string } | null>(null);
  const selectGroup = (name: string) => {
    setSearch('');
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('group', name);
      return next;
    });
  };
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target || search.trim() || target.group !== activeGroup) return;
    const field = document.getElementById(`site-setting-${target.key}`);
    const control = field?.querySelector<HTMLElement>('input, textarea, select, button');
    if (!control) return;
    pendingFocus.current = null;
    control.focus();
    field?.scrollIntoView?.({ block: 'center' });
  }, [activeGroup, legalDoc, legalLang, noticeLang, search]);
  const onlyDiscord =
    confirmation &&
    Object.keys(confirmation.values).length === 1 &&
    discordKey in confirmation.values;
  const discordUpdate = confirmation?.values[discordKey];
  const clearingRules = discordUpdate === '';
  const clearingChecks =
    typeof discordUpdate === 'string' &&
    clearsDiscordChecks(String(authority.data?.values[discordKey] ?? ''), discordUpdate);
  const dangerousChanges = editedGroups.some((name) => DANGEROUS_GROUPS.has(name));
  const saveDisabled =
    invalidDrafts.length > 0 ||
    Boolean(dependencyError) ||
    changedElsewhere.length > 0 ||
    !Object.keys(pending).length ||
    Boolean(authority.error);
  const requestSave = () => {
    if (!authority.data || saveDisabled || save.isPending) return;
    const input = { expected_revision: authority.data.revision, values: pending };
    if (dangerousChanges) setConfirmation(input);
    else save.mutate(input);
  };
  const editor = {
    values: authority.data?.values ?? {},
    drafts,
    busy: save.isPending,
    onEdit: editField,
    onReset: resetField,
    language: i18n.language,
    catalogLabels,
  };
  const multiline: MultilineSelection = {
    searching: Boolean(search.trim()),
    legalDoc,
    setLegalDoc,
    legalLang,
    setLegalLang,
    noticeLang,
    setNoticeLang,
  };
  const initialFailure = !authority.data && authority.error;

  return (
    <div className="page">
      <DraftLeaveGuard
        dirty={pendingCount > 0}
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname
        }
      />
      <div className="settings-top-row">
        <PageHeader title={t('admin.settings.title')} />
        <div className="settings-search-bar">
          <FilterBar
            role="search"
            ariaLabel={t('common.search')}
            activeCount={search ? 1 : 0}
            onSubmit={() => setSearch(searchDraft.trim())}
            onReset={() => setSearch('')}
            search={
              <Field label={t('common.search')}>
                {(props) => (
                  <input
                    {...props}
                    name="site-config-search"
                    autoComplete="off"
                    className="settings-search"
                    type="search"
                    value={searchDraft}
                    placeholder={t('admin.settings.searchHelp')}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                )}
              </Field>
            }
          />
        </div>
      </div>
      {authority.isPending ? (
        <LoadingState />
      ) : initialFailure ? (
        <ErrorState error={initialFailure} onRetry={() => void authority.refetch()} />
      ) : authority.data ? (
        <>
          {authority.error ? (
            <ErrorState error={authority.error} onRetry={() => void authority.refetch()} />
          ) : null}
          {requestedGroup && requestedGroup !== activeGroup && !search && (
            <p className="nb-muted" role="status">
              {t('admin.settings.missingGroup')}
            </p>
          )}
          <div className="nb-settings">
            <nav
              className="nb-settings__nav"
              aria-label={t('admin.settings.navigation', { defaultValue: 'Setting groups' })}
            >
              <div className="settings-mobile-selector">
                <Field label={t('admin.settings.navigation')}>
                  {(props) => (
                    <select
                      {...props}
                      value={search.trim() ? '' : activeGroup}
                      onChange={(event) => selectGroup(event.target.value)}
                    >
                      {search.trim() ? (
                        <option value="">{t('admin.settings.searchResults')}</option>
                      ) : null}
                      {[false, true].map((dangerous) => (
                        <optgroup
                          key={String(dangerous)}
                          label={t(
                            dangerous ? 'admin.settings.cautious' : 'admin.settings.regular',
                          )}
                        >
                          {navigationGroups
                            .filter(
                              (name) =>
                                (DANGEROUS_GROUPS.has(name) ||
                                  name === 'legal-hold' ||
                                  name === 'maintenance') === dangerous,
                            )
                            .map((name) => (
                              <option key={name} value={name}>
                                {navigationLabel(t, name)}
                                {editedGroups.includes(name)
                                  ? ` · ${t('admin.settings.unsaved')}`
                                  : ''}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                  )}
                </Field>
              </div>
              {[false, true].map((dangerous) => (
                <div className="settings-nav-group" key={String(dangerous)}>
                  <h2>
                    {t(dangerous ? 'admin.settings.cautious' : 'admin.settings.regular', {
                      defaultValue: dangerous ? 'Use with care' : 'General',
                    })}
                  </h2>
                  {navigationGroups
                    .filter(
                      (name) =>
                        (DANGEROUS_GROUPS.has(name) ||
                          name === 'legal-hold' ||
                          name === 'maintenance') === dangerous,
                    )
                    .map((name) => (
                      <button
                        type="button"
                        key={name}
                        aria-current={!search.trim() && activeGroup === name ? 'page' : undefined}
                        className={editedGroups.includes(name) ? 'is-dirty' : undefined}
                        onClick={() => selectGroup(name)}
                      >
                        {navigationLabel(t, name)}
                        {editedGroups.includes(name) ? (
                          <span
                            className="settings-dirty-dot"
                            aria-label={t('admin.settings.unsaved')}
                          />
                        ) : null}
                      </button>
                    ))}
                </div>
              ))}
              <div className="settings-other">
                <h2>
                  {t('admin.settings.otherConfiguration', { defaultValue: 'Other configuration' })}
                </h2>
                <Link to="/activities">{t('admin.activities.nav')}</Link>
                <Link to="/games">{t('admin.games.nav')}</Link>
              </div>
            </nav>
            <div className="settings-content">
              {search.trim() ? (
                groups.size || matchedTools.length ? (
                  <>
                    {matchedTools.map((name) => (
                      <Button key={name} variant="secondary" onClick={() => selectGroup(name)}>
                        {navigationLabel(t, name)}
                      </Button>
                    ))}
                    {[...groups].map(([name, entries]) => (
                      <Group
                        key={name}
                        name={name}
                        entries={entries}
                        multiline={multiline}
                        {...editor}
                      />
                    ))}
                  </>
                ) : (
                  <EmptyState
                    title={t('admin.settings.ordinaryEmpty')}
                    body={t('admin.settings.ordinaryEmptyBody')}
                  />
                )
              ) : !EXTRA_GROUP_LABELS[activeGroup] ? (
                <Group
                  name={activeGroup}
                  entries={groups.get(activeGroup) ?? []}
                  multiline={multiline}
                  {...editor}
                />
              ) : null}
              <RetainedSettingsPanel active={!search.trim() && activeGroup === 'legal-hold'}>
                <LegalHoldPanel />
              </RetainedSettingsPanel>
              <RetainedSettingsPanel active={!search.trim() && activeGroup === 'maintenance'}>
                <MaintenancePanel role="admin" />
              </RetainedSettingsPanel>
            </div>
          </div>
          <div className="settings-feedback">
            {hiddenErrors.length ? (
              <div className="settings-errors" role="alert">
                <p>{t('admin.settings.correctErrors')}</p>
                <ul>
                  {hiddenErrors.map(({ entry, message }) => (
                    <li key={entry.key}>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          pendingFocus.current = { key: entry.key, group: entry.group };
                          if (entry.key.startsWith('legal_privacy_')) setLegalDoc('privacy');
                          else if (entry.key.startsWith('legal_terms_')) setLegalDoc('terms');
                          if (entry.key.endsWith('_zh')) {
                            setLegalLang('zh');
                            setNoticeLang('zh');
                          } else if (entry.key.endsWith('_en')) {
                            setLegalLang('en');
                            setNoticeLang('en');
                          }
                          selectGroup(entry.group);
                        }}
                      >
                        {navigationLabel(t, entry.group)} · {catalogLabels[entry.key]}
                      </Button>
                      <span>{message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {dependencyError ? (
              <p role="alert" className="field-error">
                {dependencyError}
              </p>
            ) : null}
            {changedElsewhere.length ? (
              <p role="alert" className="field-error">
                {t('admin.settings.changedElsewhere', { fields: changedElsewhere.join(', ') })}
              </p>
            ) : null}
            {save.error ? (
              errorMessages[saveErrorMessage] ? (
                <p role="alert" className="field-error">
                  {errorMessages[saveErrorMessage]}
                </p>
              ) : (
                <ErrorState error={save.error} />
              )
            ) : null}
            {save.isSuccess ? <p role="status">{t('admin.settings.saved')}</p> : null}
          </div>
          {!search.trim() && EXTRA_GROUP_LABELS[activeGroup] ? (
            <p className="field-help">{t('admin.audit.settingsSavedSeparately')}</p>
          ) : (
            <SaveBar
              dirtyCount={pendingCount}
              scope={
                <>
                  {editedGroups.map((name) => navigationLabel(t, name)).join(' · ')}
                  {dangerousChanges ? (
                    <small className="settings-save-warning">
                      {t('admin.settings.confirmationHint', {
                        defaultValue: 'Settings requiring care will be confirmed before saving.',
                      })}
                    </small>
                  ) : null}
                </>
              }
              busy={save.isPending}
              saveDisabled={saveDisabled}
              onSave={requestSave}
              onDiscard={() => {
                setDrafts({});
                save.reset();
              }}
              saveLabel={save.isPending ? t('common.working') : t('admin.settings.saveAll')}
              discardLabel={t('admin.settings.discardAll')}
              dirtyLabel={(count) => t('admin.settings.pendingChanges', { count })}
            />
          )}
          <ConfirmDialog
            open={confirmation !== null}
            danger
            title={
              onlyDiscord
                ? t('admin.discord.saveTitle')
                : t('admin.settings.confirmTitle', {
                    defaultValue: 'Save settings requiring care?',
                  })
            }
            description={
              <>
                {clearingRules && (
                  <strong className="dc-impact">{t('admin.discord.clearRulesHelp')}</strong>
                )}
                {clearingChecks && (
                  <strong className="dc-impact">{t('admin.discord.clearChecks')}</strong>
                )}
                {!onlyDiscord && t('admin.settings.dangerousDescription')}
                {onlyDiscord && !clearingRules && !clearingChecks && t('admin.discord.saveHelp')}
              </>
            }
            confirmLabel={t('admin.settings.saveAll')}
            confirmDisabled={saveDisabled}
            busy={save.isPending}
            onCancel={() => setConfirmation(null)}
            onConfirm={() => {
              if (!confirmation || saveDisabled) return;
              save.mutate(confirmation);
              setConfirmation(null);
            }}
          >
            {confirmation && (
              <dl className="settings-confirm-list">
                {Object.entries(confirmation.values).map(([key, value]) => {
                  const previous = authority.data?.values[key] ?? null;
                  const beforeText = previous === null ? '' : String(previous);
                  const afterText = value === null ? '' : String(value);
                  const isLong =
                    key === discordKey ||
                    MULTILINE_KEYS.has(key) ||
                    (typeof value === 'string' && (value.includes('\n') || value.length > 160)) ||
                    (typeof previous === 'string' &&
                      (previous.includes('\n') || previous.length > 160));
                  return (
                    <div
                      key={key}
                      className={`settings-confirm-item${isLong ? ' settings-confirm-item--long' : ''}`}
                    >
                      <dt>{catalogLabels[key] ?? key}</dt>
                      <dd>
                        {key === discordKey ? (
                          <div className="dc-review">
                            <strong>{t('admin.discord.before')}</strong>
                            <p>{discordSummary(beforeText, t)}</p>
                            <strong>{t('admin.discord.after')}</strong>
                            <p>{discordSummary(afterText, t)}</p>
                          </div>
                        ) : isLong ? (
                          <Fold
                            plain
                            defaultOpen={Object.keys(confirmation.values).length === 1}
                            title={t('common.agent.changes')}
                            meta={`${utf8Bytes(beforeText)} → ${utf8Bytes(afterText)} B`}
                          >
                            <MemoryDiff before={beforeText} after={afterText} />
                          </Fold>
                        ) : (
                          <span className="settings-confirm-scalar">
                            {scalar(previous)} → {scalar(value)}
                          </span>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </ConfirmDialog>
        </>
      ) : null}
    </div>
  );
}
