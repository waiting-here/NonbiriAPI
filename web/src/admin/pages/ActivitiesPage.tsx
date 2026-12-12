import { Amount, formatAmount } from '@shared/components/Amount';
import { useLocation } from 'react-router';
import { ActivitySettings, SettingsChanges } from '../features/activities/ActivitySettings';
import { ActivityFeedback } from '../features/activities/ActivityFeedback';
import {
  activityAmount,
  validPositiveAmount,
  normalizedConfig,
  changedSettings,
  validConfig,
  reviewConfig,
} from '../features/activities/configuration';
import { AttendanceManagement } from '../features/attendance/AttendanceManagement';
import { isActivityLiterature } from '@shared/utils/activityLiterature';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import { clearStationSession } from '@shared/charityManagement';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { CreditNumber } from '@shared/components/CreditNumber';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import { loanMilli } from '@shared/operations/loans';
import {
  Affix,
  Button,
  DataTable,
  Field,
  Fields,
  FilterBar,
  FormActions,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  SaveBar,
  StatusBadge,
  Sheet,
} from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { formatCredits } from '../../user/games/common/strict';
import { useLoanText } from '@shared/components/loanCopy';
import { percentBP } from '../features/games/config';
import { formatBeijingTime, nextThursdaySchedule } from '../features/operations/thursdaySchedule';
import {
  adjustPool,
  patchActivitiesConfig,
  putThursdayNext,
  resumeThursday,
  thursdayMutationRevision,
  type ActivitiesConfig,
  type Period,
  type Pool,
} from '../features/operations/economy';
import {
  adminPageKeys,
  getAdminActivitiesConfig,
  getAdminPoolsPage,
  getAdminThursday,
} from '../features/operations/adminPages';
import { useAdminSession } from '../data';
import { ButtonLink } from '../features/operations/ButtonLink';
import { useRetainedOperation } from '../features/operations/useRetainedOperation';
import './activities.css';

interface PeriodDraft {
  literature: string;
  entry: string;
  per_user_limit: string;
  platform: string;
  welfare: string;
  next_pool: string;
}

type PeriodMutation = PeriodDraft & {
  period_key: string;
  opens_at: number;
  expected_revision: string;
};

const emptyPeriodDraft = (): PeriodDraft => ({
  literature: '',
  entry: '',
  per_user_limit: '1',
  platform: '0',
  welfare: '0',
  next_pool: '0',
});

const draftForPeriod = (period: Period | null): PeriodDraft =>
  period
    ? {
        literature: period.literature,
        entry: period.entry,
        per_user_limit: String(period.per_user_limit),
        platform: String(period.pumps_bp.platform / 100),
        welfare: String(period.pumps_bp.welfare / 100),
        next_pool: String(period.pumps_bp.next_pool / 100),
      }
    : emptyPeriodDraft();

interface ActivitiesPageContentProps {
  account: string;
  scopeReady: boolean;
  sessionError: unknown;
}

