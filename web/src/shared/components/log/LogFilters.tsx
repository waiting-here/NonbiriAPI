import { SuggestInput } from '@shared/components/ui/SuggestInput';
import { Button, Field, FilterBar, WrappingSelect } from '@shared/components/ui';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import {
  createTimeDraft,
  localInputText,
  usesUtcFallback,
  timeDraftValue,
  timePrecisionFor,
  type TimeDraft,
  type TimeStation,
} from '@shared/time';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import './logs.css';
import { logRequestID, logFilterIssue, logFilterText } from './data';
import { isLogTimeParam, type LogUrlState } from './useLogUrlState';

export interface LogFilterField {
  name: string;
  label: string;
  ariaLabel: string;
  inputMode?: 'numeric';
  placeholder?: string;
  suggestions?: readonly string[];
  options?: readonly { value: string; label: string }[];
}

const QUICK_RANGES = [
  { key: 'common.logRange15m', compact: 'logs.shortRange15m', value: '15m' },
  { key: 'logs.range1h', compact: 'logs.shortRange1h', value: '1h' },
  { key: 'logs.range24h', compact: 'logs.shortRange24h', value: '24h' },
  { key: 'logs.range7d', compact: 'logs.shortRange7d', value: '7d' },
] as const;

type FilterState = Pick<LogUrlState, 'rejected' | 'filters' | 'fromUnix' | 'toUnix' | 'range'>;
export interface LogFilterActions {
  fromDetail: (field: string, value: string) => void;
}

interface LogFiltersProps {
  ref?: Ref<LogFilterActions>;
  station: TimeStation;
  fields: readonly LogFilterField[];
  state: FilterState;
  onApply: (next: FilterState, keepFilters?: readonly string[]) => void;
  onOpenRequest?: (id: string) => void;
}

