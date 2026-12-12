import { WhaleFields, WhaleValue } from '../features/games/WhaleFields';
import { Review, type ReviewLine } from '../features/games/Review';
import { adminEconomyKeys, getGamesConfig } from '../features/operations/economy';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Amount } from '@shared/components/Amount';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import {
  Button,
  Fold,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  SaveBar,
  Toggle,
} from '@shared/components/ui';
import { useOptionalToast } from '@shared/components/Toast';
import { useRetainedOperation } from '../features/operations/useRetainedOperation';
import { useGameAdminText } from '../features/games/copy';
import {
  displayValue,
  economyProblem,
  exchangePreview,
  getWhaleConfig,
  patchWhaleConfig,
  readField,
  whaleQueryKey,
  type WhaleConfig,
  type WhalePatch,
} from '../features/games/whaleConfig';
import './whaleHaven.css';

type SwitchKey = 'enabled' | 'exchange_enabled';
interface Draft {
  base: WhaleConfig;
  switches: Partial<Record<SwitchKey, boolean>>;
  inputs: Record<string, string>;
}

function Preview({ values }: { values: Record<string, number> }) {
  const t = useGameAdminText();
  const { gross, cuts, net, grossBP, bestReturnPct } = exchangePreview(values);
  const unit = t('通用积分', 'general credits');
  const amounts = [
    [t('兑换毛额', 'Gross'), gross],
    [t('平台', 'Platform'), cuts[0]],
    [t('低保池', 'Welfare pool'), cuts[1]],
    [t('星期四池', 'Thursday pool'), cuts[2]],
    [t('净到账', 'Net credit'), net],
  ] as const;
  return (
    <Panel>
      <PanelHead
        title={t('每手到账与长期回报', 'Per-lot and long-run returns')}
        description={t(
          '按当前表单计算，每手分别向下取整三项抽成。',
          'Uses the values in this form. Each pool cut is rounded down separately per lot.',
        )}
      />
      <PanelBody>
        <dl className="whale-admin-metrics">
          <div>
            <dt>{t('每手小鲸币', 'Pearls per lot')}</dt>
            <dd>{values.lot_pearls.toLocaleString()}</dd>
          </div>
          {amounts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <Amount value={String(value)} unit={unit} />
              </dd>
            </div>
          ))}
          <div>
            <dt>{t('最高可达毛转化率', 'Attainable gross conversion')}</dt>
            <dd>{displayValue(grossBP, 'percent')}%</dd>
          </div>
          <div>
            <dt>{t('主粮最佳净回报率', 'Best net return on feed')}</dt>
            <dd>{bestReturnPct.toLocaleString(undefined, { maximumFractionDigits: 4 })}%</dd>
          </div>
        </dl>
        <p className="nb-muted nb-small">
          {t(
            '主粮按售价、产币量和实际可达到的养成加成比较。净回报含本金，按长期整手续兑估算，未计客鲸工资。',
            'Compares staple feed prices and pearl yields with attainable growth bonuses. Net return includes the initial cost and assumes repeated full-lot exchange without guest wages.',
          )}
        </p>
      </PanelBody>
    </Panel>
  );
}

