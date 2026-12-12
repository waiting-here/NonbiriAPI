import { rewardLabels, conditionSummary } from '@shared/rewards/copy';
import { useState, useRef } from 'react';
import { Amount } from '@shared/components/Amount';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { scaledAmount } from '@shared/inactivity/amounts';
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
  if (session.error || !session.data) return <ErrorState error={session.error} />;
  return <RewardsContent key={session.data.admin.username} account={session.data.admin.username} />;
}
function RewardsContent({ account }: { account: string }) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const client = useQueryClient();
  const time = useDateTimeFormatter();
  const [kind, setKind] = useState<Input['kind']>('broadcast');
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
  const [created, setCreated] = useState<Campaign>();
  const [disabling, setDisabling] = useState<Campaign>();
  const [editing, setEditing] = useState<Campaign>();
  const [kindFilter, setKindFilter] = useState<'all' | 'broadcast' | 'code'>('all');
  const [pending, setPending] = useState<{ input: Input; preview: Preview }>();
  const listRoot = [...rewardKeys.admin, account, 'list'] as const;
  const refresh = () => client.invalidateQueries({ queryKey: listRoot });
  const create = useRetainedOperation(
    createReward,
    async (_input, error) => {
      if (!error) await refresh();
    },
    listRoot,
  );
  const busy = working || create.isPending;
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
    queryFn: ({ signal }) => getAssets(true, signal),
  });
  const list = useQuery({
    queryKey: [...listRoot, kindFilter, cursor],
    queryFn: ({ signal }) => listCampaigns(cursor, signal, kindFilter),
    refetchInterval: (q) => (q.state.data?.items.some((c) => c.pending > 0) ? 2000 : false),
  });
  const assets = assetsQuery.data ?? [];
  const windowValid = validRewardWindow(quota, start, end);
  const codeValid = !draft.code || /^[a-zA-Z0-9_-]{4,64}$/.test(draft.code.trim());
  async function run(action: () => Promise<unknown>, update = true) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      if (update) await refresh();
    } catch (e) {
      setError(e);
      if (update) void refresh();
    } finally {
      setBusy(false);
    }
  }
  const prepare = () =>
    run(async () => {
      if (
        busy ||
        pending ||
        !draft.title.trim() ||
        (draft.kind === 'code' && (!windowValid || !codeValid))
      )
        return;
      create.reset();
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
      const preview = await previewReward(input);
      setPending({ input, preview });
      setHold(false);
    }, false);
  const confirm = () => {
    if (!pending || busy) return;
    create.mutate(pending.input, {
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
        if (kindFilter !== 'all' && kindFilter !== c.kind) setKindFilter(c.kind);
        setCursor('');
        setPages([]);
      },
    });
  };
  const visibleItems = list.data?.items ?? [];
  return (
    <div className="page reward-stack reward-admin">
      <DraftLeaveGuard dirty={dirty('broadcast') || dirty('code') || !!pending || !!editing} />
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
      {!!error && !editing && !disabling && <ErrorState error={error} />}
      {assetsQuery.error && (
        <ErrorState error={assetsQuery.error} onRetry={() => void assetsQuery.refetch()} />
      )}
      {assetsQuery.isPending && <LoadingState />}
      {unknown && hold && pending && (
        <Note
          tone="warn"
          action={<Button onClick={() => setHold(false)}>{t('common.retry')}</Button>}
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
                  <Fold
                    plain
                    title={t('common.rewards.conditions')}
                    summary={conditionSummary(draft.conditions, assets, english, t, time)}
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
                        <Field
                          label={t('common.rewards.quota')}
                          help={t('common.rewards.optionalLimit')}
                        >
                          {(props) => (
                            <input
                              {...props}
                              inputMode="numeric"
                              value={quota}
                              onChange={(e) => setQuota(e.target.value)}
                            />
                          )}
                        </Field>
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
                  <Note>
                    {draft.kind === 'broadcast'
                      ? t('common.rewards.broadcastHelp')
                      : t('common.rewards.codeRule')}
                  </Note>
                  <FormActions>
                    {dirty(kind) && (
                      <Button variant="ghost" onClick={() => requestReplacement('discard')}>
                        {text('清空本页草稿', 'Clear this draft')}
                      </Button>
                    )}
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={
                        busy || !!pending || (draft.kind === 'code' && (!windowValid || !codeValid))
                      }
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
      <section id="reward-history" tabIndex={-1}>
        <Panel>
          <PanelHead
            title={t('common.rewards.management')}
            actions={
              <Button type="button" disabled={busy} onClick={() => void list.refetch()}>
                {t('common.rewards.refresh')}
              </Button>
            }
          />
          <PanelBody>
            <Segmented
              label={t('common.rewards.kind')}
              value={kindFilter}
              options={[
                { value: 'all', label: t('common.all') },
                { value: 'broadcast', label: t('common.rewards.broadcast') },
                { value: 'code', label: t('common.rewards.code') },
              ]}
              onChange={(kind) => {
                setKindFilter(kind);
                setCursor('');
                setPages([]);
              }}
            />
            {list.isPending ? (
              <LoadingState />
            ) : list.error ? (
              <ErrorState error={list.error} onRetry={() => void list.refetch()} />
            ) : visibleItems.length === 0 ? (
              <EmptyState
                title={t('common.rewards.noCampaigns')}
                body={t('common.rewards.noCampaignsHelp')}
              />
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
                          <StatusBadge
                            tone={
                              c.enabled && !(c.quota != null && c.claimed >= c.quota)
                                ? 'ok'
                                : 'neutral'
                            }
                          >
                            {!c.enabled
                              ? t('common.rewards.disabled')
                              : c.quota != null && c.claimed >= c.quota
                                ? text('名额已满', 'All claimed')
                                : t('common.rewards.enabled')}
                          </StatusBadge>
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
                    <p className="reward-summary-text">
                      {conditionSummary(c.conditions, assets, english, t, time)}
                    </p>
                    <p>
                      {t('common.rewards.claimedCount', { amount: formatCount(c.claimed).display })}
                      {c.quota != null
                        ? ' / ' +
                          formatCount(c.quota).display +
                          ' · ' +
                          text('还可兑换 ', 'Remaining ') +
                          formatCount(Math.max(0, c.quota - c.claimed)).display
                        : ''}
                      {c.kind === 'broadcast' &&
                        ' · ' +
                          t('common.rewards.deliveryCounts', {
                            pending: formatCount(c.pending).display,
                            failed: formatCount(c.failed).display,
                            skipped: formatCount(c.skipped).display,
                          })}
                    </p>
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
                            onClick={() => {
                              setError(undefined);
                              setEditing(c);
                            }}
                          >
                            {t('common.rewards.editLimits')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              if (c.enabled) {
                                setError(undefined);
                                setDisabling(c);
                              } else void run(() => updateReward({ ...c, enabled: true }));
                            }}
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
                          onClick={() => void run(() => retryReward(c.id))}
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
                    {c.failed > 0 && (
                      <Fold plain title={t('common.rewards.failedRecipients')}>
                        <DeliveryFailures campaign={c.id} />
                      </Fold>
                    )}
                  </article>
                ))}
              </div>
            )}
            {(pages.length > 0 || list.data?.next_cursor) && (
              <CursorPagination
                page={pages.length + 1}
                nextCursor={list.data?.next_cursor}
                onPrevious={() => {
                  setCursor(pages.at(-1) ?? '');
                  setPages(pages.slice(0, -1));
                }}
                onNext={(next) => {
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
      {disabling && (
        <ConfirmDialog
          open
          danger
          busy={busy}
          title={t('common.rewards.disable')}
          confirmLabel={t('common.rewards.disable')}
          description={t('common.rewards.disableExplanation', { title: disabling.title })}
          onCancel={() => setDisabling(undefined)}
          onConfirm={() =>
            void run(async () => {
              await updateReward({ ...disabling, enabled: false });
              setDisabling(undefined);
            })
          }
        >
          {error ? <ErrorState error={error} /> : null}
        </ConfirmDialog>
      )}
      <ConfirmDialog
        open={!!pending && !hold}
        title={t('common.rewards.confirmTitle')}
        description={
          pending?.input.kind === 'broadcast'
            ? t('common.rewards.confirmBroadcast', {
                amount: formatCount(pending.preview.matched).display,
                banned: formatCount(pending.preview.banned).display,
              })
            : t('common.rewards.confirmCode')
        }
        confirmLabel={
          unknown
            ? t('common.retry')
            : t(rewardLabels[pending?.input.kind === 'broadcast' ? 'send' : 'createCode'])
        }
        busy={busy}
        onCancel={() => {
          if (unknown) setHold(true);
          else {
            setPending(undefined);
            create.reset();
          }
        }}
        onConfirm={() => void confirm()}
      >
        {pending && (
          <>
            <h3>{pending.input.title}</h3>
            {pending.input.kind === 'code' && (
              <dl className="nb-facts nb-facts--inline">
                <div>
                  <dt>{t('common.rewards.codeText')}</dt>
                  <dd>{pending.input.code || text('自动生成', 'Generated on creation')}</dd>
                </div>
                <div>
                  <dt>{t('common.rewards.quota')}</dt>
                  <dd>
                    {pending.input.quota != null
                      ? formatCount(pending.input.quota).display
                      : t('common.rewards.unlimited')}
                  </dd>
                </div>
                <div>
                  <dt>{t('common.rewards.starts')}</dt>
                  <dd>
                    {pending.input.starts_at != null
                      ? time(pending.input.starts_at)
                      : t('common.rewards.unlimited')}
                  </dd>
                </div>
                <div>
                  <dt>{t('common.rewards.ends')}</dt>
                  <dd>
                    {pending.input.ends_at != null
                      ? time(pending.input.ends_at)
                      : t('common.rewards.unlimited')}
                  </dd>
                </div>
              </dl>
            )}
            {pending.input.kind === 'code' && !pending.input.enabled && (
              <Note>{text('创建后仍为停用状态。', 'This code will be disabled on creation.')}</Note>
            )}
            <strong>{text('每人可得', 'Per person')}</strong>
            <RewardSummary items={pending.input.rewards} assets={assets} />
            {pending.input.kind === 'broadcast' &&
              pending.input.rewards
                .filter((item) => item.asset === 'general' || item.asset === 'game')
                .map((item) => {
                  const milli = scaledAmount(item.quantity, 3);
                  return (
                    milli !== null && (
                      <p className="reward-budget" key={item.asset}>
                        {text('按当前人数估算', 'Estimated total')}{' '}
                        <Amount
                          value={BigInt(milli) * BigInt(pending.preview.matched)}
                          unit={
                            item.asset === 'game'
                              ? text('游戏积分', 'game credits')
                              : text('通用积分', 'general credits')
                          }
                        />
                      </p>
                    )
                  );
                })}
            <p className="reward-summary-text">
              {conditionSummary(pending.input.conditions, assets, english, t, time)}
            </p>
          </>
        )}
        {unknown ? (
          <Note tone="warn">
            {text(
              '还没收到创建结果。重试会核对同一次发放，不会另发一次。',
              'No confirmation yet. Retry checks this same request and does not create a second reward.',
            )}
          </Note>
        ) : (
          create.error && <ErrorState error={create.error} />
        )}
        {create.outcome === 'conflict' && pending?.input.kind === 'code' && (
          <p>
            {text(
              '请检查兑换码是否已用过，或留空自动生成新码。',
              'Check whether this code already exists, or leave it blank to generate one.',
            )}
          </p>
        )}
      </ConfirmDialog>
      {editing && (
        <LimitEditor
          campaign={editing}
          latest={visibleItems.find((item) => item.id === editing.id)}
          review={(latest) => {
            setEditing(latest);
            setError(undefined);
          }}
          error={error}
          busy={busy}
          close={() => setEditing(undefined)}
          save={(next) =>
            void run(async () => {
              await updateReward(next);
              setEditing(undefined);
            })
          }
        />
      )}
    </div>
  );
}
function LimitEditor({
  campaign,
  latest,
  review,
  error,
  busy,
  close,
  save,
}: {
  campaign: Campaign;
  latest?: Campaign;
  review: (c: Campaign) => void;
  error: unknown;
  busy: boolean;
  close: () => void;
  save: (c: Campaign) => void;
}) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const time = useDateTimeFormatter();
  const stale = latest && latest.revision !== campaign.revision;
  const currentClaimed = latest?.claimed ?? campaign.claimed;
  const [title, setTitle] = useState(campaign.title);
  const [quota, setQuota] = useState(campaign.quota == null ? '' : String(campaign.quota));
  const [start, setStart] = useState(() => createTimeDraft(campaign.starts_at ?? null, 'second'));
  const [end, setEnd] = useState(() => createTimeDraft(campaign.ends_at ?? null, 'second'));
  return (
    <ConfirmDialog
      open
      title={t('common.rewards.editLimits')}
      description={t('common.rewards.frozenBundle')}
      confirmLabel={t('common.rewards.save')}
      onCancel={close}
      busy={busy}
      confirmDisabled={Boolean(stale) || !validRewardWindow(quota, start, end) || !title.trim()}
      onConfirm={() =>
        save({
          ...campaign,
          title,
          quota: quota === '' ? undefined : Number(quota),
          starts_at: timeDraftValue(start) ?? undefined,
          ends_at: timeDraftValue(end) ?? undefined,
        })
      }
    >
      {!!error && !stale && <ErrorState error={error} />}
      {stale && latest && (
        <Note
          tone="warn"
          action={
            <Button
              disabled={busy}
              onClick={() => {
                if (title === campaign.title) setTitle(latest.title);
                if (quota === (campaign.quota?.toString() ?? ''))
                  setQuota(latest.quota?.toString() ?? '');
                if (timeDraftValue(start) === (campaign.starts_at ?? null))
                  setStart(createTimeDraft(latest.starts_at ?? null, 'second'));
                if (timeDraftValue(end) === (campaign.ends_at ?? null))
                  setEnd(createTimeDraft(latest.ends_at ?? null, 'second'));
                review(latest);
              }}
            >
              {english ? 'Keep edits and review' : '保留改动并核对'}
            </Button>
          }
        >
          {english
            ? 'This code changed. Review the latest settings before saving.'
            : '兑换码设置已更新。核对最新设置后再保存。'}
          <p>
            {latest.title} · {t(rewardLabels[latest.enabled ? 'enabled' : 'disabled'])} ·{' '}
            {latest.quota ?? t('common.rewards.unlimited')} ·{' '}
            {latest.starts_at != null ? time(latest.starts_at) : t('common.rewards.unlimited')} —{' '}
            {latest.ends_at != null ? time(latest.ends_at) : t('common.rewards.unlimited')}
          </p>
        </Note>
      )}
      <p>
        {campaign.code} ·{' '}
        {t('common.rewards.claimedCount', { amount: formatCount(currentClaimed).display })}
      </p>
      {quota !== '' && Number(quota) <= currentClaimed && Number(quota) > 0 && (
        <Note tone="warn">
          {english
            ? 'The quota has already been reached. No one else can redeem this code.'
            : '新上限不超过已领取人数，保存后不会再有新名额。'}
        </Note>
      )}
      {!validRewardWindow(quota, start, end) && (
        <Note tone="warn">{t('common.rewards.invalidWindow')}</Note>
      )}
      <fieldset className="nb-fieldset reward-form" disabled={busy}>
        <Field label={t('common.rewards.title')}>
          {(p) => (
            <input
              {...p}
              required
              maxLength={80}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('common.rewards.quota')} help={t('common.rewards.optionalLimit')}>
          {(p) => (
            <input
              {...p}
              inputMode="numeric"
              value={quota}
              onChange={(e) => setQuota(e.target.value)}
            />
          )}
        </Field>
        <TimeInput
          label={t('common.rewards.starts')}
          station="admin"
          draft={start}
          onChange={setStart}
        />
        <TimeInput label={t('common.rewards.ends')} station="admin" draft={end} onChange={setEnd} />
      </fieldset>
    </ConfirmDialog>
  );
}
