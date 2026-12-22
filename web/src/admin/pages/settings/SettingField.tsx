import { useTranslation } from 'react-i18next';
import { Affix, Button, Field, Fold, Segmented, Toggle } from '@shared/components/ui';
import { Icon } from '@shared/components/Icon';
import { MarkdownText } from '@shared/components/MarkdownText';
import { isPublicLogoURL } from '@shared/query/publicConfig';
import { humanReadableSeconds } from '@shared/utils/humanReadableSeconds';
import type { SiteConfigCatalogEntry } from '../../features/operations/core';
import { DiscordEditor } from './DiscordEditor';
import { discordKey, discordSummary, readDiscordDraft } from './discordRules';
import {
  catalogLocale,
  countsBytes,
  enumValueLabel,
  MULTILINE_KEYS,
  parsedDraft,
  reviewSettingValue,
  settingDefault,
  settingTypeLabel,
  settingValue,
  utf8Bytes,
  type CatalogValue,
  type SettingDraft,
} from './settingValues';

const attribute = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
const timezonePreview = (minutes: number) => {
  const absolute = Math.abs(minutes);
  return `UTC${minutes < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
};
export type EditorProps = {
  values: Record<string, CatalogValue>;
  drafts: Record<string, SettingDraft>;
  language: string;
  catalogLabels: Readonly<Record<string, string>>;
  busy: boolean;
  onEdit: (key: string, draft: SettingDraft) => void;
  onReset: (key: string) => void;
  onClear: (key: string) => void;
};

export function SettingField({
  entry,
  values,
  drafts,
  language,
  catalogLabels,
  busy,
  onEdit,
  onReset,
  onClear,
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
  const conflict = dirty && draft.original !== value && parsed.error === null;
  const differsFromDefault = (parsed.error === null ? parsed.value : value) !== entry.raw_default;
  const locale = catalogLocale(language);
  const levelThreshold = /^level_threshold_([234])_milli$/.exec(entry.key);
  const title = levelThreshold
    ? t('admin.settings.levelThreshold', { level: levelThreshold[1] })
    : entry.title[locale];
  const defaultText = settingDefault(t, entry);
  const builtInText =
    entry.key === 'site_name' ||
    entry.key === 'site_logo_url' ||
    MULTILINE_KEYS.has(entry.key) ||
    entry.key.startsWith('level_display_name_');
  const unset = value === null && !entry.null_writable && draft.text === '';
  const textField = entry.type === 'text' || entry.type === 'string';
  const bytes = countsBytes(entry);
  const isOff =
    parsed.error === null &&
    (parsed.value === false ||
      parsed.value === 0 ||
      (entry.type === 'amount' && parsed.value === '0'));
  const change = (text: string) => {
    if (text === '' && value === null && entry.nullable && !entry.null_writable) {
      onClear(entry.key);
      return;
    }
    onEdit(entry.key, { ...draft, text });
  };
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
    value: draft.isNull ? '' : draft.text,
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
      {conflict && parsed.value !== undefined ? (
        <div
          className="settings-conflict"
          role="group"
          aria-label={t('admin.settings.compare', { title })}
        >
          <dl>
            {[value, parsed.value].map((version, index) => {
              const label = t(index === 0 ? 'admin.settings.savedValue' : 'admin.settings.myEdit');
              const text =
                entry.key === discordKey
                  ? discordSummary(String(version ?? ''), t)
                  : reviewSettingValue(t, entry, version);
              return (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd dir="auto" tabIndex={text.length > 80 || text.includes('\n') ? 0 : undefined}>
                    {text}
                  </dd>
                </div>
              );
            })}
          </dl>
          <div className="settings-conflict__actions">
            <Button size="sm" disabled={busy} onClick={() => onReset(entry.key)}>
              {t('admin.settings.takeSaved')}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => onEdit(entry.key, { ...draft, original: value })}
            >
              {t('admin.settings.keepMine')}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="nb-setting__metadata">
        {dirty ? (
          <span className="nb-badge nb-badge--warn">{t('admin.settings.unsaved')}</span>
        ) : differsFromDefault ? (
          <span className="nb-badge">{t('admin.settings.customValue')}</span>
        ) : null}
        {defaultText !== null && (
          <p className="nb-setting__meta">
            {builtInText
              ? t('admin.settings.whenBlank', { value: defaultText })
              : t('admin.settings.catalogDefault', { value: defaultText })}
          </p>
        )}
        {preview ? <p className="muted">{preview}</p> : null}
        {textField && entry.key !== discordKey && entry.maximum !== null ? (
          <p className="nb-setting__meta">
            {t(bytes ? 'admin.settings.legalBytes' : 'admin.settings.characters', {
              count: bytes ? utf8Bytes(draft.text) : [...draft.text].length,
              max: entry.maximum,
            })}
          </p>
        ) : null}
        <Fold
          plain
          className="setting-info nb-fold--inline"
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
          {entry.raw_default !== entry.effective_fallback &&
          entry.raw_default !== '' &&
          entry.raw_default !== null ? (
            <p className="muted">
              {t('admin.settings.catalogEffective', {
                value: settingValue(t, entry, entry.effective_fallback),
              })}
            </p>
          ) : null}
          {!textField && entry.minimum !== null && entry.maximum !== null ? (
            <p className="muted">
              {t('admin.settings.catalogRange')} {String(entry.minimum)}–{String(entry.maximum)}
              {entry.step !== null
                ? ' · ' + t('admin.settings.catalogStep') + ' ' + String(entry.step)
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
          {isOff && entry.key !== 'site_timezone_offset_minutes' ? (
            <p className="muted">{entry.zero_semantics[locale]}</p>
          ) : null}
          {!draft.isNull &&
          parsed.error === null &&
          parsed.value === '' &&
          (entry.key === discordKey ||
            entry.type === 'enum' ||
            entry.key.startsWith('alert_prefs_')) ? (
            <p className="muted">{entry.empty_semantics[locale]}</p>
          ) : null}
        </Fold>
        {differsFromDefault &&
        entry.raw_default !== null &&
        entry.raw_default !== value &&
        !entry.null_writable ? (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              onEdit(entry.key, {
                ...draft,
                discord: undefined,
                text: String(entry.raw_default),
                isNull: false,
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
        {entry.nullable && !entry.null_writable && (
          <p className="nb-setting__note">
            {unset ? entry.null_semantics[locale] : t('admin.settings.cannotClear')}
          </p>
        )}
        {entry.key === 'site_logo_url' && (
          <p className="nb-setting__note">
            {draft.text && !isPublicLogoURL(draft.text)
              ? t('admin.settings.logoFallback')
              : t('admin.settings.remoteLogoWarning')}
          </p>
        )}
        {dirty && !conflict ? (
          <Button variant="ghost" disabled={busy} onClick={() => onReset(entry.key)}>
            {longOriginal
              ? t('admin.settings.restoreAuthorityValue')
              : `${t('admin.settings.original', {
                  defaultValue: 'Previously {{value}}',
                  value: reviewSettingValue(t, entry, value),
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