export function LogFilters({
  ref,
  station,
  fields,
  state,
  onApply,
  onOpenRequest,
}: LogFiltersProps) {
  const { t } = useTranslation();
  const precision = timePrecisionFor(state.fromUnix, state.toUnix);
  const formatDateTime = useDateTimeFormatter(precision);
  const form = useRef<HTMLFormElement>(null);
  const [lookupReset, setLookupReset] = useState(0);
  const initialDrafts = () => ({ ...state.filters, ...state.rejected });
  const initialFrom = state.fromUnix ?? (state.rejected?.from ? Number(state.rejected.from) : null);
  const initialTo = state.toUnix ?? (state.rejected?.to ? Number(state.rejected.to) : null);
  useEffect(() => {
    for (const name of Object.keys(state.rejected ?? {})) {
      const field = form.current?.elements.namedItem(name === 'range' ? 'from' : name);
      const disclosure = field instanceof HTMLElement && field.closest('details');
      if (disclosure) disclosure.open = true;
    }
  }, [state.rejected]);
  const [drafts, setDrafts] = useState<Record<string, string>>(initialDrafts);
  const [draftFrom, setDraftFrom] = useState<TimeDraft>(() => createTimeDraft(initialFrom));
  const [draftTo, setDraftTo] = useState<TimeDraft>(() => createTimeDraft(initialTo));
  const utcFilters = station === 'user' && (usesUtcFallback(draftFrom) || usesUtcFallback(draftTo));
  // Format the applied instants, even while either input has an unsent edit.
  const formatBound = (epoch: number) =>
    utcFilters ? localInputText(epoch, 'UTC', precision).replace('T', ' ') : formatDateTime(epoch);
  const [submitted, setSubmitted] = useState(false);
  const [detailConflict, setDetailConflict] = useState<string>();
  const seed = (value: FilterState) =>
    JSON.stringify([
      Object.entries(value.rejected ?? {}).sort(([a], [b]) => a.localeCompare(b)),
      Object.entries(value.filters).sort(([a], [b]) => a.localeCompare(b)),
      value.fromUnix,
      value.toUnix,
      value.range,
    ]);
  const stateSeed = seed(state);
  const [seededFor, setSeededFor] = useState(stateSeed);
  // Own changes reach the router only after intermediate renders. Track the
  // applied seed so those renders do not wipe unfinished drafts or validation
  // alerts, while navigation from elsewhere still reseeds every draft.
  const [pendingOwnSeed, setPendingOwnSeed] = useState<string | null>(null);
  if (pendingOwnSeed !== null && stateSeed === pendingOwnSeed) {
    setPendingOwnSeed(null);
    if (seededFor !== stateSeed) setSeededFor(stateSeed);
  } else if (seededFor !== stateSeed) {
    setPendingOwnSeed(null);
    setSeededFor(stateSeed);
    setDetailConflict(undefined);
    setSubmitted(false);
    setDrafts(initialDrafts());
    setDraftFrom(createTimeDraft(initialFrom));
    setDraftTo(createTimeDraft(initialTo));
  }

  // A second shortcut can fire before the router renders the first one.
  // Compose only submitted changes. A new URL or account replaces this base.
  const applied = useRef(state);
  useLayoutEffect(() => {
    applied.current = state;
  }, [state]);

  const apply = (next: FilterState, partial = false, corrected?: string) => {
    const keep = partial
      ? Object.entries(applied.current.rejected ?? {}).filter(([key]) =>
          corrected === 'range' ? !isLogTimeParam(key) : key !== corrected,
        )
      : [];
    const target = { ...next };
    if (keep.length) target.rejected = Object.fromEntries(keep);
    else delete target.rejected;
    applied.current = target;
    setPendingOwnSeed(seed(target));
    if (keep.length)
      onApply(
        target,
        keep.map(([name]) => name),
      );
    else onApply(target);
  };
  const applyField = (name: string, value: string) => {
    const filters = { ...applied.current.filters };
    if (value) filters[name] = value;
    else delete filters[name];
    apply({ ...applied.current, filters }, true, name);
  };
  function hasDraft(name: string) {
    return (drafts[name] ?? '').trim() !== (state.filters[name] ?? state.rejected?.[name] ?? '');
  }
  // Share the dropdown's partial update and pending navigation. An unsent
  // edit of the very same field still belongs to the operator.
  useImperativeHandle(ref, () => ({
    fromDetail(name, value) {
      if (!fields.some((field) => field.name === name)) return;
      if (hasDraft(name) && (drafts[name] ?? '').trim() !== value) setDetailConflict(name);
      else setDrafts((old) => ({ ...old, [name]: value }));
      applyField(name, value);
    },
  }));
  function fieldError(field: LogFilterField) {
    const key = field.name;
    const raw = drafts[key] ?? '';
    const value = logFilterText(key, raw);
    const linked = state.rejected?.[key] !== undefined;
    if (linked && field.options) return t('logs.invalidOption');
    if (!value && !linked) return;
    const issue = logFilterIssue(key, value, station);
    if (key === 'endpoint_key_id' && linked && issue)
      return t('common.operations.logs.invalidKeyFilter');
    if (typeof issue === 'number') return t('logs.maxFilterBytes', { limit: issue });
    switch (issue) {
      case 'discord':
        return t('common.operations.logs.invalidDiscordFilter');
      case 'id':
        return t('logs.invalidNumericID');
      case 'status':
        return t('logs.invalidStatus');
      case 'code':
        return t('logs.invalidCode');
      case 'characters':
        return t('common.searchCharacters');
      case 'choice':
        return t('logs.invalidOption');
    }
    if (!value && linked) return t('logs.invalidLinkFilter');
  }
  const readDraft = () => {
    const filters: Record<string, string> = {};
    const errors: Record<string, string> = {};
    for (const field of fields) {
      const value = logFilterText(field.name, drafts[field.name] ?? '');
      const error = fieldError(field);
      if (error) errors[field.name] = error;
      else if (value) filters[field.name] = value;
    }
    const from = timeDraftValue(draftFrom);
    const to = timeDraftValue(draftTo);
    if (
      (state.rejected?.from === '' && from === null) ||
      (state.rejected?.range !== undefined && from === initialFrom && to === initialTo)
    )
      errors.from = t('logs.invalidLinkTime');
    else if (from === undefined) errors.from = t('logs.checkTime');
    if (state.rejected?.to === '' && to === null) errors.to = t('logs.invalidLinkTime');
    else if (to === undefined) errors.to = t('logs.checkTime');
    else if (from != null && to !== null && from >= to) errors.to = t('logs.invalidTimeRange');
    return { filters, from, to, errors };
  };
  const submit = () => {
    const { filters, from, to, errors } = readDraft();
    if (Object.keys(errors).length) {
      setSubmitted(true);
      const invalid = Array.from(form.current?.elements ?? []).find(
        (control): control is HTMLInputElement | HTMLSelectElement =>
          (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) &&
          Boolean(errors[control.name]),
      );
      const disclosure = invalid?.closest('details');
      if (disclosure) disclosure.open = true;
      if (invalid?.disabled) disclosure?.querySelector('summary')?.focus();
      else invalid?.focus();
      return;
    }
    setSubmitted(false);
    setDetailConflict(undefined);
    setDrafts(filters);
    apply({
      filters,
      fromUnix: from ?? undefined,
      toUnix: to ?? undefined,
      range: from === null && to === null ? applied.current.range : undefined,
    });
  };
  const reset = () => {
    setDetailConflict(undefined);
    setLookupReset((value) => value + 1);
    setDrafts({});
    setDraftFrom(createTimeDraft(null));
    setDraftTo(createTimeDraft(null));
    setSubmitted(false);
    apply({ filters: {}, fromUnix: undefined, toUnix: undefined, range: undefined });
  };
  const primaryNames = ['outcome', 'operation', 'discord_id', 'model', 'charity_model'];
  const appliedRange = QUICK_RANGES.find((option) => option.value === state.range);
  const errors: Record<string, string> = submitted || state.rejected ? readDraft().errors : {};
  if (!submitted) {
    for (const key of Object.keys(errors)) {
      if (
        state.rejected?.[key] === undefined &&
        !(key === 'from' && state.rejected?.range !== undefined)
      )
        delete errors[key];
    }
  }
  const conflict = fields.find(
    (field) => field.name === detailConflict && state.filters[field.name] && hasDraft(field.name),
  );
  const pendingFields = fields
    .filter((field) => !field.options && hasDraft(field.name))
    .map((field) => field.label);
  const timeBounds = [
    {
      name: 'from',
      label: t('common.from'),
      ariaLabel: t('common.filterFromAria'),
      draft: draftFrom,
      setDraft: setDraftFrom,
      epoch: state.fromUnix,
      key: 'fromUnix',
    },
    {
      name: 'to',
      label: t('common.to'),
      ariaLabel: t('common.filterToAria'),
      draft: draftTo,
      setDraft: setDraftTo,
      epoch: state.toUnix,
      key: 'toUnix',
    },
  ] as const;
  for (const bound of timeBounds) {
    const value =
      !bound.draft.invalidInput && bound.draft.text === bound.draft.originalText
        ? bound.draft.originalEpoch
        : timeDraftValue(bound.draft);
    if (value !== (bound.name === 'from' ? initialFrom : initialTo))
      pendingFields.push(bound.label);
  }
  function choices({ name, options = [] }: LogFilterField) {
    if (state.rejected?.[name] !== undefined)
      return [{ value: '__invalid', label: t('logs.checkOption'), disabled: true }, ...options];
    const value = state.filters[name];
    return value && !options.some((item) => item.value === value)
      ? [{ value, label: value }, ...options]
      : options;
  }
  const code = drafts.error_code?.trim() ?? '';
  const codeHint =
    /^[1-5][0-9]{2}$/.test(code) && !drafts.status?.trim()
      ? t('logs.numericErrorCodeHint', { code, field: t('logs.httpStatus') })
      : undefined;
  const renderFields = (values: readonly LogFilterField[]) =>
    values.map((field) => (
      <Field
        key={field.name}
        label={field.label}
        size={field.options || field.inputMode === 'numeric' ? 'short' : undefined}
        help={field.name === 'error_code' ? codeHint : undefined}
        error={errors[field.name]}
      >
        {(props) => (
          <>
            {field.options ? (
              <WrappingSelect
                {...props}
                name={field.name}
                options={choices(field)}
                value={
                  state.rejected?.[field.name] !== undefined
                    ? '__invalid'
                    : (state.filters[field.name] ?? '')
                }
                aria-label={field.ariaLabel}
                onChange={(event) => {
                  const value = event.target.value;
                  setDrafts((old) => ({ ...old, [field.name]: value }));
                  applyField(field.name, value);
                }}
              />
            ) : field.suggestions?.length ? (
              <SuggestInput
                {...props}
                name={field.name}
                value={drafts[field.name] ?? ''}
                suggestions={field.suggestions}
                onChange={(value) => setDrafts((old) => ({ ...old, [field.name]: value }))}
                aria-label={field.ariaLabel}
                placeholder={field.placeholder ?? field.label}
              />
            ) : (
              <input
                {...props}
                type="text"
                name={field.name}
                value={drafts[field.name] ?? ''}
                inputMode={field.inputMode}
                onChange={(event) =>
                  setDrafts((old) => ({ ...old, [field.name]: event.target.value }))
                }
                aria-label={field.ariaLabel}
                placeholder={field.placeholder ?? field.label}
              />
            )}
          </>
        )}
      </Field>
    ));
  return (
    <div className="log-filters">
      <div className="log-filters__toolbar">
        {onOpenRequest && <LogSearch key={lookupReset} onOpenRequest={onOpenRequest} />}
        <div className="quick-ranges" role="group" aria-label={t('logs.quickRanges')}>
          <span className="nb-field__label log-range-title" aria-hidden="true">
            {t('logs.quickRanges')}
          </span>
          {QUICK_RANGES.map((range) => (
            <Button
              key={range.key}
              type="button"
              variant="secondary"
              size="sm"
              aria-label={t(range.key)}
              aria-pressed={state.range === range.value}
              onClick={() => {
                setDraftFrom(createTimeDraft(null));
                setDraftTo(createTimeDraft(null));
                apply(
                  {
                    filters: applied.current.filters,
                    fromUnix: undefined,
                    toUnix: undefined,
                    range: range.value,
                  },
                  true,
                  'range',
                );
              }}
            >
              <span className="log-range-full">{t(range.key)}</span>
              <span className="log-range-short">{t(range.compact)}</span>
            </Button>
          ))}
        </div>
      </div>
      <form
        ref={form}
        noValidate
        data-testid="log-filters"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <FilterBar
          onReset={reset}
          as="div"
          ariaLabel={t('common.filter')}
          activeCount={
            fields.filter(
              (field) => !primaryNames.includes(field.name) && state.filters[field.name],
            ).length + (state.fromUnix !== undefined || state.toUnix !== undefined ? 1 : 0)
          }
          onSubmit={submit}
          search={renderFields(fields.filter((field) => primaryNames.includes(field.name)))}
          secondary={
            <>
              {renderFields(fields.filter((field) => !primaryNames.includes(field.name)))}
              <div className="log-filter-dates">
                {timeBounds.map((bound) => (
                  <Field key={bound.name} label={bound.label} error={errors[bound.name]}>
                    {(props) => (
                      <TimeInput
                        {...props}
                        name={bound.name}
                        station={station}
                        showZoneHint={false}
                        draft={bound.draft}
                        onChange={bound.setDraft}
                        aria-label={bound.ariaLabel}
                      />
                    )}
                  </Field>
                ))}
              </div>
            </>
          }
          footer={
            pendingFields.length > 0 && (
              <span className="log-filters__pending" role="status">
                {conflict && <>{t('logs.detailDraft', { field: conflict.label })} </>}
                {t('logs.applyEdits', { fields: pendingFields.join(' · ') })}
              </span>
            )
          }
          chipsLabel={t('logs.appliedFilters')}
          chips={[
            ...(appliedRange
              ? [
                  {
                    key: 'range',
                    label: t('common.logRolling', { range: t(appliedRange.key) }),
                    removeLabel: t('logs.removeFilter', { field: t(appliedRange.key) }),
                    onRemove: () => apply({ ...applied.current, range: undefined }, true),
                  },
                ]
              : []),
            ...fields
              .filter((field) => state.filters[field.name])
              .map((field) => ({
                key: field.name,
                label: (
                  <AppliedFilter
                    key={state.filters[field.name]}
                    label={field.label}
                    value={
                      field.options?.find((option) => option.value === state.filters[field.name])
                        ?.label ?? state.filters[field.name]
                    }
                  />
                ),
                removeLabel: t('logs.removeFilter', { field: field.label }),
                onRemove: () => {
                  setDrafts((old) => ({ ...old, [field.name]: '' }));
                  applyField(field.name, '');
                },
              })),
            ...timeBounds.flatMap((bound) =>
              bound.epoch === undefined
                ? []
                : [
                    {
                      key: bound.name,
                      label: `${bound.label}: ${formatBound(bound.epoch)}`,
                      removeLabel: t('logs.removeFilter', { field: bound.label }),
                      onRemove: () => {
                        bound.setDraft(createTimeDraft(null));
                        apply({ ...applied.current, [bound.key]: undefined }, true);
                      },
                    },
                  ],
            ),
          ]}
        />
      </form>
      <TimeContextNotice station={station} utcFilters={utcFilters} />
    </div>
  );
}

