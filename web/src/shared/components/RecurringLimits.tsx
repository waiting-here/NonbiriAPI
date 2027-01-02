import { BreakablePathText } from './BreakablePathText';
import { withWordBreaks } from './messageText';
import { StewardPermissionNotice } from './StewardPermissionNotice';
import { useQuotaPermissionDenied } from './charity/donationActionAccess';
import { DateTimeControl } from '@shared/components/ui/DateTimeControl';
import { SuggestInput } from '@shared/components/ui/SuggestInput';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { FormActions } from '@shared/components/ui/Fields';
import { Fields } from '@shared/components/ui/Fields';
import { Field } from '@shared/components/ui/Field';
import { Button, RetryButton } from '@shared/components/ui/Button';
import { Note } from '@shared/components/ui/Note';
import { Fold } from '@shared/components/ui/Fold';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useRetainedOperation } from '../../admin/features/operations/useRetainedOperation';
import type { OperationContext } from '@shared/operations/useRetainedOperation';
import {
  captureStationSession,
  clearStationSession,
  isStationSessionChanged,
  stationSessionMatches,
  type CharityManagementFrame,
} from '@shared/charityManagement';
import { ApiError, isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { CreditText } from './CreditText';
import { QuotaAmountField } from './QuotaAmountField';
import { displayQuotaAmount, quotaInput, validQuotaInput } from '@shared/utils/quotaAmounts';
import {
  getRecurringLimits,
  isHourlyInterval,
  putRecurringLimits,
  recurringLimitsDraftKey,
  recurringLimitsKeys,
  type RecurringLimitAlignment,
  type RecurringLimitInterval,
  type RecurringLimitMetric,
  type RecurringLimitMode,
  type RecurringLimitRole,
  type RecurringLimitRuleInput,
  type RecurringLimitRuleView,
  type RecurringLimitsResponse,
  type RecurringLimitsWritePayload,
  type RecurringLimitsWriteReceipt,
} from '@shared/operations/recurringLimits';
import {
  browserTimeZone,
  fetchTimeZones,
  fetchRecurrence,
  formatOffset,
  type TimeStation,
} from '@shared/time';
import { useCharityModelScope } from './charityModelScopeContext';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { ErrorState, LoadingState } from './States';
import { copyForRecurringLimits, type RecurringLimitsCopy } from './recurringLimitsCopy';
import {
  recurringLimitDraftFromView,
  recurringLimitRuleStructureChanged,
  type RecurringLimitDraft,
} from './recurringLimitsState';
import './recurringLimits.css';

const MAX_RULES = 16;
const TIME_ZONE = /^[A-Za-z0-9_+/-]{1,64}$/;

type DraftRule = RecurringLimitDraft;

interface RuleComparison {
  authority: RecurringLimitsResponse;
  attempted: RecurringLimitsWritePayload;
}

interface RecurringLimitsProps {
  upstreamModelID?: string;
  /** Keep drafts and pending writes mounted without refetching hidden rules. */
  visible?: boolean;
  disabled?: boolean;
  role: RecurringLimitRole;
  donationId: string;
  keyId: string;
  accountId: string;
  readOnly?: boolean;
  onSaved?: (receipt: RecurringLimitsWriteReceipt) => void;
  onCapabilityLoss?: () => void;
  onQuotaDenied?: () => void;
}

interface RuleCardProps {
  copy: RecurringLimitsCopy;
  draft: DraftRule;
  index: number;
  total: number;
  view?: RecurringLimitRuleView;
  editable: boolean;
  disabled: boolean;
  expanded: boolean;
  visible: boolean;
  zones: readonly string[];
  serverNow: number;
  locale: 'en' | 'zh';
  station: TimeStation;
  onToggle: () => void;
  onChange: (update: Partial<RecurringLimitRuleInput>) => void;
  onDelete: () => void;
  onMove: (direction: -1 | 1, button: HTMLButtonElement) => void;
  toggleRef: (button: HTMLButtonElement | null) => void;
}

function draftFromResponse(response: RecurringLimitsResponse): DraftRule[] {
  return response.rules.map((rule) => recurringLimitDraftFromView(rule));
}

function payloadRuleFromDraft(rule: DraftRule): RecurringLimitRuleInput {
  return {
    id: rule.id,
    mode: rule.mode,
    interval: rule.interval,
    alignment: rule.alignment,
    anchor_local: rule.anchor_local ?? null,
    time_zone: rule.time_zone,
    week_starts_on: rule.week_starts_on,
    metric: rule.metric,
    limit: quotaInput(rule.limit, rule.metric),
  };
}

function payloadRulesFromDraft(rules: readonly DraftRule[]): RecurringLimitRuleInput[] {
  return rules.map(payloadRuleFromDraft);
}

function sameRule(a: RecurringLimitRuleInput, b: RecurringLimitRuleInput): boolean {
  return !recurringLimitRuleStructureChanged(a, b) && a.id === b.id && a.limit === b.limit;
}

function sameRuleSet(
  baseline: readonly RecurringLimitRuleInput[],
  draft: readonly RecurringLimitRuleInput[],
): boolean {
  return (
    baseline.length === draft.length &&
    baseline.every((rule, index) => {
      const next = draft[index];
      return next !== undefined && sameRule(rule, next);
    })
  );
}

function sameWritePayload(a: RecurringLimitsWritePayload, b: RecurringLimitsWritePayload) {
  return a.expected_revision === b.expected_revision && sameRuleSet(a.rules, b.rules);
}

function validTimeZone(value: string, zones: readonly string[]): boolean {
  return (
    TIME_ZONE.test(value) &&
    value !== 'Local' &&
    !value.startsWith('/') &&
    !value.includes('..') &&
    zones.includes(value)
  );
}

function validCombination(rule: RecurringLimitRuleInput): boolean {
  if (rule.alignment === 'exact_time' && !rule.anchor_local) return false;
  if (rule.mode === 'sliding') return rule.alignment === null && rule.week_starts_on === null;
  if (
    rule.alignment === null ||
    (isHourlyInterval(rule.interval) && rule.alignment !== 'first_success')
  )
    return false;
  if (rule.alignment === 'calendar' && rule.interval === 'week') {
    return rule.week_starts_on !== null && rule.week_starts_on >= 1 && rule.week_starts_on <= 7;
  }
  return rule.week_starts_on === null;
}

function draftValidationError(
  rules: readonly DraftRule[],
  zones: readonly string[] | undefined,
  copy: RecurringLimitsCopy,
  anchorRequired: string,
): string | undefined {
  if (rules.length > MAX_RULES) return copy.maxRules;
  for (const rule of rules) {
    if (rule.limit === '') return copy.missingLimit;
    if (!validQuotaInput(rule.limit, rule.metric)) {
      return copy.invalidLimit;
    }
    if (zones && !validTimeZone(rule.time_zone, zones)) return copy.invalidTimeZone;
    if (
      rule.mode === 'reset' &&
      !isHourlyInterval(rule.interval) &&
      rule.alignment === 'exact_time' &&
      !rule.anchor_local
    )
      return anchorRequired;
    if (!validCombination(rule)) return copy.invalidCombination;
  }
  return undefined;
}

function newDraftRule(id: string, zone: string): DraftRule {
  return {
    draftId: id,
    id: null,
    mode: 'reset',
    interval: '5h',
    alignment: 'first_success',
    anchor_local: null,
    time_zone: zone,
    week_starts_on: null,
    metric: 'calls',
    limit: '',
  };
}

function metricWithUnit(
  value: string | null | undefined,
  metric: RecurringLimitMetric,
  copy: RecurringLimitsCopy,
): string {
  const rendered = displayQuotaAmount(value, metric);
  if (rendered === '—') return rendered;
  return copy.formatMetricValue(rendered, metric);
}

function progressPercent(view: RecurringLimitRuleView | undefined): number {
  if (!view) return 0;
  try {
    const parse = (value: string) => {
      if (view.metric !== 'credits') return BigInt(value);
      const [whole = '0', fraction = ''] = value.split('.');
      return BigInt(whole) * 1_000n + BigInt(fraction.padEnd(3, '0') || '0');
    };
    const limit = parse(view.limit);
    const used = parse(view.used);
    const reserved = parse(view.reserved);
    if (limit <= 0n) return used + reserved > 0n ? 100 : 0;
    const hundredths = Number(((used + reserved) * 10_000n) / limit) / 100;
    return Math.min(100, Math.max(0, Number.isFinite(hundredths) ? hundredths : 0));
  } catch {
    return 0;
  }
}

function offsetAt(epoch: number, zone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date(epoch * 1000));
    const name = parts.find((part) => part.type === 'timeZoneName')?.value;
    if (name) return name.replace(/^GMT/, 'UTC');
  } catch {
    // The selected zone is validated against the server registry before save.
  }
  return null;
}

