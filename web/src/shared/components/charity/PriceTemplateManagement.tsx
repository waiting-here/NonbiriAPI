import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import { TextSummary } from '../TextSummary';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { charityKeys, type CharityRole } from '@shared/operations/charity';
import { validManagementSearch } from '@shared/operations/charityModelPages';
import {
  deletePriceTemplate,
  getPriceTemplate,
  getPriceTemplates,
  savePriceTemplate,
  type CharityPriceTemplate,
} from '@shared/operations/charityPriceTemplates';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { PagePagination } from '@shared/operations/PagePagination';
import { isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { DraftLeaveGuard } from './DraftLeaveScope';
import { ConfirmDialog } from '../ConfirmDialog';
import { EmptyState, ErrorState, LoadingState, SectionHead } from '../States';
import {
  Button,
  DataTable,
  Field,
  TextFilterBar,
  Note,
  OutcomeNote,
  Panel,
  PanelBody,
  SaveBar,
  StatusBadge,
  Toggle,
  WrappingSelect,
} from '../ui';
import { PriceConfigFields } from './PriceConfigFields';
import { PriceErrorLink } from './PriceInputField';
import { PriceConfigBrief } from './PriceConfigSummary';
import {
  isPriceInputError,
  draftPriceConfig,
  priceDraft,
  priceDraftError,
  priceDraftSignature,
} from './priceDraft';
import { applySavedFields, mergePriceEdits, type RevisionChange } from './priceRevision';
import { PriceRevisionReview, ReloadPriceDraft } from './PriceRevisionReview';
import { oneParam, selectedID } from './managementFields';

const templateRoot = (role: CharityRole) => [...charityKeys.root(role), 'price-templates'] as const;

function templateFilters(params: URLSearchParams) {
  const raw = oneParam(params, 'template_state');
  return {
    q: oneParam(params, 'template_q').trim(),
    state: raw === 'enabled' || raw === 'disabled' ? raw : 'all',
  } as const;
}

export function PriceTemplateManagement({
  accountId,
  role = 'admin',
  onCapabilityLoss,
}: {
  accountId: string;
  role?: CharityRole;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const root = templateRoot(role);
  const formatTime = useDateTimeFormatter();
  const [params, setParams] = useSearchState();
  const { q, state } = templateFilters(params);
  const queryValid = validManagementSearch(q);
  const target =
    oneParam(params, 'price_template') === 'new' ? 'new' : selectedID(params, 'price_template');
  const [searchText, setSearch] = useSearchDraft(q, 'template_q');
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'price-template-management',
    scopeKey: accountId,
    pageParam: 'templates_page',
    pageSizeParam: 'templates_page_size',
  });
  const list = useQuery({
    queryKey: [...root, 'list', accountId, q, state, pager.page, pager.pageSize],
    queryFn: ({ signal }) => getPriceTemplates(role, q, state, pager.page, pager.pageSize, signal),
    enabled: queryValid,
    retry: false,
  });
  const detail = useQuery({
    queryKey: [...root, 'detail', accountId, target],
    queryFn: ({ signal }) => getPriceTemplate(role, target, signal),
    enabled: Boolean(target && target !== 'new'),
    retry: false,
  });
  const lost = [list.error, detail.error].some(
    (error) => isManagementForbidden(error) || isUnauthorized(error),
  );
  useEffect(() => {
    if (lost) onCapabilityLoss?.();
  }, [lost, onCapabilityLoss]);
  const listNode = useRef<HTMLDivElement>(null);
  const returnPosition = useRef<{ top: number; id?: string } | null>(null);
  const previousTarget = useRef(target);
  const initialListView = useRef(true);
  useEffect(() => {
    if (initialListView.current && !target) {
      initialListView.current = false;
      listNode.current?.focus({ preventScroll: true });
      listNode.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    }
    if (previousTarget.current && !target && returnPosition.current) {
      const { top, id } = returnPosition.current;
      (id ? document.getElementById(id) : listNode.current)?.focus({ preventScroll: true });
      window.scrollTo?.({ top, behavior: 'instant' });
    }
    previousTarget.current = target;
  }, [target]);
  const select = (id: string) => {
    const active = document.activeElement;
    returnPosition.current = {
      top: window.scrollY,
      id: active instanceof HTMLElement ? active.id : undefined,
    };
    setParams((next) => {
      next.set('price_template', id);
      return next;
    });
  };
  const back = () =>
    setParams((next) => {
      next.delete('price_template');
      return next;
    });
  const filter = (changes: Partial<ReturnType<typeof templateFilters>>) =>
    setParams((next) => {
      const merged = { ...templateFilters(next), ...changes };
      next.set('template_q', merged.q);
      next.set('template_state', merged.state);
      next.set('templates_page', '1');
      return next;
    });
  if (lost) return <Note tone="bad">{t('common.operations.charity.accessLost')}</Note>;
  if (target)
    return target === 'new' ? (
      <PriceTemplateEditor
        role={role}
        key={accountId + ':new'}
        accountId={accountId}
        onCreated={(id) =>
          setParams(
            (next) => {
              if (oneParam(next, 'price_template') === 'new') next.set('price_template', id);
              return next;
            },
            { replace: true },
          )
        }
        onBack={back}
        onCapabilityLoss={onCapabilityLoss}
      />
    ) : detail.isPending ? (
      <LoadingState />
    ) : detail.error && !detail.data ? (
      <>
        <Button onClick={back}>{t('common.templateManagement.back')}</Button>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </>
    ) : (
      <PriceTemplateEditor
        role={role}
        key={accountId + ':' + target}
        accountId={accountId}
        initial={detail.data}
        onBack={back}
        onCapabilityLoss={onCapabilityLoss}
      />
    );
  return (
    <div className="nb-form nb-template-list" ref={listNode} tabIndex={-1}>
      <SectionHead
        title={t('common.workflow.templates')}
        description={t('common.templateManagement.help')}
        back={
          params.has('charity_model') || params.get('model_workspace') === 'new' ? (
            <Button
              variant="ghost"
              onClick={() =>
                setParams((next) => {
                  next.set('charity_section', 'models');
                  return next;
                })
              }
            >
              {t('common.templateManagement.backModel')}
            </Button>
          ) : undefined
        }
        actions={
          <Button id="new-price-template" variant="primary" onClick={() => select('new')}>
            {t('common.workflow.createTemplate')}
          </Button>
        }
      />
      <Panel>
        <PanelBody>
          <TextFilterBar
            appliedValue={q}
            query={list}
            activeCount={state === 'all' ? 0 : 1}
            onReset={() => {
              setSearch('');
              filter({ q: '', state: 'all' });
            }}
            onSubmit={(term) => filter({ q: term })}
            label={t('common.workflow.searchTemplates')}
            searchHelp={t('common.workflow.templateSearch')}
            value={searchText}
            onChange={setSearch}
            trim
          >
            <Field label={t('common.workflow.templateState')} size="short">
              {(props) => (
                <WrappingSelect
                  {...props}
                  value={state}
                  onChange={(e) => filter({ state: e.target.value as typeof state })}
                  options={[
                    { value: 'all', label: t('common.all') },
                    { value: 'enabled', label: t('common.enabled') },
                    { value: 'disabled', label: t('common.disabled') },
                  ]}
                />
              )}
            </Field>
          </TextFilterBar>
          <div {...pager.results(t('common.workflow.templates'))} className="nb-stack">
            {!queryValid ? null : list.isPending ? (
              <LoadingState />
            ) : list.error ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : (
              <>
                {list.data.data.length ? (
                  <DataTable
                    caption={t('common.workflow.templates')}
                    rows={list.data.data}
                    rowKey={(row) => row.id}
                    columns={[
                      {
                        key: 'name',
                        header: t('common.workflow.templateName'),
                        cell: 'title',
                        render: (row) => (
                          <>
                            <strong className="nb-template-name" title={row.name}>
                              {row.name}
                            </strong>
                            {row.description ? (
                              <TextSummary text={row.description} className="nb-small nb-muted" />
                            ) : null}
                          </>
                        ),
                      },
                      {
                        key: 'state',
                        header: t('common.workflow.templateState'),
                        cell: 'status',
                        render: (row) => (
                          <StatusBadge tone={row.enabled ? 'ok' : 'neutral'}>
                            {t(row.enabled ? 'common.enabled' : 'common.disabled')}
                          </StatusBadge>
                        ),
                      },
                      {
                        key: 'price',
                        header: t('common.operations.charity.pricing'),
                        cell: 'meta',
                        render: (row) => <PriceConfigBrief config={row} role={role} />,
                      },
                      {
                        key: 'updated',
                        header: t('common.templateManagement.updated'),
                        cell: 'meta',
                        render: (row) => formatTime(row.updated_at),
                      },
                      {
                        key: 'actions',
                        header: t('common.workflow.actions'),
                        cell: 'action',
                        align: 'action',
                        render: (row) => (
                          <Button
                            id={`edit-price-template-${row.id}`}
                            disabled={list.isFetching}
                            onClick={() => select(row.id)}
                          >
                            {t('common.edit')}
                          </Button>
                        ),
                      },
                    ]}
                  />
                ) : (
                  <EmptyState
                    title={t('common.workflow.noTemplates')}
                    body={t('common.templateManagement.empty')}
                  />
                )}
                <PagePagination
                  alwaysShowJump
                  metadata={list.data.pagination}
                  {...pager.controls}
                  busy={list.isFetching}
                />
              </>
            )}
          </div>
        </PanelBody>
      </Panel>
    </div>
  );
}

