import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { FormActions, Fields } from '@shared/components/ui/Fields';
import { Field } from '@shared/components/ui/Field';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { FilterBar } from '@shared/components/ui/FilterBar';
import { Fold } from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { useSearchState } from '@shared/operations/useSearchState';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { usePageResults } from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import { isPageNumber, isPageSize } from '@shared/operations/pageNumbers';
import { formatCount } from '@shared/utils/formatNumber';
import { humanReadableSeconds } from '@shared/utils/humanReadableSeconds';
import {
  riskAPI,
  sourceFields,
  type Condition,
  type Rule,
  type RuleInput,
  type Config,
} from './api';
import { fieldLabel, type RiskCopy } from './copy';
import { queryOptions, useStamp, type Scope } from './reviewScope';

export interface BanRights {
  allowed: boolean;
  permanent: boolean;
  maxSeconds: number;
}

function emptyRule(): RuleInput {
  return {
    name: '',
    status: 'suspected',
    enabled: true,
    revision: 0,
    conditions: [{ field: 'user_agent', operator: 'prefix', value: '', case_sensitive: false }],
    evidence_note: '',
    evidence_url: '',
  };
}
function RuleEditor({
  rule,
  save,
  cancel,
  c,
  busy,
  rights,
}: {
  rule?: Rule;
  save: (v: RuleInput) => void;
  cancel: () => void;
  c: RiskCopy;
  busy: boolean;
  rights: BanRights;
}) {
  const { t } = useTranslation();
  const [confirmation, setConfirmation] = useState<RuleInput | null>(null);
  const [value, setValue] = useState<RuleInput>(() => {
    const initial = rule ?? emptyRule();
    return {
      ...initial,
      conditions: initial.conditions.map((item) =>
        item.operator === 'ip_in' ? { ...item, value: (item.values ?? []).join('\n') } : item,
      ),
    };
  });
  const originalSeconds = rule?.auto_ban?.duration_seconds;
  const initialUnit =
    originalSeconds == null
      ? 'permanent'
      : originalSeconds % 86400 === 0
        ? 'days'
        : originalSeconds % 3600 === 0
          ? 'hours'
          : 'seconds';
  const [banMode, setBanMode] = useState<'none' | 'permanent' | 'hours' | 'days' | 'seconds'>(
    rule?.auto_ban ? initialUnit : 'none',
  );
  const [banEnabled, setBanEnabled] = useState(rule?.auto_ban?.enabled ?? false);
  const [durationInput, setDurationInput] = useState(
    originalSeconds == null
      ? '1'
      : String(
          originalSeconds / (initialUnit === 'days' ? 86400 : initialUnit === 'hours' ? 3600 : 1),
        ),
  );
  const multiplier = banMode === 'days' ? 86400 : banMode === 'hours' ? 3600 : 1;
  const duration = Number(durationInput) * multiplier;
  const validDuration =
    banMode === 'none' ||
    banMode === 'permanent' ||
    (/^[1-9][0-9]*$/.test(durationInput) &&
      Number.isSafeInteger(duration) &&
      duration <= 315360000);
  const withinBounds =
    banMode === 'none' ||
    !banEnabled ||
    (rights.allowed &&
      (banMode === 'permanent' ? rights.permanent : duration <= rights.maxSeconds));
  const condition = (index: number, update: Partial<Condition>) =>
    setValue((v) => ({
      ...v,
      conditions: v.conditions.map((item, i) => (i === index ? { ...item, ...update } : item)),
    }));
  return (
    <form
      className="nb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !validDuration || !withinBounds) return;
        const auto_ban =
          banMode === 'none' && !rule?.auto_ban
            ? undefined
            : banMode === 'none'
              ? null
              : {
                  enabled: banEnabled,
                  duration_seconds: banMode === 'permanent' ? null : duration,
                };
        const input = {
          ...value,
          conditions: value.conditions.map((item) =>
            item.operator === 'ip_in'
              ? { ...item, value: '', values: item.value.split(/[\s,，]+/u).filter(Boolean) }
              : item,
          ),
          auto_ban,
        };
        if (input.enabled && auto_ban?.enabled) setConfirmation(input);
        else save(input);
      }}
    >
      {!rule && (
        <div className="audit-patterns">
          <strong>{c.ruleTemplate}</strong>
          <FormActions>
            {(
              [
                ['Tavo', 'user_agent', 'prefix', 'Tavo/'],
                ['New API', 'openrouter_title', 'equals', 'New API'],
                ['One API', 'legacy_title', 'equals', 'One API'],
              ] as const
            ).map(([name, field, operator, match]) => (
              <button
                key={name}
                className="nb-btn nb-btn--secondary"
                type="button"
                disabled={busy}
                onClick={() =>
                  setValue({
                    ...emptyRule(),
                    name,
                    conditions: [{ field, operator, value: match, case_sensitive: false }],
                  })
                }
              >
                {name}
              </button>
            ))}
            <button
              className="nb-btn nb-btn--secondary"
              type="button"
              onClick={() => setValue((v) => ({ ...v, conditions: emptyRule().conditions }))}
            >
              {c.uaTemplate}
            </button>
            <button
              className="nb-btn nb-btn--secondary"
              type="button"
              onClick={() =>
                setValue((v) => ({
                  ...v,
                  conditions: [
                    { field: 'http_referer', operator: 'equals', value: '', case_sensitive: false },
                    {
                      field: 'openrouter_title',
                      operator: 'equals',
                      value: '',
                      case_sensitive: false,
                    },
                  ],
                }))
              }
            >
              {c.siteTemplate}
            </button>
          </FormActions>
          <small>{c.templateHelp}</small>
        </div>
      )}
      <Fields>
        <Field label={c.name} size="medium">
          {(field) => (
            <input
              {...field}
              required
              maxLength={120}
              value={value.name}
              onChange={(e) => setValue((v) => ({ ...v, name: e.target.value }))}
            />
          )}
        </Field>
        <Field label={c.enabled} size="short">
          {(field) => (
            <input
              {...field}
              type="checkbox"
              checked={value.enabled}
              onChange={(e) => setValue((v) => ({ ...v, enabled: e.target.checked }))}
            />
          )}
        </Field>
      </Fields>
      {value.conditions.map((item, i) => (
        <Fields
          key={i}
          className="audit-condition"
          legend={t('common.auditReview.condition', { number: i + 1 })}
        >
          <Field label={c.field} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={item.field}
                onChange={(e) => {
                  const field = e.target.value as Condition['field'];
                  condition(i, {
                    field,
                    ...(field === 'effective_ip' || item.operator === 'ip_in'
                      ? {
                          operator: field === 'effective_ip' ? 'ip_in' : 'equals',
                          value: '',
                          values: undefined,
                          case_sensitive: false,
                        }
                      : {}),
                  });
                }}
                options={sourceFields.map((field) => ({
                  value: field,
                  label: fieldLabel(field, c),
                }))}
              />
            )}
          </Field>
          <Field label={c.operator} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={item.operator}
                onChange={(e) =>
                  condition(i, {
                    operator: e.target.value as Condition['operator'],
                    values: undefined,
                    ...(e.target.value === 'ip_in' ? { case_sensitive: false } : {}),
                  })
                }
                options={[
                  ...(['equals', 'contains', 'prefix'] as const).map((operator) => ({
                    value: operator,
                    label: c[operator],
                  })),
                  ...(item.field === 'effective_ip' ? [{ value: 'ip_in', label: c.ip_in }] : []),
                ]}
              />
            )}
          </Field>
          {item.operator === 'ip_in' ? (
            <Field label={c.ipValues} size="long" help={c.ipValuesHelp}>
              {(field) => (
                <textarea
                  {...field}
                  required
                  rows={4}
                  value={item.value}
                  onChange={(e) => condition(i, { value: e.target.value })}
                />
              )}
            </Field>
          ) : (
            <>
              <Field label={c.value} size="medium">
                {(field) => (
                  <input
                    {...field}
                    required
                    maxLength={256}
                    value={item.value}
                    onChange={(e) => condition(i, { value: e.target.value })}
                  />
                )}
              </Field>
              <Field label={c.sensitive} size="short">
                {(field) => (
                  <input
                    {...field}
                    type="checkbox"
                    checked={item.case_sensitive}
                    onChange={(e) => condition(i, { case_sensitive: e.target.checked })}
                  />
                )}
              </Field>
            </>
          )}
          <button
            className="nb-btn nb-btn--secondary"
            type="button"
            disabled={value.conditions.length < 2}
            onClick={() =>
              setValue((v) => ({ ...v, conditions: v.conditions.filter((_, n) => n !== i) }))
            }
          >
            {c.remove}
          </button>
        </Fields>
      ))}
      <div className="nb-actions">
        <button
          className="nb-btn nb-btn--secondary"
          type="button"
          disabled={value.conditions.length >= 8}
          onClick={() =>
            setValue((v) => ({ ...v, conditions: [...v.conditions, emptyRule().conditions[0]] }))
          }
        >
          {c.add}
        </button>
      </div>
      {(rights.allowed || !!rule?.auto_ban) && (
        <>
          <Fields legend={c.autoBan}>
            <Field label={c.autoBanDuration} size="short">
              {(field) => (
                <WrappingSelect
                  {...field}
                  value={banMode}
                  onChange={(e) => setBanMode(e.target.value as typeof banMode)}
                  options={[
                    { value: 'none', label: c.noAutoBan },
                    { value: 'hours', label: c.autoBanHours },
                    { value: 'days', label: c.autoBanDays },
                    { value: 'seconds', label: c.autoBanSeconds },
                    {
                      value: 'permanent',
                      label: c.autoBanPermanent,
                      disabled: !rights.permanent && banEnabled,
                    },
                  ]}
                />
              )}
            </Field>
            {banMode !== 'none' && (
              <Field label={c.autoBanEnabled} size="short">
                {(field) => (
                  <input
                    {...field}
                    type="checkbox"
                    checked={banEnabled}
                    disabled={!rights.allowed && !banEnabled}
                    onChange={(e) => setBanEnabled(e.target.checked)}
                  />
                )}
              </Field>
            )}
            {banMode !== 'none' && banMode !== 'permanent' && (
              <Field
                label={`${c.autoBanDuration} (${
                  c[
                    banMode === 'days'
                      ? 'autoBanDays'
                      : banMode === 'hours'
                        ? 'autoBanHours'
                        : 'autoBanSeconds'
                  ]
                })`}
                size="short"
              >
                {(field) => (
                  <input
                    {...field}
                    type="number"
                    min="1"
                    max={Math.floor(315360000 / multiplier)}
                    step="1"
                    required
                    value={durationInput}
                    onChange={(e) => setDurationInput(e.target.value)}
                  />
                )}
              </Field>
            )}
            {!validDuration && <p role="alert">{c.autoBanInvalid}</p>}
            {!withinBounds && (
              <p role="alert">
                {!rights.allowed
                  ? t('common.auditReview.noBan')
                  : banMode === 'permanent'
                    ? t('common.auditReview.noPermanent')
                    : t('common.auditReview.maxBan', { count: rights.maxSeconds })}
              </p>
            )}
            <p className="audit-muted">{c.autoBanHelp}</p>
          </Fields>
        </>
      )}
      <Fold title={c.advanced} className="audit-rule-details">
        <Fields>
          <Field label={c.status} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={value.status}
                onChange={(e) =>
                  setValue((v) => ({ ...v, status: e.target.value as RuleInput['status'] }))
                }
                options={[
                  { value: 'suspected', label: c.suspected },
                  { value: 'confirmed', label: c.confirmed },
                ]}
              />
            )}
          </Field>
          <Field label={c.evidence} size="long">
            {(field) => (
              <textarea
                {...field}
                maxLength={4096}
                value={value.evidence_note}
                onChange={(e) => setValue((v) => ({ ...v, evidence_note: e.target.value }))}
              />
            )}
          </Field>
          <Field label={c.link} size="long">
            {(field) => (
              <input
                {...field}
                type="url"
                maxLength={2048}
                value={value.evidence_url}
                onChange={(e) => setValue((v) => ({ ...v, evidence_url: e.target.value }))}
              />
            )}
          </Field>
        </Fields>
      </Fold>
      <FormActions>
        <button
          className="nb-btn nb-btn--primary"
          disabled={busy || !validDuration || !withinBounds}
        >
          {c.save}
        </button>
        <button className="nb-btn nb-btn--secondary" type="button" disabled={busy} onClick={cancel}>
          {c.cancel}
        </button>
      </FormActions>
      <ConfirmDialog
        open={confirmation !== null}
        title={t('common.riskAudit.confirmAutoBan')}
        description={
          <>
            <p>{confirmation?.name}</p>
            <p>{c.autoBanHelp}</p>
            <p>
              {confirmation?.auto_ban?.duration_seconds === null
                ? c.autoBanPermanent
                : `${durationInput} ${banMode === 'days' ? c.autoBanDays : banMode === 'hours' ? c.autoBanHours : c.autoBanSeconds}`}
            </p>
            {confirmation?.evidence_note ? <p>{confirmation.evidence_note}</p> : null}
          </>
        }
        confirmLabel={c.save}
        danger
        busy={busy}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) {
            save(confirmation);
            setConfirmation(null);
          }
        }}
      />
    </form>
  );
}
function RuleSearch({
  c,
  query,
  mode,
  apply,
}: {
  c: RiskCopy;
  query: string;
  mode: string;
  apply: (q: string, state: string) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState(query),
    [state, setState] = useState(mode);
  return (
    <FilterBar
      activeCount={Number(!!query) + Number(!!mode)}
      onSubmit={() => apply(q.trim(), state)}
      onReset={() => {
        setQ(query);
        setState(mode);
        apply('', '');
      }}
      search={
        <>
          <Field label={t('common.auditReview.findRule')} size="medium">
            {(field) => (
              <input {...field} value={q} maxLength={256} onChange={(e) => setQ(e.target.value)} />
            )}
          </Field>
          <Field label={t('common.auditReview.state')} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={state}
                onChange={(e) => setState(e.target.value)}
                options={[
                  { value: '', label: c.all },
                  { value: 'enabled', label: c.enabled },
                  { value: 'auto_ban', label: c.autoBanEnabled },
                  { value: 'disabled', label: t('common.auditReview.disabled') },
                ]}
              />
            )}
          </Field>
        </>
      }
    />
  );
}
export function Rules({ role, scopeKey, c, canManage, rights }: Scope & { rights: BanRights }) {
  const { t, i18n } = useTranslation();
  const results = usePageResults(c.rules);
  function author(rule: Rule) {
    const role = rule.updated_by_role;
    return role === 'admin'
      ? t('common.blacklist.actorAdmin')
      : role === 'level5'
        ? t('common.blacklist.actorSteward5')
        : role === 'level6'
          ? t('common.blacklist.actorSteward')
          : role;
  }
  const stamp = useStamp();
  const [params, setParams] = useSearchState();
  const client = useQueryClient();
  const rawPage = params.get('audit_rules_page');
  const page = isPageNumber(rawPage) ? rawPage : '1';
  const rawSize = Number(params.get('audit_rules_size'));
  const size = isPageSize(rawSize) && rawSize !== 10 ? rawSize : 20;
  const revision = params.get('audit_rules_revision') ?? undefined;
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const q = params.get('audit_rule_q') ?? '';
  const mode = params.get('audit_rule_state') ?? '';
  function apply(q: string, mode: string) {
    setParams((current) => {
      const p = new URLSearchParams(current);
      if (q) p.set('audit_rule_q', q);
      else p.delete('audit_rule_q');
      if (mode) p.set('audit_rule_state', mode);
      else p.delete('audit_rule_state');
      p.set('audit_rules_page', '1');
      p.delete('audit_rules_revision');
      return p;
    });
  }
  const query = useQuery({
    queryKey: ['risk', role, scopeKey, 'rules', q, mode, page, size, revision],
    queryFn: ({ signal }) =>
      riskAPI(role).numberedRules(page, size, revision, signal, { q, state: mode }),
    ...queryOptions,
  });
  useEffect(() => {
    const data = query.data;
    if (!data || (revision === data.revision && !data.changed)) return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set('audit_rules_revision', data.revision);
        if (data.changed) next.set('audit_rules_page', '1');
        return next;
      },
      { replace: true },
    );
  }, [query.data, revision, setParams]);
  const mutation = useRetainedOperation<{ input?: RuleInput; rule?: Rule }, unknown>(
    async (v, _key, context) => {
      const result = v.input
        ? await riskAPI(role).saveRule(v.input, v.rule?.id, context.signal)
        : await riskAPI(role).deleteRule(v.rule!.id, v.rule!.revision, context.signal);
      context.commit(() => {
        setEditing(null);
        setParams((previous) => {
          const next = new URLSearchParams(previous);
          next.delete('audit_rules_revision');
          if (v.input && !v.rule) {
            next.delete('audit_rule_q');
            next.delete('audit_rule_state');
          }
          next.set('audit_rules_page', '1');
          return next;
        });
      });
      return result;
    },
    () => client.invalidateQueries({ queryKey: ['risk', role, scopeKey] }, { throwOnError: true }),
    role === 'admin' ? ['admin', 'risk-audit'] : ['user', 'steward', 'risk-audit'],
  );
  return (
    <div className="nb-stack">
      <Card className="review-controls">
        <div className="review-section-line">
          <h2>{editing ? (editing === 'new' ? c.create : editing.name) : c.rules}</h2>
          {!editing && canManage && (
            <button
              type="button"
              className="nb-btn nb-btn--primary"
              onClick={() => {
                mutation.reset();
                setEditing('new');
              }}
            >
              {c.create}
            </button>
          )}
        </div>
        {!editing && (
          <RuleSearch key={JSON.stringify([q, mode])} c={c} query={q} mode={mode} apply={apply} />
        )}
        <small>{editing ? c.ruleHelp : c.ruleSteps}</small>
      </Card>
      {mutation.error ? (
        <ErrorState
          error={mutation.error}
          onRetry={() => {
            mutation.reset();
            void query.refetch();
          }}
        />
      ) : null}
      {mutation.refreshError ? (
        <ErrorState error={mutation.refreshError} onRetry={() => void mutation.refresh()} />
      ) : null}
      {editing && canManage ? (
        <Card>
          <RuleEditor
            rights={rights}
            key={editing === 'new' ? 'new' : editing.id}
            rule={editing === 'new' ? undefined : editing}
            c={c}
            busy={mutation.isPending}
            cancel={() => {
              mutation.reset();
              setEditing(null);
            }}
            save={(input) =>
              mutation.mutate({ input, rule: editing === 'new' ? undefined : editing })
            }
          />
        </Card>
      ) : (
        <div {...results} className="nb-stack">
          {query.error ? (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          ) : query.data ? (
            <>
              {query.data.items.length === 0 ? (
                <EmptyState
                  title={c.empty}
                  body={q || mode ? t('common.auditReview.noRules') : c.ruleSteps}
                />
              ) : (
                <>
                  <p className="nb-small nb-muted">
                    {c.rules} · {formatCount(query.data.total_items).display}
                  </p>
                  {query.data.items.map((rule) => (
                    <Card key={rule.id} className="review-rule">
                      <div className="review-section-line">
                        <h3>{rule.name}</h3>
                        {canManage && (
                          <div className="nb-actions">
                            <button
                              className="nb-btn nb-btn--secondary nb-btn--sm"
                              disabled={mutation.isPending}
                              onClick={() => {
                                mutation.reset();
                                setEditing(rule);
                              }}
                            >
                              {c.edit}
                            </button>
                            <button
                              className="nb-btn nb-btn--danger-outline nb-btn--sm"
                              disabled={mutation.isPending}
                              onClick={() => setRemoving(rule)}
                            >
                              {c.remove}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="review-rule-state">
                        <span className="review-mark" data-active={rule.enabled}>
                          {rule.enabled ? c.enabled : t('common.auditReview.disabled')}
                        </span>
                        <span>{rule.status === 'confirmed' ? c.confirmed : c.suspected}</span>
                        <small>
                          {c.revision} {rule.revision}
                        </small>
                      </div>
                      <ul className="review-conditions">
                        {rule.conditions.map((v, i) => (
                          <li key={i}>
                            <strong>{fieldLabel(v.field, c)}</strong>
                            <span>{c[v.operator]}</span>
                            <code>
                              {v.operator === 'ip_in' ? (v.values ?? []).join(', ') : v.value}
                            </code>
                            {v.case_sensitive && <small>{c.sensitive}</small>}
                          </li>
                        ))}
                      </ul>
                      {rule.auto_ban && (
                        <p>
                          {rule.auto_ban.enabled ? c.autoBanEnabled : c.autoBanDisabled} ·{' '}
                          {rule.auto_ban.duration_seconds === null
                            ? c.autoBanPermanent
                            : humanReadableSeconds(rule.auto_ban.duration_seconds, i18n.language)}
                        </p>
                      )}
                      {rule.evidence_note ? <p>{rule.evidence_note}</p> : null}
                      {rule.evidence_url ? (
                        <p className="nb-wrap-anywhere">{rule.evidence_url}</p>
                      ) : null}
                      <p className="nb-small nb-muted review-rule-info">
                        <span>
                          {t('common.auditReview.ruleID')} <code>{rule.id}</code>
                        </span>
                        <span>
                          {stamp(rule.updated_at)} · {author(rule)}
                          {rule.updated_by_user_id ? ' #' + rule.updated_by_user_id : ''}
                        </span>
                      </p>
                    </Card>
                  ))}
                </>
              )}
              {query.data.changed && <p role="status">{t('common.auditReview.rulesChanged')}</p>}
              <PagePagination
                resultsId={results.id}
                metadata={query.data}
                requestedPage={page}
                pageSizes={[20, 50, 100]}
                busy={query.isFetching}
                onPageChange={(next) =>
                  setParams((previous) => {
                    const p = new URLSearchParams(previous);
                    p.set('audit_rules_page', next);
                    return p;
                  })
                }
                onPageSizeChange={(next) =>
                  setParams((previous) => {
                    const p = new URLSearchParams(previous);
                    p.set('audit_rules_size', String(next));
                    p.set('audit_rules_page', '1');
                    return p;
                  })
                }
              />
            </>
          ) : (
            <LoadingState />
          )}
        </div>
      )}
      <ConfirmDialog
        open={!!removing}
        danger
        title={t('common.auditReview.removeRule', { name: removing?.name ?? '' })}
        description={
          removing?.auto_ban?.enabled
            ? t('common.auditReview.removeAction')
            : t('common.auditReview.removeOnly')
        }
        busy={mutation.isPending}
        confirmLabel={c.remove}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing && canManage) {
            mutation.mutate({ rule: removing });
            setRemoving(null);
          }
        }}
      />
    </div>
  );
}

