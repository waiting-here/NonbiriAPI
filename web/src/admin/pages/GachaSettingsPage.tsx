import { useEffect, useRef, useState } from 'react';
import { ConfiguredArtworkPolicy } from '@shared/artwork/policy';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Button, Note, Tabs } from '@shared/components/ui';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useSearchState } from '@shared/operations/useSearchState';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAdminSession } from '../data';
import { getGachaConfiguration, saveGachaConfiguration } from '../../user/activities/gacha/api';
import type { AdminInput, Configuration, Pool } from '../../user/activities/gacha/types';
import {
  newPool,
  serverNow,
  unfiltered,
  type Copy,
  type Draft,
} from '../features/gacha/configuration';
import { PoolDirectory, type Removal } from '../features/gacha/PoolDirectory';
import { PoolEditor } from '../features/gacha/PoolEditor';
import { SettingsForm } from '../features/gacha/SettingsForm';
import './gacha-settings.css';
import { GachaPoolStatistics } from '../features/gacha/GachaPoolStatistics';
import { GachaShopStatistics } from '../features/gacha/GachaShopStatistics';

export function GachaSettingsPage() {
  const session = useAdminSession();
  const { i18n, t: ui } = useTranslation();
  const t: Copy = (zh, en) => (i18n.language.startsWith('en') ? en : zh);
  return (
    <div className="page gacha-admin-page">
      <PageHeader
        title={t('真·抽卡模拟器', 'The Gacha Simulator')}
        description={ui('admin.gachaStats.pageDescription')}
        back={<Link to="/activities">{t('返回活动与共享池', 'Back to activities')}</Link>}
      />
      {session.error && <ErrorState error={session.error} />}
      {!session.data && !session.error && <LoadingState />}

      {session.data && !session.error && (
        <ConfiguredArtworkPolicy path="/admin/api/config">
          <GachaSettingsContent
            key={session.data.admin.username}
            account={session.data.admin.username}
            t={t}
          />
        </ConfiguredArtworkPolicy>
      )}
    </div>
  );
}

