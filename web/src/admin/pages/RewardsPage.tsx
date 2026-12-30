import { CodeStatus, RewardCodeDialog, type CodeTask } from '../features/rewards/RewardCodeDialog';
import { RewardConfirmation, type PendingReward } from '../features/rewards/RewardConfirmation';
import { rewardLabels, conditionSummary } from '@shared/rewards/copy';
import {
  adminCreditRequest,
  closeDeniedSession,
  expireCreditReports,
} from '@shared/rewards/adminSession';
import { useEffect, useState, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { Amount } from '@shared/components/Amount';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { isUnauthorized, isForbidden, isMfaRequired } from '@shared/query/http';
import {
  creditFundKey,
  nextRewardCheck,
  insufficient,
  quoteFund,
  useRewardFund,
  type RewardFund,
} from '../features/rewards/funding';
import { FundingChoice, FundOverview, QuotaField } from '../features/rewards/RewardFunding';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { ButtonLink } from '../features/operations/ButtonLink';
import './rewards-admin.css';
import { CursorPagination } from '@shared/operations/CursorPagination';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import {
  Button,
  Field,
  Fold,
  FormActions,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  Segmented,
  StatusBadge,
  Tabs,
  Toggle,
} from '@shared/components/ui';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ErrorState, EmptyState, LoadingState, PageHeader } from '@shared/components/States';
import { TimeInput } from '@shared/components/TimeInput';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCount } from '@shared/utils/formatNumber';
import { ConditionEditor } from '@shared/rewards/ConditionEditor';
import { RewardEditor } from '@shared/rewards/RewardEditor';
import { RewardSummary } from '@shared/rewards/RewardSummary';
import {
  createReward,
  getAssets,
  listCampaigns,
  previewReward,
  retryReward,
  rewardKeys,
  updateReward,
  type Campaign,
  type Input,
  type Preview,
} from '@shared/rewards/api';
import { DeliveryFailures } from '@shared/rewards/DeliveryFailures';
import { validRewardWindow } from '@shared/rewards/form';
import { useAdminSession } from '../data';
import '@shared/rewards/rewards.css';