function ConfigForm({
  value,
  c,
  readonly,
  save,
  busy,
}: {
  value: Config;
  c: RiskCopy;
  readonly: boolean;
  save: (value: Config) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const fields = [
    ['threshold_percent', c.threshold, 1, 100],
    ['consecutive_minutes', c.consecutive, 1, 60],
    ['shared_ip_hours', c.hours, 1, 720],
    ['shared_ip_users', c.accounts, 2, 1000],
    ['user_ip_window_hours', t('common.audit.userIPWindow'), 1, 720],
    ['user_ip_min_ips', t('common.audit.userIPMinimum'), 2, 1000],
  ] as const;
  return (
    <form
      className="nb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const next = { ...value };
        for (const [name] of fields)
          next[name] = Number(draft[name] ?? value[name] ?? (name === 'user_ip_min_ips' ? 3 : 24));
        if (!busy && !readonly) save(next);
      }}
    >
      {[t('common.auditReview.usage'), c.ips, t('common.audit.userIPsTab')].map((title, index) => (
        <Fields key={title} columns={2} legend={title}>
          {fields.slice(index * 2, index * 2 + 2).map(([name, label, min, max]) => (
            <Field key={name} label={label} size="short">
              {(field) => (
                <input
                  {...field}
                  type="number"
                  required
                  min={min}
                  max={max}
                  step={1}
                  disabled={readonly || busy}
                  value={draft[name] ?? value[name] ?? (name === 'user_ip_min_ips' ? 3 : 24)}
                  onChange={(e) => setDraft((v) => ({ ...v, [name]: e.target.value }))}
                />
              )}
            </Field>
          ))}
        </Fields>
      ))}
      <Fold plain title={t('common.operations.management.details')}>
        <p>
          {c.policyRevision}: {value.revision}
        </p>
      </Fold>
      {readonly ? (
        <p>{c.configurePermissionRequired}</p>
      ) : (
        <FormActions>
          <button className="nb-btn nb-btn--primary" disabled={busy}>
            {c.save}
          </button>
        </FormActions>
      )}
    </form>
  );
}
export function Configuration({
  role,
  scopeKey,
  c,
  canConfigure,
}: Scope & { canConfigure: boolean }) {
  const client = useQueryClient(),
    query = useQuery({
      queryKey: ['risk', role, scopeKey, 'config'],
      queryFn: ({ signal }) => riskAPI(role).config(signal),
      ...queryOptions,
    });
  const mutation = useRetainedOperation<Config, Config>(
    (value, _key, context) => riskAPI(role).saveConfig(value, context.signal),
    () => client.invalidateQueries({ queryKey: ['risk', role, scopeKey] }, { throwOnError: true }),
    role === 'admin' ? ['admin', 'risk-audit'] : ['user', 'steward', 'risk-audit'],
  );
  return (
    <Card className="review-config">
      <p>{c.configHelp}</p>
      {mutation.error ? (
        <ErrorState
          error={mutation.error}
          onRetry={() => {
            mutation.reset();
            void query.refetch();
          }}
        />
      ) : null}
      {query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data ? (
        <ConfigForm
          key={query.data.revision}
          value={query.data}
          c={c}
          readonly={!canConfigure}
          save={(v) => mutation.mutate(v)}
          busy={mutation.isPending}
        />
      ) : (
        <LoadingState />
      )}
      {mutation.refreshError ? (
        <ErrorState error={mutation.refreshError} onRetry={() => void mutation.refresh()} />
      ) : null}
    </Card>
  );
}
