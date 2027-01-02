import { hasOwn } from '@shared/utils/hasOwn';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ApiError } from '@shared/query/http';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { observeStickyActions } from '@shared/components/ui/observeStickyActions';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import {
  Button,
  Field,
  Fields,
  FilterBar,
  Panel,
  PanelHead,
  PanelBody,
  SaveBar,
  Segmented,
} from '@shared/components/ui';
import { SettingsReview } from './settings/SettingsReview';
import { settingsLimit, settingsLimitMessage } from './settings/settingsBatch';
import './settings/settings.css';
import {
  DANGEROUS_GROUPS,
  REWARD_PAIRS,
  LEVEL_THRESHOLDS,
  settingDependency,
} from './settings/settingDependencies';
import { SettingField, type EditorProps } from './settings/SettingField';
import {
  catalogLocale,
  DONATION_NOTICE_KEYS,
  LEGAL_OVERRIDE_KEYS,
  MULTILINE_KEYS,
  parsedDraft,
  type CatalogValue,
  type SettingDraft,
} from './settings/settingValues';
import { useSettingsSave } from './settings/useSettingsSave';
import { MaintenancePanel } from '@shared/operations/MaintenancePanel';
import {
  adminCoreKeys,
  getSiteConfigBundle,
  type SiteConfigCatalogEntry,
  type SettingsUpdate,
} from '../features/operations/core';
import { LegalHoldPanel } from '../features/operations/LegalHoldPanel';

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
  resets: Readonly<Record<string, number>>;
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
  visible,
  multiline,
  ...editor
}: EditorProps & {
  name: string;
  entries: SiteConfigCatalogEntry[];
  visible: SiteConfigCatalogEntry[];
  multiline: MultilineSelection;
}) {
  const { t } = useTranslation();
  const field = (entry: SiteConfigCatalogEntry) => (
    <SettingField
      key={`${entry.key}:${multiline.resets[entry.key] ?? 0}`}
      entry={entry}
      {...editor}
    />
  );
  const isVisible = (entry: SiteConfigCatalogEntry) => visible.includes(entry);
  // Reuse the native editing host. Replacing a textarea with the same
  // value still loses the browser's undo history, selection and scroll.
  const documents = (items: SiteConfigCatalogEntry[], active: SiteConfigCatalogEntry) =>
    items.map((item) => (
      <RetainedSettingsPanel
        key={item.key}
        editor
        active={isVisible(item) && (multiline.searching || item === active)}
      >
        {field(item)}
      </RetainedSettingsPanel>
    ));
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
        description={t('admin.settings.groupCount', { count: visible.length })}
      />
      <PanelBody>
        <Fields columns={2}>
          {entries.map((entry) => {
            if (used.has(entry.key)) return null;
            if (LEGAL_OVERRIDE_KEYS.includes(entry.key as never)) {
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
                <div
                  key="legal-overrides"
                  className="settings-multiline-editor nb-field--span"
                  inert={!legalEntries.some(isVisible)}
                >
                  {!multiline.searching && ((hasPrivacy && hasTerms) || (zhEntry && enEntry)) && (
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
                  )}
                  {documents(legalEntries, activeEntry)}
                </div>
              );
            }
            if (DONATION_NOTICE_KEYS.includes(entry.key as never)) {
              noticeEntries.forEach((item) => used.add(item.key));
              const zhEntry = byKey.get('charity_donation_notice_zh');
              const enEntry = byKey.get('charity_donation_notice_en');
              const activeEntry = (multiline.noticeLang === 'zh' ? zhEntry : enEntry) ?? entry;
              return (
                <div
                  key="donation-notices"
                  className="settings-multiline-editor nb-field--span"
                  inert={!noticeEntries.some(isVisible)}
                >
                  {!multiline.searching && zhEntry && enEntry && (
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
                  )}
                  {documents(noticeEntries, activeEntry)}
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

function RetainedSettingsPanel({
  active,
  children,
  editor = false,
}: {
  active: boolean;
  children: ReactNode;
  editor?: boolean;
}) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  if (!active && !visited) return null;
  // In Firefox display:none destroys a textarea's undo history even if
  // the DOM node survives. Keep inactive documents laid out but inert.
  return editor ? (
    <div className="settings-editor-panel" inert={!active} aria-hidden={!active || undefined}>
      {children}
    </div>
  ) : (
    <div hidden={!active}>{children}</div>
  );
}

function focusSaveResult(message: HTMLElement | null, block: ScrollLogicalPosition = 'start') {
  // The original action has gone away. Leave a user who moved elsewhere alone.
  if (!message || document.activeElement !== document.body) return;
  message.focus({ preventScroll: true });
  message.scrollIntoView?.({ block, behavior: 'instant' });
}

function observeUnconfirmedSave(bar: HTMLDivElement | null) {
  const cleanup = observeStickyActions(bar);
  focusSaveResult(bar, bar?.hasAttribute('data-inline') ? 'start' : 'nearest');
  return cleanup;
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
  const [confirmation, setConfirmation] = useState<{
    request: SettingsUpdate;
    choose: boolean;
  } | null>(null);
  const [resets, setResets] = useState<Record<string, number>>({});
  const [discardReview, setDiscardReview] = useState(false);
  const clearHistory = (keys: string[]) => {
    const documents = keys.filter((key) => MULTILINE_KEYS.has(key));
    if (documents.length)
      setResets((old) => {
        const next = { ...old };
        for (const key of documents) next[key] = (next[key] ?? 0) + 1;
        return next;
      });
  };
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
  const save = useSettingsSave(authority.refetch, (input) => {
    clearHistory(Object.keys(input.values));
    setDrafts((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !hasOwn(input.values, key))),
    );
  });
  const uncertain = save.outcome === 'unknown' ? save.variables : undefined;
  const retryRequested = useRef(false);
  const savedNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (save.isPending || !retryRequested.current) return;
    retryRequested.current = false;
    if (save.isSuccess) focusSaveResult(savedNotice.current);
  }, [save.isPending, save.isSuccess]);
  const pending: Record<string, CatalogValue> = {};
  const changedElsewhere: SiteConfigCatalogEntry[] = [];
  const invalidDrafts: { entry: SiteConfigCatalogEntry; message: string }[] = [];
  const edited: SiteConfigCatalogEntry[] = [];
  for (const entry of authority.data?.catalog ?? []) {
    const draft = drafts[entry.key];
    if (!draft) continue;
    const parsed = parsedDraft(entry, draft, t);
    if (parsed.error !== null) {
      invalidDrafts.push({ entry, message: parsed.error });
      edited.push(entry);
      continue;
    }
    const current = authority.data?.values[entry.key];
    if (parsed.value !== current) {
      edited.push(entry);
      pending[entry.key] = parsed.value;
      if (draft.original !== current) changedElsewhere.push(entry);
    }
  }
  const pendingCount = edited.length;
  const dependency = settingDependency(t, { ...authority.data?.values, ...pending });
  const dependencyError = dependency?.message;
  const dependencyField =
    dependency && authority.data?.catalog.find((entry) => entry.key === dependency.key);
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
  const catalogGroups = useMemo(() => {
    if (!authority.data) return new Map<string, SiteConfigCatalogEntry[]>();
    const result = new Map<string, SiteConfigCatalogEntry[]>();
    for (const entry of authority.data.catalog) {
      if (
        entry.key === 'default_locale' ||
        !entry.write_endpoint.startsWith('/admin/api/site-config/')
      )
        continue;
      const list = result.get(entry.group) ?? [];
      list.push(entry);
      result.set(entry.group, list);
    }
    return result;
  }, [authority.data]);
  const groups = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    if (!needle) return catalogGroups;
    const result = new Map<string, SiteConfigCatalogEntry[]>();
    for (const [name, entries] of catalogGroups) {
      const matches = entries.filter((entry) =>
        `${entry.key} ${entry.title.en} ${entry.title.zh} ${entry.description.en} ${entry.description.zh}`
          .toLocaleLowerCase()
          .includes(needle),
      );
      if (matches.length) result.set(name, matches);
    }
    return result;
  }, [catalogGroups, search]);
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
  const allGroups = [...catalogGroups.keys()];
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
  const editedGroups = [...new Set(edited.map((entry) => entry.group))];
  const reviewDiscard =
    pendingCount > 1 ||
    changedElsewhere.length > 0 ||
    edited.some(
      (entry) =>
        entry.type === 'text' ||
        MULTILINE_KEYS.has(entry.key) ||
        (search.trim() ? !groups.get(entry.group)?.includes(entry) : entry.group !== activeGroup),
    );
  const discardScope =
    pendingCount === 1
      ? t('admin.settings.discardOne')
      : t('admin.settings.discardScope', { count: pendingCount });
  const discardLabel = reviewDiscard ? discardScope : t('admin.settings.discardAll');
  const discard = () => {
    setDiscardReview(false);
    clearHistory(Object.keys(drafts));
    setDrafts({});
    save.reset();
  };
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
  const request = authority.data
    ? { expected_revision: authority.data.revision, values: pending }
    : null;
  const limit = request ? settingsLimit(request) : null;
  // A rule set is normalized separately by the server. Offer a smaller selection
  // after a definite rejection, even when the exact encoded size wasn't known.
  const rejected =
    save.error instanceof ApiError && (save.error.status === 400 || save.error.status === 413);
  const canChoose = Boolean(limit || rejected) && Object.keys(pending).length > 1;
  const singleOver = limit && !canChoose;
  const overField = singleOver
    ? authority.data?.catalog.find((entry) => hasOwn(pending, entry.key))
    : null;
  const correction = hiddenErrors[0]?.entry ?? dependencyField ?? overField;
  const dangerousChanges = editedGroups.some((name) => DANGEROUS_GROUPS.has(name));
  const saveDisabled =
    Boolean(uncertain) ||
    invalidDrafts.length > 0 ||
    Boolean(dependencyError && !canChoose) ||
    singleOver ||
    changedElsewhere.length > 0 ||
    !Object.keys(pending).length ||
    Boolean(authority.error);
  const requestSave = () => {
    if (!request || saveDisabled || save.isPending) return;
    if (canChoose || dangerousChanges) setConfirmation({ request, choose: canChoose });
    else save.mutate(request);
  };
  const editor = {
    values: authority.data?.values ?? {},
    drafts,
    busy: save.isPending || Boolean(uncertain),
    onEdit: editField,
    onReset: (key: string) => {
      clearHistory([key]);
      resetField(key);
    },
    onClear: resetField,
    language: i18n.language,
    catalogLabels,
  };
  const multiline: MultilineSelection = {
    searching: Boolean(search.trim()),
    resets,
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
              <Field label={t('admin.settings.searchHelp')}>
                {(props) => (
                  <input
                    {...props}
                    name="site-config-search"
                    autoComplete="off"
                    className="settings-search"
                    type="search"
                    value={searchDraft}
                    placeholder={t('common.search')}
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
                    <WrappingSelect
                      {...props}
                      value={search.trim() ? '' : activeGroup}
                      onChange={(event) => selectGroup(event.target.value)}
                      options={[
                        ...(search.trim()
                          ? [{ value: '', label: t('admin.settings.searchResults') }]
                          : []),
                        ...[false, true].map((dangerous) => ({
                          label: t(
                            dangerous ? 'admin.settings.cautious' : 'admin.settings.regular',
                          ),
                          options: navigationGroups
                            .filter(
                              (name) =>
                                (DANGEROUS_GROUPS.has(name) ||
                                  name === 'legal-hold' ||
                                  name === 'maintenance') === dangerous,
                            )
                            .map((name) => ({
                              value: name,
                              label:
                                navigationLabel(t, name) +
                                (editedGroups.includes(name)
                                  ? ' · ' + t('admin.settings.unsaved')
                                  : ''),
                            })),
                        })),
                      ]}
                    />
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
              {matchedTools.map((name) => (
                <Button key={name} variant="secondary" onClick={() => selectGroup(name)}>
                  {navigationLabel(t, name)}
                </Button>
              ))}
              {search.trim() && !groups.size && !matchedTools.length && (
                <EmptyState
                  title={t('admin.settings.ordinaryEmpty')}
                  body={t('admin.settings.ordinaryEmptyBody')}
                />
              )}
              {[...catalogGroups].map(([name, all]) => {
                const visible = multiline.searching
                  ? (groups.get(name) ?? [])
                  : name === activeGroup
                    ? all
                    : [];
                const entries =
                  visible === all
                    ? all
                    : all.filter((item) => MULTILINE_KEYS.has(item.key) || visible.includes(item));
                if (!entries.length) return null;
                return (
                  <RetainedSettingsPanel key={name} editor active={visible.length > 0}>
                    <Group
                      name={name}
                      entries={entries}
                      visible={visible}
                      multiline={multiline}
                      {...editor}
                    />
                  </RetainedSettingsPanel>
                );
              })}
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
              <p role="status" ref={savedNotice} tabIndex={-1}>
                {t(
                  save.data && BigInt(authority.data.revision) > BigInt(save.data.revision)
                    ? 'admin.settings.newerSaved'
                    : 'admin.settings.saved',
                )}
                {pendingCount > 0 && (
                  <> {t('admin.settings.batchRemaining', { remaining: pendingCount })}</>
                )}
              </p>
            ) : null}
          </div>
          {uncertain ? (
            <div
              ref={observeUnconfirmedSave}
              className="nb-savebar nb-sticky-actions"
              role="alert"
              tabIndex={-1}
            >
              <p>{t('admin.settings.unconfirmed')}</p>
              <Button
                variant="primary"
                disabled={save.isPending}
                onClick={() => {
                  retryRequested.current = true;
                  save.mutate(uncertain);
                }}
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
                  ) : correction ? (
                    <Button variant="link" size="sm" onClick={() => revealField(correction)}>
                      {t('admin.settings.goToSetting', { title: catalogLabels[correction.key] })}
                    </Button>
                  ) : (
                    editedGroups.map((name) => navigationLabel(t, name)).join(' · ')
                  )}
                  {limit && !changedElsewhere.length && !invalidDrafts.length ? (
                    <small className="settings-save-warning">
                      {settingsLimitMessage(t, limit)}
                      {singleOver && <> {t('admin.settings.batchShorten')}</>}
                    </small>
                  ) : dangerousChanges && !changedElsewhere.length && !correction ? (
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
              onDiscard={() => (reviewDiscard ? setDiscardReview(true) : discard())}
              saveLabel={
                save.isPending
                  ? t('common.working')
                  : t(canChoose ? 'admin.settings.batchChoose' : 'admin.settings.saveAll')
              }
              discardLabel={discardLabel}
              dirtyLabel={(count) => t('admin.settings.pendingChanges', { count })}
            />
          )}
          {discardReview && (
            <ConfirmDialog
              open
              danger
              title={
                pendingCount === 1
                  ? t('admin.settings.discardOneTitle')
                  : t('admin.settings.discardTitle', { count: pendingCount })
              }
              description={t('admin.settings.discardHelp')}
              confirmLabel={discardScope}
              cancelLabel={t('admin.settings.keepEdits')}
              onCancel={() => setDiscardReview(false)}
              onConfirm={discard}
            >
              <ul className="settings-discard-list">
                {edited.map((entry) => (
                  <li key={entry.key}>
                    {navigationLabel(t, entry.group)} · <strong>{catalogLabels[entry.key]}</strong>
                  </li>
                ))}
              </ul>
            </ConfirmDialog>
          )}
          {confirmation && (
            <SettingsReview
              {...confirmation}
              bundle={authority.data}
              catalogLabels={catalogLabels}
              disabled={saveDisabled}
              busy={save.isPending}
              onCancel={() => setConfirmation(null)}
              onSubmit={(input) => {
                save.mutate(input);
                setConfirmation(null);
              }}
            />
          )}
        </>
      ) : null}
    </div>
  );
}