function GachaSettingsContent({ account, t }: { account: string; t: Copy }) {
  const { t: ui } = useTranslation();
  const client = useQueryClient();
  const queryKey = ['admin', 'gacha', 'configuration', account] as const;
  const [params, setParams] = useSearchState();
  const requestedSection = params.get('gacha_view');
  const section =
    requestedSection &&
    ['settings', 'presets', 'statistics', 'shop-statistics'].includes(requestedSection)
      ? requestedSection
      : 'pools';
  const needsConfig = section !== 'statistics' && section !== 'shop-statistics';
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getGachaConfiguration(signal),
    enabled: needsConfig,
    retry: false,
  });
  const setSection = (value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value === 'pools') next.delete('gacha_view');
      else next.set('gacha_view', value);
      return next;
    });

  const [locate, setLocate] = useState<string>();
  useEffect(() => {
    if (section !== 'pools' || !locate) return;
    const row = document.getElementById('gacha-record-' + locate);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'center' });
  }, [locate, section]);
  const [poolFilters, setPoolFilters] = useState(unfiltered);
  const [presetFilters, setPresetFilters] = useState(unfiltered);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [remove, setRemove] = useState<Removal | null>(null);
  const [settingsSave, setSettingsSave] = useState(0);
  const notice = useRef<HTMLDivElement>(null);
  const mutation = useRetainedOperation<AdminInput, Configuration>(
    async (input, key, context) => {
      const result = await saveGachaConfiguration(input, key, context.signal);
      // The POST, including an idempotent replay, returns a fresh full
      // configuration. Do not let a previous GET overwrite that snapshot.
      await context.commit(() => client.cancelQueries({ queryKey, exact: true }));
      context.commit(() => client.setQueryData(queryKey, result));
      return result;
    },
    (input, error, context) => {
      context.assertCurrent();
      if (error) return client.invalidateQueries({ queryKey, exact: true });
      if (input.kind === 'pool' || input.kind === 'delete_pool')
        return client.invalidateQueries({ queryKey: ['admin', 'gacha', 'statistics', account] });
    },
    ['admin', 'gacha'],
  );
  const unknown = mutation.outcome === 'unknown';
  const busy = mutation.isPending || unknown;
  const save = (input: AdminInput) =>
    mutation.mutate(input, {
      onSuccess: () => {
        setRemove(null);
        if (input.kind === 'settings') setSettingsSave((n) => n + 1);
        if (input.kind === 'preset' && draft && !draft.preset) {
          if (draft.pool.revision === 0) {
            const { starts_at, ends_at, published, paused } = draft.pool;
            setDraft({ pool: { ...input.preset.pool, starts_at, ends_at, published, paused } });
          }
        } else setDraft(null);
      },
    });
  useEffect(() => {
    if (
      !mutation.isPending &&
      !draft &&
      !remove &&
      (mutation.isError || (mutation.isSuccess && section === 'settings'))
    )
      notice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [mutation.isPending, mutation.isSuccess, mutation.isError, draft, remove, section]);
  function showStats(pool: Pool) {
    setParams((next) => {
      next.set('gacha_view', 'statistics');
      next.set('stats_pool', pool.id);
      next.set('stats_pool_q', pool.id);
      for (const key of ['stats_pools_page', 'stats_cards_page', 'stats_card_q']) next.delete(key);
      return next;
    });
  }
  const clearFeedback = () => {
    if (!busy && (mutation.isSuccess || mutation.isError)) mutation.reset();
  };
  const open = (value: Draft) => {
    mutation.reset();
    setLocate(undefined);
    setDraft(value);
  };
  const copy = (pool?: Pool) => {
    if (query.data) open({ pool: newPool(serverNow(query.data, query.dataUpdatedAt), pool) });
  };
  const saved = mutation.variables;
  const feedback = mutation.isPending ? (
    <p role="status">{t('正在保存…', 'Saving…')}</p>
  ) : mutation.isError || mutation.isSuccess ? (
    <div className="gacha-admin-feedback" ref={notice}>
      {unknown ? (
        <Note
          tone="warn"
          action={
            !remove && (
              <Button onClick={() => saved && save(saved)}>{t('重试保存', 'Retry save')}</Button>
            )
          }
        >
          {t(
            '还未收到保存结果。重试会核实原操作，不会再创建一份。',
            'The result is unknown. Retrying checks the original operation without creating a duplicate.',
          )}
        </Note>
      ) : (
        mutation.error && <ErrorState error={mutation.error} />
      )}
      {mutation.isSuccess && (
        <Note
          tone="ok"
          action={
            <Button size="sm" variant="ghost" onClick={mutation.reset}>
              {t('知道了', 'Dismiss')}
            </Button>
          }
        >
          {saved?.kind === 'preset'
            ? t('模板已保存，奖池未改动。', 'Template saved. The pool is unchanged.')
            : saved?.kind === 'delete_pool'
              ? t('草稿已删除。', 'Draft deleted.')
              : saved?.kind === 'delete_preset'
                ? t('自建模板已删除。', 'Custom template deleted.')
                : saved?.kind === 'pool'
                  ? saved.pool.name +
                    ' · ' +
                    (saved.pool.published
                      ? t('奖池已更新', 'Pool updated')
                      : t('草稿已保存', 'Draft saved'))
                  : t('设置已保存。', 'Settings saved.')}
          {saved?.kind === 'pool' && (
            <Button
              size="sm"
              variant="link"
              onClick={() => {
                mutation.reset();
                setPoolFilters(unfiltered);
                setLocate(saved.pool.id);
                setSection('pools');
              }}
            >
              {t('查看该奖池', 'View this pool')}
            </Button>
          )}
        </Note>
      )}
    </div>
  ) : null;
  return (
    <Tabs
      label={t('抽卡管理', 'Gacha management')}
      value={section}
      onChange={(next) => {
        if (!busy) mutation.reset();
        setLocate(undefined);
        setSection(next);
      }}
      tabs={[
        { value: 'pools', label: t('限定奖池', 'Limited pools') },
        { value: 'settings', label: t('规则与商店', 'Rules and shop') },
        { value: 'presets', label: t('配置模板', 'Templates') },
        { value: 'statistics', label: ui('admin.gachaStats.tab') },
        { value: 'shop-statistics', label: ui('admin.gachaShopStats.tab') },
      ]}
    >
      {needsConfig && query.isPending && <LoadingState />}
      {needsConfig && query.error && (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      )}
      {!draft && !remove && section !== 'settings' && !mutation.isSuccess && feedback}
      {section === 'statistics' && <GachaPoolStatistics accountKey={account} />}
      {section === 'shop-statistics' && <GachaShopStatistics accountKey={account} />}
      {section === 'settings' && query.data && (
        <SettingsForm
          key={settingsSave}
          clearFeedback={clearFeedback}
          config={query.data}
          busy={busy}
          save={save}
          feedback={feedback}
          t={t}
        />
      )}
      {(section === 'pools' || section === 'presets') && query.data && (
        <PoolDirectory
          presets={section === 'presets'}
          config={query.data}
          received={query.dataUpdatedAt}
          filters={section === 'presets' ? presetFilters : poolFilters}
          onChange={section === 'presets' ? setPresetFilters : setPoolFilters}
          busy={busy}
          open={open}
          copy={copy}
          remove={(value) => {
            mutation.reset();
            setRemove(value);
          }}
          switchTo={setSection}
          statistics={showStats}
          t={t}
        />
      )}
      {!draft && !remove && section !== 'settings' && mutation.isSuccess && (
        <div className="gacha-admin-receipt">{feedback}</div>
      )}
      {remove && query.data && (
        <ConfirmDialog
          open
          danger
          busy={mutation.isPending}
          title={t('确认删除', 'Confirm deletion') + ' · ' + remove.name}
          description={
            remove.kind === 'delete_pool'
              ? t(
                  '只可删除从未发布、且没有抽取记录的草稿。',
                  'Only never-published drafts without draw records can be removed.',
                )
              : t(
                  '删除自建模板后，已按此模板创建的奖池继续使用保存的配置。',
                  'Pools created from this template keep their saved configuration.',
                )
          }
          confirmLabel={unknown ? t('重试删除', 'Retry deletion') : t('删除', 'Delete')}
          onCancel={() => {
            setRemove(null);
            if (!busy) mutation.reset();
          }}
          onConfirm={() =>
            save({ kind: remove.kind, delete_id: remove.id, expected_revision: remove.revision })
          }
        >
          {feedback}
        </ConfirmDialog>
      )}
      {draft && query.data && (
        <PoolEditor
          key={draft.preset?.id ?? draft.pool.id}
          draft={draft}
          config={query.data}
          received={query.dataUpdatedAt}
          busy={busy}
          save={save}
          fork={copy}
          unknown={unknown}
          clearFeedback={clearFeedback}
          close={() => {
            setDraft(null);
            if (!busy) mutation.reset();
          }}
          feedback={feedback}
          t={t}
        />
      )}
    </Tabs>
  );
}
