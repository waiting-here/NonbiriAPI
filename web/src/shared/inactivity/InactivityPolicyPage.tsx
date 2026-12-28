import { FormActions, Fields } from '@shared/components/ui/Fields';
import { Field } from '@shared/components/ui/Field';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AsyncLeaveDialog } from '@shared/components/AsyncLeaveDialog';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { getPolicy, type AssetRule, type Configuration } from './api';
import { usePageTurnOnMount, usePageResults } from '@shared/operations/usePageResults';
import { PolicyPreview } from './PolicyPreview';
import { PolicyReview } from './PolicyReview';
import { validDayInput } from './policyDraft';
import { accessLost, policyKey, usePolicyEditor } from './usePolicyEditor';
import { PolicySummary } from './InactivityStatus';
import { PolicyAuditHistory } from './PolicyAuditHistory';
import { PolicyRunHistory } from './PolicyRunHistory';
import './inactivity.css';
import { Card, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Button, Fold, Toggle, WrappingSelect } from '@shared/components/ui';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import { AmountInput } from './AmountInput';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useSiteTimeOffset } from '@shared/components/timeContextValue';
import { fixedOffsetZone } from '@shared/time';
import '@shared/operations/operations.css';

function AssetEditor({
  name,
  rule,
  onChange,
  zh,
  disabled,
}: {
  disabled: boolean;
  name: string;
  rule: AssetRule | null;
  onChange: (value: AssetRule | null) => void;
  zh: boolean;
}) {
  return (
    <section className="inactivity-asset" aria-label={name}>
      <h4>{name}</h4>
      <Toggle
        disabled={disabled}
        label={zh ? '对此积分启用衰减' : 'Decay this currency'}
        checked={rule !== null}
        onChange={(enabled) =>
          onChange(enabled ? { mode: 'percent', value: '1', floor: '0' } : null)
        }
      />
      {rule && (
        <>
          <Field label={zh ? '计算方式' : 'Calculation'} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={rule.mode}
                onChange={(e) =>
                  onChange({
                    ...rule,
                    mode: e.target.value === 'fixed' ? 'fixed' : 'percent',
                    value: '',
                  })
                }
                options={[
                  { value: 'percent', label: zh ? '余额百分比' : 'Balance percentage' },
                  { value: 'fixed', label: zh ? '固定数量' : 'Fixed amount' },
                ]}
              />
            )}
          </Field>
          <AmountInput
            key={rule.mode}
            zh={zh}
            percent={rule.mode === 'percent'}
            label={zh ? '每次扣减' : 'Decay per period'}
            value={rule.value}
            onChange={(value) => onChange({ ...rule, value })}
          />
          <AmountInput
            zh={zh}
            label={zh ? '保留余额' : 'Balance floor'}
            value={rule.floor}
            onChange={(floor) => onChange({ ...rule, floor })}
          />
        </>
      )}
    </section>
  );
}
function Days({
  name,
  value,
  onChange,
  zh,
}: {
  zh: boolean;
  name: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field
      label={name}
      size="short"
      error={
        value && !validDayInput(value)
          ? zh
            ? '请输入 1～36,500 的整数。'
            : 'Enter a whole number from 1 to 36,500.'
          : undefined
      }
    >
      {(field) => (
        <NumberEntry
          {...field}
          aria-label={name}
          unit={zh ? '天' : 'days'}
          type="text"
          inputMode="numeric"
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

function Editor({
  configuration,
  refresh,
  readFailed,
  reading,
  zh,
  locale,
}: {
  configuration: Configuration;
  refresh: () => Promise<Configuration>;
  readFailed: boolean;
  reading: boolean;
  zh: boolean;
  locale?: string;
}) {
  const editor = usePolicyEditor(configuration, refresh, zh);
  const { base, draft: policy, form, parsed, preview, error, changed, retry } = editor;
  const pending = !!editor.pending;
  const [discardRevision, setDiscardRevision] = useState<string>();
  const [previewVisit, setPreviewVisit] = useState(0);
  const [editCount, setEditCount] = useState(0);
  const change = (next: typeof policy) => {
    setEditCount((n) => n + 1);
    editor.change(next);
  };
  const actionArea = usePageResults(zh ? '核对和保存政策' : 'Review and save policy');
  const previewTurn = usePageTurnOnMount();
  const reviewDraft = () => {
    const target = document.getElementById(actionArea.id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  };
  const formatDateTime = useDateTimeFormatter();
  const siteOffset = useSiteTimeOffset();
  const date = (at: number | null) =>
    at === null || at === 0 ? '—' : formatDateTime(at, locale === 'zh' ? 'zh' : 'en');
  if (editor.denied) return <ErrorState error={editor.denied} />;
  const blocked = changed || reading || pending;
  const discard = () => setDiscardRevision(configuration.revision);
  const preserved = parsed.keepDecay || parsed.keepProtection;
  return (
    <div className="inactivity-panel">
      <AsyncLeaveDialog
        dirty={editor.dirty}
        onLeave={editor.leave}
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname
        }
      />
      <ConfirmDialog
        open={!!discardRevision && discardRevision === configuration.revision}
        danger
        title={zh ? '放弃草稿？' : 'Discard draft?'}
        description={
          zh
            ? '将使用站点当前政策。你在此页未保存的修改会丢失。'
            : 'This replaces your unsaved changes with the current site policy.'
        }
        confirmLabel={zh ? '放弃草稿' : 'Discard draft'}
        onCancel={() => setDiscardRevision(undefined)}
        onConfirm={() => {
          setDiscardRevision(undefined);
          editor.discard();
          reviewDraft();
        }}
      />
      <PageHeader
        title={zh ? '低活跃政策' : 'Inactivity policy'}
        description={
          zh
            ? '配置长期未活跃账号的积分衰减和保护性封禁。保存前可预览影响。'
            : 'Configure credit decay and protective bans for inactive accounts. Preview the impact before saving.'
        }
        actions={
          <Toggle
            label={zh ? '启用低活跃政策' : 'Enable inactivity policy'}
            checked={policy.enabled}
            disabled={pending}
            onChange={(enabled) => change({ ...policy, enabled })}
          />
        }
      />
      <p className="inactivity-intro">
        {zh
          ? '政策默认关闭。启用后系统定期执行。首次启用、重新启用或收紧规则至少给予 7 天宽限。'
          : 'Policies are disabled by default. Enabled policies run automatically. First enablement, re-enablement, and tighter rules grant at least seven days of grace.'}
      </p>
      <div className="inactivity-workspace">
        <form
          ref={form}
          onSubmit={(event) => {
            event.preventDefault();
            if (!blocked && editor.save()) reviewDraft();
          }}
        >
          <fieldset disabled={pending} aria-label={zh ? '政策配置' : 'Policy configuration'}>
            <h2 className="inactivity-config-title">{zh ? '政策配置' : 'Policy configuration'}</h2>
            <Field
              label={zh ? '执行时刻（选填）' : 'Execution time (optional)'}
              size="medium"
              help={
                <>
                  {siteOffset === null
                    ? zh
                      ? '请先在站点设置中配置时区。'
                      : 'Set the timezone in site settings first.'
                    : `${zh ? '站点时区' : 'Site timezone'}: ${fixedOffsetZone(siteOffset)}`}{' '}
                  {zh
                    ? '留空按账号到期时间执行。填写后，衰减和保护封禁在指定时刻到期，由分钟批次处理；周期为 1 天、时刻为 12:00 时，每天中午执行。更改时刻至少给予 7 天宽限。'
                    : 'Leave blank to use each account’s due time. When set, decay and protective bans become due at this time and run in minute batches. A one-day interval at 12:00 runs daily at noon. Changing the time grants at least seven days of grace.'}
                </>
              }
            >
              {(field) => (
                <input
                  {...field}
                  type="time"
                  aria-label={zh ? '执行时刻（选填）' : 'Execution time (optional)'}
                  step={60}
                  value={policy.execution_time ?? ''}
                  disabled={siteOffset === null}
                  onChange={(event) =>
                    change({ ...policy, execution_time: event.target.value || undefined })
                  }
                />
              )}
            </Field>
            <section className="inactivity-section" aria-labelledby="inactivity-decay-heading">
              <h3 id="inactivity-decay-heading">{zh ? '积分衰减' : 'Credit decay'}</h3>
              <Toggle
                disabled={pending}
                label={zh ? '启用积分衰减' : 'Enable credit decay'}
                checked={policy.decay.enabled}
                onChange={(enabled) => change({ ...policy, decay: { ...policy.decay, enabled } })}
              />
              {policy.decay.enabled && (
                <>
                  <Fields>
                    <Days
                      zh={zh}
                      name={zh ? '未活跃天数' : 'Inactive days'}
                      value={policy.decay.inactive_days}
                      onChange={(value) =>
                        change({ ...policy, decay: { ...policy.decay, inactive_days: value } })
                      }
                    />
                    <Days
                      zh={zh}
                      name={zh ? '执行周期' : 'Interval'}
                      value={policy.decay.interval_days}
                      onChange={(value) =>
                        change({ ...policy, decay: { ...policy.decay, interval_days: value } })
                      }
                    />
                  </Fields>
                  <div className="inactivity-assets">
                    {(['general', 'game'] as const).map((asset) => (
                      <AssetEditor
                        disabled={pending}
                        key={asset}
                        zh={zh}
                        name={
                          asset === 'general'
                            ? zh
                              ? '通用积分'
                              : 'General credits'
                            : zh
                              ? '游戏积分'
                              : 'Game credits'
                        }
                        rule={policy.decay.assets[asset]}
                        onChange={(rule) =>
                          change({
                            ...policy,
                            decay: {
                              ...policy.decay,
                              assets: { ...policy.decay.assets, [asset]: rule },
                            },
                          })
                        }
                      />
                    ))}
                  </div>
                </>
              )}
            </section>
            <section className="inactivity-section" aria-labelledby="inactivity-protection-heading">
              <h3 id="inactivity-protection-heading">
                {zh ? '保护性永久封禁' : 'Permanent protective ban'}
              </h3>
              <Toggle
                disabled={pending}
                label={zh ? '启用保护性封禁' : 'Enable protective bans'}
                checked={policy.protection.enabled}
                onChange={(enabled) =>
                  change({ ...policy, protection: { ...policy.protection, enabled } })
                }
              />
              {policy.protection.enabled && (
                <Days
                  zh={zh}
                  name={zh ? '封禁前未活跃天数' : 'Inactive days before ban'}
                  value={policy.protection.inactive_days}
                  onChange={(value) =>
                    change({
                      ...policy,
                      protection: { ...policy.protection, inactive_days: value },
                    })
                  }
                />
              )}
            </section>
            <div {...actionArea} className="nb-stack policy-actions">
              {pending && (
                <p role="status">
                  {editor.pending === 'save'
                    ? zh
                      ? '正在核对并保存…'
                      : 'Checking and saving…'
                    : editor.pending === 'reload'
                      ? zh
                        ? '正在读取…'
                        : 'Loading…'
                      : zh
                        ? '正在生成预览…'
                        : 'Preparing preview…'}
                </p>
              )}
              {error ? (
                <p role="alert">{error}</p>
              ) : readFailed && !pending ? (
                <p role="alert">
                  {zh
                    ? '未能读取最新政策。草稿已保留，请重新读取。'
                    : 'Could not read the current policy. Your draft is intact. Reload to check it.'}
                </p>
              ) : null}
              {editor.message && <p role="status">{editor.message}</p>}
              {editor.saved && <p role="status">{zh ? '政策已保存。' : 'Policy saved.'}</p>}
              {preserved && (
                <p role="status">
                  {parsed.keepDecay
                    ? zh
                      ? '积分衰减已关闭，未填完的衰减参数不提交。停用时沿用上次保存的衰减设置。'
                      : 'Credit decay is off. Incomplete values will be skipped. The last saved decay settings will be kept.'
                    : null}{' '}
                  {parsed.keepProtection
                    ? zh
                      ? '保护性封禁已关闭，沿用上次保存的天数。'
                      : 'Protective bans are off. The last saved number of days will be kept.'
                    : null}
                </p>
              )}
              {changed && (
                <PolicyReview
                  key={configuration.revision + '-' + editCount}
                  base={base}
                  current={configuration}
                  draft={policy}
                  zh={zh}
                  onApply={(draft) => {
                    editor.replace(draft);
                    reviewDraft();
                  }}
                  onDiscard={discard}
                />
              )}
              {retry && !changed && !editor.sameRequest && (
                <p>
                  {zh
                    ? '草稿与上次提交不同。先检查上次保存，再决定是否提交现在的草稿。'
                    : 'The draft has changed. Check the last save before submitting your new edits.'}
                </p>
              )}
              <FormActions>
                <Button
                  type="button"
                  disabled={blocked || !!retry}
                  onClick={() => {
                    if (editor.loadPreview()) {
                      previewTurn.request();
                      setPreviewVisit((n) => n + 1);
                    }
                  }}
                >
                  {zh ? '预览匹配账号' : 'Preview accounts'}
                </Button>
                <Button
                  variant="primary"
                  type="submit"
                  disabled={blocked || !!(retry && !editor.sameRequest && !editor.checked)}
                >
                  {retry && editor.sameRequest
                    ? zh
                      ? '重试原保存'
                      : 'Retry save'
                    : zh
                      ? '保存政策'
                      : 'Save policy'}
                </Button>
                <Button
                  type="button"
                  disabled={reading || pending}
                  onClick={() => {
                    reviewDraft();
                    void editor.reload();
                  }}
                >
                  {retry && !changed
                    ? zh
                      ? '检查保存结果'
                      : 'Check save'
                    : zh
                      ? '重新读取'
                      : 'Reload'}
                </Button>
                {editor.dirty && !changed && !retry && (
                  <Button variant="ghost" type="button" onClick={discard}>
                    {zh ? '放弃草稿' : 'Discard draft'}
                  </Button>
                )}
              </FormActions>
            </div>
          </fieldset>
        </form>
        <div className="inactivity-sidebar">
          <Card>
            <h2>{zh ? '当前草稿摘要' : 'Draft summary'}</h2>
            {parsed.invalid ? (
              <p>
                {zh ? '请先补全天数和金额。' : 'Complete the days and amounts to see a summary.'}
              </p>
            ) : (
              <PolicySummary policy={parsed.value} zh={zh} siteOffset={siteOffset} />
            )}
            <p>
              {zh ? '当前衰减宽限截止' : 'Current decay grace ends'}:{' '}
              {date(configuration.decay_grace_until)} ·{' '}
              {zh ? '当前封禁宽限截止' : 'Current ban grace ends'}:{' '}
              {date(configuration.protection_grace_until)}
            </p>
          </Card>
          <Fold
            title={
              zh ? '适用范围、活跃判定与执行规则' : 'Eligibility, activity and execution rules'
            }
          >
            <p>
              {zh
                ? '成功本人登录、成功 API 调用、签到／福利领取及有效游戏或活动操作计入活跃；页面刷新、轮询和被动捐赠回馈不计入。'
                : 'Successful sign-ins, successful API calls, check-ins, welfare claims and accepted game or activity actions count as activity. Page refreshes, polling and passive donation rewards do not.'}
            </p>
            <p>
              {zh
                ? '管理员、5 级和 6 级协管豁免，捐赠者不豁免。只衰减正的可用通用和游戏积分；冻结余额和活动币不受影响。封禁优先于衰减，错过多个周期最多补执行一次。保护封禁保留账号和余额，停止本人登录与 API 调用；既有公益捐赠仍可用并获得回馈。管理员解封后重新开始观察。'
                : 'Administrators and level 5/6 stewards are exempt; donors are not. Decay affects only positive available general and game credits. Frozen funds and activity currencies are excluded. Bans take priority and missed periods produce at most one charge. Protective bans retain the account and balances and block its login and API use; existing donations remain usable and receive rewards. Administrator restoration restarts observation.'}
            </p>
          </Fold>
        </div>
      </div>
      {preview && (
        <PolicyPreview
          key={previewVisit}
          state={preview}
          expired={preview.revision !== configuration.revision}
          date={date}
          zh={zh}
          load={editor.loadPreview}
          onBack={reviewDraft}
          focus={previewTurn.reveal}
          busy={pending}
        />
      )}
      <PolicyRunHistory zh={zh} locale={locale} />
      <PolicyAuditHistory zh={zh} locale={locale} />
    </div>
  );
}

export function InactivityPolicyPage() {
  const { i18n } = useTranslation();
  const zh = Boolean(i18n.resolvedLanguage?.startsWith('zh'));
  const query = useQuery({
    queryKey: policyKey,
    queryFn: ({ signal }) => getPolicy(signal),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const unavailable = !query.data || accessLost(query.error);
  return (
    <div className="page nb-page-stack inactivity-panel inactivity-editor">
      {unavailable ? (
        <>
          <PageHeader
            title={zh ? '低活跃政策' : 'Inactivity policy'}
            description={
              zh
                ? '配置长期未活跃账号的积分衰减和保护性封禁。保存前可预览影响。'
                : 'Configure credit decay and protective bans for inactive accounts. Preview the impact before saving.'
            }
          />
          {query.isPending ? (
            <LoadingState />
          ) : (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          )}
        </>
      ) : (
        <Editor
          configuration={query.data!}
          reading={query.isFetching}
          readFailed={query.isError}
          refresh={async () => {
            const result = await query.refetch({ throwOnError: true });
            return result.data!;
          }}
          zh={zh}
          locale={i18n.resolvedLanguage}
        />
      )}
    </div>
  );
}