function templateDraft(value?: CharityPriceTemplate) {
  return {
    ...priceDraft(value),
    name: value?.name ?? '',
    description: value?.description ?? '',
    enabled: value?.enabled ?? true,
  };
}

type TemplateDraft = ReturnType<typeof templateDraft>;

function PriceTemplateEditor({
  accountId,
  role,
  initial,
  onCreated,
  onBack,
  onCapabilityLoss,
}: {
  accountId: string;
  role: CharityRole;
  initial?: CharityPriceTemplate;
  onCreated?: (id: string) => void;
  onBack: () => void;
  onCapabilityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const root = templateRoot(role);
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(() => templateDraft(initial));
  const [changes, setChanges] = useState<RevisionChange<TemplateDraft>[]>([]);
  const [saved, setSaved] = useState(() => priceDraftSignature(draft));
  const [deleting, setDeleting] = useState(false);
  const [latestLoaded, setLatestLoaded] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const pricingRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, []);
  const accept = (value?: CharityPriceTemplate) => {
    const next = templateDraft(value);
    setBase(value);
    setDraft(next);
    setSaved(priceDraftSignature(next));
    setChanges([]);
    setLatestLoaded(false);
  };
  // Lists and references handle their own read failures. They must not
  // hold a successful write open or cause a second create.
  const refreshLists = () => {
    void client.invalidateQueries({
      queryKey: root,
      predicate: (query) => query.queryKey[root.length] !== 'detail',
    });
  };
  const refresh = async ({ id }: Parameters<typeof savePriceTemplate>[1]) => {
    refreshLists();
    if (id)
      await client.invalidateQueries(
        { queryKey: [...root, 'detail', accountId, id], exact: true },
        { throwOnError: true },
      );
  };
  const save = useRetainedOperation<Parameters<typeof savePriceTemplate>[1], CharityPriceTemplate>(
    (input, key) => savePriceTemplate(role, input, key),
    refresh,
    charityKeys.root(role),
  );
  const remove = useRetainedOperation<{ id: string; revision: string }, void>(
    (input, key) => deletePriceTemplate(role, input.id, input.revision, key),
    refreshLists,
    charityKeys.root(role),
  );
  useEffect(() => {
    if (!onCreated || !base || save.outcome !== 'confirmed' || save.isPending) return;
    client.setQueryData([...templateRoot(role), 'detail', accountId, base.id], base);
    onCreated(base.id);
  }, [accountId, base, client, onCreated, role, save.isPending, save.outcome]);
  useEffect(() => {
    if (remove.outcome === 'confirmed' && !remove.isPending) onBack();
  }, [remove.outcome, remove.isPending, onBack]);
  const latest = useQuery({
    queryKey: [...root, 'detail', accountId, base?.id],
    queryFn: ({ signal }) => getPriceTemplate(role, base!.id, signal),
    enabled: false,
    retry: false,
  });
  const lost = [save.error, remove.error, latest.error].some(
    (error) => isManagementForbidden(error) || isUnauthorized(error),
  );
  useEffect(() => {
    if (lost) onCapabilityLoss?.();
  }, [lost, onCapabilityLoss]);
  const outcome = save.outcome !== 'idle' ? save : remove;
  const needsReload =
    !!base &&
    (outcome.outcome === 'conflict' ||
      latest.isError ||
      (!!latest.data && BigInt(latest.data.revision) > BigInt(base.revision)));
  const unresolved = changes.some((change) => change.conflict);
  const locked =
    latest.isFetching ||
    save.isPending ||
    remove.isPending ||
    save.outcome === 'unknown' ||
    remove.outcome === 'unknown' ||
    save.outcome === 'refresh-failed' ||
    remove.outcome === 'refresh-failed';
  const validation = priceDraftError(draft);
  const nameValid =
    !!draft.name.trim() &&
    Array.from(draft.name.trim()).length <= 80 &&
    !/[\p{Cc}\p{Cf}]/u.test(draft.name);
  const descriptionValid = !exceedsCodePointLimit(draft.description, 500);
  const valid = nameValid && descriptionValid && !validation;
  const dirty = priceDraftSignature(draft) !== saved;
  const resetOutcome = () => {
    if (needsReload) return;
    save.reset();
    remove.reset();
    setLatestLoaded(false);
  };
  const submit = () => {
    const config = draftPriceConfig(draft);
    if (!valid || !config || locked || needsReload || unresolved) return;
    remove.reset();
    save.mutate(
      {
        ...config,
        name: draft.name.trim(),
        description: draft.description,
        enabled: draft.enabled,
        ...(base ? { id: base.id, expected_revision: base.revision } : {}),
      },
      { onSuccess: accept },
    );
  };
  const reload = async () => {
    if (!base || locked) return;
    const result = await latest.refetch();
    if (!result.isSuccess || result.data.id !== base.id) return;
    const next = templateDraft(result.data);
    const merged = mergePriceEdits(templateDraft(base), draft, next, changes);
    setBase(result.data);
    setSaved(priceDraftSignature(next));
    setDraft(merged.draft);
    setChanges(merged.changes);
    save.reset();
    remove.reset();
    setLatestLoaded(true);
  };
  if (lost) return <Note tone="bad">{t('common.operations.charity.accessLost')}</Note>;
  return (
    <div className="nb-form nb-template-editor" ref={heading} tabIndex={-1}>
      <DraftLeaveGuard dirty={dirty && !remove.isSuccess} />
      <SectionHead
        title={base ? t('common.templateManagement.edit') : t('common.workflow.createTemplate')}
        description={
          base
            ? t('common.templateManagement.target', { name: base.name, revision: base.revision })
            : t('common.templateManagement.newHelp')
        }
        back={
          <Button variant="ghost" disabled={locked} onClick={onBack}>
            {t('common.templateManagement.back')}
          </Button>
        }
        actions={
          base ? (
            <Button
              variant="danger"
              disabled={locked || needsReload || unresolved}
              onClick={() => setDeleting(true)}
            >
              {t('common.workflow.deleteTemplate')}
            </Button>
          ) : undefined
        }
      />
      {remove.outcome === 'failed' && <ErrorState error={remove.error} />}
      {remove.outcome === 'unknown' && remove.variables && (
        <Note
          tone="warn"
          action={
            <Button disabled={remove.isPending} onClick={() => remove.mutate(remove.variables!)}>
              {t('common.donationReview.retrySame')}
            </Button>
          }
        >
          {t('common.operations.charity.deleteUnknown')}
        </Note>
      )}
      <Panel>
        <PanelBody>
          <fieldset className="nb-form nb-price-fields-section" disabled={locked}>
            <Field
              label={t('common.workflow.templateName')}
              error={nameValid ? undefined : t('common.governance.textLength', { min: 1, max: 80 })}
            >
              {(props) => (
                <input
                  {...props}
                  value={draft.name}
                  onChange={(event) => {
                    resetOutcome();
                    setDraft({ ...draft, name: event.target.value });
                  }}
                />
              )}
            </Field>
            <Field
              label={t('common.workflow.templateDescription')}
              error={
                descriptionValid
                  ? undefined
                  : t('common.governance.textLength', { min: 0, max: 500 })
              }
            >
              {(props) => (
                <textarea
                  {...props}
                  rows={3}
                  value={draft.description}
                  onChange={(event) => {
                    resetOutcome();
                    setDraft({ ...draft, description: event.target.value });
                  }}
                />
              )}
            </Field>
            <Toggle
              disabled={locked}
              label={t('common.workflow.templateEnabled')}
              checked={draft.enabled}
              onChange={(enabled) => {
                resetOutcome();
                setDraft({ ...draft, enabled });
              }}
            />
            <PriceConfigFields
              rootRef={pricingRoot}
              disabled={locked}
              role={role}
              value={draft}
              onChange={(fields) => {
                const next = { ...draft, ...fields };
                if (priceDraftSignature(next) !== priceDraftSignature(draft)) resetOutcome();
                setDraft((current) => ({ ...current, ...fields }));
              }}
              discountError={validation === 'discountDates' || validation === 'discountPercent'}
              recurringError={validation === 'recurringDiscount'}
            />
          </fieldset>
        </PanelBody>
      </Panel>
      {isPriceInputError(validation) ? (
        <PriceErrorLink root={pricingRoot} />
      ) : validation ? (
        <Note tone="bad">
          {validation === 'recurringDiscount'
            ? t('common.operations.charity.validation.recurringDiscount')
            : t(`common.operations.charity.validation.${validation}`)}
        </Note>
      ) : null}
      {save.error && save.outcome !== 'conflict' && save.outcome !== 'unknown' ? (
        <ErrorState error={save.error} />
      ) : null}
      {needsReload && outcome.outcome !== 'refresh-failed' && outcome.outcome !== 'unknown' ? (
        <>
          <OutcomeNote
            outcome={{ kind: 'conflict' }}
            body={t('common.templateManagement.conflict')}
          />
          <ReloadPriceDraft
            disabled={locked}
            conflict={outcome.outcome === 'conflict'}
            load={() => void reload()}
          />
        </>
      ) : null}
      {latest.error ? <ErrorState error={latest.error} /> : null}
      {!needsReload && changes.length > 0 && (
        <PriceRevisionReview
          role={role}
          changes={changes}
          draft={draft}
          describe={(field) => {
            if (field === 'name')
              return {
                label: t('common.workflow.templateName'),
                value: (data) => data.name || t('common.priceReview.empty'),
              };
            if (field === 'description')
              return {
                label: t('common.workflow.templateDescription'),
                value: (data) => data.description || t('common.priceReview.empty'),
              };
            return {
              label: t('common.workflow.templateEnabled'),
              value: (data) => t(data.enabled ? 'common.enabled' : 'common.disabled'),
            };
          }}
          decide={(change, useSaved) => {
            if (useSaved) setDraft((current) => applySavedFields(current, change));
            setChanges((current) => current.filter((c) => c !== change));
            setLatestLoaded(false);
          }}
        />
      )}
      {!needsReload && latestLoaded && !changes.length ? (
        <Note>
          {t('common.templateManagement.latestLoaded', {
            name: base?.name,
            revision: base?.revision,
          })}
        </Note>
      ) : null}
      {save.outcome === 'confirmed' ? <OutcomeNote outcome={{ kind: 'saved' }} /> : null}
      {outcome.outcome === 'refresh-failed' ? (
        <OutcomeNote
          outcome={{ kind: 'savedRefreshFailed', recheck: () => void outcome.refresh() }}
        />
      ) : null}
      {save.outcome === 'unknown' && save.variables ? (
        <>
          <OutcomeNote outcome={{ kind: 'unknown' }} />
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(save.variables!, { onSuccess: accept })}
          >
            {t('common.donationReview.retrySame')}
          </Button>
        </>
      ) : null}
      <SaveBar
        dirtyCount={dirty ? 1 : 0}
        busy={locked}
        saveDisabled={!valid || needsReload || unresolved}
        scope={base?.name ?? t('common.workflow.createTemplate')}
        saveLabel={
          base
            ? t('common.templateManagement.save', { name: base.name })
            : t('common.workflow.createTemplate')
        }
        discardLabel={t('common.templateManagement.discard')}
        dirtyLabel={() => t('common.templateManagement.unsaved')}
        onSave={submit}
        onDiscard={() => {
          accept(base);
          resetOutcome();
        }}
      />
      {deleting && base ? (
        <ConfirmDialog
          open
          danger
          title={t('common.templateManagement.delete')}
          description={
            <>
              <strong className="nb-wrap-anywhere">
                #{base.id} · {base.name}
              </strong>
              <p>{t('common.workflow.deleteTemplateHelp')}</p>
            </>
          }
          confirmDisabled={locked || needsReload || unresolved}
          confirmLabel={t('common.workflow.deleteTemplate')}
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            if (locked || needsReload || unresolved) return;
            save.reset();
            remove.mutate({ id: base.id, revision: base.revision });
          }}
        />
      ) : null}
    </div>
  );
}
