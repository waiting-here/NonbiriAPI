import { focusPanelStart } from './overlayBehavior';
import { ConfirmDialog } from './ConfirmDialog';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { clearStationSession } from '@shared/charityManagement';
import {
  getEndpointTagRule,
  getEndpointTagRulesPage,
  saveEndpointTagRule,
  deleteEndpointTagRule,
  type EndpointTagRule,
} from '@shared/operations/endpoints';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { revealPageResults, usePageTurnOnMount } from '@shared/operations/usePageResults';
import { AsyncLeaveDialog } from './AsyncLeaveDialog';
import { EndpointRuleEditor } from './EndpointRuleEditor';
import { changedRule, openRule, type RuleDraft } from './endpointRuleDraft';
import type { ManagementRole } from '@shared/operations/managedUsers';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { singleFilter, useSearchDraft } from '@shared/operations/useSearchDraft';
import { RepeatedFilterError, TextFilterBar } from './ui/TextFilterBar';
import { validManagementSearch } from '@shared/utils/textLimits';
import { useSearchState } from '@shared/operations/useSearchState';
import {
  isApiError,
  isManagementForbidden,
  isStewardPermissionDenied,
  isUnauthorized,
} from '@shared/query/http';
import { EmptyState, ErrorState, LoadingState } from './States';
import { StewardPermissionNotice } from './StewardPermissionNotice';
import { Button, DataTable, Note } from './ui';
import { endpointTagBadgeClass, endpointTagKeys } from './endpointTagLabels';

type RuleMutation =
  | { kind: 'save'; rule: EndpointTagRule; expected: EndpointTagRule | null }
  | { kind: 'delete'; rule: EndpointTagRule };
interface Props {
  role: ManagementRole;
  account: string;
  canTag: boolean;
  manualPending?: boolean;
}