function AppliedFilter({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const letters = Array.from(value);
  if (letters.length <= 64) return `${label}: ${value}`;
  return (
    <>
      <button
        className="log-filters__value"
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span>
          {label}
          {!expanded && (
            <>
              {' '}
              <bdi>
                {letters.slice(0, 14).join('')}…{letters.slice(-8).join('')}
              </bdi>
            </>
          )}
        </span>
        <span>{t(expanded ? 'logs.collapseValue' : 'logs.showValue')}</span>
      </button>
      {expanded && <bdi className="log-filters__full">{value}</bdi>}
    </>
  );
}

function LogSearch({ onOpenRequest }: { onOpenRequest: (id: string) => void }) {
  const { t } = useTranslation();
  const [lookup, setLookup] = useState('');
  const [lookupInvalid, setLookupInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="log-lookup"
      data-inspect-trigger=""
      onSubmit={(event) => {
        event.preventDefault();
        const id = logRequestID(lookup.trim());
        setLookupInvalid(!id);
        if (id) onOpenRequest(id);
        else input.current?.focus();
      }}
    >
      <Field
        label={t('logs.lookupLabel')}
        error={lookupInvalid ? t('logs.invalidLookup') : undefined}
      >
        {(props) => (
          <input
            {...props}
            ref={input}
            className="mono"
            autoCapitalize="none"
            autoComplete="off"
            enterKeyHint="go"
            value={lookup}
            placeholder="req_…"
            spellCheck={false}
            onChange={(event) => {
              setLookup(event.target.value);
              setLookupInvalid(false);
            }}
          />
        )}
      </Field>
      <Button type="submit" variant="primary">
        {t('logs.openRequest')}
      </Button>
    </form>
  );
}
