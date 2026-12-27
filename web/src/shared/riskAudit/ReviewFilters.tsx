import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { Field } from '@shared/components/ui/Field';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { FilterBar } from '@shared/components/ui/FilterBar';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import { riskCopy } from './copy';
import type { Filters, RiskRole, TaskKind } from './api';
import {
  auditModelBytes,
  modelTooLong,
  usageSignal,
  type ReviewSearch,
  type UsageSignal,
} from './auditWindow';

// On a phone let reviewers see the current results before the search form.
// Keep controls mounted, including unsent changes, when the width changes.
export function ReviewOptions({
  kind,
  canManage,
  children,
}: {
  kind: TaskKind;
  canManage: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (kind !== 'users') return children;
  return (
    <NarrowFilters
      label={t(canManage ? 'common.auditReview.options' : 'common.auditReview.filter')}
    >
      {children}
    </NarrowFilters>
  );
}

export function NarrowFilters({
  label,
  children,
  defaultOpen = false,
}: {
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        className="nb-btn nb-btn--secondary review-options-toggle"
        onClick={() => setOpen(!open)}
      >
        {label}
      </button>
      <div className="review-options" id={id}>
        {children}
      </div>
    </>
  );
}

function draftFor(filters: Filters, signal: UsageSignal) {
  const now = Math.floor(Date.now() / 1000);
  return {
    range: filters.from !== undefined ? 'custom' : String(filters.lookback_hours ?? 'default'),
    from: createTimeDraft(Number(filters.from ?? now - 86400)),
    to: createTimeDraft(Number(filters.to ?? now)),
    kind: filters.kind ?? 'total',
    model: filters.model ?? '',
    signal,
  };
}

export function ReviewFilters({
  role,
  kind,
  filters,
  signal,
  label,
  disabled,
  onSubmit,
  onReset,
  children,
}: {
  role: RiskRole;
  kind: TaskKind | 'access';
  filters: Filters;
  signal?: UsageSignal;
  label: string;
  disabled?: boolean;
  onSubmit: (search: ReviewSearch) => void;
  onReset: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const c = riskCopy(t);
  const identity = JSON.stringify([
    kind,
    filters.from,
    filters.to,
    filters.lookback_hours,
    filters.kind,
    filters.model,
    signal,
  ]);
  const [previous, setPrevious] = useState(identity);
  const [draft, setDraft] = useState(() => draftFor(filters, signal ?? 'any'));
  const [invalid, setInvalid] = useState(false);
  if (identity !== previous) {
    setPrevious(identity);
    setDraft(draftFor(filters, signal ?? 'any'));
    setInvalid(false);
  }
  const update = (change: Partial<typeof draft>) => {
    setInvalid(false);
    setDraft((current) => ({ ...current, ...change }));
  };
  const invalidModel = kind === 'client_hits' && modelTooLong(draft.model);
  function apply() {
    if (invalidModel) return;
    const query: ReviewSearch = { kind: kind === 'access' ? 'total' : draft.kind };
    if (kind === 'users') query.signal = draft.signal;
    if (kind === 'client_hits' && draft.model) query.model = draft.model;
    if (draft.range === 'custom') {
      // A saved window is already an absolute pair of server timestamps.
      // Only wall-clock edits require a working site time-zone lookup.
      const exact = (date: typeof draft.from, original: Filters['from']) =>
        typeof original === 'number' &&
        date.originalEpoch === original &&
        date.text === date.originalText &&
        !date.invalidInput &&
        !date.siteOffsetChanged
          ? original
          : timeDraftValue(date);
      const from = exact(draft.from, filters.from),
        to = exact(draft.to, filters.to);
      if (
        typeof from !== 'number' ||
        typeof to !== 'number' ||
        to <= from ||
        to - from > 30 * 86400
      ) {
        setInvalid(true);
        return;
      }
      query.from = from;
      query.to = to;
    } else if (draft.range !== 'default') {
      query.lookback_hours = Number(draft.range);
    }
    setInvalid(false);
    onSubmit(query);
  }
  return (
    <div className="review-search">
      <FilterBar
        activeCount={
          Number(draft.range !== 'default') +
          Number(draft.kind !== 'total') +
          Number(!!draft.model) +
          Number(kind === 'users' && draft.signal !== 'any')
        }
        submitLabel={label}
        submitDisabled={disabled || invalidModel}
        resetDisabled={disabled}
        onSubmit={apply}
        onReset={() => {
          // Drop edits now. Only show defaults once the router applies the reset,
          // since Back can supersede that navigation before it renders.
          setDraft(draftFor(filters, signal ?? 'any'));
          setInvalid(false);
          onReset();
        }}
        search={
          <>
            <Field label={c.range} size="short">
              {(field) => (
                <WrappingSelect
                  {...field}
                  value={draft.range}
                  onChange={(e) => update({ range: e.target.value })}
                  options={[
                    { value: 'default', label: kind === 'shared_ips' ? c.defaultRange : c.lastDay },
                    { value: '1', label: c.lastHour },
                    ...(kind === 'shared_ips' || draft.range === '24'
                      ? [{ value: '24', label: c.lastDay }]
                      : []),
                    { value: '168', label: c.lastWeek },
                    { value: 'custom', label: c.custom },
                  ]}
                />
              )}
            </Field>
            {draft.range === 'custom' && (
              <>
                <TimeInput
                  label={c.from}
                  station={role}
                  showZoneHint={false}
                  required
                  draft={draft.from}
                  onChange={(f) => setDraft((v) => ({ ...v, from: f(v.from) }))}
                />
                <TimeInput
                  label={c.to}
                  station={role}
                  showZoneHint={false}
                  required
                  draft={draft.to}
                  onChange={(f) => setDraft((v) => ({ ...v, to: f(v.to) }))}
                />
              </>
            )}
            {kind === 'users' && (
              <Field label={c.signal} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.signal}
                    onChange={(e) => update({ signal: usageSignal(e.target.value) })}
                    options={[
                      { value: 'any', label: t('common.auditReview.any') },
                      { value: 'rpm', label: c.rpm },
                      { value: 'concurrency', label: c.concurrency },
                      { value: '', label: t('common.auditScans.allUsers') },
                    ]}
                  />
                )}
              </Field>
            )}
            {kind !== 'access' && (
              <Field label={c.kind} size="short">
                {(field) => (
                  <WrappingSelect
                    {...field}
                    value={draft.kind}
                    onChange={(e) => update({ kind: e.target.value })}
                    options={(['total', 'self', 'charity', 'unclassified'] as const).map(
                      (value) => ({ value, label: c[value] }),
                    )}
                  />
                )}
              </Field>
            )}
            {kind === 'client_hits' && (
              <Field
                label={c.model}
                size="short"
                error={
                  invalidModel ? t('logs.maxFilterBytes', { limit: auditModelBytes }) : undefined
                }
              >
                {(field) => (
                  <input
                    {...field}
                    value={draft.model}
                    placeholder={t('common.auditScans.any')}
                    onChange={(e) => update({ model: e.target.value })}
                  />
                )}
              </Field>
            )}
            {children}
          </>
        }
      />
      {draft.range === 'custom' && <TimeContextNotice station={role} />}
      {invalid && (
        <p role="alert" className="field-error">
          {c.invalidRange}
        </p>
      )}
    </div>
  );
}