export function EndpointTagRules(props: Props) {
  return <Rules key={JSON.stringify([props.role, props.account, props.canTag])} {...props} />;
}
function Rules({ role, account, canTag, manualPending }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const rawQuery = singleFilter(params, 'rule_q');
  const query = (rawQuery ?? '').trim();
  const [draft, setDraft] = useSearchDraft(rawQuery, 'rule_q');
  const valid = rawQuery !== null && validManagementSearch(query, { bytes: 512 });
  const applied = valid && draft.trim() === query;
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'endpoint-tag-rules',
    scopeKey: account,
    resetKey: query,
    pageParam: 'rule_page',
    pageSizeParam: 'rule_page_size',
  });
  const station = role === 'admin' ? 'admin' : 'user';
  const rules = useQuery({
    queryKey: [
      station,
      'operations',
      'endpoint-tag-rules',
      account,
      query,
      pager.page,
      pager.pageSize,
    ],
    queryFn: ({ signal }) =>
      getEndpointTagRulesPage(role, query, pager.page, pager.pageSize, signal),
    enabled: valid,
    retry: false,
  });
  const [removing, setRemoving] = useState<EndpointTagRule | null>(null);
  const [editor, setEditor] = useState<RuleDraft | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [switchTo, setSwitchTo] = useState<{ rule: EndpointTagRule; from: HTMLElement } | null>(
    null,
  );
  const editorRef = useRef<HTMLFormElement>(null);
  const openedFrom = useRef<HTMLElement | null>(null);
  const { request: requestFeedback, reveal: revealFeedback } = usePageTurnOnMount();
  const root = [station, 'operations', 'endpoint-tag-rules', account];
  const mutation = useRetainedOperation<RuleMutation, void>(
    (action, key, context) =>
      action.kind === 'save'
        ? saveEndpointTagRule(role, action.rule, action.expected, key, context.signal)
        : deleteEndpointTagRule(role, action.rule, key, context.signal),
    async (action, error, context) => {
      if (responseOutcomeUnknown(error)) return;
      if (!error)
        context.commit(() => {
          setEditor((current) =>
            action.kind === 'save' || current?.original?.pattern === action.rule.pattern
              ? null
              : current,
          );
        });
      await Promise.all([
        client.invalidateQueries({ queryKey: root }),
        client.invalidateQueries({ queryKey: [station, 'operations', 'endpoints', account] }),
      ]);
    },
    root,
  );
  const conflict = mutation.outcome === 'conflict' ? mutation.variables : undefined;
  const checkPattern = conflict?.kind === 'save' ? conflict.rule.pattern : undefined;
  const check = useQuery({
    queryKey: [
      station,
      'operations',
      'endpoint-rule-check',
      account,
      checkPattern,
      mutation.submittedAt,
    ],
    queryFn: ({ signal }) => getEndpointTagRule(role, checkPattern!, signal),
    enabled: !!checkPattern,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const denied = [rules.error, mutation.error, check.error].find(
    (error) => isUnauthorized(error) || isManagementForbidden(error),
  );
  if (denied && (editor || removing || switchTo)) {
    setEditor(null);
    setRemoving(null);
    setSwitchTo(null);
  }
  useEffect(() => {
    if (!denied) return;
    if (isUnauthorized(denied)) clearStationSession(client, role);
    else if (role === 'steward' && isStewardPermissionDenied(denied))
      void client.invalidateQueries({ queryKey: ['user', 'session'] });
  }, [client, role, denied]);
  const unknown = mutation.outcome === 'unknown';
  const busy = mutation.isPending || unknown;
  const dirty = !!editor && changedRule(editor);
  const label = (tag: string) =>
    endpointTagKeys[tag as keyof typeof endpointTagKeys]
      ? t(endpointTagKeys[tag as keyof typeof endpointTagKeys])
      : tag;
  const describe = (rule: EndpointTagRule) =>
    rule.action === 'remove'
      ? t('management.endpoints.rules.clearTags')
      : rule.tags.map(label).join(', ');
  const edit = (next: RuleDraft, adopted = false) => {
    mutation.reset();
    setEditor(next);
    setReviewed(adopted);
  };
  const close = () => {
    mutation.reset();
    setEditor(null);
    const previous = openedFrom.current;
    if (previous?.isConnected) previous.focus();
    else revealPageResults(pager.controls.resultsId);
  };
  const select = (next: EndpointTagRule | null, from: HTMLElement) => {
    if (editor && editor.original?.pattern === next?.pattern) {
      focusPanelStart(editorRef);
      return;
    }
    if (next && (dirty || conflict?.kind === 'save')) {
      setSwitchTo({ rule: next, from });
      return;
    }
    openedFrom.current = from;
    edit(openRule(next));
  };
  const changeQuery = (value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set('rule_q', value);
      else next.delete('rule_q');
      next.set('rule_page', '1');
      return next;
    });

  if (denied)
    return isStewardPermissionDenied(denied) ? (
      <StewardPermissionNotice />
    ) : (
      <ErrorState error={denied} />
    );
  return (
    <div className="nb-stack endpoint-rules">
      <AsyncLeaveDialog
        dirty={!manualPending && (dirty || busy || !!checkPattern)}
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname
        }
      />
      <ConfirmDialog
        open={!!switchTo}
        returnFocusRef={editorRef}
        danger
        title={t('management.endpoints.rules.switchTitle')}
        description={t('management.endpoints.rules.switchBody', {
          current: editor?.rule.pattern.trim() || t('management.endpoints.rules.add'),
          next: switchTo?.rule.pattern ?? '',
        })}
        confirmLabel={t('management.endpoints.rules.switchConfirm')}
        cancelLabel={t('management.endpoints.rules.stay')}
        onCancel={() => setSwitchTo(null)}
        onConfirm={() => {
          if (switchTo) {
            openedFrom.current = switchTo.from;
            edit(openRule(switchTo.rule));
          }
          setSwitchTo(null);
        }}
      />
      <ConfirmDialog
        open={!!removing}
        danger
        title={t('management.endpoints.rules.delete')}
        description={
          removing ? (
            <>
              {t(
                removing.action === 'remove'
                  ? 'management.endpoints.rules.removeClear'
                  : 'management.endpoints.rules.removeHelp',
                { pattern: removing.pattern, tags: describe(removing) },
              )}
              {dirty && editor.original?.pattern === removing.pattern ? (
                <p>{t('management.endpoints.rules.removeDraft')}</p>
              ) : null}
            </>
          ) : null
        }
        confirmLabel={t('management.endpoints.rules.delete')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing && !busy) {
            requestFeedback();
            mutation.mutate({ kind: 'delete', rule: removing });
          }
          setRemoving(null);
        }}
      />
      <p className="nb-muted">{t('management.endpoints.rules.description')}</p>
      <p className="nb-muted">{t('management.endpoints.rules.precedence')}</p>
      <TextFilterBar
        query={applied ? rules : undefined}
        ariaLabel={t('management.endpoints.rules.search')}
        label={t('management.endpoints.rules.search')}
        activeCount={Number(Boolean(query))}
        searchHelp={t('management.endpoints.rules.searchHelp')}
        trim
        limit={{ bytes: 512 }}
        value={draft}
        onChange={setDraft}
        appliedValue={query}
        onSubmit={changeQuery}
        searchError={
          rawQuery === null && !draft.trim() ? (
            <RepeatedFilterError
              onClear={() => {
                setDraft('');
                changeQuery('');
              }}
            />
          ) : undefined
        }
        onReset={() => {
          setDraft('');
          changeQuery('');
        }}
      />

      {canTag && !editor ? (
        <div className="nb-actions">
          <Button disabled={busy} onClick={(event) => select(null, event.currentTarget)}>
            {t('management.endpoints.rules.add')}
          </Button>
        </div>
      ) : null}
      {editor && canTag ? (
        <EndpointRuleEditor
          key={editor.original?.pattern ?? 'new'}
          editorRef={editorRef}
          editor={editor}
          busy={busy}
          invalidRequest={
            mutation.variables?.kind === 'save' &&
            isApiError(mutation.error) &&
            mutation.error.status === 400
          }
          label={label}
          describe={describe}
          onChange={edit}
          reviewed={reviewed}
          onClose={close}
          onSave={(rule) => {
            requestFeedback();
            mutation.mutate({ kind: 'save', rule, expected: editor.original });
          }}
          review={
            checkPattern
              ? { current: check.data, error: check.error, retry: () => void check.refetch() }
              : undefined
          }
        />
      ) : null}
      {!mutation.isPending && !checkPattern && (mutation.error || mutation.isSuccess) ? (
        <div tabIndex={-1} data-page-results="" ref={revealFeedback} className="nb-stack">
          {conflict?.kind === 'delete' ? (
            <Note tone="warn" role="alert">
              {t('management.endpoints.rules.deleteConflict', { pattern: conflict.rule.pattern })}
            </Note>
          ) : mutation.isSuccess ? (
            <Note role="status" tone="ok">
              {t('management.endpoints.rules.saved')}
            </Note>
          ) : (
            <>
              {unknown ? (
                <Note tone="warn">
                  {t('management.endpoints.rules.unknown', {
                    pattern: mutation.variables?.rule.pattern ?? '',
                  })}
                </Note>
              ) : null}
              <ErrorState
                error={mutation.error}
                onRetry={
                  unknown && mutation.variables
                    ? () => {
                        requestFeedback();
                        mutation.mutate(mutation.variables!);
                      }
                    : undefined
                }
              />
            </>
          )}
        </div>
      ) : null}
      <div {...pager.results(t('management.endpoints.rules.title'))} className="nb-stack">
        {!applied ? null : rules.isPending ? (
          <LoadingState />
        ) : isStewardPermissionDenied(rules.error) ? (
          <StewardPermissionNotice />
        ) : rules.error ? (
          <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
        ) : rules.data.data.length === 0 ? (
          <EmptyState
            title={t('management.endpoints.rules.empty')}
            body={t('management.endpoints.rules.emptyBody')}
          />
        ) : (
          <DataTable
            caption={t('management.endpoints.rules.title')}
            rows={rules.data.data}
            rowKey={(rule) => rule.pattern}
            columns={[
              {
                key: 'pattern',
                header: t('management.endpoints.rules.pattern'),
                cell: 'title',
                render: (rule) => <code className="endpoint-management-url">{rule.pattern}</code>,
              },
              {
                key: 'action',
                header: t('management.endpoints.rules.action'),
                cell: 'meta',
                mobileLabel: t('management.endpoints.rules.action'),
                render: (rule) =>
                  rule.action === 'remove' ? (
                    t('management.endpoints.rules.clearTags')
                  ) : (
                    <div className="endpoint-tag-badges">
                      {rule.tags.map((tag) => (
                        <span className={endpointTagBadgeClass(tag)} key={tag}>
                          {label(tag)}
                        </span>
                      ))}
                    </div>
                  ),
              },
              ...(canTag
                ? [
                    {
                      key: 'actions',
                      header: t('common.workflow.actions'),
                      cell: 'action' as const,
                      render: (rule: EndpointTagRule) => (
                        <div className="nb-actions">
                          <Button
                            disabled={busy}
                            onClick={(event) => select(rule, event.currentTarget)}
                          >
                            {t('management.endpoints.rules.edit')}
                          </Button>
                          <Button
                            disabled={busy || !!checkPattern}
                            onClick={() => setRemoving(rule)}
                          >
                            {t('management.endpoints.rules.delete')}
                          </Button>
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
        {applied && rules.data && !rules.error ? (
          <PagePagination
            alwaysShowJump
            metadata={rules.data.pagination}
            {...pager.controls}
            busy={rules.isFetching}
          />
        ) : null}
      </div>
    </div>
  );
}