function localInZone(epoch: number, zone: string, locale: 'en' | 'zh'): string | null {
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: zone,
    }).format(new Date(epoch * 1000));
  } catch {
    return null;
  }
}

function zoneHint(
  zone: string,
  serverNow: number,
  locale: 'en' | 'zh',
  copy: RecurringLimitsCopy,
): string {
  const local = localInZone(serverNow, zone, locale);
  const offset = offsetAt(serverNow, zone);
  if (local === null) return [zone, offset, copy.localUnavailable].filter(Boolean).join(' · ');
  return copy.zoneExample(zone, offset ?? copy.offsetUnavailable, local);
}

function timeValue(
  epoch: number | null,
  zone: string,
  locale: 'en' | 'zh',
  copy: RecurringLimitsCopy,
  kind: 'period' | 'transition',
  formatDateTime: ReturnType<typeof useDateTimeFormatter>,
  displayLabel: string,
  displayZone: string | null,
): string {
  if (epoch === null) return copy.noPeriod;
  const offset = offsetAt(epoch, zone);
  const label = zone === 'UTC' ? zone : `${zone} ${offset ?? copy.offsetUnavailable}`;
  // Confirmed period boundaries are still exact instants even if the browser
  // lacks a zone supported by the server. Keep seconds and identify UTC.
  const local = localInZone(epoch, zone, locale);
  const business =
    local === null
      ? `${label} · ${new Date(epoch * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`
      : `${local} (${label})`;
  if (displayZone === zone || (displayZone && offset === displayZone)) return business;
  const displayed = `${displayLabel}: ${formatDateTime(epoch)}`;
  return kind === 'period'
    ? copy.periodValue(business, displayed)
    : copy.transitionValue(business, displayed);
}

function quotaExplanation(text: string) {
  return withWordBreaks(text, [
    '仍按',
    '原规则',
    '在途',
    '如实',
    '密钥',
    '限额',
    '额度',
    '协管',
    '管理员',
    '捐赠人',
    '重置',
    '滑动',
    '所选',
  ]);
}

// Formatters choose the punctuation and spacing. Leave their text intact for
// selection, but let a complete clock or offset move together to the next line.
function QuotaTimeText({ value }: { value: string }) {
  const parts = value.split(
    /(UTC[+−-]\d{1,2}(?::\d{2}){0,2}\)?|\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}|\d{1,4}\/\d{1,2}\/\d{1,4}|\d{1,2}:\d{2}(?::\d{2})?(?:\s+(?:AM|PM))?)/u,
  );
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="recurring-limits__clock">
        {part}
      </span>
    ) : (
      <BreakablePathText key={index} value={part} />
    ),
  );
}

function stateClass(state: string | undefined): string {
  if (state === 'limited') return 'recurring-limits__state--limited';
  if (state === 'waiting_first_success') return 'recurring-limits__state--waiting';
  return 'recurring-limits__state--available';
}

