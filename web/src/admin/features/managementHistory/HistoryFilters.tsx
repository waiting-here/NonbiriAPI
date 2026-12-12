import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FilterBar, Note } from '@shared/components/ui';
import { AgentTime } from '@shared/agent/AgentParts';
import actionTitles from '../../../../../internal/managementlog/action_titles.json';
import { historyFilterFields as filterFields, type Filter } from './api';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { createTimeDraft, timeDraftValue, type TimeDraft } from '@shared/time';

const sources = ['web', 'caller_key', 'mainstream_rule', 'ai_auto', 'ai_manual'];
const outcomes = ['succeeded', 'partial', 'failed', 'rejected', 'no_change', 'accepted', 'unknown'];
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

function textFields(filter: Filter): Record<string, string> {
  return Object.fromEntries(
    filterFields
      .filter((key) => key !== 'time_from' && key !== 'time_to')
      .map((key) => [key, filter[key] ?? '']),
  );
}
const preciseFields = [
  'time_from',
  'time_to',
  'actor_id',
  'authorizer_id',
  'action',
  'event_id',
  'target_kind',
  'target_id',
] as const;

export function HistoryFilters({
  filter,
  onApply,
  onDraftChange,
}: {
  filter: Filter;
  onApply: (value: Filter) => void;
  onDraftChange: (dirty: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState<Record<string, string>>(() => textFields(filter));
  const [from, setFrom] = useState(() => timeFilterDraft(filter.time_from));
  const [to, setTo] = useState(() => timeFilterDraft(filter.time_to));
  const textSeed = JSON.stringify(
    filterFields
      .filter((key) => !['source', 'outcome', 'domain'].includes(key))
      .map((key) => filter[key]),
  );
  const [seededFor, setSeededFor] = useState(textSeed);
  const [expanded, setExpanded] = useState(false);
  const [check, setCheck] = useState(false);
  const applied = preciseFields.filter((key) => filter[key] !== undefined && filter[key] !== '');
  const start = timeFilterMillis(from, filter.time_from);
  const end = timeFilterMillis(to, filter.time_to);
  const invalidRange =
    start === undefined || end === undefined || (start !== null && end !== null && start >= end);
  const needKind = Boolean(draft.target_id?.trim() && !draft.target_kind?.trim());

  if (seededFor !== textSeed) {
    setSeededFor(textSeed);
    setCheck(false);
    setDraft(textFields(filter));
    setFrom(timeFilterDraft(filter.time_from));
    setTo(timeFilterDraft(filter.time_to));
  }
  const hasDraft =
    from.invalidInput ||
    to.invalidInput ||
    start !== (filter.time_from ?? null) ||
    end !== (filter.time_to ?? null) ||
    filterFields.some(
      (key) =>
        !['time_from', 'time_to', 'source', 'outcome', 'domain', 'group_key'].includes(key) &&
        (draft[key] ?? '').trim() !== (filter[key] ?? ''),
    );
  useEffect(() => onDraftChange(Boolean(hasDraft)), [hasDraft, onDraftChange]);
  const field = (name: string) => (
    <Field
      label={t(`admin.managementHistory.fields.${name}`)}
      key={name}
      error={
        name === 'target_kind' && check && needKind
          ? t('admin.managementHistory.needKind')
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
  const select = (name: string, values: string[], labelGroup: string) => (
    <Field label={t(`admin.managementHistory.fields.${name}`)} key={name}>
      {(props) => (
        <select
          {...props}
          value={filter[name as keyof Filter] ?? ''}
          onChange={(event) => {
            onApply({ ...filter, [name]: event.target.value || undefined });
          }}
        >
          <option value="">{t('admin.managementHistory.all')}</option>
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
    <FilterBar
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
        if (invalidRange || needKind) {
          setExpanded(true);
          setCheck(true);
          return;
        }
        const next: Filter = {};
        if (start !== null) next.time_from = start;
        if (end !== null) next.time_to = end;
        for (const key of filterFields) {
          if (key === 'time_from' || key === 'time_to' || key === 'group_key') continue;
          const value = ['source', 'outcome', 'domain'].includes(key)
            ? filter[key]
            : draft[key]?.trim();
          if (value) next[key] = value;
        }
        setCheck(false);
        onApply(next);
      }}
      search={
        <>
          <Field label={t('admin.managementHistory.fields.search')}>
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
                    'user',
                    'donation',
                    'donation_key',
                    'model',
                    'report',
                    'alert',
                    'agent_driver',
                    'reward_campaign',
                    'reward_claim',
                    'credit_fund',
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
                  {t('admin.managementHistory.invalidRange')}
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
  );
}