function ActivitiesPageContent({ account, scopeReady, sessionError }: ActivitiesPageContentProps) {
  const text = useLoanText();
  const { t } = useTranslation();
  const client = useQueryClient();
  const [searchParams, setSearchParams] = useSearchState();
  const location = useLocation();
  useEffect(() => {
    if (
      !scopeReady ||
      !['#activity-settings', '#thursday', '#attendance', '#pools'].includes(location.hash)
    )
      return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView?.({ block: 'start' });
  }, [location.hash, scopeReady]);
  const rawPoolType = searchParams.get('pool_type');
  const poolType: '' | Pool['pool_type'] =
    rawPoolType === 'welfare' || rawPoolType === 'thursday' ? rawPoolType : '';
  const rawPoolState = searchParams.get('state');
  const poolState: '' | Pool['state'] =
    rawPoolState === 'open' || rawPoolState === 'closed' ? rawPoolState : '';
  const poolPager = useUrlPagePager({
    station: 'admin',
    listType: 'admin.pools',
    scopeKey: account,
    scopeReady,
    resetKey: `${poolType}|${poolState}`,
  });
  const config = useQuery({
    queryKey: adminPageKeys.activitiesConfig(account),
    queryFn: ({ signal }) => getAdminActivitiesConfig(signal),
    retry: false,
    enabled: scopeReady,
  });
  const thursday = useQuery({
    queryKey: adminPageKeys.thursday(account),
    queryFn: ({ signal }) => getAdminThursday(signal),
    retry: false,
    enabled: scopeReady,
  });
  const pools = useQuery({
    queryKey: adminPageKeys.pools(account, poolType, poolState, poolPager.page, poolPager.pageSize),
    queryFn: ({ signal }) =>
      getAdminPoolsPage(poolType, poolState, poolPager.page, poolPager.pageSize, signal),
    retry: false,
    enabled: scopeReady,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === account &&
      previousQuery.queryKey[4] === poolType &&
      previousQuery.queryKey[5] === poolState
        ? previous
        : undefined,
  });
  const [configOverride, setConfigOverride] = useState<ActivitiesConfig | null>(null);
  const [configBase, setConfigBase] = useState<ActivitiesConfig | null>(null);
  const [confirmResume, setConfirmResume] = useState<{ id: string; revision: string } | null>(null);
  const [periodOverride, setPeriodOverride] = useState<{
    base: Period | null;
    values: PeriodDraft;
  } | null>(null);
  const [nextSchedule, setNextSchedule] = useState(() => nextThursdaySchedule(Date.now()));
  useEffect(() => {
    const refresh = () => setNextSchedule(nextThursdaySchedule(Date.now()));
    const timer = window.setTimeout(
      refresh,
      Math.max(0, nextSchedule.opens_at * 1_000 - Date.now()),
    );
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [nextSchedule.opens_at]);
  const [adjustment, setAdjustment] = useState({
    poolId: '',
    revision: '',
    authorityRevision: '',
    direction: 'increase' as 'increase' | 'decrease',
    amount: '',
    reason: '',
  });
  const [confirmAdjustment, setConfirmAdjustment] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const period = thursday.data?.period ?? null;
  const scheduledPeriod =
    period && ['configured', 'open', 'settling'].includes(period.state) ? period : null;
  const schedule = scheduledPeriod ?? nextSchedule;
  const authorityPeriodRevision = thursday.data?.period?.revision ?? (thursday.data ? 'none' : '');
  const onlyRevisionChanged =
    config.data &&
    configBase &&
    JSON.stringify({ ...configBase, revision: config.data.revision }) ===
      JSON.stringify(config.data);
  const configDraft =
    config.data && configOverride && onlyRevisionChanged
      ? { ...configOverride, revision: config.data.revision }
      : config.data
        ? (configOverride ?? config.data)
        : null;
  const periodDraft = periodOverride?.values ?? draftForPeriod(period);
  const periodStale =
    periodOverride !== null &&
    (periodOverride.base?.id !== period?.id ||
      periodOverride.base?.revision !== period?.revision ||
      periodOverride.base?.state !== period?.state);
  const validUserLimit =
    /^\d+$/.test(periodDraft.per_user_limit) &&
    Number(periodDraft.per_user_limit) >= 1 &&
    Number(periodDraft.per_user_limit) <= 1000;
  const literature = periodDraft.literature.replaceAll('\r\n', '\n');
  const literatureError = isActivityLiterature(literature)
    ? null
    : t('admin.activities.period.literatureInvalid');
  const rates = [periodDraft.platform, periodDraft.welfare, periodDraft.next_pool].map(percentBP);
  const invalidPumps =
    rates.some((rate) => !Number.isFinite(rate)) ||
    rates.reduce((sum, rate) => sum + rate, 0) >= 10000;
  const configChanges =
    configDraft && configBase ? changedSettings(configBase, configDraft).length : 0;
  const configStale = Boolean(configOverride && configDraft?.revision !== config.data?.revision);
  const configDependency =
    configDraft?.master_enabled &&
    configDraft.thursday.enabled &&
    !(config.data?.master_enabled && config.data.thursday.enabled) &&
    !scheduledPeriod
      ? t('admin.activities.config.periodRequired')
      : null;
  const refreshConfig = async () => {
    await config.refetch({ throwOnError: true });
  };
  const refreshPeriod = async () => {
    await Promise.all([refreshConfig(), thursday.refetch({ throwOnError: true }), pools.refetch()]);
  };
  const saveConfig = useRetainedOperation(
    (input: ActivitiesConfig, key) =>
      patchActivitiesConfig(
        {
          expected_revision: input.revision,
          master_enabled: input.master_enabled,
          welfare: input.welfare,
          thursday: input.thursday,
          loan_enabled: input.loan_enabled,
          loan_tiers: input.loan_tiers,
          loan_a: input.loan_a,
          loan_b: input.loan_b,
        },
        key,
      ),
    refreshConfig,
  );
  const savePeriod = useRetainedOperation(
    (input: PeriodMutation, key) =>
      putThursdayNext(
        {
          expected_revision: input.expected_revision,
          period_key: input.period_key,
          opens_at: input.opens_at,
          literature: input.literature,
          entry: input.entry,
          per_user_limit: Number(input.per_user_limit),
          pumps_bp: {
            platform: percentBP(input.platform),
            welfare: percentBP(input.welfare),
            next_pool: percentBP(input.next_pool),
          },
        },
        key,
      ),
    refreshPeriod,
  );
  const resume = useRetainedOperation(
    (input: { id: string; revision: string }, key) => resumeThursday(input.id, input.revision, key),
    refreshPeriod,
  );
  const adjust = useRetainedOperation(
    (input: typeof adjustment, key) =>
      adjustPool(
        input.poolId,
        {
          direction: input.direction,
          amount: input.amount,
          reason: input.reason,
          expected_revision: input.revision,
          confirmation: input.direction === 'decrease' ? 'DECREASE' : '',
        },
        key,
      ),
    async () => {
      await Promise.all([pools.refetch({ throwOnError: true }), thursday.refetch()]);
    },
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => setNow(Date.now());

    const nextBoundary = [period?.opens_at, period?.closes_at].find(
      (stamp) => stamp !== undefined && stamp * 1_000 > now,
    );
    const timer = nextBoundary
      ? window.setTimeout(
          refresh,
          Math.min(2147483647, Math.max(1, nextBoundary * 1_000 - Date.now())),
        )
      : undefined;
    window.addEventListener('focus', refresh);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [now, period?.opens_at, period?.closes_at]);
  const naturalWindow =
    !!period && period.opens_at * 1_000 <= now && now < period.closes_at * 1_000;
  const periodLocked =
    period?.state === 'open' ||
    period?.state === 'settling' ||
    (period?.state === 'configured' && naturalWindow);
  const periodNeedsConfigRevision = period?.state !== 'configured';
  const periodAuthorityReady =
    thursday.data !== undefined &&
    !thursday.error &&
    !thursday.isFetching &&
    thursdayMutationRevision(config.data, period) !== null &&
    (!periodNeedsConfigRevision || (!config.error && !config.isFetching));
  const configBusy = waitingForResult(saveConfig) || !scopeReady;
  const periodBusy = waitingForResult(savePeriod);
  const adjustmentBusy = waitingForResult(adjust);
  const poolAuthorityBlocked = !scopeReady || Boolean(pools.error) || pools.isFetching;
  const selectedPool = pools.data?.data.find((pool) => pool.id === adjustment.poolId);
  const previewBalance =
    selectedPool && validPositiveAmount(adjustment.amount)
      ? loanMilli(selectedPool.balance) +
        (adjustment.direction === 'decrease' ? -1n : 1n) * loanMilli(adjustment.amount)
      : null;
  const poolStale =
    !!adjustment.poolId &&
    (!selectedPool ||
      selectedPool.state !== 'open' ||
      selectedPool.revision !== adjustment.revision);
  const closeRequested = () => {
    if (adjustment.amount || adjustment.reason || adjust.outcome === 'unknown')
      setConfirmDiscard(true);
    else closeAdjustment();
  };
  const adjustmentBlocked =
    poolAuthorityBlocked ||
    poolStale ||
    previewBalance === null ||
    previewBalance < 0n ||
    adjustmentBusy ||
    !validPositiveAmount(adjustment.amount) ||
    !adjustment.reason.trim();
  const currentPoolProtected =
    period?.current_pool_id === adjustment.poolId &&
    (period.state === 'open' ||
      period.state === 'settling' ||
      (period.state === 'configured' && naturalWindow));
  const currentPoolDecreaseBlocked = adjustment.direction === 'decrease' && currentPoolProtected;
  const editPeriod = (patch: Partial<PeriodDraft>) => {
    savePeriod.reset();
    const base = periodOverride ? periodOverride.base : period;
    const values = { ...periodDraft, ...patch };
    setPeriodOverride(
      JSON.stringify(values) === JSON.stringify(draftForPeriod(base)) ? null : { base, values },
    );
  };
  const reviewLatestPeriod = () => {
    if (!periodOverride) return;
    const original = draftForPeriod(periodOverride.base);
    const values = draftForPeriod(period);
    for (const key of Object.keys(original) as (keyof PeriodDraft)[]) {
      if (periodDraft[key] !== original[key]) values[key] = periodDraft[key];
    }
    setPeriodOverride({ base: period, values });
    savePeriod.reset();
  };
  const writePeriod = (input: PeriodMutation) =>
    savePeriod.mutate(input, { onSuccess: () => setPeriodOverride(null) });
  const submitPeriod = () => {
    const revision = thursdayMutationRevision(config.data, period);
    if (
      !periodAuthorityReady ||
      periodLocked ||
      periodStale ||
      periodBusy ||
      !validPositiveAmount(periodDraft.entry) ||
      !validUserLimit ||
      revision === null ||
      literatureError ||
      invalidPumps
    )
      return;
    const submittedSchedule = scheduledPeriod ?? nextThursdaySchedule(Date.now());
    if (!scheduledPeriod) setNextSchedule(submittedSchedule);
    writePeriod({
      ...periodDraft,
      entry: activityAmount(periodDraft.entry)!,
      literature,
      period_key: submittedSchedule.period_key,
      opens_at: submittedSchedule.opens_at,
      expected_revision: revision,
    });
  };
  const clearConfig = () => {
    setConfigOverride(null);
    setConfigBase(null);
  };
  const editConfig = (next: ActivitiesConfig) => {
    saveConfig.reset();
    const base = configBase ?? config.data;
    if (!base || JSON.stringify(next) === JSON.stringify(base)) {
      clearConfig();
      return;
    }
    setConfigBase(base);
    setConfigOverride(next);
  };
  const writeConfig = (input: ActivitiesConfig) =>
    saveConfig.mutate(input, { onSuccess: clearConfig });
  const reviewSettings = () => {
    if (!configBase || !configDraft || !config.data) return;
    const next = reviewConfig(configBase, configDraft, config.data);
    saveConfig.reset();
    setConfigBase(changedSettings(config.data, next).length ? config.data : null);
    setConfigOverride(changedSettings(config.data, next).length ? next : null);
  };
  const editAdjustment = (patch: Partial<typeof adjustment>) => {
    adjust.reset();
    setConfirmAdjustment(false);
    setAdjustment((current) => ({ ...current, ...patch }));
  };
  const closeAdjustment = () => {
    setConfirmDiscard(false);
    setConfirmAdjustment(false);
    setAdjustment({
      poolId: '',
      revision: '',
      authorityRevision: '',
      direction: 'increase',
      amount: '',
      reason: '',
    });
  };
  const submitAdjustment = (input: typeof adjustment) => {
    setConfirmAdjustment(false);
    adjust.mutate(input, { onSuccess: closeAdjustment });
  };
  const periodStateLabels: Record<Period['state'], string> = {
    configured: t('admin.activities.states.period.configured'),
    open: t('admin.activities.states.period.open'),
    settling: t('admin.activities.states.period.settling'),
    settled: t('admin.activities.states.period.settled'),
    configuration_error: t('admin.activities.states.period.configurationError'),
  };
  const poolTypeLabels: Record<Pool['pool_type'], string> = {
    welfare: t('admin.activities.states.poolType.welfare'),
    thursday: t('admin.activities.states.poolType.thursday'),
  };
  const poolStateLabels: Record<Pool['state'], string> = {
    open: t('admin.activities.states.pool.open'),
    closed: t('admin.activities.states.pool.closed'),
  };

  useEffect(() => {
    if (
      isUnauthorized(config.error) ||
      isUnauthorized(thursday.error) ||
      isUnauthorized(pools.error)
    ) {
      clearStationSession(client, 'admin');
    }
  }, [client, config.error, pools.error, thursday.error]);
  const commitPoolFilters = (nextType: '' | Pool['pool_type'], nextState: '' | Pool['state']) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextType) next.set('pool_type', nextType);
      else next.delete('pool_type');
      if (nextState) next.set('state', nextState);
      else next.delete('state');
      next.delete('page');
      next.set('page', '1');
      next.delete('page_size');
      next.set('page_size', String(poolPager.pageSize));
      return next;
    });
  };
  const authorityError = [sessionError, config.error, thursday.error, pools.error].find(
    (error) => isUnauthorized(error) || isForbidden(error),
  );
  if (authorityError) return <ErrorState error={authorityError} />;
  return (
    <div className="page activities-admin-page">
      <DraftLeaveGuard
        dirty={
          configChanges > 0 ||
          (periodOverride !== null &&
            JSON.stringify(periodOverride.values) !==
              JSON.stringify(draftForPeriod(periodOverride.base))) ||
          Boolean(adjustment.reason || adjustment.amount)
        }
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname &&
          (!adjustment.poolId || currentLocation.search === nextLocation.search)
        }
      />
      <PageHeader
        title={t('admin.activities.title')}
        actions={
          <div className="nb-actions">
            <ButtonLink size="sm" to="/activities/gacha">
              {t('admin.activities.gacha')}
            </ButtonLink>
            <ButtonLink size="sm" to="/limited-activities">
              {t('common.activities.limited')}
            </ButtonLink>
            <ButtonLink size="sm" to="/rewards">
              {text('发奖与兑换码', 'Rewards and codes')}
            </ButtonLink>
          </div>
        }
      />
      <nav className="activity-index" aria-label={text('跳到活动设置', 'Jump to an activity')}>
        <a href="#activity-settings">
          <strong>{text('开关与额度', 'Switches and limits')}</strong>
          {config.data && (
            <span>
              {configChanges > 0
                ? text('有修改待保存', 'Unsaved changes')
                : config.data.master_enabled
                  ? text('总开关已开', 'Master switch on')
                  : text('总开关已关', 'Master switch off')}
            </span>
          )}
        </a>
        <a href="#thursday">
          <strong>{text('星期四排期', 'Thursday schedule')}</strong>
          <span>
            {periodOverride
              ? text('有修改待保存', 'Unsaved changes')
              : period
                ? periodStateLabels[period.state]
                : thursday.data
                  ? text('待排期', 'Not scheduled')
                  : ''}
          </span>
        </a>
        <a href="#attendance">
          <strong>{t('admin.attendance.title')}</strong>
          <span>{text('期次和奖励', 'Dates and rewards')}</span>
        </a>
        <a href="#pools">
          <strong>{t('admin.activities.pools.title')}</strong>
          <span>{text('查看与调整余额', 'View and adjust balances')}</span>
        </a>
      </nav>
      <section
        id="activity-settings"
        className="nb-stack"
        tabIndex={-1}
        aria-label={t('admin.activities.config.title')}
      >
        {sessionError ? (
          <ErrorState error={sessionError} />
        ) : config.error ? (
          <ErrorState error={config.error} onRetry={() => void config.refetch()} />
        ) : null}
        {!sessionError && config.isPending && <LoadingState />}
        {configDraft && config.data && (
          <>
            <ActivitySettings
              config={configDraft}
              disabled={configBusy}
              onChange={editConfig}
              needsPeriod={Boolean(configDependency)}
              welfarePool={pools.data?.data.find(
                (p) => p.pool_type === 'welfare' && p.state === 'open',
              )}
            />
            {configBase && (
              <SettingsChanges
                base={configBase}
                current={config.data}
                draft={configDraft}
                onReview={reviewSettings}
                disabled={configBusy || !!config.error}
              />
            )}
            <ActivityFeedback
              operation={saveConfig}
              saved={text('活动设置已保存。', 'Activity settings saved.')}
              retry={() => {
                if (saveConfig.variables) writeConfig(saveConfig.variables);
              }}
            />
            <SaveBar
              dirtyCount={configChanges}
              busy={configBusy}
              scope={
                !validConfig(configDraft) ? (
                  text('请检查金额与比例', 'Check amounts and ratios')
                ) : configDependency ? (
                  <a href="#thursday">{text('先保存排期', 'Schedule first')}</a>
                ) : configStale ? (
                  text('请核对最新设置', 'Review the latest settings')
                ) : undefined
              }
              saveDisabled={
                configStale ||
                !validConfig(configDraft) ||
                Boolean(configDependency) ||
                Boolean(config.error)
              }
              onSave={() => writeConfig(normalizedConfig(configDraft))}
              onDiscard={() => {
                clearConfig();
                saveConfig.reset();
              }}
              saveLabel={t('admin.activities.config.save')}
              discardLabel={text('撤销修改', 'Discard changes')}
              dirtyLabel={(count) =>
                text(`活动设置有 ${count} 项更改`, `${count} activity settings changed`)
              }
            />
          </>
        )}
      </section>
      <section id="thursday" tabIndex={-1} aria-label={text('疯狂星期四', 'Thursday event')}>
        <Panel>
          <PanelHead
            title={text('疯狂星期四', 'Thursday event')}
            actions={
              <Button
                size="sm"
                disabled={!scopeReady || thursday.isFetching}
                onClick={() => void thursday.refetch()}
              >
                {t('common.refresh')}
              </Button>
            }
          />
          <PanelBody>
            <div className="nb-stack">
              {config.data && !(config.data.master_enabled && config.data.thursday.enabled) ? (
                <Note>
                  {text(
                    '当前不接受新投入。保存排期不会自动开启活动。',
                    'New entries are off. Scheduling does not turn them on.',
                  )}{' '}
                  <a href="#activity-settings">{text('检查开关', 'Check switches')}</a>
                </Note>
              ) : null}
              {sessionError ? (
                <ErrorState error={sessionError} />
              ) : thursday.isPending ? (
                <LoadingState />
              ) : thursday.error ? (
                <ErrorState error={thursday.error} onRetry={() => void thursday.refetch()} />
              ) : period ? (
                <>
                  <dl className="nb-facts nb-facts--inline">
                    <div>
                      <dt>{t('admin.activities.fields.state')}</dt>
                      <dd>
                        <StatusBadge
                          tone={
                            period.state === 'open'
                              ? 'ok'
                              : period.state === 'settling'
                                ? 'warn'
                                : period.state === 'configuration_error'
                                  ? 'bad'
                                  : 'neutral'
                          }
                        >
                          {periodStateLabels[period.state]}
                        </StatusBadge>
                      </dd>
                    </div>
                    <div>
                      <dt>{t('admin.activities.thursday.periodRevision')}</dt>
                      <dd>{period.period_key}</dd>
                    </div>
                    <div>
                      <dt>{t('admin.activities.period.windowBeijing')}</dt>
                      <dd>
                        {formatBeijingTime(period.opens_at)} — {formatBeijingTime(period.closes_at)}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('admin.activities.thursday.entryLimit')}</dt>
                      <dd>
                        <CreditNumber value={formatCredits(period.entry)} />{' '}
                        {t('admin.activities.units.credits')} /{' '}
                        {formatCount(period.per_user_limit).display}
                      </dd>
                    </div>
                    {period.literature && (
                      <div className="activity-literature">
                        <dt>{t('admin.activities.thursday.literature')}</dt>
                        <dd>{period.literature}</dd>
                      </div>
                    )}
                    {period.settlement ? (
                      <>
                        <div>
                          <dt>{t('admin.activities.thursday.processed')}</dt>
                          <dd>
                            {formatCount(period.settlement.processed_count).display} /{' '}
                            {formatCount(period.settlement.contribution_count).display}
                          </dd>
                        </div>
                        <div>
                          <dt>{t('admin.activities.thursday.payoutRollover')}</dt>
                          <dd>
                            <CreditNumber value={formatCredits(period.settlement.payout_total)} />{' '}
                            {t('admin.activities.units.credits')} /{' '}
                            <CreditNumber value={formatCredits(period.settlement.rollover)} />{' '}
                            {t('admin.activities.units.credits')}
                          </dd>
                        </div>
                      </>
                    ) : null}
                  </dl>
                  {period.state === 'settling' ? (
                    <div className="nb-actions">
                      <Button
                        variant="danger"
                        disabled={!scopeReady || waitingForResult(resume)}
                        onClick={() =>
                          setConfirmResume({ id: period.id, revision: period.revision })
                        }
                      >
                        {t('admin.activities.thursday.resume')}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <Note>
                  {t('admin.activities.thursday.emptyTitle')} ·{' '}
                  {t('admin.activities.thursday.emptyBody')}
                </Note>
              )}
              <ActivityFeedback
                operation={resume}
                retry={() => {
                  if (resume.variables) resume.mutate(resume.variables);
                }}
                saved={text('已继续结算。', 'Settlement resumed.')}
              />
              <div className="activities-thursday-schedule nb-stack">
                <h3>
                  {scheduledPeriod
                    ? t('admin.activities.period.updateTitle')
                    : t('admin.activities.period.createTitle')}
                </h3>
                {sessionError ? (
                  <ErrorState error={sessionError} />
                ) : !scopeReady ? (
                  <LoadingState />
                ) : (
                  <>
                    <p className="nb-small nb-muted">
                      {periodLocked
                        ? t('admin.activities.period.lockedHint')
                        : scheduledPeriod
                          ? t('admin.activities.period.configuredHint')
                          : t('admin.activities.period.scheduleHint')}
                    </p>
                    <Note>
                      {t('admin.activities.period.windowBeijing')} ·{' '}
                      <span className="activity-thursday-time">
                        <span>{formatBeijingTime(schedule.opens_at)}</span> —{' '}
                        <span>{formatBeijingTime(schedule.closes_at)}</span>
                      </span>
                    </Note>
                    <fieldset
                      className="nb-fieldset"
                      disabled={!periodAuthorityReady || periodLocked || periodBusy}
                    >
                      <Fields columns={2} legend={text('参与规则', 'Participation')}>
                        <Field
                          size="short"
                          label={t('admin.activities.period.entry')}
                          error={
                            periodDraft.entry && !validPositiveAmount(periodDraft.entry)
                              ? text(
                                  '请输入大于 0、不超过 9,000,000,000,000 的金额，最多三位小数。',
                                  'Enter a positive amount up to 9,000,000,000,000 with up to three decimal places.',
                                )
                              : undefined
                          }
                        >
                          {(props) => (
                            <Affix
                              {...props}
                              unit={t('admin.activities.units.credits')}
                              inputMode="decimal"
                              value={periodDraft.entry}
                              onChange={(event) => editPeriod({ entry: event.target.value })}
                            />
                          )}
                        </Field>
                        <Field
                          size="short"
                          label={t('admin.activities.period.perUserLimit')}
                          error={
                            validUserLimit
                              ? undefined
                              : text(
                                  '请输入 1 至 1000 的整数。',
                                  'Enter a whole number from 1 to 1000.',
                                )
                          }
                        >
                          {(props) => (
                            <Affix
                              {...props}
                              unit={text('次', 'times')}
                              type="number"
                              min="1"
                              max="1000"
                              value={periodDraft.per_user_limit}
                              onChange={(event) =>
                                editPeriod({ per_user_limit: event.target.value })
                              }
                            />
                          )}
                        </Field>
                      </Fields>
                      <Fields
                        className="activity-tiers"
                        legend={text('费用抽成', 'Fee allocation')}
                        hint={t('common.operations.management.feeHelp')}
                      >
                        <Field size="short" label={t('admin.activities.period.platformBp')}>
                          {(props) => (
                            <Affix
                              {...props}
                              unit="%"
                              inputMode="decimal"
                              value={periodDraft.platform}
                              onChange={(event) => editPeriod({ platform: event.target.value })}
                            />
                          )}
                        </Field>
                        <Field size="short" label={t('admin.activities.period.welfareBp')}>
                          {(props) => (
                            <Affix
                              {...props}
                              unit="%"
                              inputMode="decimal"
                              value={periodDraft.welfare}
                              onChange={(event) => editPeriod({ welfare: event.target.value })}
                            />
                          )}
                        </Field>
                        <Field size="short" label={t('admin.activities.period.nextPoolBp')}>
                          {(props) => (
                            <Affix
                              {...props}
                              unit="%"
                              inputMode="decimal"
                              value={periodDraft.next_pool}
                              onChange={(event) => editPeriod({ next_pool: event.target.value })}
                            />
                          )}
                        </Field>
                      </Fields>
                    </fieldset>
                    {!invalidPumps && (
                      <p className="activity-estimate">
                        {text('费用合计', 'Total fees')}{' '}
                        <b>{rates.reduce((sum, rate) => sum + rate, 0) / 100}%</b>
                        {' · '}
                        {text('扣除费用后剩余', 'After fees')}{' '}
                        <b>{(10000 - rates.reduce((sum, rate) => sum + rate, 0)) / 100}%</b>
                      </p>
                    )}
                    <Field
                      size="long"
                      label={t('admin.activities.period.literature')}
                      error={literatureError ?? undefined}
                    >
                      {(props) => (
                        <textarea
                          {...props}
                          rows={4}
                          disabled={!periodAuthorityReady || periodLocked || periodBusy}
                          aria-invalid={Boolean(literatureError)}
                          value={periodDraft.literature}
                          onChange={(event) => editPeriod({ literature: event.target.value })}
                        />
                      )}
                    </Field>
                    {invalidPumps && (
                      <Note tone="bad">
                        {text(
                          '每项百分比最多两位小数，合计须低于 100%。',
                          'Enter percentages with up to two decimal places and a total below 100%.',
                        )}
                      </Note>
                    )}
                    <ActivityFeedback
                      operation={savePeriod}
                      retry={() => {
                        if (savePeriod.variables) writePeriod(savePeriod.variables);
                      }}
                      saved={text(
                        '排期已保存。活动开关和其他设置没有改动。',
                        'Schedule saved. Activity switches and other settings are unchanged.',
                      )}
                    />
                    {periodStale && (
                      <Note tone="warn">
                        <p>
                          {text(
                            '服务端期次已更新。核对最新期次后可保留你改过的字段。',
                            'The period changed on the server. Review the latest period to keep the fields you edited.',
                          )}
                        </p>
                        <Button
                          variant="secondary"
                          disabled={!periodAuthorityReady || periodLocked || periodBusy}
                          onClick={reviewLatestPeriod}
                        >
                          {text('按最新期次核对', 'Review latest period')}
                        </Button>
                      </Note>
                    )}
                    {!validPositiveAmount(periodDraft.entry) && (
                      <p id="period-entry-hint" className="nb-small nb-muted">
                        {text(
                          '请填写大于 0 的参与金额后保存排期。',
                          'Enter an entry amount greater than 0 before scheduling.',
                        )}
                      </p>
                    )}
                    <FormActions>
                      <Button
                        variant="primary"
                        disabled={
                          !scopeReady ||
                          !periodAuthorityReady ||
                          periodLocked ||
                          periodStale ||
                          !validUserLimit ||
                          periodBusy ||
                          invalidPumps ||
                          Boolean(literatureError) ||
                          !validPositiveAmount(periodDraft.entry)
                        }
                        aria-describedby={
                          !validPositiveAmount(periodDraft.entry) ? 'period-entry-hint' : undefined
                        }
                        onClick={submitPeriod}
                      >
                        {text('保存并排期', 'Save and schedule')}
                      </Button>
                      {periodOverride ? (
                        <Button
                          variant="secondary"
                          disabled={!scopeReady || periodBusy}
                          onClick={() => {
                            setPeriodOverride(null);
                            savePeriod.reset();
                          }}
                        >
                          {t('common.cancel')}
                        </Button>
                      ) : null}
                    </FormActions>
                  </>
                )}
              </div>
            </div>
          </PanelBody>
        </Panel>
      </section>
      <AttendanceManagement
        key={account}
        account={account}
        enabled={scopeReady}
        masterEnabled={config.data?.master_enabled}
      />
      <section id="pools" tabIndex={-1} aria-label={t('admin.activities.pools.title')}>
        <Panel>
          {!adjustment.poolId && (
            <ActivityFeedback
              operation={adjust}
              retry={() => {
                if (adjust.variables) submitAdjustment(adjust.variables);
              }}
              saved={text('奖池余额已调整。', 'Pool balance adjusted.')}
            />
          )}
          <PanelHead title={t('admin.activities.pools.title')} />
          <PanelBody>
            <FilterBar
              query={pools}
              activeCount={Number(Boolean(poolType)) + Number(Boolean(poolState))}

              search={
                <>
                  <Field size="short" label={t('admin.activities.pools.filterType')}>
                    {(props) => (
                      <select
                        {...props}
                        value={poolType}
                        disabled={!scopeReady}
                        onChange={(event) =>
                          commitPoolFilters(event.target.value as '' | Pool['pool_type'], poolState)
                        }
                      >
                        <option value="">{t('admin.activities.pools.allTypes')}</option>
                        <option value="welfare">{poolTypeLabels.welfare}</option>
                        <option value="thursday">{poolTypeLabels.thursday}</option>
                      </select>
                    )}
                  </Field>
                  <Field size="short" label={t('admin.activities.pools.filterState')}>
                    {(props) => (
                      <select
                        {...props}
                        value={poolState}
                        disabled={!scopeReady}
                        onChange={(event) =>
                          commitPoolFilters(poolType, event.target.value as '' | Pool['state'])
                        }
                      >
                        <option value="">{t('admin.activities.pools.allStates')}</option>
                        <option value="open">{poolStateLabels.open}</option>
                        <option value="closed">{poolStateLabels.closed}</option>
                      </select>
                    )}
                  </Field>
                  {poolType || poolState ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={!scopeReady}
                      onClick={() => commitPoolFilters('', '')}
                    >
                      {t('common.resetFilter')}
                    </Button>
                  ) : null}
                </>
              }
            />
            {sessionError ? (
              <ErrorState error={sessionError} />
            ) : pools.isPending ? (
              <LoadingState />
            ) : pools.error ? (
              <ErrorState error={pools.error} onRetry={() => void pools.refetch()} />
            ) : pools.data.data.length === 0 ? (
              <EmptyState
                title={t('admin.activities.pools.emptyTitle')}
                body={t('admin.activities.pools.emptyBody')}
              />
            ) : (
              <div aria-busy={pools.isFetching}>
                {pools.isFetching ? <LoadingState /> : null}
                <DataTable
                  dense
                  caption={t('admin.activities.pools.title')}
                  rows={pools.data.data}
                  rowKey={(pool) => pool.id}
                  selectedKey={adjustment.poolId}
                  columns={[
                    {
                      key: 'pool',
                      header: t('admin.activities.pools.typeState'),
                      cell: 'title',
                      render: (pool) => (
                        <div className="nb-actions">
                          <strong>{poolTypeLabels[pool.pool_type]}</strong>{' '}
                          <StatusBadge tone={pool.state === 'open' ? 'ok' : 'neutral'}>
                            {poolStateLabels[pool.state]}
                          </StatusBadge>
                        </div>
                      ),
                    },
                    {
                      key: 'period',
                      header: t('admin.activities.pools.period'),
                      mobileLabel: t('admin.activities.pools.period'),
                      cell: 'meta',
                      render: (pool) => (
                        <span title={pool.period_id ?? undefined}>
                          {pool.period_date ??
                            t(
                              pool.pool_type === 'welfare'
                                ? 'admin.activities.pools.singleton'
                                : 'admin.activities.pools.unboundPeriod',
                            )}
                        </span>
                      ),
                    },
                    {
                      key: 'balance',
                      header: t('admin.activities.pools.balance'),
                      mobileLabel: t('admin.activities.pools.balance'),
                      cell: 'meta',
                      align: 'num',
                      render: (pool) => (
                        <>
                          <CreditNumber value={formatCredits(pool.balance)} />{' '}
                          {t('admin.activities.units.credits')}
                        </>
                      ),
                    },
                    {
                      key: 'action',
                      header: t('admin.activities.pools.adjust'),
                      cell: 'action',
                      align: 'action',
                      render: (pool) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={
                            !scopeReady ||
                            pool.state !== 'open' ||
                            pools.isFetching ||
                            adjustmentBusy
                          }
                          onClick={() => {
                            adjust.reset();
                            setConfirmAdjustment(false);
                            setAdjustment({
                              poolId: pool.id,
                              revision: pool.revision,
                              authorityRevision: authorityPeriodRevision,
                              direction: 'increase',
                              amount: '',
                              reason: '',
                            });
                          }}
                        >
                          {t('admin.activities.pools.select')}
                        </Button>
                      ),
                    },
                  ]}
                />
              </div>
            )}
            {scopeReady && !sessionError && !pools.error && pools.data ? (
              <PagePagination
                metadata={pools.data.pagination}
                requestedPage={poolPager.page}
                busy={pools.isFetching}
                onPageChange={poolPager.setPage}
                onPageSizeChange={poolPager.setPageSize}
              />
            ) : null}
          </PanelBody>
        </Panel>
      </section>
      {scopeReady && adjustment.poolId ? (
        <Sheet
          open
          busy={adjust.isPending}
          closeLabel={t('common.close')}
          onClose={closeRequested}
          title={`${t('admin.activities.adjustment.title')}${selectedPool ? ` · ${poolTypeLabels[selectedPool.pool_type]}` : ''}`}
          description={t('admin.activities.adjustment.selected')}
        >
          <div className="nb-stack">
            {selectedPool ? (
              <p className="activity-estimate">
                {selectedPool.period_date ??
                  t(
                    selectedPool.pool_type === 'welfare'
                      ? 'admin.activities.pools.singleton'
                      : 'admin.activities.pools.unboundPeriod',
                  )}
                {' · '}
                {t('admin.activities.pools.balance')}{' '}
                <Amount value={loanMilli(selectedPool.balance)} />
              </p>
            ) : null}
            {currentPoolProtected ? (
              <Note tone="warn">{t('admin.activities.adjustment.decreaseBlocked')}</Note>
            ) : null}
            <Fields columns={2}>
              <Field size="short" label={t('admin.activities.adjustment.direction')}>
                {(props) => (
                  <select
                    {...props}
                    value={adjustment.direction}
                    disabled={adjustmentBusy}
                    onChange={(event) =>
                      editAdjustment({
                        direction: event.target.value as typeof adjustment.direction,
                      })
                    }
                  >
                    <option value="increase">{t('admin.activities.adjustment.increase')}</option>
                    <option value="decrease" disabled={currentPoolProtected}>
                      {t('admin.activities.adjustment.decrease')}
                    </option>
                  </select>
                )}
              </Field>
              <Field
                size="short"
                label={t('admin.activities.adjustment.amount')}
                error={
                  previewBalance !== null && previewBalance < 0n
                    ? text('扣减不能超过奖池余额。', 'The decrease exceeds the pool balance.')
                    : adjustment.amount && previewBalance === null
                      ? text(
                          '请输入大于 0、不超过 9,000,000,000,000 的金额，最多三位小数。',
                          'Enter a positive amount up to 9,000,000,000,000 with up to three decimal places.',
                        )
                      : undefined
                }
              >
                {(props) => (
                  <Affix
                    {...props}
                    unit={t('admin.activities.units.credits')}
                    value={adjustment.amount}
                    inputMode="decimal"
                    disabled={adjustmentBusy}
                    onChange={(event) => editAdjustment({ amount: event.target.value })}
                  />
                )}
              </Field>
              <Field span size="long" label={t('admin.activities.adjustment.reason')}>
                {(props) => (
                  <input
                    {...props}
                    value={adjustment.reason}
                    maxLength={1024}
                    disabled={adjustmentBusy}
                    onChange={(event) => editAdjustment({ reason: event.target.value })}
                  />
                )}
              </Field>
            </Fields>
            {pools.error && <ErrorState error={pools.error} onRetry={() => void pools.refetch()} />}
            {poolStale && !adjustmentBusy && !pools.error && (
              <Note tone="warn">
                {selectedPool?.state === 'open'
                  ? text(
                      '奖池余额有变化。请核对上方余额和本次金额。',
                      'The pool changed. Check the new balance and your adjustment.',
                    )
                  : text(
                      '奖池已关闭或已离开当前列表，请重新选择。',
                      'This pool is closed or no longer on the current page. Select it again.',
                    )}{' '}
                {selectedPool?.state === 'open' && (
                  <Button
                    type="button"
                    variant="link"
                    onClick={() =>
                      editAdjustment({
                        revision: selectedPool.revision,
                        authorityRevision: authorityPeriodRevision,
                      })
                    }
                  >
                    {text('按最新余额核对', 'Use the latest balance')}
                  </Button>
                )}
              </Note>
            )}
            {selectedPool && previewBalance !== null && (
              <p className="activity-estimate">
                {text('调整后余额', 'Balance after adjustment')} <Amount value={previewBalance} />
              </p>
            )}
            <ActivityFeedback
              operation={adjust}
              retry={() => {
                if (adjust.variables) submitAdjustment(adjust.variables);
              }}
              saved={text('奖池余额已调整。', 'Pool balance adjusted.')}
            />
            <FormActions>
              <Button
                variant={adjustment.direction === 'decrease' ? 'danger' : 'primary'}
                disabled={adjustmentBlocked || currentPoolDecreaseBlocked}
                onClick={() => {
                  setAdjustment({ ...adjustment, authorityRevision: authorityPeriodRevision });
                  setConfirmAdjustment(true);
                }}
              >
                {t('admin.activities.adjustment.apply')}
              </Button>
              <Button variant="secondary" disabled={adjust.isPending} onClick={closeRequested}>
                {t('admin.activities.adjustment.cancel')}
              </Button>
            </FormActions>
          </div>
        </Sheet>
      ) : null}
      {confirmDiscard && (
        <ConfirmDialog
          open
          title={text('放弃本次调整？', 'Discard this adjustment?')}
          description={
            adjust.outcome === 'unknown'
              ? text(
                  '上次提交的结果还不确定。退出不会撤销这笔调整，请先核对，避免重复操作。',
                  'The last request may have taken effect. Leaving will not reverse it. Check the result before trying again.',
                )
              : text('金额和原因将被清空。', 'The amount and reason will be cleared.')
          }
          danger
          confirmLabel={text('放弃调整', 'Discard')}
          onConfirm={() => {
            closeAdjustment();
            adjust.reset();
          }}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}

      {confirmResume && period && (
        <ConfirmDialog
          open
          danger
          title={text('恢复星期四活动结算？', 'Resume Thursday settlement?')}
          description={text(
            `将为期次 ${period.period_key} 继续执行结算。`,
            `Settlement will resume for ${period.period_key}.`,
          )}
          confirmLabel={text('恢复结算', 'Resume settlement')}
          cancelLabel={t('common.cancel')}
          confirmDisabled={
            period.id !== confirmResume.id ||
            period.revision !== confirmResume.revision ||
            period.state !== 'settling' ||
            thursday.isFetching
          }
          onCancel={() => setConfirmResume(null)}
          onConfirm={() => {
            setConfirmResume(null);
            resume.mutate(confirmResume);
          }}
        />
      )}
      {confirmAdjustment ? (
        <ConfirmDialog
          open
          danger={adjustment.direction === 'decrease'}
          title={t('admin.activities.adjustment.confirmTitle')}
          description={t(
            adjustment.direction === 'decrease'
              ? 'admin.activities.adjustment.confirmDecrease'
              : 'admin.activities.adjustment.confirmIncrease',
            {
              amount: formatAmount(loanMilli(adjustment.amount)),
              reason: adjustment.reason,
              pool: selectedPool
                ? [poolTypeLabels[selectedPool.pool_type], selectedPool.period_date]
                    .filter(Boolean)
                    .join(' · ')
                : '',
            },
          )}
          confirmLabel={t('admin.activities.adjustment.apply')}
          confirmDisabled={
            adjustmentBlocked ||
            currentPoolDecreaseBlocked ||
            adjustment.authorityRevision !== authorityPeriodRevision
          }
          onCancel={() => setConfirmAdjustment(false)}
          onConfirm={() =>
            submitAdjustment({ ...adjustment, amount: activityAmount(adjustment.amount)! })
          }
        >
          {selectedPool && previewBalance !== null && (
            <p>
              {t('admin.activities.pools.balance')}{' '}
              <Amount value={loanMilli(selectedPool.balance)} /> → <Amount value={previewBalance} />
            </p>
          )}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function waitingForResult(op: { isPending: boolean; outcome: string }) {
  return op.isPending || op.outcome === 'unknown' || op.outcome === 'refresh-failed';
}

export function ActivitiesPage() {
  const session = useAdminSession();
  const account = session.data?.admin.username;
  const scopeReady = Boolean(account) && !session.error;
  return (
    <ActivitiesPageContent
      key={account ?? 'anonymous'}
      account={account ?? ''}
      scopeReady={scopeReady}
      sessionError={session.error}
    />
  );
}