export function WhaleEditor({
  authority,
  refetch,
  master,
}: {
  authority: WhaleConfig;
  refetch: () => Promise<unknown>;
  master?: boolean;
}) {
  const t = useGameAdminText();
  const toast = useOptionalToast();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const base = draft?.base ?? authority;
  const values = { ...base.values };
  const invalid = new Set<string>();
  const patch: WhalePatch = { expected_revision: base.revision };
  const edits: Record<string, number> = {};
  const changed = new Set<string>();
  for (const field of base.fields) {
    const input = draft?.inputs[field.key];
    if (input === undefined) continue;
    const parsed = readField(input, field);
    if (parsed === null) {
      invalid.add(field.key);
      changed.add(field.key);
    } else if (parsed !== base.values[field.key]) {
      edits[field.key] = parsed;
      values[field.key] = parsed;
      changed.add(field.key);
    }
  }
  for (const key of ['enabled', 'exchange_enabled'] as const) {
    const next = draft?.switches[key];
    if (next !== undefined && next !== base[key]) {
      patch[key] = next;
      changed.add(key);
    }
  }
  if (Object.keys(edits).length) patch.values = edits;
  const problem = economyProblem(values);
  const stale = base.revision !== authority.revision;
  const save = useRetainedOperation<WhalePatch, WhaleConfig>(
    (input, key, context) => patchWhaleConfig(input, key, context.signal),
    (_input, error) => (error ? refetch() : undefined),
    whaleQueryKey,
  );
  const uncertain = save.outcome === 'unknown';
  const busy = save.isPending || uncertain;
  const [review, setReview] = useState(false);
  const discard = () => {
    setDraft(null);
    setReview(false);
    save.reset();
  };
  const submit = (input: WhalePatch = patch) => {
    if (save.isPending || (!uncertain && (stale || !changed.size || invalid.size || problem)))
      return;
    void save
      .mutateAsync(input)
      .then((result) => {
        client.setQueryData<WhaleConfig>(whaleQueryKey, (live) =>
          live && BigInt(live.revision) > BigInt(result.revision) ? live : result,
        );
        setDraft(null);
        setReview(false);
        toast?.push({
          message: t('已保存鲸鱼湾小筑设置。', 'Whale Haven settings saved.'),
          tone: 'success',
        });
      })
      .catch(() => undefined);
  };
  const start = (): Draft => ({ base: authority, switches: {}, inputs: {} });
  const editSwitch = (key: SwitchKey, checked: boolean) => {
    save.reset();
    setDraft((prev) => {
      const current = prev ?? start();
      return { ...current, switches: { ...current.switches, [key]: checked } };
    });
  };
  const editInput = (key: string, value: string) => {
    save.reset();
    setDraft((prev) => {
      const current = prev ?? start();
      return { ...current, inputs: { ...current.inputs, [key]: value } };
    });
  };
  // A semantically reverted form follows later server revisions just like a fresh form.
  if (draft && !changed.size && stale) setDraft(null);
  const lines: ReviewLine[] = [];
  for (const key of ['enabled', 'exchange_enabled'] as const) {
    if (!changed.has(key)) continue;
    const state = (on: boolean) => (on ? t('开启', 'On') : t('关闭', 'Off'));
    lines.push({
      path: key,
      label:
        key === 'enabled'
          ? t('开放鲸鱼湾小筑', 'Open Whale Haven')
          : t('开放小鲸币兑换', 'Allow pearl exchange'),
      before: state(base[key]),
      after: state(!!draft?.switches[key]),
      latest: state(authority[key]),
      conflict: false,
    });
  }
  for (const field of base.fields) {
    const k = field.key;
    if (!changed.has(k)) continue;
    const live = authority.values[k];
    lines.push({
      path: k,
      label: t(field.zh, field.en),
      before: <WhaleValue field={field} value={base.values[k]} />,
      after: invalid.has(k) ? (
        draft?.inputs[k] || t('留空', 'Empty')
      ) : (
        <WhaleValue field={field} value={edits[k]} />
      ),
      latest: <WhaleValue field={field} value={live} />,
      conflict: live !== base.values[k] && live !== edits[k],
    });
  }
  const merge = (mine: boolean) => {
    if (!draft || busy) return;
    const next = start();
    for (const line of lines) {
      if (line.conflict && !mine) continue;
      const path = line.path;
      if (path === 'enabled' || path === 'exchange_enabled')
        next.switches[path] = draft.switches[path];
      else next.inputs[path] = draft.inputs[path];
    }
    save.reset();
    setDraft(next);
    setReview(true);
  };
  const open = draft?.switches.enabled ?? base.enabled;
  const exchange = draft?.switches.exchange_enabled ?? base.exchange_enabled;
  const revealChanges = () => {
    setReview(true);
    requestAnimationFrame(() =>
      document.getElementById('whale-review')?.scrollIntoView?.({ block: 'center' }),
    );
  };
  const { net } = exchangePreview(values);
  return (
    <>
      <DraftLeaveGuard dirty={changed.size > 0 || busy} />
      <Panel>
        <PanelBody>
          <div className="whale-switches">
            <Toggle
              label={t('开放鲸鱼湾小筑', 'Open Whale Haven')}
              checked={open}
              disabled={busy}
              onChange={(enabled) => editSwitch('enabled', enabled)}
              description={
                master === false
                  ? t(
                      '游戏总开关已关，小筑暂不开放。',
                      'The games master switch is off. Whale Haven is paused.',
                    )
                  : t('同时受游戏总开关控制。', 'Also requires the games master switch.')
              }
            />
            <Toggle
              label={t('开放小鲸币兑换', 'Allow pearl exchange')}
              checked={exchange}
              disabled={busy}
              onChange={(enabled) => editSwitch('exchange_enabled', enabled)}
              description={t(
                '小筑关闭期间暂停兑换。',
                'Exchange pauses while Whale Haven is closed.',
              )}
            />
          </div>
        </PanelBody>
      </Panel>
      {invalid.size || problem ? (
        <Note tone="bad">
          {problem
            ? t(...problem)
            : t(
                `${invalid.size} 项数值有误，筛选「待修正」即可找到。`,
                `${invalid.size} values need attention. Choose Invalid to find them.`,
              )}
        </Note>
      ) : (
        <Fold
          plain
          title={t('收益预览', 'Return preview')}
          summary={
            <>
              {t('每手 ', 'Each lot of ')}
              {values.lot_pearls.toLocaleString()} {t('小鲸币，扣除抽成后到账 ', 'pearls pays ')}
              <Amount value={String(net)} unit={t('通用积分', 'general credits')} />
              {!exchange || !open || master === false || !values.daily_exchange_pearls
                ? t(' · 暂停兑换', ' · Exchange paused')
                : null}
            </>
          }
        >
          <Preview values={values} />
        </Fold>
      )}
      <WhaleFields
        base={base}
        inputs={draft?.inputs ?? {}}
        invalid={invalid}
        changed={changed}
        edit={editInput}
        disabled={busy}
      />
      {changed.size > 0 && (
        <div id="whale-review">
          <Review
            lines={lines}
            stale={stale}
            disabled={busy}
            onMerge={merge}
            open={review}
            onOpenChange={setReview}
          />
        </div>
      )}
      {save.error && <ErrorState error={save.error} />}
      {uncertain && (
        <Note
          tone="warn"
          action={
            <Button
              disabled={save.isPending}
              onClick={() => {
                if (save.variables) submit(save.variables);
              }}
            >
              {t('重试原请求', 'Retry original request')}
            </Button>
          }
        >
          {t(
            '上次保存结果尚未确认。请重试原请求，再继续编辑。',
            'The previous save is unconfirmed. Retry it before editing.',
          )}
        </Note>
      )}
      <SaveBar
        dirtyCount={changed.size}
        busy={busy}
        saveDisabled={!!problem || invalid.size > 0 || stale}
        scope={
          <Button variant="link" size="sm" onClick={revealChanges}>
            {t('查看改动', 'View changes')}
          </Button>
        }
        onSave={() => submit()}
        onDiscard={discard}
        saveLabel={t('保存设置', 'Save settings')}
        discardLabel={t('放弃更改', 'Discard changes')}
        dirtyLabel={(n) =>
          t(`${n} 项未保存`, n === 1 ? '1 unsaved change' : `${n} unsaved changes`)
        }
      />
    </>
  );
}
export function WhaleHavenPage() {
  const t = useGameAdminText();
  const games = useQuery({
    queryKey: adminEconomyKeys.games,
    queryFn: getGamesConfig,
    retry: false,
  });
  const query = useQuery({ queryKey: whaleQueryKey, queryFn: getWhaleConfig, retry: false });
  return (
    <div className="page whale-admin-page">
      <PageHeader
        title={t('鲸鱼湾小筑', 'Whale Haven')}
        back={<Link to="/games">{t('返回游戏管理', 'Back to Game settings')}</Link>}
        description={t(
          '新费率和养成参数从保存时生效。',
          'New rates and growth settings take effect when saved.',
        )}
      />
      {query.isPending ? <LoadingState /> : null}
      {query.error ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : null}
      {query.data ? (
        <WhaleEditor
          master={games.error ? undefined : games.data?.master_enabled}
          authority={query.data}
          refetch={() => query.refetch()}
        />
      ) : null}
    </div>
  );
}
