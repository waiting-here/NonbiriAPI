import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { ApiError } from '@shared/query/http';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import {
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
} from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { MemoryDiff } from '@shared/agent/AgentParts';
import './settings/settings.css';
import { SettingField, type EditorProps } from './settings/SettingField';
import {
  amountMilli,
  catalogLocale,
  DONATION_NOTICE_KEYS,
  LEGAL_OVERRIDE_KEYS,
  MULTILINE_KEYS,
  parsedDraft,
  reviewSettingValue,
  utf8Bytes,
  type CatalogValue,
  type SettingDraft,
} from './settings/settingValues';
import { useSettingsSave, type SettingsUpdate } from './settings/useSettingsSave';
import { clearsDiscordChecks, discordKey, discordSummary } from './settings/discordRules';
import { MaintenancePanel } from '@shared/operations/MaintenancePanel';
import {
  adminCoreKeys,
  getSiteConfigBundle,
  type SiteConfigCatalogEntry,
} from '../features/operations/core';
import { LegalHoldPanel } from '../features/operations/LegalHoldPanel';

const DANGEROUS_GROUPS = new Set(['access', 'abuse', 'legal']);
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
const groupLabel = (t: TFunction, group: string) =>
  t(GROUP_LABEL_KEYS[group] ?? 'admin.settings.groups.unknown', { group });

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
  const [drafts, setDrafts] = useState<Record<string, SettingDraft>>({});
  const [params, setParams] = useSearchParams();
  const [confirmation, setConfirmation] = useState<SettingsUpdate | null>(null);
  const resetField = (key: string) => {
    save.reset();
    setDrafts((current) =>
      Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)),
    );
  };
  const editField = (key: string, draft: SettingDraft) => {
    const saved = authority.data?.values[key];
    // A field changed back to its original text is no longer a local edit.
    if (
      !draft.discord &&
      saved !== undefined &&
      (draft.isNull
        ? saved === null && !draft.text
        : saved !== null && draft.text === String(saved))
    ) {
      resetField(key);
      return;
    }
    save.reset();
    const previous = drafts[key];
    const entry = authority.data?.catalog.find((item) => item.key === key);
    if (
      previous &&
      entry &&
      saved !== undefined &&
      previous.original !== saved &&
      parsedDraft(entry, previous, t).value === saved
    )
      draft = { ...draft, original: saved };
    setDrafts((current) => ({ ...current, [key]: draft }));
  };
  const save = useSettingsSave(authority.refetch, () => setDrafts({}));
  const uncertain = save.outcome === 'unknown' ? save.variables : undefined;
  const pending: Record<string, CatalogValue> = {};
  const changedElsewhere: SiteConfigCatalogEntry[] = [];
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
      if (draft.original !== current) changedElsewhere.push(entry);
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
  const revealField = (entry: SiteConfigCatalogEntry) => {
    pendingFocus.current = { key: entry.key, group: entry.group };
    if (entry.key.startsWith('legal_privacy_')) setLegalDoc('privacy');
    else if (entry.key.startsWith('legal_terms_')) setLegalDoc('terms');
    const lang = entry.key.endsWith('_zh') ? 'zh' : entry.key.endsWith('_en') ? 'en' : null;
    if (lang && LEGAL_OVERRIDE_KEYS.includes(entry.key as never)) setLegalLang(lang);
    if (lang && DONATION_NOTICE_KEYS.includes(entry.key as never)) setNoticeLang(lang);
    selectGroup(entry.group);
  };
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target || search.trim() || target.group !== activeGroup) return;
    const field = document.getElementById(`site-setting-${target.key}`);
    const control = field?.querySelector<HTMLElement>(
      'input:enabled,textarea:enabled,select:enabled,button:enabled',
    );
    if (!control) return;
    pendingFocus.current = null;
    control.focus({ preventScroll: true });
    // A long document and its comparison can be taller than the viewport.
    // Centering the whole field would hide the focused editor above the header.
    const block =
      field && field.getBoundingClientRect().height > window.innerHeight * 0.6 ? 'start' : 'center';
    field?.scrollIntoView?.({ block, behavior: 'instant' });
  }, [activeGroup, legalDoc, legalLang, noticeLang, search, locationKey]);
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
  const confirmationChanged =
    confirmation !== null && confirmation.expected_revision !== authority.data?.revision;
  const saveDisabled =
    Boolean(uncertain) ||
    confirmationChanged ||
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
    busy: save.isPending || Boolean(uncertain),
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
    <div className="page settings-page">
      <DraftLeaveGuard
        dirty={pendingCount > 0 || Boolean(uncertain) || save.isPending}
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
            <>
              {save.outcome === 'refresh-failed' && (
                <p role="status">{t('admin.settings.savedRefreshFailed')}</p>
              )}
              <ErrorState
                error={authority.error}
                onRetry={() =>
                  save.outcome === 'refresh-failed' ? void save.refresh() : void authority.refetch()
                }
              />
            </>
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
                      <Button variant="ghost" onClick={() => revealField(entry)}>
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
            {changedElsewhere.length && !uncertain ? (
              <div role="alert" className="settings-errors">
                <p>{t('admin.settings.changedElsewhere')}</p>
                <ul>
                  {changedElsewhere.map((entry) => (
                    <li key={entry.key}>
                      <Button variant="ghost" onClick={() => revealField(entry)}>
                        {navigationLabel(t, entry.group)} · {catalogLabels[entry.key]}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {save.error && !uncertain ? (
              errorMessages[saveErrorMessage] ? (
                <p role="alert" className="field-error">
                  {errorMessages[saveErrorMessage]}
                </p>
              ) : save.outcome === 'conflict' &&
                saveErrorMessage === 'configuration conflict' &&
                !authority.error &&
                save.variables?.expected_revision !== authority.data.revision ? (
                changedElsewhere.length ? null : (
                  <p role="status">
                    {t(pendingCount ? 'admin.settings.refreshed' : 'admin.settings.alreadySaved')}
                  </p>
                )
              ) : (
                <ErrorState error={save.error} />
              )
            ) : null}
            {save.isSuccess && !save.isPending && !authority.error ? (
              <p role="status">
                {t(
                  save.data && BigInt(authority.data.revision) > BigInt(save.data.revision)
                    ? 'admin.settings.newerSaved'
                    : 'admin.settings.saved',
                )}
              </p>
            ) : null}
          </div>
          {uncertain ? (
            <div className="nb-savebar" role="alert">
              <p>{t('admin.settings.unconfirmed')}</p>
              <Button
                variant="primary"
                disabled={save.isPending}
                onClick={() => save.mutate(uncertain)}
              >
                {t('admin.settings.retryOriginal')}
              </Button>
            </div>
          ) : !search.trim() && EXTRA_GROUP_LABELS[activeGroup] ? (
            <p className="field-help">{t('admin.audit.settingsSavedSeparately')}</p>
          ) : (
            <SaveBar
              dirtyCount={pendingCount}
              scope={
                <>
                  {changedElsewhere.length ? (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => revealField(changedElsewhere[0])}
                    >
                      {t('admin.settings.reviewConflicts', { count: changedElsewhere.length })}
                    </Button>
                  ) : (
                    editedGroups.map((name) => navigationLabel(t, name)).join(' · ')
                  )}
                  {dangerousChanges && !changedElsewhere.length ? (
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
                {confirmationChanged && (
                  <strong className="field-error" role="alert">
                    {t('admin.settings.confirmationChanged')}
                  </strong>
                )}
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
                  const entry = authority.data?.catalog.find((item) => item.key === key);
                  if (!entry) return null;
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
                            {reviewSettingValue(t, entry, previous)} →{' '}
                            {reviewSettingValue(t, entry, value)}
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