function RuleUsage({
  copy,
  view,
  draft,
  locale,
}: {
  copy: RecurringLimitsCopy;
  view?: RecurringLimitRuleView;
  draft: DraftRule;
  locale: 'en' | 'zh';
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const context = useDisplayTimeContext();
  const displayLabel =
    context.mode === 'site' ? (locale === 'zh' ? '站点时间' : 'Site time') : copy.browserTime;
  const minutes = context.offset_minutes;
  const displayZone =
    context.mode === 'browser'
      ? browserTimeZone()
      : minutes === null
        ? null
        : minutes === 0
          ? 'UTC'
          : 'UTC' +
            (minutes < 0 ? '-' : '+') +
            Math.floor(Math.abs(minutes) / 60) +
            (minutes % 60 ? ':' + String(Math.abs(minutes) % 60).padStart(2, '0') : '');
  if (!view) {
    return <p className="recurring-limits__new-note">{quotaExplanation(copy.preserveUsage)}</p>;
  }
  const display = (value: string) =>
    view.metric === 'credits' ? (
      <CreditText
        i18nKey="common.modelLimits.creditAmount"
        amounts={{ amount: displayQuotaAmount(value, view.metric) }}
      />
    ) : (
      metricWithUnit(value, view.metric, copy)
    );
  const period =
    view.period_start !== null && view.period_end !== null
      ? `${timeValue(view.period_start, view.time_zone, locale, copy, 'period', formatDateTime, displayLabel, displayZone)} — ${timeValue(view.period_end, view.time_zone, locale, copy, 'period', formatDateTime, displayLabel, displayZone)}`
      : copy.noPeriod;
  const next =
    view.next_transition_at === null
      ? draft.mode === 'sliding'
        ? copy.slidingRecovery
        : copy.noPeriod
      : timeValue(
          view.next_transition_at,
          view.time_zone,
          locale,
          copy,
          'transition',
          formatDateTime,
          displayLabel,
          displayZone,
        );
  return (
    <div className="recurring-limits__usage" aria-label={copy.usage}>
      {view.effective_at !== undefined ? (
        <p>
          {locale === 'zh' ? '统计起点' : 'Tracking started'}:{' '}
          <QuotaTimeText value={formatDateTime(view.effective_at)} />
        </p>
      ) : null}
      <dl className="recurring-limits__metrics">
        <div>
          <dt>{copy.used}</dt>
          <dd title={view.used}>{display(view.used)}</dd>
        </div>
        <div>
          <dt>{copy.reserved}</dt>
          <dd title={view.reserved}>{display(view.reserved)}</dd>
        </div>
        <div>
          <dt>{copy.remaining}</dt>
          <dd title={view.remaining}>{display(view.remaining)}</dd>
        </div>
        <div>
          <dt>{copy.limit}</dt>
          <dd title={view.limit}>{display(view.limit)}</dd>
        </div>
      </dl>
      <div
        className="recurring-limits__progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPercent(view)}
        aria-valuetext={`${copy.used}: ${metricWithUnit(view.used, view.metric, copy)}; ${copy.reserved}: ${metricWithUnit(view.reserved, view.metric, copy)}; ${copy.remaining}: ${metricWithUnit(view.remaining, view.metric, copy)}`}
      >
        <span style={{ width: `${progressPercent(view)}%` }} />
      </div>
      {view.state === 'waiting_first_success' ? (
        <p className="recurring-limits__state-help">{quotaExplanation(copy.waitingFirstSuccess)}</p>
      ) : null}
      {view.mode === 'reset' && view.period_start !== null && view.period_end !== null ? (
        <>
          <p className="recurring-limits__time">
            <strong>{quotaExplanation(copy.period)}:</strong> <QuotaTimeText value={period} />
          </p>
          <p className="recurring-limits__time">
            {quotaExplanation(
              view.alignment === 'exact_time'
                ? t('recurringLimits.exact.period')
                : view.alignment === 'calendar'
                  ? copy.naturalPeriod
                  : copy.firstSuccessPeriod,
            )}
          </p>
        </>
      ) : null}
      <p className="recurring-limits__time">
        <strong>{quotaExplanation(copy.nextTransition)}:</strong>{' '}
        {view.next_transition_at === null ? quotaExplanation(next) : <QuotaTimeText value={next} />}
      </p>
    </div>
  );
}

function ruleSummaryParts(
  copy: RecurringLimitsCopy,
  ruleLabel: string,
  draft: DraftRule,
): string[] {
  // Leave ordinary spaces between parts for selection and for the button name.
  return [
    `${ruleLabel} ·`,
    `${copy.modeValue[draft.mode]} ·`,
    `${copy.interval}:`,
    `${copy.intervalValue[draft.interval]} ·`,
    `${copy.metricValue[draft.metric]} ·`,
  ];
}

function RuleCard({
  copy,
  draft,
  index,
  total,
  view,
  editable,
  disabled,
  expanded,
  visible,
  zones,
  serverNow,
  locale,
  station,
  onToggle,
  onChange,
  onDelete,
  onMove,
  toggleRef,
}: RuleCardProps) {
  const { t } = useTranslation();
  const ruleLabel = copy.rule(index + 1);
  const summaryState = view?.state;
  const summary = ruleSummaryParts(copy, ruleLabel, draft);
  const used = metricWithUnit(view?.used, view?.metric ?? draft.metric, copy);
  const limit = metricWithUnit(draft.limit || null, draft.metric, copy);
  const summaryText = `${summary.join(' ')} ${used} / ${limit}`;
  const alignmentOptions: RecurringLimitAlignment[] = isHourlyInterval(draft.interval)
    ? ['first_success']
    : ['first_success', 'calendar', 'exact_time'];
  const intervalOptions: RecurringLimitInterval[] = ['1h', '5h', 'day', 'week', 'month'];
  const metricOptions: RecurringLimitMetric[] = [
    'calls',
    'credits',
    'tokens',
    'input_tokens',
    'output_tokens',
  ];
  const modeOptions: RecurringLimitMode[] = ['reset', 'sliding'];
  const exact = draft.mode === 'reset' && draft.alignment === 'exact_time';
  const preview = useQuery({
    queryKey: [
      station === 'admin' ? 'admin' : 'user',
      'quota-recurrence',
      draft.anchor_local,
      draft.interval,
      draft.time_zone,
      serverNow,
    ],
    queryFn: ({ signal }) =>
      fetchRecurrence(
        station,
        draft.anchor_local ?? '',
        draft.interval as 'day' | 'week' | 'month',
        draft.time_zone,
        serverNow,
        signal,
      ),
    enabled:
      visible &&
      expanded &&
      exact &&
      Boolean(draft.anchor_local) &&
      !isHourlyInterval(draft.interval) &&
      (!editable || zones.includes(draft.time_zone)),
    retry: false,
  });
  const calendarWeek =
    draft.mode === 'reset' && draft.alignment === 'calendar' && draft.interval === 'week';
  return (
    <section className="recurring-limits__rule" data-rule-id={draft.id ?? draft.draftId}>
      <div className="recurring-limits__rule-summary">
        <button
          type="button"
          ref={toggleRef}
          className="recurring-limits__toggle"
          aria-expanded={expanded}
          aria-label={`${expanded ? copy.collapse : copy.expand}: ${summaryText}`}
          onClick={onToggle}
        >
          <span>{expanded ? '▾' : '▸'}</span>
          <span className="recurring-limits__summary-text">
            {summary.map((part, position) => (
              <Fragment key={position}>
                <span>{part}</span>{' '}
              </Fragment>
            ))}
            <span>
              <span>{used} /</span> <span>{limit}</span>
            </span>
          </span>
          {summaryState ? (
            <span className={`recurring-limits__state ${stateClass(summaryState)}`}>
              {quotaExplanation(copy.state[summaryState])}
            </span>
          ) : (
            <span className="recurring-limits__state">
              {withWordBreaks(draft.id === null ? copy.unsavedRule : copy.ruleId(draft.id), [
                '未保存',
                '已保存',
                '规则',
              ])}
            </span>
          )}
        </button>
        {editable ? (
          <div className="recurring-limits__rule-actions">
            <Button
              type="button"
              disabled={disabled || index === 0}
              onClick={(event) => onMove(-1, event.currentTarget)}
            >
              {copy.moveUp}
            </Button>
            <Button
              type="button"
              disabled={disabled || index === total - 1}
              onClick={(event) => onMove(1, event.currentTarget)}
            >
              {copy.moveDown}
            </Button>
            <Button type="button" variant="danger" disabled={disabled} onClick={onDelete}>
              {copy.remove}
            </Button>
          </div>
        ) : null}
      </div>
      {expanded ? (
        <div className="recurring-limits__rule-body">
          <RuleUsage copy={copy} view={view} draft={draft} locale={locale} />
          {exact ? (
            <div className="recurring-limits__preview">
              <p>
                <strong>{t('recurringLimits.exact.preview')}</strong>
              </p>
              {preview.isFetching ? (
                <p>{t('recurringLimits.exact.loading')}</p>
              ) : preview.error ? (
                <p className="field-error">{t('recurringLimits.exact.unavailable')}</p>
              ) : preview.data ? (
                <ol>
                  {preview.data.map((transition) => (
                    <li key={transition.instant}>
                      <QuotaTimeText
                        value={`${transition.local.replace('T', ' ')} (${transition.time_zone === 'UTC' ? '' : `${transition.time_zone} `}UTC${formatOffset(transition.offset_seconds)})`}
                      />
                      {transition.adjustment !== 'none'
                        ? ` · ${transition.adjustment === 'gap_shifted' ? t('recurringLimits.exact.gap_shifted') : t('recurringLimits.exact.fold_later')}`
                        : ''}
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}
          {editable ? (
            <Fields>
              <Field label={copy.metric} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.metric}
                    disabled={disabled}
                    onChange={(event) =>
                      onChange({ metric: event.target.value as RecurringLimitMetric })
                    }
                    options={metricOptions.map((value) => ({
                      value,
                      label: copy.metricValue[value],
                    }))}
                  />
                )}
              </Field>
              <Field label={copy.mode} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.mode}
                    disabled={disabled}
                    onChange={(event) => {
                      const mode = event.target.value as RecurringLimitMode;
                      onChange(
                        mode === 'sliding'
                          ? { mode, alignment: null, anchor_local: null, week_starts_on: null }
                          : {
                              mode,
                              alignment: 'first_success',
                              anchor_local: null,
                              week_starts_on: null,
                            },
                      );
                    }}
                    options={modeOptions.map((value) => ({ value, label: copy.modeValue[value] }))}
                  />
                )}
              </Field>
              <Field label={copy.interval} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.interval}
                    disabled={disabled}
                    onChange={(event) => {
                      const interval = event.target.value as RecurringLimitInterval;
                      const alignment =
                        draft.mode === 'sliding'
                          ? null
                          : isHourlyInterval(interval)
                            ? 'first_success'
                            : (draft.alignment ?? 'first_success');
                      onChange({
                        interval,
                        alignment,
                        anchor_local: alignment === 'exact_time' ? draft.anchor_local : null,
                        week_starts_on:
                          alignment === 'calendar' && interval === 'week'
                            ? (draft.week_starts_on ?? 1)
                            : null,
                      });
                    }}
                    options={intervalOptions.map((value) => ({
                      value,
                      label: copy.intervalValue[value],
                    }))}
                  />
                )}
              </Field>
              {draft.mode === 'reset' ? (
                <Field label={copy.alignment} size="short">
                  {(field) => (
                    <WrappingSelect
                      {...field}
                      value={draft.alignment ?? 'first_success'}
                      disabled={disabled}
                      onChange={(event) => {
                        const alignment = event.target.value as RecurringLimitAlignment;
                        onChange({
                          alignment,
                          anchor_local:
                            alignment === 'exact_time' ? (draft.anchor_local ?? '') : null,
                          week_starts_on:
                            alignment === 'calendar' && draft.interval === 'week' ? 1 : null,
                        });
                      }}
                      options={alignmentOptions.map((value) => ({
                        value,
                        label: copy.alignmentValue[value],
                      }))}
                    />
                  )}
                </Field>
              ) : null}
              {exact ? (
                <Field
                  label={t('recurringLimits.exact.anchor')}
                  size="medium"
                  help={t('recurringLimits.exact.help', { zone: draft.time_zone })}
                >
                  {(field) => (
                    <DateTimeControl
                      {...field}
                      type="datetime-local"
                      step="1"
                      value={draft.anchor_local ?? ''}
                      disabled={disabled}
                      onChange={(event) =>
                        onChange({
                          anchor_local:
                            event.target.value.length === 16
                              ? `${event.target.value}:00`
                              : event.target.value.slice(0, 19),
                        })
                      }
                    />
                  )}
                </Field>
              ) : null}
              {calendarWeek ? (
                <Field label={copy.weekStartsOn} size="short">
                  {(field) => (
                    <WrappingSelect
                      {...field}
                      value={String(draft.week_starts_on ?? 1)}
                      disabled={disabled}
                      onChange={(event) => onChange({ week_starts_on: Number(event.target.value) })}
                      options={[1, 2, 3, 4, 5, 6, 7].map((value) => ({
                        value: String(value),
                        label: copy.weekValue(value),
                      }))}
                    />
                  )}
                </Field>
              ) : null}
              <Field
                label={copy.timeZone}
                help={
                  validTimeZone(draft.time_zone, zones) ? (
                    <QuotaTimeText value={zoneHint(draft.time_zone, serverNow, locale, copy)} />
                  ) : (
                    withWordBreaks(copy.zonePrompt)
                  )
                }
              >
                {(field) => (
                  <>
                    <SuggestInput
                      {...field}
                      value={draft.time_zone}
                      suggestions={zones}
                      maxLength={64}
                      autoComplete="off"
                      placeholder={copy.selectZone}
                      disabled={disabled}
                      onChange={(value) => onChange({ time_zone: value })}
                    />
                  </>
                )}
              </Field>
              <QuotaAmountField
                label={copy.limit}
                value={draft.limit}
                inputMode={draft.metric === 'credits' ? 'decimal' : 'numeric'}
                maxLength={128}
                required
                placeholder={copy.limitPlaceholder}
                disabled={disabled}
                onChange={(limit) => onChange({ limit })}
              />
            </Fields>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function structuralChangeMessages(
  baseline: readonly RecurringLimitRuleInput[],
  draft: readonly RecurringLimitRuleInput[],
  copy: RecurringLimitsCopy,
): string[] {
  const messages: string[] = [];
  const baselineByID = new Map(
    baseline.filter((rule) => rule.id !== null).map((rule) => [rule.id as string, rule]),
  );
  const draftIDs = new Set(
    draft.filter((rule) => rule.id !== null).map((rule) => rule.id as string),
  );
  const newRules: number[] = [];
  draft.forEach((rule, index) => {
    if (rule.id === null) newRules.push(index + 1);
    else if (
      baselineByID.has(rule.id) &&
      recurringLimitRuleStructureChanged(baselineByID.get(rule.id)!, rule)
    )
      messages.push(copy.structuralReset(index + 1));
  });
  if (newRules.length) messages.unshift(copy.structuralAdded(newRules));
  baseline.forEach((rule) => {
    if (rule.id !== null && !draftIDs.has(rule.id)) messages.push(copy.structuralDeleted);
  });
  const baselineIDs = baseline.map((rule) => rule.id).filter((id): id is string => id !== null);
  const draftExistingIDs = draft.map((rule) => rule.id).filter((id): id is string => id !== null);
  if (
    baselineIDs.length === draftExistingIDs.length &&
    baselineIDs.some((id, index) => draftExistingIDs[index] !== id)
  )
    messages.push(copy.structuralOrder);
  if (
    baseline.some((rule) => {
      const next = draft.find((candidate) => candidate.id !== null && candidate.id === rule.id);
      return next !== undefined && rule.limit !== next.limit;
    })
  )
    messages.push(copy.structuralLimit);
  return [...new Set(messages)];
}

function comparisonLines(
  rules: readonly RecurringLimitRuleView[] | readonly RecurringLimitRuleInput[],
  copy: RecurringLimitsCopy,
  resetLabel: string,
): string[] {
  if (rules.length === 0) return [copy.noRules];
  return rules.map((rule, index) => {
    const id = rule.id === null ? copy.unsavedRule : copy.ruleId(rule.id);
    const startsAt =
      rule.alignment === null ? copy.slidingStart : copy.alignmentValue[rule.alignment];
    return [
      `${copy.rule(index + 1)} · ${id}`,
      `${copy.metric}: ${copy.metricValue[rule.metric]}`,
      `${copy.mode}: ${copy.modeValue[rule.mode]}`,
      `${copy.interval}: ${copy.intervalValue[rule.interval]}`,
      `${copy.alignment}: ${startsAt}`,
      ...(rule.alignment === 'exact_time' && rule.anchor_local
        ? [`${resetLabel}: ${rule.anchor_local.replace('T', ' ')}`]
        : []),
      `${copy.timeZone}: ${rule.time_zone}`,
      `${copy.weekStartsOn}: ${copy.weekStartValue(rule.week_starts_on)}`,
      `${copy.limit}: ${metricWithUnit(rule.limit, rule.metric, copy)}`,
    ].join(' · ');
  });
}

function ConflictPanel({
  copy,
  comparison,
  attempted,
  onUseCurrent,
  onKeepDraft,
}: {
  copy: RecurringLimitsCopy;
  comparison: RuleComparison;
  attempted: readonly RecurringLimitRuleInput[];
  onUseCurrent: () => void;
  onKeepDraft: () => void;
}) {
  const { t } = useTranslation();
  const resetLabel = t('recurringLimits.exact.anchor');
  return (
    <aside className="recurring-limits__conflict" role="alert">
      <h4>{withWordBreaks(copy.conflictTitle)}</h4>
      <p>{withWordBreaks(copy.conflictBody)}</p>
      <div className="recurring-limits__comparison">
        <div>
          <strong>{withWordBreaks(copy.conflictAuthority)}</strong>
          <ul>
            {comparisonLines(comparison.authority.rules, copy, resetLabel).map((line) => (
              <li key={line}>{withWordBreaks(line)}</li>
            ))}
          </ul>
        </div>
        <div>
          <strong>{withWordBreaks(copy.conflictDraft)}</strong>
          <ul>
            {comparisonLines(attempted, copy, resetLabel).map((line, index) => (
              <li key={`${line}-${index}`}>{withWordBreaks(line)}</li>
            ))}
          </ul>
        </div>
      </div>
      <div className="recurring-limits__conflict-actions">
        <Button type="button" onClick={onUseCurrent}>
          <span>{withWordBreaks(copy.useCurrent)}</span>
        </Button>
        <Button type="button" variant="ghost" onClick={onKeepDraft}>
          <span>{withWordBreaks(copy.keepDraft)}</span>
        </Button>
      </div>
    </aside>
  );
}

function ownerStation(role: RecurringLimitRole): TimeStation {
  return role === 'admin' ? 'admin' : 'user';
}

function authorityFrame(role: RecurringLimitRole): CharityManagementFrame {
  return role === 'admin' ? 'admin' : 'steward';
}

function readOrWriteError(error: unknown): boolean {
  return isUnauthorized(error) || isManagementForbidden(error);
}

function scopeChanged(
  previous: {
    role: RecurringLimitRole;
    accountId: string;
    donationId: string;
    keyId: string;
    modelID?: string;
    upstreamModelID?: string;
  },
  current: {
    role: RecurringLimitRole;
    accountId: string;
    donationId: string;
    keyId: string;
    modelID?: string;
    upstreamModelID?: string;
  },
): boolean {
  return (
    previous.role !== current.role ||
    previous.accountId !== current.accountId ||
    previous.donationId !== current.donationId ||
    previous.keyId !== current.keyId ||
    previous.modelID !== current.modelID ||
    previous.upstreamModelID !== current.upstreamModelID
  );
}

// Follow this editor's own action through a layout change, unless the operator
// has already moved on. A disabled submit button may drop focus while saving.
const leaveEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'] as const;

function useQuotaFeedback(scope: string, waiting: boolean) {
  const form = useRef<HTMLFormElement>(null);
  const next = useRef<'result' | 'controls' | null>(null);
  const stop = useCallback(function stop() {
    next.current = null;
    for (const event of leaveEvents) document.removeEventListener(event, stop, true);
  }, []);
  useLayoutEffect(() => stop, [scope, stop]);

  const follow = (target: 'result' | 'controls') => {
    next.current = target;
    for (const event of leaveEvents)
      document.addEventListener(event, stop, { capture: true, passive: true });
  };

  useLayoutEffect(() => {
    if (!next.current || waiting) return;
    const root = form.current;
    if (!root?.getClientRects().length) return stop();
    const target =
      next.current === 'controls'
        ? root.querySelector('button[type="submit"]')
        : (root.querySelector(':scope > [role="alert"]') ??
          root.querySelector(':scope > [role="status"]'));
    if (!target) return;
    stop();
    // Read long comparisons from the heading. Bring a distant receipt back
    // into the middle of the window but leave an already visible one in place.
    const { height, top, bottom } = target.getBoundingClientRect();
    const outside = top < 0 || bottom > window.innerHeight;
    target.scrollIntoView?.({
      block: height > window.innerHeight / 2 ? 'start' : outside ? 'center' : 'nearest',
      behavior: 'instant',
      inline: 'nearest',
    });
  });
  return { form, follow };
}

export function RecurringLimits({
  upstreamModelID,
  visible = true,
  disabled = false,
  role,
  donationId,
  keyId,
  accountId,
  readOnly = false,
  onSaved,
  onCapabilityLoss,
  onQuotaDenied,
}: RecurringLimitsProps) {
  const modelID = useCharityModelScope();
  const { t, i18n } = useTranslation();
  const baseCopy = copyForRecurringLimits(i18n.language);
  const copy = {
    ...baseCopy,
    ...(upstreamModelID
      ? {
          title: t('common.modelLimits.recurringTitle'),
          noRules: t('common.modelLimits.noRules'),
          maxRules: t('common.modelLimits.maxRules'),
        }
      : {}),
    alignmentValue: {
      ...baseCopy.alignmentValue,
      exact_time: t('recurringLimits.exact.alignment'),
    },
  };
  const locale: 'en' | 'zh' = i18n.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const editable = !readOnly && (role === 'admin' || role === 'steward');
  const client = useQueryClient();
  const managementAccountScope = modelID ? `${accountId}:model:${modelID}` : accountId;
  const accountScope = upstreamModelID
    ? `${managementAccountScope}:upstream:${upstreamModelID}`
    : managementAccountScope;
  const scope = recurringLimitsDraftKey(role, accountScope, donationId, keyId);
  const [renderedScope, setRenderedScope] = useState(scope);
  const identity = useMemo(
    () => ({ role, accountId, donationId, keyId, modelID, upstreamModelID }),
    [accountId, donationId, keyId, role, modelID, upstreamModelID],
  );
  const scopeRef = useRef(identity);
  const loadedDataRef = useRef<RecurringLimitsResponse | null>(null);
  const [draftRules, setDraftRules] = useState<DraftRule[] | null>(null);
  const [baseline, setBaseline] = useState<RecurringLimitsResponse | null>(null);
  const [expectedRevision, setExpectedRevision] = useState<string | null>(null);
  const [comparison, setComparison] = useState<RuleComparison | null>(null);
  const [attemptedPayload, setAttemptedPayload] = useState<RecurringLimitsWritePayload | null>(
    null,
  );
  const [attemptScope, setAttemptScope] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [unknownScope, setUnknownScope] = useState<string | null>(null);
  const [comparisonUnavailable, setComparisonUnavailable] = useState(false);
  const [authoritySyncPending, setAuthoritySyncPending] = useState(false);
  const [authoritySyncUnavailable, setAuthoritySyncUnavailable] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState(false);
  const [savedScope, setSavedScope] = useState<string | null>(null);
  const [capabilityRevoked, setCapabilityRevoked] = useState<'quota' | 'station' | null>(null);
  const draftID = useRef(0);
  const operationRef = useRef<{
    scope: string;
    payload: RecurringLimitsWritePayload;
  } | null>(null);
  const notifiedReceiptRef = useRef<RecurringLimitsWriteReceipt | null>(null);
  const read = useQuery({
    queryKey: recurringLimitsKeys.detail(
      role,
      accountId,
      donationId,
      keyId,
      modelID,
      upstreamModelID,
    ),
    queryFn: ({ signal }) =>
      getRecurringLimits(role, donationId, keyId, signal, modelID, upstreamModelID),
    // After a failed reconciliation only the receipt or comparison retry
    // can apply the next response to the pending operation.
    enabled:
      visible &&
      !authoritySyncUnavailable &&
      !comparisonUnavailable &&
      !capabilityRevoked &&
      role !== undefined &&
      accountId !== '' &&
      donationId !== '' &&
      keyId !== '',
    retry: false,
    staleTime: 5_000,
  });
  const scopeMismatch = renderedScope !== scope;
  const zones = useQuery({
    queryKey: ['time-zones', ownerStation(role)],
    queryFn: ({ signal }) => fetchTimeZones(ownerStation(role), signal),
    enabled:
      visible &&
      editable &&
      !capabilityRevoked &&
      accountId !== '' &&
      donationId !== '' &&
      keyId !== '',
    retry: false,
    staleTime: Infinity,
  });
  const authorityRoot = useMemo(
    () => [...recurringLimitsKeys.root(role, accountId), donationId, keyId] as const,
    [accountId, donationId, keyId, role],
  );
  const syncAuthoritativeRead = useCallback(
    async (
      operation: { scope: string; payload: RecurringLimitsWritePayload },
      variables: RecurringLimitsWritePayload,
      forConflict: boolean,
      context?: OperationContext,
    ): Promise<boolean> => {
      let station: ReturnType<typeof captureStationSession>;
      try {
        station = captureStationSession(client, authorityFrame(role));
      } catch (error) {
        if (isStationSessionChanged(error)) return false;
        throw error;
      }
      const sessionCurrent = () =>
        (!context || context.isCurrent()) &&
        stationSessionMatches(client, authorityFrame(role), station);
      if (
        !sessionCurrent() ||
        operationRef.current !== operation ||
        operation.scope !== scope ||
        !sameWritePayload(operation.payload, variables)
      )
        return false;
      if (!forConflict) {
        setAuthoritySyncPending(true);
        setAuthoritySyncUnavailable(false);
      }
      const current = await read.refetch();
      if (
        !sessionCurrent() ||
        operationRef.current !== operation ||
        operation.scope !== scope ||
        !sameWritePayload(operation.payload, variables)
      )
        return false;
      if (current.data && !current.error) {
        loadedDataRef.current = current.data;
        setExpectedRevision(current.data.donation_revision);
        if (forConflict) {
          setComparison({ authority: current.data, attempted: variables });
          setComparisonUnavailable(false);
        } else {
          setBaseline(current.data);
          setDraftRules(draftFromResponse(current.data));
          setExpanded(new Set(current.data.rules.map((rule) => rule.id ?? '')));
          setComparison(null);
          setComparisonUnavailable(false);
          setUnknownScope(null);
          setAttemptedPayload(null);
          setAttemptScope(null);
          setAuthoritySyncPending(false);
          setAuthoritySyncUnavailable(false);
          operationRef.current = null;
          setSaveFeedback(true);
        }
        return true;
      }
      if (forConflict) {
        setComparisonUnavailable(true);
      } else {
        setAuthoritySyncPending(false);
        setAuthoritySyncUnavailable(true);
      }
      return false;
    },
    [client, read, role, scope],
  );
  const reconcile = useCallback(
    async (
      variables: RecurringLimitsWritePayload,
      error: unknown | null,
      context: OperationContext,
    ) => {
      const operation = operationRef.current;
      if (
        !context.isCurrent() ||
        !operation ||
        operation.scope !== scope ||
        !sameWritePayload(operation.payload, variables)
      )
        return;
      if (error instanceof ApiError && error.status === 409) {
        await syncAuthoritativeRead(operation, variables, true, context);
        return;
      }
      if (error && responseOutcomeUnknown(error)) {
        setUnknownScope(scope);
        return;
      }
      if (!error) {
        await syncAuthoritativeRead(operation, variables, false, context);
      }
    },
    [scope, syncAuthoritativeRead],
  );
  const save = useRetainedOperation<RecurringLimitsWritePayload, RecurringLimitsWriteReceipt>(
    (payload, idempotencyKey) => {
      if (role === 'owner')
        return Promise.reject(new ApiError('forbidden', 'This action is read-only.', 403));
      return putRecurringLimits(
        role,
        donationId,
        keyId,
        { ...payload, ...(upstreamModelID ? { upstream_model_id: upstreamModelID } : {}) },
        idempotencyKey,
        modelID,
      );
    },
    reconcile,
    authorityRoot,
  );
  const mutationError = attemptScope === scope ? save.error : null;
  const readCapabilityLost = readOrWriteError(read.error);
  const mutationCapabilityLost = readOrWriteError(mutationError);
  const zonesCapabilityLost = readOrWriteError(zones.error);
  const quotaDenied = useQuotaPermissionDenied(
    role,
    onQuotaDenied,
    read.error,
    mutationError,
    zonesCapabilityLost,
  );
  const capabilityLost = readCapabilityLost || mutationCapabilityLost || zonesCapabilityLost;
  const dirty =
    baseline !== null && draftRules !== null
      ? !sameRuleSet(baseline.rules, payloadRulesFromDraft(draftRules))
      : false;
  const currentZones = zones.data?.zones ?? [];
  const validationError = draftRules
    ? draftValidationError(
        draftRules,
        zones.data?.zones,
        copy,
        t('recurringLimits.exact.anchorRequired'),
      )
    : undefined;
  const structureMessages =
    baseline && draftRules
      ? structuralChangeMessages(baseline.rules, payloadRulesFromDraft(draftRules), copy)
      : [];
  const unresolvedCommand =
    unknownScope === scope ||
    comparison !== null ||
    comparisonUnavailable ||
    authoritySyncPending ||
    authoritySyncUnavailable;
  const refreshFailed = Boolean(
    (read.error || read.isPaused) && baseline && !unresolvedCommand && !save.isPending,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const retryFocused = useRef(false);
  useLayoutEffect(() => {
    if (refreshFailed && visible) return;
    if (
      retryFocused.current &&
      visible &&
      read.isSuccess &&
      document.activeElement === document.body
    )
      heading.current?.focus();
    retryFocused.current = false;
  }, [refreshFailed, visible, read.isSuccess]);
  const { form, follow } = useQuotaFeedback(
    scope,
    save.isPending || authoritySyncPending || read.isFetching,
  );
  const addButton = useRef<HTMLButtonElement>(null);
  const ruleToggles = useRef(new Map<string, HTMLButtonElement>());
  const followRule = useRef<{
    id: string | undefined;
    moveButton?: HTMLButtonElement;
  } | null>(null);
  useLayoutEffect(() => {
    const action = followRule.current;
    followRule.current = null;
    if (!action) return;
    // Keep repeated moves available. At either end, or after deletion, land
    // on the summary so a second Enter cannot delete the neighboring rule.
    const button = action.moveButton;
    const target =
      button?.isConnected && !button.disabled
        ? button
        : action.id
          ? ruleToggles.current.get(action.id)
          : addButton.current;
    target?.focus({ preventScroll: true });
    // Keep the previous rule's inputs above the new summary and out of view.
    target?.scrollIntoView?.({
      block: target === button || !action.id ? 'center' : 'start',
      inline: 'nearest',
      behavior: 'instant',
    });
  }, [draftRules]);
  const addRuleWithOverrides = (overrides?: Partial<DraftRule>) => {
    if (
      disabled ||
      !draftRules ||
      draftRules.length >= MAX_RULES ||
      save.isPending ||
      unresolvedCommand
    )
      return;
    draftID.current += 1;
    const zone = browserTimeZone() ?? 'UTC';
    const item: DraftRule = { ...newDraftRule(`new-${draftID.current}`, zone), ...overrides };
    followRule.current = { id: item.draftId };
    setDraftRules((current) => (current ? [...current, item] : current));
    setExpanded((current) => new Set(current).add(item.draftId));
    setSaveFeedback(false);
  };
  const addRule = () => addRuleWithOverrides();
  const updateRule = (draftId: string, update: Partial<RecurringLimitRuleInput>) => {
    if (save.isPending || unresolvedCommand) return;
    setDraftRules(
      (current) =>
        current?.map((rule) => (rule.draftId === draftId ? { ...rule, ...update } : rule)) ??
        current,
    );
    setSaveFeedback(false);
  };
  const removeRule = (draftId: string, index: number) => {
    if (save.isPending || unresolvedCommand || !draftRules) return;
    followRule.current = { id: (draftRules[index + 1] ?? draftRules[index - 1])?.draftId };
    setDraftRules((current) => current?.filter((rule) => rule.draftId !== draftId) ?? current);
    setExpanded((current) => {
      const next = new Set(current);
      next.delete(draftId);
      return next;
    });
    setSaveFeedback(false);
  };
  const moveRule = (draftId: string, direction: -1 | 1, moveButton: HTMLButtonElement) => {
    if (save.isPending || unresolvedCommand) return;
    followRule.current = { id: draftId, moveButton };
    setDraftRules((current) => {
      if (!current) return current;
      const index = current.findIndex((rule) => rule.draftId === draftId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      if (!item) return current;
      next.splice(target, 0, item);
      return next;
    });
    setSaveFeedback(false);
  };
  const submit = () => {
    if (
      !editable ||
      disabled ||
      !draftRules ||
      !baseline ||
      !expectedRevision ||
      save.isPending ||
      refreshFailed ||
      validationError ||
      !dirty ||
      unresolvedCommand
    )
      return;
    const payload: RecurringLimitsWritePayload = {
      expected_revision:
        read.data && sameRuleSet(baseline.rules, read.data.rules)
          ? read.data.donation_revision
          : expectedRevision,
      rules: payloadRulesFromDraft(draftRules),
    };
    setAttemptedPayload(payload);
    setAttemptScope(scope);
    setSavedScope(scope);
    operationRef.current = { scope, payload };
    notifiedReceiptRef.current = null;
    setUnknownScope(null);
    setComparison(null);
    setComparisonUnavailable(false);
    setAuthoritySyncPending(false);
    setAuthoritySyncUnavailable(false);
    setSaveFeedback(false);
    follow('result');
    save.mutate(payload);
  };
  const retryOriginal = () => {
    const operation = operationRef.current;
    if (
      !attemptedPayload ||
      attemptScope !== scope ||
      !operation ||
      operation.scope !== scope ||
      operation.payload !== attemptedPayload ||
      save.isPending
    )
      return;
    setUnknownScope(null);
    follow('result');
    save.mutate(attemptedPayload);
  };
  const retryAuthorityRead = async () => {
    const attempted = attemptedPayload;
    const operation = operationRef.current;
    if (
      !attempted ||
      attemptScope !== scope ||
      !operation ||
      operation.scope !== scope ||
      operation.payload !== attempted ||
      save.isPending ||
      read.isFetching
    )
      return;
    follow('result');
    await syncAuthoritativeRead(operation, attempted, true);
  };
  const retryAuthoritySync = async () => {
    const attempted = attemptedPayload;
    const operation = operationRef.current;
    if (
      !attempted ||
      attemptScope !== scope ||
      !operation ||
      operation.scope !== scope ||
      operation.payload !== attempted ||
      save.isPending ||
      read.isFetching ||
      !authoritySyncUnavailable
    )
      return;
    follow('result');
    await syncAuthoritativeRead(operation, attempted, false);
  };
  const useCurrent = () => {
    if (!comparison) return;
    follow('controls');
    loadedDataRef.current = comparison.authority;
    setBaseline(comparison.authority);
    setExpectedRevision(comparison.authority.donation_revision);
    setDraftRules(draftFromResponse(comparison.authority));
    setExpanded(new Set(comparison.authority.rules.map((rule) => rule.id ?? '')));
    setComparison(null);
    setAttemptedPayload(null);
    setAttemptScope(null);
    setUnknownScope(null);
    setComparisonUnavailable(false);
    setAuthoritySyncPending(false);
    setAuthoritySyncUnavailable(false);
    operationRef.current = null;
    notifiedReceiptRef.current = null;
    setSavedScope(null);
    save.reset();
  };
  const keepDraft = () => {
    if (!comparison) return;
    follow('controls');
    loadedDataRef.current = comparison.authority;
    setBaseline(comparison.authority);
    setExpectedRevision(comparison.authority.donation_revision);
    setComparison(null);
    setComparisonUnavailable(false);
    setAttemptedPayload(null);
    setAttemptScope(null);
    setAuthoritySyncPending(false);
    setAuthoritySyncUnavailable(false);
    operationRef.current = null;
    notifiedReceiptRef.current = null;
    setSavedScope(null);
    save.reset();
  };
  const discardChanges = () => {
    if (!baseline || save.isPending || unresolvedCommand) return;
    follow('controls');
    loadedDataRef.current = baseline;
    setDraftRules(draftFromResponse(baseline));
    setExpanded(new Set(baseline.rules.map((rule) => rule.id ?? '')));
    setAttemptedPayload(null);
    setAttemptScope(null);
    setUnknownScope(null);
    setComparison(null);
    setComparisonUnavailable(false);
    setAuthoritySyncPending(false);
    setAuthoritySyncUnavailable(false);
    setSaveFeedback(false);
    setSavedScope(null);
    operationRef.current = null;
    notifiedReceiptRef.current = null;
    save.reset();
  };

  useEffect(() => {
    if (!scopeChanged(scopeRef.current, identity)) return;
    const previous = scopeRef.current;
    client.removeQueries({
      queryKey: recurringLimitsKeys.detail(
        previous.role,
        previous.accountId,
        previous.donationId,
        previous.keyId,
        previous.modelID,
        previous.upstreamModelID,
      ),
      exact: true,
    });
    setRenderedScope(scope);
    scopeRef.current = identity;
    loadedDataRef.current = null;
    setDraftRules(null);
    setBaseline(null);
    setExpectedRevision(null);
    setComparison(null);
    setAttemptedPayload(null);
    setAttemptScope(null);
    setUnknownScope(null);
    setComparisonUnavailable(false);
    setAuthoritySyncPending(false);
    setAuthoritySyncUnavailable(false);
    setSaveFeedback(false);
    setSavedScope(null);
    setCapabilityRevoked(null);
    setExpanded(new Set());
    operationRef.current = null;
    notifiedReceiptRef.current = null;
    save.reset();
  }, [client, identity, save, scope]);

  useEffect(() => {
    if (!read.data || scopeChanged(scopeRef.current, identity)) return;
    if (
      draftRules === null ||
      (loadedDataRef.current !== read.data &&
        !dirty &&
        comparison === null &&
        !save.isPending &&
        attemptScope === null)
    ) {
      // This effect intentionally snapshots the external authoritative query
      // into the local editor. The dirty guard prevents a background read from
      // replacing an in-progress draft.
      loadedDataRef.current = read.data;
      setBaseline(read.data);
      setExpectedRevision(read.data.donation_revision);
      const next = draftFromResponse(read.data);
      const previous = new Set(draftRules?.map((rule) => rule.draftId));
      setDraftRules(next);
      setExpanded(
        (current) =>
          new Set(
            next.map((rule) => rule.draftId).filter((id) => !previous.has(id) || current.has(id)),
          ),
      );
    }
  }, [attemptScope, comparison, dirty, draftRules, identity, read.data, save.isPending]);

  useEffect(() => {
    if (!capabilityLost || capabilityRevoked) return;
    // Stop observers before evicting the station cache after an authority loss.
    // This state transition is intentionally driven by the external auth result.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCapabilityRevoked(quotaDenied ? 'quota' : 'station');
    if ([read.error, mutationError, zones.error].some(isUnauthorized))
      clearStationSession(client, authorityFrame(role));
    void client.cancelQueries({ queryKey: recurringLimitsKeys.root(role, accountId) });
    client.removeQueries({ queryKey: recurringLimitsKeys.root(role, accountId) });
    loadedDataRef.current = null;
    setDraftRules(null);
    setBaseline(null);
    setExpectedRevision(null);
    setComparison(null);
    setAttemptedPayload(null);
    setAttemptScope(null);
    setUnknownScope(null);
    setComparisonUnavailable(false);
    setAuthoritySyncPending(false);
    setAuthoritySyncUnavailable(false);
    setSaveFeedback(false);
    setSavedScope(null);
    setExpanded(new Set());
    operationRef.current = null;
    notifiedReceiptRef.current = null;
    if (!quotaDenied) onCapabilityLoss?.();
  }, [
    quotaDenied,
    accountId,
    capabilityLost,
    capabilityRevoked,
    client,
    mutationError,
    onCapabilityLoss,
    read.error,
    role,
    zones.error,
  ]);

  useEffect(() => {
    if (!save.data || scopeMismatch || savedScope !== scope) return;
    if (notifiedReceiptRef.current === save.data) return;
    notifiedReceiptRef.current = save.data;
    setSaveFeedback(true);
    onSaved?.(save.data);
  }, [onSaved, save.data, savedScope, scope, scopeMismatch]);

  if (quotaDenied || capabilityRevoked === 'quota')
    return <StewardPermissionNotice permission="donations.recurring" />;
  if (capabilityLost || capabilityRevoked) {
    return (
      <p className="field-error recurring-limits__access-lost" role="alert">
        {copy.accessLost}
      </p>
    );
  }
  const paused = read.isPaused
    ? withWordBreaks(copy.pausedRead, ['读取', '暂停', '联网', '自动', '继续'])
    : null;
  if (paused && baseline === null && !scopeMismatch) return <Note>{paused}</Note>;
  if (read.error && baseline === null)
    return <ErrorState error={read.error} onRetry={() => void read.refetch()} />;
  if (scopeMismatch || read.isPending || draftRules === null) return <LoadingState />;
  const viewByID = new Map(read.data?.rules.map((rule) => [rule.id, rule]) ?? []);
  const serverNow = read.data?.server_now ?? baseline?.server_now ?? 0;
  const browserZone = browserTimeZone() ?? 'UTC';
  const attempted = comparison?.attempted.rules ?? attemptedPayload?.rules ?? [];
  return (
    <section className="recurring-limits" aria-label={copy.title}>
      <header className="recurring-limits__header">
        <div>
          <h3 ref={heading} tabIndex={-1}>
            {copy.title}
          </h3>
          <p>{quotaExplanation(copy.description)}</p>
        </div>
        <p className="recurring-limits__account-scope">
          <BreakablePathText value={copy.browserZone(browserZone)} />
        </p>
      </header>
      {role === 'owner' ? (
        <p className="recurring-limits__notice">{quotaExplanation(copy.readOnly)}</p>
      ) : readOnly ? (
        <p className="recurring-limits__notice">{quotaExplanation(copy.readOnlyRestricted)}</p>
      ) : null}
      <Fold plain className="recurring-limits__help" title={copy.helpTitle}>
        <p>{quotaExplanation(copy.charityOnly)}</p>
        <p>{quotaExplanation(copy.privacyNote)}</p>
      </Fold>
      {refreshFailed ? (
        <div className="recurring-limits__refresh">
          <Note
            tone="warn"
            action={
              <RetryButton
                pending={read.isFetching || read.isPaused}
                onFocus={() => {
                  retryFocused.current = true;
                }}
                onBlur={() => {
                  retryFocused.current = false;
                }}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  void read.refetch({ cancelRefetch: false });
                }}
              >
                {t('common.retry')}
              </RetryButton>
            }
          >
            {withWordBreaks(copy.staleUsage, [
              '暂时',
              '无法',
              '更新',
              '循环',
              '限量',
              '规则',
              '用量',
              '上次',
              '读取',
              '结果',
            ])}
            {paused ? <p>{paused}</p> : null}
            {editable && dirty ? (
              <p>{withWordBreaks(copy.staleDraft, ['草稿', '保留', '重试', '成功', '保存'])}</p>
            ) : null}
          </Note>
        </div>
      ) : null}
      <div className="recurring-limits__toolbar">
        <span>{copy.ruleCount(draftRules.length)}</span>
        {editable ? (
          <div className="nb-inline">
            <button
              type="button"
              className="nb-btn nb-btn--ghost nb-btn--sm"
              disabled={
                disabled || save.isPending || unresolvedCommand || draftRules.length >= MAX_RULES
              }
              onClick={() =>
                addRuleWithOverrides({
                  mode: 'reset',
                  interval: 'day',
                  alignment: 'calendar',
                  week_starts_on: null,
                })
              }
            >
              <span>{withWordBreaks(copy.presetDaily, ['每日', '重置'])}</span>
            </button>
            <button
              type="button"
              className="nb-btn nb-btn--ghost nb-btn--sm"
              disabled={
                disabled || save.isPending || unresolvedCommand || draftRules.length >= MAX_RULES
              }
              onClick={() =>
                addRuleWithOverrides({
                  mode: 'reset',
                  interval: '1h',
                  alignment: 'first_success',
                  week_starts_on: null,
                })
              }
            >
              <span>{withWordBreaks(copy.presetHourly, ['每小时', '限量'])}</span>
            </button>
            <button
              type="button"
              className="nb-btn nb-btn--ghost nb-btn--sm"
              disabled={
                disabled || save.isPending || unresolvedCommand || draftRules.length >= MAX_RULES
              }
              onClick={() =>
                addRuleWithOverrides({
                  mode: 'reset',
                  interval: 'week',
                  alignment: 'calendar',
                  week_starts_on: 1,
                })
              }
            >
              <span>{withWordBreaks(copy.presetWeekly, ['每周', '重置'])}</span>
            </button>
            <Button
              type="button"
              disabled={
                disabled || save.isPending || unresolvedCommand || draftRules.length >= MAX_RULES
              }
              ref={addButton}
              onClick={addRule}
            >
              <span>{withWordBreaks(copy.addRule, ['添加', '循环', '规则'])}</span>
            </Button>
          </div>
        ) : null}
      </div>
      {draftRules.length >= MAX_RULES ? (
        <p className="recurring-limits__limit-note">{quotaExplanation(copy.maxRules)}</p>
      ) : null}
      {draftRules.length === 0 ? (
        <p className="recurring-limits__empty">{quotaExplanation(copy.noRules)}</p>
      ) : null}
      <div className="recurring-limits__rules">
        {draftRules.map((rule, index) => (
          <RuleCard
            key={rule.draftId}
            copy={copy}
            draft={rule}
            index={index}
            total={draftRules.length}
            view={rule.id ? viewByID.get(rule.id) : undefined}
            editable={editable}
            disabled={disabled || save.isPending || unresolvedCommand}
            expanded={expanded.has(rule.draftId)}
            visible={visible}
            zones={currentZones}
            serverNow={serverNow}
            locale={locale}
            station={role === 'admin' ? 'admin' : 'user'}
            onToggle={() =>
              setExpanded((current) => {
                const next = new Set(current);
                if (next.has(rule.draftId)) next.delete(rule.draftId);
                else next.add(rule.draftId);
                return next;
              })
            }
            onChange={(update) => updateRule(rule.draftId, update)}
            toggleRef={(button) => {
              if (button) ruleToggles.current.set(rule.draftId, button);
              else ruleToggles.current.delete(rule.draftId);
            }}
            onDelete={() => removeRule(rule.draftId, index)}
            onMove={(direction, button) => moveRule(rule.draftId, direction, button)}
          />
        ))}
      </div>
      {editable ? (
        <form
          ref={form}
          className="recurring-limits__form"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {zones.error ? (
            <div role="alert">
              <p className="field-error">{copy.timeZoneUnavailable}</p>
              <Button
                type="button"

                disabled={zones.isFetching}
                onClick={() => void zones.refetch()}
              >
                <span>{withWordBreaks(copy.retryTimeZones)}</span>
              </Button>
            </div>
          ) : null}
          {validationError ? (
            <p className="field-error" role="alert">
              {validationError}
            </p>
          ) : null}
          {structureMessages.length > 0 ? (
            <aside className="recurring-limits__changes" aria-label={copy.structuralChanges}>
              <strong>{withWordBreaks(copy.structuralChanges)}</strong>
              <ul>
                {structureMessages.map((message) => (
                  <li key={message}>{withWordBreaks(message)}</li>
                ))}
              </ul>
              <p>{quotaExplanation(copy.preserveUsage)}</p>
            </aside>
          ) : null}
          {comparison ? (
            <ConflictPanel
              copy={copy}
              comparison={comparison}
              attempted={attempted}
              onUseCurrent={useCurrent}
              onKeepDraft={keepDraft}
            />
          ) : null}
          {comparisonUnavailable ? (
            <aside className="recurring-limits__unknown" role="alert">
              <strong>{withWordBreaks(copy.conflictTitle)}</strong>
              <p>{withWordBreaks(copy.authorityUnavailable)}</p>
              <Button
                type="button"

                disabled={save.isPending || read.isFetching}
                onClick={() => void retryAuthorityRead()}
              >
                <span>{withWordBreaks(copy.retryAuthority)}</span>
              </Button>
            </aside>
          ) : null}
          {authoritySyncPending ? (
            <p className="recurring-limits__saved" role="status">
              {withWordBreaks(copy.authoritySyncPending)}
            </p>
          ) : null}
          {authoritySyncUnavailable ? (
            <aside className="recurring-limits__unknown" role="alert">
              <strong>{withWordBreaks(copy.authoritySyncTitle)}</strong>
              <p>{withWordBreaks(copy.authoritySyncUnavailable)}</p>
              <Button
                type="button"

                disabled={save.isPending || read.isFetching || authoritySyncPending}
                onClick={() => void retryAuthoritySync()}
              >
                <span>{withWordBreaks(copy.retryAuthority)}</span>
              </Button>
            </aside>
          ) : null}
          {unknownScope === scope ? (
            <aside className="recurring-limits__unknown" role="alert">
              <strong>{withWordBreaks(copy.unknownTitle)}</strong>
              <p>{withWordBreaks(copy.unknownBody)}</p>
              <Button
                type="button"

                disabled={save.isPending}
                onClick={retryOriginal}
              >
                <span>{withWordBreaks(copy.retryOriginal)}</span>
              </Button>
            </aside>
          ) : null}
          {mutationError &&
          !responseOutcomeUnknown(mutationError) &&
          !(mutationError instanceof ApiError && mutationError.status === 409) &&
          !mutationCapabilityLost ? (
            <ErrorState error={mutationError} />
          ) : null}
          {saveFeedback && !authoritySyncPending ? (
            <p className="recurring-limits__saved" role="status">
              {withWordBreaks(copy.saveSuccess)}
            </p>
          ) : null}
          <FormActions>
            <Button
              type="submit"
              variant="primary"
              disabled={
                disabled ||
                save.isPending ||
                refreshFailed ||
                !dirty ||
                Boolean(validationError) ||
                unresolvedCommand ||
                zones.isPending ||
                Boolean(zones.error) ||
                !expectedRevision
              }
            >
              <span>{withWordBreaks(save.isPending ? copy.saving : copy.save)}</span>
            </Button>
            {dirty ? (
              <Button
                type="button"
                variant="ghost"
                disabled={disabled || save.isPending || unresolvedCommand}
                onClick={discardChanges}
              >
                {copy.discardChanges}
              </Button>
            ) : null}
            {!dirty && !save.isPending ? (
              <span className="recurring-limits__hint">{copy.noChanges}</span>
            ) : null}
          </FormActions>
        </form>
      ) : null}
    </section>
  );
}

export type { DraftRule, RecurringLimitsProps };