const initial = (kind: Input['kind']): Input => ({
  kind,
  title: '',
  enabled: true,
  rewards: [{ asset: 'general', quantity: '100' }],
  conditions: { op: 'all' },
});
export function RewardsPage() {
  const session = useAdminSession();
  if (session.isPending) return <LoadingState />;
  const retry = <ErrorState error={session.error} onRetry={() => void session.refetch()} />;
  if (
    !session.data ||
    isUnauthorized(session.error) ||
    isForbidden(session.error) ||
    isMfaRequired(session.error)
  )
    return retry;
  const account = session.data.admin.username;
  return <RewardsContent key={account} account={account} offline={session.error ? retry : null} />;
}
function RewardsContent({ account, offline }: { account: string; offline: ReactNode }) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const client = useQueryClient();
  const time = useDateTimeFormatter();
  const [params, setParams] = useSearchState();
  const setOption = (name: 'form' | 'reserved', value?: string) =>
    setParams(
      (next) => {
        if (value === undefined) next.delete(name);
        else next.set(name, value);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  const [pending, setPending] = useState<PendingReward>();
  const { key: locationKey } = useLocation();
  const [tab, selectTab] = useState<{ locationKey: string; kind: Input['kind'] }>();
  const linked = params.get('form') === 'code' ? 'code' : 'broadcast';
  const kind = pending?.input.kind ?? (tab?.locationKey === locationKey ? tab.kind : linked);
  const setKind = (next: Input['kind']) => {
    if (next === kind) return;
    // Switch input ownership on this click. The router may commit later.
    selectTab({ locationKey, kind: next });
    setOption('form', next === 'code' ? 'code' : undefined);
  };
  const [forms, setForms] = useState(() => ({
    broadcast: initial('broadcast'),
    code: initial('code'),
  }));
  const draft = forms[kind];
  const text = (zh: string, en: string) => (english ? en : zh);
  const [formKey, setFormKey] = useState(0);
  const [replacement, setReplacement] = useState<Campaign | 'discard'>();
  const [hold, setHold] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const [start, setStart] = useState(() => createTimeDraft(null, 'second'));
  const [end, setEnd] = useState(() => createTimeDraft(null, 'second'));
  const [quota, setQuota] = useState('');
  const [cursor, setCursor] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const [working, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [feedback, setFeedback] = useState<{ id: string; message?: string; error?: unknown }>();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [created, setCreated] = useState<Campaign>();
  const [editor, setEditor] = useState<CodeTask>();
  const [kindFilter, setKindFilter] = useState<'all' | 'broadcast' | 'code'>('all');
  const reserved = params.get('reserved') === '1';
  const historyRef = useRef<HTMLElement>(null);
  const jumpToHistory = useRef(reserved);
  function setReserved(onlyReserved: boolean) {
    setFeedback(undefined);
    setOption('reserved', onlyReserved ? '1' : undefined);
    setPages([]);
    setCursor('');
  }
  const funded = draft.funding === 'fund';
  const openedCode = editor?.code;
  const balance = useRewardFund(account, funded || openedCode?.funding === 'fund', [
    pending?.input.ends_at,
    openedCode?.ends_at,
    timeDraftValue(end),
  ]);
  const listRoot = rewardKeys.list(account);
  const fund: RewardFund = {
    ...balance,
    refresh: () => {
      balance.refresh();
      if (openedCode) void client.invalidateQueries({ queryKey: listRoot });
    },
  };
  const refresh = () => {
    expireCreditReports(client, account);
    void client.invalidateQueries({ queryKey: creditFundKey(account) });
    return client.invalidateQueries({ queryKey: listRoot });
  };
  const create = useRetainedOperation(
    createReward,
    async (_input, error) => {
      if (!error) await refresh();
      else expireCreditReports(client, account);
    },
    listRoot,
  );
  const saving = working || create.isPending;
  const busy = saving || !!offline;
  const unknown = create.outcome === 'unknown';
  const setDraft = (next: Input) => {
    setForms((current) => ({ ...current, [next.kind]: next }));
  };
  const other = kind === 'broadcast' ? 'code' : 'broadcast';
  const dirty = (name: Input['kind']) =>
    JSON.stringify(forms[name]) !== JSON.stringify(initial(name)) ||
    (name === 'code' &&
      Boolean(quota || start.text || end.text || start.invalidInput || end.invalidInput));
  const replaceDraft = (target: Campaign | 'discard') => {
    const selected = target === 'discard' ? kind : target.kind;
    if (target === 'discard') setDraft(initial(selected));
    else
      setDraft({
        kind: target.kind,
        title: target.title,
        rewards: target.rewards,
        conditions: target.conditions,
        enabled: target.enabled,
        funding: target.funding === 'fund' ? 'fund' : undefined,
      });
    if (selected === 'code') {
      const copy = target === 'discard' ? undefined : target;
      setQuota(copy?.quota == null ? '' : String(copy.quota));
      setStart(createTimeDraft(copy?.starts_at ?? null, 'second'));
      setEnd(createTimeDraft(copy?.ends_at ?? null, 'second'));
    }
    setKind(selected);
    setReplacement(undefined);
    setFormKey((n) => n + 1);
    setCreated(undefined);
    setError(undefined);
    window.requestAnimationFrame(() => titleInput.current?.focus());
  };
  const requestReplacement = (target: Campaign | 'discard') => {
    if (dirty(target === 'discard' ? kind : target.kind)) setReplacement(target);
    else replaceDraft(target);
  };
  const assetsQuery = useQuery({
    queryKey: [...rewardKeys.admin, account, 'assets'],
    queryFn: ({ signal }) => adminCreditRequest(client, () => getAssets('admin', signal)),
  });
  const list = useQuery({
    queryKey: [...listRoot, kindFilter, reserved, cursor],
    queryFn: ({ signal }) =>
      adminCreditRequest(client, () => listCampaigns(cursor, signal, kindFilter, reserved)),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: (q) => {
      const data = q.state.data;
      if (!data || q.state.error) return false;
      if (data.items.some((c) => c.pending > 0)) return 2000;
      return nextRewardCheck(
        data.at,
        data.items.flatMap((c) => (c.enabled ? [c.starts_at, c.ends_at] : [])),
      );
    },
  });
  function focusHistory() {
    const target = historyRef.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start' });
  }
  useEffect(() => {
    if (!jumpToHistory.current || assetsQuery.isPending || list.isPending) return;
    jumpToHistory.current = false;
    focusHistory();
  }, [assetsQuery.isPending, list.isPending]);
  const visibleItems = list.data?.items ?? [];
  const hasOtherPages = pages.length > 0 || !!list.data?.next_cursor;
  function emptyHistory() {
    if (hasOtherPages)
      return (
        <EmptyState
          title={text('本页没有奖励', 'No rewards on this page')}
          body={text(
            '可在下方翻页查看其他记录。',
            'Use the page controls below to see other rewards.',
          )}
        />
      );
    if (!reserved && kindFilter === 'all')
      return (
        <EmptyState
          title={t('common.rewards.noCampaigns')}
          body={t('common.rewards.noCampaignsHelp')}
        />
      );
    return (
      <EmptyState
        illustration="search"
        title={text('没有匹配的奖励', 'No matching rewards')}
        body={
          reserved
            ? text('当前只看仍占用专款的奖励。', 'Only rewards with reserved funds are shown.')
            : text(
                '可切换发放方式，或查看全部奖励。',
                'Try another reward type or show all rewards.',
              )
        }
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setKindFilter('all');
              setReserved(false);
              focusHistory();
            }}
          >
            {text('清除筛选', 'Clear filters')}
          </Button>
        }
      />
    );
  }
  const inList = !!feedback && !list.error && visibleItems.some((item) => item.id === feedback.id);
  useEffect(() => {
    if (!feedback || saving) return;
    const frame = requestAnimationFrame(() => {
      const target = feedbackRef.current;
      if (!target) return;
      if (!inList || document.activeElement === document.body)
        target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [feedback, inList, saving]);
  const notice = feedback && (
    <div ref={feedbackRef} tabIndex={-1} className="reward-feedback">
      {feedback.message ? (
        <Note tone="ok" role="status">
          {feedback.message}
        </Note>
      ) : (
        <ErrorState error={feedback.error} />
      )}
    </div>
  );
  const assets = assetsQuery.data ?? [];
  const windowValid = validRewardWindow(quota, start, end);
  const codeValid = !draft.code || /^[a-zA-Z0-9_-]{4,64}$/.test(draft.code.trim());
  const draftPlan = quoteFund(
    { ...draft, quota: Number(quota), ends_at: timeDraftValue(end) ?? undefined },
    fund,
  );
  const cannotPreview =
    (!!draftPlan && !draftPlan.ready) || (draft.kind === 'code' && (!windowValid || !codeValid));
  async function run(action: () => Promise<unknown>, result?: { id: string; message: string }) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    if (result) setFeedback(undefined);
    try {
      await action();
      if (result) {
        await refresh();
        setFeedback(result);
      }
    } catch (e) {
      if (result && !editor) setFeedback({ id: result.id, error: e });
      else setError(e);
      if (result) void refresh();
    } finally {
      setBusy(false);
    }
  }
  async function showPreview(input: Input, previous?: Preview) {
    if (input.funding === 'fund') fund.refresh();
    const preview = await adminCreditRequest(client, () => previewReward(input));
    create.reset();
    setPending({ input, preview, previous });
    setHold(false);
  }
  const prepare = () =>
    run(async () => {
      if (busy || pending || !draft.title.trim() || cannotPreview) return;
      const input: Input = {
        ...draft,
        ...(draft.kind === 'code'
          ? {
              code: draft.code?.trim().toUpperCase() || undefined,
              quota: quota === '' ? undefined : Number(quota),
              starts_at: timeDraftValue(start) ?? undefined,
              ends_at: timeDraftValue(end) ?? undefined,
            }
          : { code: undefined, quota: undefined, starts_at: undefined, ends_at: undefined }),
      };
      await showPreview(input);
    });
  const confirm = (needsPreview: boolean) => {
    if (!pending || busy) return;
    if (needsPreview) {
      void run(() => showPreview(pending.input, pending.preview));
      return;
    }
    const { input, preview } = pending;
    const submission =
      input.funding === 'fund' && input.kind === 'broadcast'
        ? { ...input, preview_token: preview.preview_token }
        : input;
    create.mutate(submission, {
      onError: (e) => {
        if (closeDeniedSession(client, e)) return;
        if (input.funding === 'fund' && insufficient(e)) fund.refresh();
      },
      onSuccess: (c) => {
        setCreated(c);
        setPending(undefined);
        setHold(false);
        setForms((current) => ({ ...current, [c.kind]: initial(c.kind) }));
        if (c.kind === 'code') {
          setQuota('');
          setStart(createTimeDraft(null, 'second'));
          setEnd(createTimeDraft(null, 'second'));
        }
        setFormKey((n) => n + 1);
        if (reserved && (!c.reserved_milli || c.reserved_milli === '0')) setReserved(false);
        if (kindFilter !== 'all' && kindFilter !== c.kind) setKindFilter(c.kind);
        setCursor('');
        setPages([]);
      },
    });
  };
  function applyCode(code: Campaign, mode: 'edit' | 'toggle') {
    const message =
      mode === 'edit'
        ? text('已保存「' + code.title + '」的设置。', 'Saved changes to “' + code.title + '”.')
        : code.enabled
          ? text('已启用「' + code.title + '」。', 'Enabled “' + code.title + '”.')
          : text('已停用「' + code.title + '」。', 'Disabled “' + code.title + '”.');
    void run(
      async () => {
        await adminCreditRequest(client, () => updateReward(code));
        setEditor(undefined);
      },
      { id: code.id, message },
    );
  }
  function openCode(code: Campaign, action: 'edit' | 'toggle') {
    setFeedback(undefined);
    setError(undefined);
    // If the composer is already using this query, opening the code does not
    // mount a new observer. Check again before quoting an existing reserve.
    if (funded && code.funding === 'fund') fund.refresh();
    if (action === 'edit' || code.enabled || code.funding === 'fund')
      setEditor({ code, mode: action });
    else applyCode({ ...code, enabled: true }, 'toggle');
  }
  const at = Math.max(fund.at ?? 0, list.data?.at ?? 0) || Math.floor(list.dataUpdatedAt / 1000);
  return (
    <div className="page reward-stack reward-admin">
      <DraftLeaveGuard
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname
        }
        dirty={dirty('broadcast') || dirty('code') || !!pending || editor?.mode === 'edit'}
      />
      <PageHeader
        title={t('common.rewards.adminTitle')}
        description={t('common.rewards.adminIntro')}
        actions={
          <div className="nb-actions">
            <a className="nb-btn nb-btn--secondary nb-btn--sm" href="#reward-history">
              {t('common.rewards.management')}
            </a>
            <ButtonLink size="sm" to="/activities#attendance">
              {t('admin.attendance.title')}
            </ButtonLink>
          </div>
        }
      />
      {!editor && (!pending || hold) && offline}
      {!!error && !editor && !pending && <ErrorState error={error} />}
      {assetsQuery.error && (
        <ErrorState error={assetsQuery.error} onRetry={() => void assetsQuery.refetch()} />
      )}
      {assetsQuery.isPending && <LoadingState />}
      {unknown && hold && pending && (
        <Note
          tone="warn"
          action={
            <Button onClick={() => setHold(false)}>
              {text('查看待核实的奖励', 'Review pending reward')}
            </Button>
          }
        >
          {text(
            `「${pending.input.title}」可能已创建。请先核对原请求，避免重复发奖。`,
            `“${pending.input.title}” may already exist. Check the original request before creating another reward.`,
          )}
        </Note>
      )}
      {created && (
        <Note tone="ok" title={t('common.rewards.created') + ' · ' + created.title}>
          {created.kind === 'code' ? (
            <div className="reward-code">
              <CopyValue
                value={created.code ?? ''}
                label={t('common.rewards.copyCode')}
                variant="secondary"
              />
            </div>
          ) : (
            t('common.rewards.deliveryQueued', { amount: formatCount(created.matched).display })
          )}
        </Note>
      )}
      {assetsQuery.data && (
        <Panel>
          <PanelHead title={t('common.rewards.configure')} />
          <PanelBody>
            <form
              className="reward-form"
              onSubmit={(e) => {
                e.preventDefault();
                void prepare();
              }}
            >
              <Tabs
                label={t('common.rewards.kind')}
                value={draft.kind}
                tabs={[
                  { value: 'broadcast', label: t('common.rewards.broadcast') },
                  { value: 'code', label: t('common.rewards.code') },
                ]}
                onChange={(next) => {
                  if (!busy && !pending) {
                    setKind(next);
                    setError(undefined);
                  }
                }}
              >
                {dirty(other) && (
                  <p className="nb-small nb-muted">
                    {text(
                      `「${t(rewardLabels[other])}」中还有未提交的草稿。`,
                      `You also have a draft under ${t(rewardLabels[other])}.`,
                    )}
                  </p>
                )}
                <fieldset
                  className="nb-fieldset reward-form"
                  key={kind + formKey}
                  disabled={busy || !!pending}
                >
                  <Field label={t('common.rewards.title')}>
                    {(props) => (
                      <input
                        {...props}
                        required
                        ref={titleInput}
                        maxLength={80}
                        value={draft.title}
                        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      />
                    )}
                  </Field>
                  <RewardEditor
                    value={draft.rewards}
                    assets={assets}
                    onChange={(rewards) => setDraft({ ...draft, rewards })}
                    disabled={busy || !!pending}
                  />
                  <FundingChoice input={draft} change={setDraft} disabled={busy || !!pending} />
                  <Fold
                    plain
                    title={t('common.rewards.conditions')}
                    summary={
                      draft.kind === 'broadcast' && draft.conditions.op === 'all'
                        ? text(
                            '全站发放，含封禁账号。展开可按条件筛选。',
                            'Everyone, including banned accounts. Expand to filter recipients.',
                          )
                        : conditionSummary(draft.conditions, assets, english, t, time)
                    }
                  >
                    <p>{t('common.rewards.conditionHelp')}</p>
                    <ConditionEditor
                      value={draft.conditions}
                      onChange={(conditions) => setDraft({ ...draft, conditions })}
                      assets={assets}
                    />
                  </Fold>
                  {draft.kind === 'code' && (
                    <div className="reward-form">
                      <TimeContextNotice station="admin" />
                      <div className="reward-fields">
                        <Field
                          label={t('common.rewards.codeText')}
                          help={codeValid ? t('common.rewards.codeHelp') : undefined}
                          error={codeValid ? undefined : t('common.rewards.codeHelp')}
                        >
                          {(props) => (
                            <input
                              {...props}
                              maxLength={64}
                              autoComplete="off"
                              value={draft.code ?? ''}
                              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                            />
                          )}
                        </Field>
                        <QuotaField value={quota} change={setQuota} pooled={funded} />
                        <TimeInput
                          label={t('common.rewards.starts')}
                          station="admin"
                          draft={start}
                          showZoneHint={false}
                          onChange={setStart}
                        />
                        <TimeInput
                          label={t('common.rewards.ends')}
                          station="admin"
                          draft={end}
                          showZoneHint={false}
                          onChange={setEnd}
                        />
                      </div>
                      <Toggle
                        label={t('common.rewards.enabled')}
                        checked={draft.enabled}
                        disabled={busy || !!pending}
                        onChange={(enabled) => setDraft({ ...draft, enabled })}
                        description={
                          draft.enabled
                            ? text(
                                '创建后按有效期接受兑换。',
                                'Redemption opens within the configured dates.',
                              )
                            : text(
                                '只创建兑换码，手动启用后才能兑换。',
                                'Create the code but keep it off until you activate it.',
                              )
                        }
                      />
                    </div>
                  )}
                  {draft.kind === 'code' && !windowValid && (
                    <Note tone="warn">{t('common.rewards.invalidWindow')}</Note>
                  )}
                  {(!funded || draft.kind === 'code') && (
                    <Note>
                      {draft.kind === 'broadcast'
                        ? t('common.rewards.broadcastHelp')
                        : t('common.rewards.codeRule')}
                    </Note>
                  )}
                  {draftPlan && (
                    <FundOverview fund={fund} plan={draftPlan} locked={busy || !!pending} />
                  )}
                  <FormActions>
                    {dirty(kind) && (
                      <Button variant="ghost" onClick={() => requestReplacement('discard')}>
                        {text('清空本页草稿', 'Clear this draft')}
                      </Button>
                    )}
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={busy || !!pending || cannotPreview}
                    >
                      {t('common.rewards.preview')}
                    </Button>
                  </FormActions>
                </fieldset>
              </Tabs>
            </form>
          </PanelBody>
        </Panel>
      )}
      <section
        id="reward-history"
        ref={historyRef}
        tabIndex={-1}
        aria-label={t('common.rewards.management')}
      >
        <Panel>
          <PanelHead
            title={t('common.rewards.management')}
            actions={
              <Button
                type="button"
                disabled={busy}
                onClick={() => void client.invalidateQueries({ queryKey: listRoot })}
              >
                {t('common.rewards.refresh')}
              </Button>
            }
          />
          <PanelBody>
            <div className="reward-history-filters">
              <Segmented
                label={t('common.rewards.kind')}
                value={kindFilter}
                options={[
                  { value: 'all', label: t('common.all') },
                  { value: 'broadcast', label: t('common.rewards.broadcast') },
                  { value: 'code', label: t('common.rewards.code') },
                ]}
                onChange={(kind) => {
                  setFeedback(undefined);
                  setKindFilter(kind);
                  setCursor('');
                  setPages([]);
                }}
              />
              <Toggle
                label={text('只看仍占用专款的奖励', 'With reserved funds only')}
                checked={reserved}
                onChange={setReserved}
              />
            </div>
            {reserved && (
              <div className="reward-reservations">
                <p>
                  {text(
                    '兑换码停用或到期后会释放未用的专款。派发失败的份额会留给重试。',
                    'Unused credits return when a code expires or is paused. Failed deliveries keep their share for retries.',
                  )}
                </p>
                <ButtonLink size="sm" to="/credit-fund">
                  {text('查看专款余额', 'View award fund')}
                </ButtonLink>
              </div>
            )}
            {!inList && notice}
            {list.isPending ? (
              <LoadingState />
            ) : list.error ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : visibleItems.length === 0 ? (
              emptyHistory()
            ) : (
              <div className="reward-list">
                {visibleItems.map((c) => (
                  <article className="reward-entry" key={c.id}>
                    <div className="reward-entry__head">
                      <div className="reward-entry__meta">
                        <h3>{c.title}</h3>
                        <span>{time(c.created_at)}</span>
                      </div>
                      <div className="reward-entry__meta">
                        <span className="nb-badge nb-badge--plain">
                          {t(rewardLabels[c.kind === 'code' ? 'code' : 'broadcast'])}
                        </span>
                        {c.kind === 'code' ? (
                          <CodeStatus code={c} at={at} />
                        ) : (
                          <StatusBadge tone={c.failed > 0 ? 'bad' : c.pending > 0 ? 'warn' : 'ok'}>
                            {t(
                              c.failed > 0
                                ? 'common.rewards.deliveryFailed'
                                : c.pending > 0
                                  ? 'common.rewards.delivering'
                                  : 'common.rewards.delivered',
                            )}
                          </StatusBadge>
                        )}
                      </div>
                    </div>
                    {c.kind === 'code' && (
                      <div className="reward-code">
                        <CopyValue
                          value={c.code ?? ''}
                          label={t('common.rewards.copyCode')}
                          variant="secondary"
                        />
                      </div>
                    )}
                    <RewardSummary items={c.rewards} assets={assets} />
                    {c.funding === 'fund' && (
                      <p className="reward-hold">
                        {text('专款发放 · 仍预留', 'Funded · Still reserved')}{' '}
                        <Amount
                          value={
                            c.ends_at != null && c.ends_at <= at ? '0' : (c.reserved_milli ?? '')
                          }
                          unit={text('通用积分', 'general credits')}
                        />
                        {c.failed > 0 &&
                          text('，含待重试的份额。', ', including grants awaiting retry.')}
                      </p>
                    )}
                    <p className="reward-summary-text">
                      {conditionSummary(c.conditions, assets, english, t, time)}
                    </p>
                    <ul className="reward-totals">
                      <li>
                        {english && c.claimed === 1
                          ? '1 recipient'
                          : t('common.rewards.claimedCount', {
                              amount: formatCount(c.claimed).display,
                            })}
                        {c.quota != null && ' / ' + formatCount(c.quota).display}
                      </li>
                      {c.quota != null && (
                        <li>
                          {text('剩余名额 ', 'Remaining ')}
                          {formatCount(Math.max(0, c.quota - c.claimed)).display}
                        </li>
                      )}
                      {c.kind === 'broadcast' && (
                        <>
                          <li>
                            {t('common.rewards.deliveryPendingCount', {
                              amount: formatCount(c.pending).display,
                            })}
                          </li>
                          <li>
                            {t('common.rewards.deliveryFailedCount', {
                              amount: formatCount(c.failed).display,
                            })}
                          </li>
                          <li>
                            {t('common.rewards.deliverySkippedCount', {
                              amount: formatCount(c.skipped).display,
                            })}
                          </li>
                        </>
                      )}
                    </ul>
                    {c.kind === 'code' && (
                      <p className="nb-small nb-muted">
                        {t('common.rewards.starts')}:{' '}
                        {c.starts_at != null ? time(c.starts_at) : t('common.rewards.unlimited')} ·{' '}
                        {t('common.rewards.ends')}:{' '}
                        {c.ends_at != null ? time(c.ends_at) : t('common.rewards.unlimited')}
                      </p>
                    )}
                    <div className="nb-inline">
                      {c.kind === 'code' && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy}
                            onClick={() => openCode(c, 'edit')}
                          >
                            {t('common.rewards.editLimits')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy}
                            onClick={() => openCode(c, 'toggle')}
                          >
                            {t(rewardLabels[c.enabled ? 'disable' : 'enable'])}
                          </Button>
                        </>
                      )}
                      {c.failed > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void run(() => adminCreditRequest(client, () => retryReward(c.id)), {
                              id: c.id,
                              message: text(
                                '已安排重试「' + c.title + '」中发放失败的奖励。',
                                'Retry scheduled for failed deliveries of “' + c.title + '”.',
                              ),
                            })
                          }
                        >
                          {t('common.rewards.retryFailed')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || !!pending}
                        onClick={() => requestReplacement(c)}
                      >
                        {t('common.rewards.copyConfiguration')}
                      </Button>
                    </div>
                    {inList && feedback?.id === c.id && notice}
                    {c.failed > 0 && (
                      <Fold lazy plain title={t('common.rewards.failedRecipients')}>
                        <DeliveryFailures key={c.failed} account={account} campaign={c.id} />
                      </Fold>
                    )}
                  </article>
                ))}
              </div>
            )}
            {hasOtherPages && (
              <CursorPagination
                page={pages.length + 1}
                nextCursor={list.data?.next_cursor}
                onPrevious={() => {
                  setFeedback(undefined);
                  setCursor(pages.at(-1) ?? '');
                  setPages(pages.slice(0, -1));
                }}
                onNext={(next) => {
                  setFeedback(undefined);
                  setPages([...pages, cursor]);
                  setCursor(next);
                }}
              />
            )}
          </PanelBody>
        </Panel>
      </section>
      {replacement && (
        <ConfirmDialog
          open
          title={
            replacement === 'discard'
              ? text('清空当前草稿？', 'Clear this draft?')
              : text('替换已有草稿？', 'Replace the existing draft?')
          }
          description={text(
            '只会替换当前发放方式的草稿，另一种发放方式中的草稿会保留。',
            'Only this type of reward will be replaced. The other draft stays intact.',
          )}
          onConfirm={() => replaceDraft(replacement)}
          onCancel={() => setReplacement(undefined)}
          confirmLabel={
            replacement === 'discard' ? text('清空', 'Clear') : text('替换草稿', 'Replace draft')
          }
        />
      )}
      {editor && (
        <RewardCodeDialog
          account={account}
          task={editor}
          visible={visibleItems.find((item) => item.id === editor.code.id)}
          asOf={at}
          fund={fund}
          saving={saving}
          error={error}
          offline={offline}
          setCode={(value) => {
            setEditor(value ? { ...editor, code: value } : undefined);
            setError(undefined);
          }}
          save={applyCode}
        />
      )}
      {pending && (
        <RewardConfirmation
          pending={pending}
          open={!hold}
          fund={fund}
          assets={assets}
          offline={offline}
          saving={saving}
          error={error}
          create={create}
          close={() => {
            setError(undefined);
            if (unknown) setHold(true);
            else {
              setPending(undefined);
              create.reset();
            }
          }}
          confirm={confirm}
        />
      )}
    </div>
  );
}
