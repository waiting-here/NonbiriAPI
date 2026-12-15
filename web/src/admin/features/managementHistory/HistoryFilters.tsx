import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, FilterBar, Note } from '@shared/components/ui';
import { AgentTime } from '@shared/agent/AgentParts';
import actionTitles from '../../../../../internal/managementlog/action_titles.json';
import { historyFilterFields as filterFields, type Filter } from './api';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { createTimeDraft, timeDraftValue, type TimeDraft } from '@shared/time';
import { lastMillis, textProblem, sources, outcomes, type HistoryField } from './historyScope';

const domains = [
  'users',
  'donations',
  'donation-keys',
  'donation-sources',
  'mainstream-channels',
  'charity-models',
  'model-bindings',
  'charity-binding-presets',
  'charity-price-templates',
  'endpoint-tags',
  'endpoint-tag-rules',
  'gateway-model-capabilities',
  'config',
  'blacklist',
  'reports',
  'announcements',
  'maintenance',
  'alerts',
  'abuse-audit',
  'activities',
  'attendance',
  'limited-activities',
  'inactivity-policy',
  'pools',
  'credit-fund',
  'rewards',
  'gacha',
  'games',
  'legal-holds',
  'ai',
  'agent-requests',
  'branding',
  'egress',
  'endpoint-backoff-policy',
  'donation-key-failure-policy',
  'management-operations',
];

function timeFilterDraft(value?: number) {
  return createTimeDraft(value ? Math.floor(value / 1000) : null, 'second');
}
function timeFilterMillis(draft: TimeDraft, original?: number) {
  if (draft.text === draft.originalText && !draft.invalidInput) return original ?? null;
  const instant = timeDraftValue(draft);
  return typeof instant === 'number' ? instant * 1000 : instant;
}

const inputs = [
  'search',
  'actor_id',
  'authorizer_id',
  'action',
  'event_id',
  'target_kind',
  'target_id',
] as const;
type TextField = (typeof inputs)[number];
type SelectName = 'source' | 'outcome' | 'domain';

function textFields(filter: Filter): Record<string, string> {
  return Object.fromEntries(inputs.map((key) => [key, filter[key] ?? '']));
}
const preciseFields = [
  'time_from',
  'time_to',
  ...inputs.filter((name) => name !== 'search'),
] as const;

export function HistoryFilters({
  filter,
  invalid,
  onSelect,
  onDiscard,
  onApply,
  onDraftChange,
}: {
  filter: Filter;
  invalid: HistoryField[];
  onSelect: (name: SelectName, value: string) => void;
  onDiscard: () => void;
  onApply: (value: Filter) => void;
  onDraftChange: (dirty: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState<Record<string, string>>(() => textFields(filter));
  const [from, setFrom] = useState(() => timeFilterDraft(filter.time_from));
  const [to, setTo] = useState(() => timeFilterDraft(filter.time_to));
  const [seed, setSeed] = useState(filter);
  const [expanded, setExpanded] = useState(
    invalid.some((field) => preciseFields.some((key) => key === field)),
  );
  const [check, setCheck] = useState(false);
  const applied = preciseFields.filter((key) => filter[key] !== undefined && filter[key] !== '');
  const start = timeFilterMillis(from, filter.time_from);
  const end = timeFilterMillis(to, filter.time_to);
  const unsupportedTime = [start, end].some((n) => n != null && (n <= 0 || n > lastMillis));
  const invalidRange =
    start === undefined ||
    end === undefined ||
    unsupportedTime ||
    (start !== null && end !== null && start >= end);
  const needKind = Boolean(draft.target_id?.trim() && !draft.target_kind?.trim());

  // Keep unrelated drafts when leaving a group or dropping a single filter.
  if (filterFields.some((name) => seed[name] !== filter[name])) {
    setSeed(filter);
    setCheck(false);
    const next = { ...draft };
    for (const name of inputs) {
      if (seed[name] !== filter[name]) next[name] = filter[name] ?? '';
    }
    setDraft(next);
    if (seed.time_from !== filter.time_from) setFrom(timeFilterDraft(filter.time_from));
    if (seed.time_to !== filter.time_to) setTo(timeFilterDraft(filter.time_to));
  }
  const inputValue = (key: TextField) => {
    const value = draft[key] ?? '';
    return filter[key] === value ? value : value.trim();
  };
  const fieldError = (key: TextField) => {
    if (key === 'target_kind' && needKind) return t('admin.managementHistory.needKind');
    const error = textProblem(key, inputValue(key));
    if (typeof error === 'number') return t('admin.managementHistory.inputBytes', { bytes: error });
    if (error === 'text') return t('admin.managementHistory.invalidText');
    if (error === 'token') return t('admin.managementHistory.invalidToken');
  };
  const missing = invalid.some((name) => {
    if (name === 'time_from') return start == null;
    if (name === 'time_to') return end == null;
    if (name === 'group_key' || name === 'source' || name === 'domain' || name === 'outcome')
      return true;
    return !inputValue(name);
  });
  const hasDraft =
    from.invalidInput ||
    to.invalidInput ||
    start !== (filter.time_from ?? null) ||
    end !== (filter.time_to ?? null) ||
    inputs.some((key) => inputValue(key) !== (filter[key] ?? ''));
  useEffect(() => onDraftChange(Boolean(hasDraft)), [hasDraft, onDraftChange]);
  const field = (name: TextField) => (
    <Field
      label={t(`admin.managementHistory.fields.${name}`)}
      key={name}
      error={
        check || (name === 'target_kind' && invalid.includes('target_id'))
          ? fieldError(name)
          : undefined
      }
    >
      {(props) => (
        <input
          {...props}
          type="text"
          list={name === 'action' || name === 'target_kind' ? `history-options-${name}` : undefined}
          value={draft[name] ?? ''}
          onChange={(event) => {
            const { value } = event.currentTarget;
            setDraft((old) => ({ ...old, [name]: value }));
          }}
        />
      )}
    </Field>
  );
  const select = (name: SelectName, values: string[], labelGroup: string) => (
    <Field label={t(`admin.managementHistory.fields.${name}`)} key={name}>
      {(props) => (
        <select
          {...props}
          value={filter[name] ?? ''}
          onChange={(event) => onSelect(name, event.target.value)}
        >
          <option value="">{t('admin.managementHistory.all')}</option>
          {filter[name] && !values.includes(filter[name]) && (
            <option value={filter[name]}>{filter[name]}</option>
          )}
          {values.map((value) => (
            <option key={value} value={value}>
              {t(`admin.managementHistory.${labelGroup}.${value}`, { defaultValue: value })}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
  return (
    <>
      {invalid.length > 0 && (
        <Note
          tone="warn"
          action={
            <Button type="button" variant="secondary" size="sm" onClick={onDiscard}>
              {t('admin.managementHistory.dropInvalid')}
            </Button>
          }
        >
          {invalid.includes('search') && <p>{t('admin.managementHistory.missingSearch')}</p>}
          {invalid.some((name) => name !== 'search') && (
            <p>
              {t('admin.managementHistory.invalidLink', {
                fields: invalid
                  .filter((name) => name !== 'search')
                  .map((name) => t(`admin.managementHistory.fields.${name}`))
                  .join(' · '),
              })}
            </p>
          )}
        </Note>
      )}
      <FilterBar
        submitDisabled={missing}
        ariaLabel={t('admin.managementHistory.fields.search')}
        activeCount={applied.length}
        onReset={() => {
          setDraft({});
          setExpanded(false);
          setFrom(timeFilterDraft());
          setTo(timeFilterDraft());
          setCheck(false);
          onApply({});
        }}
        onSubmit={() => {
          if (invalidRange || inputs.some(fieldError)) {
            if (invalidRange || inputs.some((name) => name !== 'search' && fieldError(name)))
              setExpanded(true);
            setCheck(true);
            return;
          }
          const next: Filter = { ...filter };
          if (start === null) delete next.time_from;
          else next.time_from = start;
          if (end === null) delete next.time_to;
          else next.time_to = end;
          for (const key of inputs) {
            const value = inputValue(key);
            if (value) next[key] = value;
            else delete next[key];
          }
          setCheck(false);
          onApply(next);
        }}
        search={
          <>
            <Field
              label={t('admin.managementHistory.fields.search')}
              error={check ? fieldError('search') : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  type="search"
                  placeholder={t('admin.managementHistory.example')}
                  title={t('admin.managementHistory.searchHelp')}
                  value={draft.search ?? ''}
                  onChange={(event) => setDraft((old) => ({ ...old, search: event.target.value }))}
                />
              )}
            </Field>
            {select('source', sources, 'sources')}
            {select('outcome', outcomes, 'outcomes')}
            {select('domain', domains, 'domains')}
          </>
        }
        footer={
          <div className="management-history__refine">
            <details open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
              <summary>
                {t('common.moreFilters')}
                <span className="nb-muted nb-small">{t('admin.managementHistory.advanced')}</span>
              </summary>
              <div className="management-history__extra">
                <p className="management-history__filter-help nb-small nb-muted">
                  {t('admin.managementHistory.searchHelp')}
                </p>
                <div className="management-history__dates">
                  <TimeInput
                    label={t('admin.managementHistory.fields.time_from')}
                    station="admin"
                    showZoneHint={false}
                    draft={from}
                    onChange={setFrom}
                  />
                  <TimeInput
                    label={t('admin.managementHistory.fields.time_to')}
                    station="admin"
                    showZoneHint={false}
                    draft={to}
                    onChange={setTo}
                  />
                </div>
                <div className="management-history__zone">
                  <TimeContextNotice station="admin" />
                </div>
                <div className="management-history__ids">
                  {field('actor_id')}
                  {field('authorizer_id')}
                  {field('action')}
                  {field('event_id')}
                  {field('target_kind')}
                  {field('target_id')}
                  <datalist id="history-options-action">
                    {Object.entries(actionTitles)
                      .filter(([id]) => !filter.domain || id.startsWith(filter.domain + '/'))
                      .map(([id, label]) => (
                        <option
                          key={id}
                          value={id.split('/').at(-1)}
                          label={i18n.language.startsWith('zh') ? label.zh : label.en}
                        />
                      ))}
                  </datalist>
                  <datalist id="history-options-target_kind">
                    {[
                      'users',
                      'user',
                      'steward',
                      'donations',
                      'donation',
                      'donation_key',
                      'model',
                      'charity-models',
                      'charity_model',
                      'charity-price-templates',
                      'reports',
                      'report_case',
                      'report',
                      'announcements',
                      'alerts',
                      'alert',
                      'agent_driver',
                      'reward_campaign',
                      'reward_claim',
                      'credit_fund',
                      'cleanup_job',
                    ].map((kind) => (
                      <option key={kind} value={kind} />
                    ))}
                  </datalist>
                </div>
                <p className="management-history__filter-help nb-small nb-muted">
                  {t('admin.managementHistory.filterHelp')}
                </p>
                {check && invalidRange && (
                  <Note tone="warn" role="alert">
                    {t(
                      unsupportedTime
                        ? 'admin.managementHistory.badTime'
                        : 'admin.managementHistory.invalidRange',
                    )}
                  </Note>
                )}
              </div>
            </details>
            {!expanded && applied.length > 0 && (
              <div className="management-history__applied nb-muted nb-small">
                {applied.map((key) => (
                  <span key={key}>
                    {t(`admin.managementHistory.fields.${key}`)}{' '}
                    {typeof filter[key] === 'number' ? (
                      <AgentTime value={filter[key]} />
                    ) : (
                      filter[key]
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>
        }
      />
    </>
  );
}
