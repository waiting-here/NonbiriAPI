import { DateTimeControl } from '@shared/components/ui/DateTimeControl';
import { retainQueryScope } from '@shared/query/retain';
import { QueryFeedback } from '@shared/components/QueryFeedback';
import { CreditNumber } from '@shared/components/CreditNumber';
import { SimplePager } from '@shared/operations/SimplePager';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { useState } from 'react';
import {
  Button,
  Field,
  FilterBar,
  Panel,
  PanelBody,
  PanelHead,
  StatusBadge,
} from '@shared/components/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCredits } from '../../user/games/common/strict';
import { useSiteTimeOffset } from '@shared/components/timeContextValue';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { resolveFixedLocalTime } from '@shared/time';
import {
  gameLabel,
  modeLabel,
  historyModesFor,
  useGameAdminText,
  type GameID,
} from '../features/games/copy';
import { getHistory, type Dataset, type Selection } from '../features/games/history';
import { HistoryDetails } from '../features/games/HistoryDetails';
import { ExportPanel } from '../features/games/ExportPanel';
import '../features/games/history.css';

interface Filter {
  game: GameID;
  dataset: Dataset;
  mode: string;
  version: string;
  outcome: string;
  from: string;
  to: string;
  fromIncomplete: boolean;
  toIncomplete: boolean;
}
const initialFilter: Filter = {
  game: 'bidding',
  dataset: 'recent',
  mode: '',
  version: '',
  outcome: '',
  from: '',
  to: '',
  fromIncomplete: false,
  toIncomplete: false,
};
function validRulesVersion(version: string) {
  return !version || (/^[1-9][0-9]{0,9}$/.test(version) && Number(version) <= 2147483647);
}
function selectionFor(f: Filter, offsetMinutes: number | null): Selection {
  const selection: Selection = {};
  if (f.mode) selection.mode = f.mode;
  if (f.version) {
    if (!validRulesVersion(f.version)) throw new Error('version');
    selection.rules_version = Number(f.version);
  }
  if (f.outcome) selection.outcome = f.outcome;
  if (f.fromIncomplete || f.toIncomplete) throw new Error('date');
  if (f.from || f.to) {
    if (offsetMinutes === null) throw new Error('site time unavailable');
    if (f.from)
      selection.from = resolveFixedLocalTime(
        f.from.length === 16 ? `${f.from}:00` : f.from,
        offsetMinutes,
      ).instant;
    if (f.to)
      selection.to = resolveFixedLocalTime(
        f.to.length === 16 ? `${f.to}:00` : f.to,
        offsetMinutes,
      ).instant;
    if (
      [selection.from, selection.to].some(
        (v) => v !== undefined && (!Number.isSafeInteger(v) || v < 0),
      ) ||
      (selection.from !== undefined && selection.to !== undefined && selection.from > selection.to)
    )
      throw new Error('date');
  }
  return selection;
}
function HistoryResults({
  game,
  dataset,
  selection,
}: {
  game: GameID;
  dataset: Dataset;
  selection: Selection;
}) {
  const formatDateTime = useDateTimeFormatter();
  const { t: text } = useTranslation();
  const t = useGameAdminText(),
    [cursors, setCursors] = useState<(string | null)[]>([null]),
    [selected, setSelected] = useState<string | null>(null),
    after = cursors[cursors.length - 1];
  const query = useQuery({
    queryKey: ['admin', 'duel-history', game, dataset, selection, after],
    placeholderData: retainQueryScope(['admin', 'duel-history', game, dataset, selection]),
    queryFn: ({ signal }) => getHistory(game, dataset, selection, after, signal),
    retry: false,
  });
  return (
    <>
      <QueryFeedback query={query} />
      {query.isPending ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        query.data && (
          <>
            {query.data.items.length === 0 ? (
              <EmptyState
                title={t('没有符合条件的对局', 'No matches found')}
                body={t('只有已经结束的对局会出现在这里。', 'Only completed matches appear here.')}
              />
            ) : (
              <div className="admin-duel-history-list">
                {query.data.items.map((item) => (
                  <article className="admin-duel-card" key={item.match_ref}>
                    <div className="admin-duel-card__head">
                      <h3>{modeLabel(item.mode, t)}</h3>
                      <StatusBadge
                        tone={
                          item.outcome === 'normal'
                            ? 'ok'
                            : item.outcome === 'draw'
                              ? 'info'
                              : 'warn'
                        }
                      >
                        {item.outcome === 'normal'
                          ? t('分出胜负', 'Decided')
                          : item.outcome === 'draw'
                            ? t('平局', 'Draw')
                            : t('系统取消', 'System cancelled')}
                      </StatusBadge>
                    </div>
                    <div>
                      <strong>
                        {item.scores[0]} : {item.scores[1]}
                      </strong>
                      {item.winner !== null && (
                        <span>
                          {' '}
                          ·{' '}
                          {text('admin.gameHistory.winner', {
                            seat: text(
                              item.winner === 0
                                ? 'admin.gameHistory.firstPlayer'
                                : 'admin.gameHistory.secondPlayer',
                            ),
                          })}
                        </span>
                      )}
                    </div>
                    <p className="nb-small nb-muted">
                      {t('规则版本', 'Rules version')} {item.rules_version} · {t('票价', 'Entry')}{' '}
                      <CreditNumber value={formatCredits(item.ticket)} /> {t('积分', 'credits')} ·{' '}
                      {t('奖金', 'Prize')} <CreditNumber value={formatCredits(item.prize)} />{' '}
                      {t('积分', 'credits')}
                    </p>
                    {item.recent && (
                      <>
                        <p className="nb-small nb-muted">
                          {formatDateTime(item.recent.terminal_at)}
                        </p>
                        <p>
                          {item.recent.participants.map((p, index) => (
                            <span key={index}>
                              {index > 0 ? ' / ' : ''}
                              {p.kind === 'bot' ? (
                                `${p.display_name} · AI`
                              ) : p.user_id === null ? (
                                t('账号已删除', 'Deleted account')
                              ) : (
                                <>
                                  {p.display_name}{' '}
                                  <span title={text('common.userId')}>({p.user_id})</span>
                                </>
                              )}
                            </span>
                          ))}
                        </p>
                      </>
                    )}
                    {dataset === 'anonymous' ? (
                      <p className="admin-duel-id">
                        {t('匿名资料编号', 'Anonymous record ID')}: {item.match_ref}
                      </p>
                    ) : null}
                    <div className="nb-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setSelected(item.match_ref)}
                      >
                        {t('查看完整过程', 'View complete record')}
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <SimplePager
              disabled={query.isFetching}
              page={cursors.length}
              hasMore={Boolean(query.data.next_cursor)}
              onPrev={() => setCursors(cursors.slice(0, -1))}
              onNext={() => setCursors([...cursors, query.data.next_cursor])}
              labels={{ previous: t('上一页', 'Previous page'), next: t('下一页', 'Next page') }}
            />
          </>
        )
      )}
      {selected && (
        <HistoryDetails
          game={game}
          dataset={dataset}
          id={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}
export function DuelHistoryPage() {
  const siteOffset = useSiteTimeOffset();
  const [params] = useSearchParams();
  const route = params.get('game');
  const defaultGame = route === 'gwent' || route === 'likes' ? route : initialFilter.game;
  const t = useGameAdminText(),
    [draft, setDraft] = useState<Filter>({ ...initialFilter, game: defaultGame }),
    [applied, setApplied] = useState({
      game: defaultGame,
      dataset: initialFilter.dataset,
      selection: {} as Selection,
    }),
    [error, setError] = useState(false);
  const edit = (patch: Partial<Filter>) => {
    setDraft({ ...draft, ...patch });
    if (patch.game || patch.dataset || patch.mode !== undefined || patch.outcome !== undefined) {
      setApplied((current) => ({
        game: patch.game ?? current.game,
        dataset: patch.dataset ?? current.dataset,
        selection: {
          ...current.selection,
          ...(patch.mode !== undefined ? { mode: patch.mode || undefined } : {}),
          ...(patch.outcome !== undefined ? { outcome: patch.outcome || undefined } : {}),
        },
      }));
    }
    setError(false);
  };
  let candidate: Selection | null;
  try {
    candidate = selectionFor(draft, siteOffset);
  } catch {
    candidate = null;
  }
  const pending =
    !candidate ||
    candidate.from !== applied.selection.from ||
    candidate.to !== applied.selection.to ||
    candidate.rules_version !== applied.selection.rules_version;
  const submit = () => {
    if (!candidate) {
      setError(true);
      return;
    }
    setApplied({ game: draft.game, dataset: draft.dataset, selection: candidate });
    setError(false);
  };
  return (
    <div className="page admin-duel-page">
      <PageHeader
        back={<Link to="/games">{t('返回游戏配置', 'Back to game settings')}</Link>}
        title={t('对战历史与导出', 'Match history and exports')}
        description={t(
          '完整过程保留 30 天。到期后只保留匿名资料，移除身份和原始时间。',
          'Complete records remain available for 30 days, then become anonymous archives without identities or original timestamps.',
        )}
      />
      <Panel>
        <PanelHead
          title={`${gameLabel(applied.game, t)} · ${
            applied.dataset === 'recent'
              ? t('近30天完整历史', 'Recent complete history')
              : t('长期匿名资料', 'Anonymous archive')
          }`}
        />
        <PanelBody>
          <FilterBar
            activeCount={
              Object.values(applied.selection).filter((value) => value !== undefined).length
            }
            onSubmit={submit}
            onReset={() => {
              setDraft({ ...initialFilter, game: defaultGame });
              setApplied({
                game: defaultGame,
                dataset: initialFilter.dataset,
                selection: {},
              });
              setError(false);
            }}
            search={
              <>
                <Field size="short" label={t('游戏', 'Game')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={draft.game}
                      onChange={(e) => edit({ game: e.target.value as GameID, mode: '' })}
                      options={(['bidding', 'likes', 'gwent'] as const).map((value) => ({
                        value,
                        label: gameLabel(value, t),
                      }))}
                    />
                  )}
                </Field>
                <Field size="short" label={t('数据集', 'Dataset')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={draft.dataset}
                      onChange={(e) => edit({ dataset: e.target.value as Dataset })}
                      options={[
                        { value: 'recent', label: t('近30天完整历史', 'Recent 30 days') },
                        { value: 'anonymous', label: t('长期匿名资料', 'Anonymous archive') },
                      ]}
                    />
                  )}
                </Field>
                <Field size="short" label={t('模式', 'Mode')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={draft.mode}
                      onChange={(e) => edit({ mode: e.target.value })}
                      options={[
                        { value: '', label: t('全部模式', 'All modes') },
                        ...historyModesFor(draft.game).map((value) => ({
                          value,
                          label: modeLabel(value, t),
                        })),
                      ]}
                    />
                  )}
                </Field>
                <Field size="short" label={t('结果', 'Outcome')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={draft.outcome}
                      onChange={(e) => edit({ outcome: e.target.value })}
                      options={[
                        { value: '', label: t('全部结果', 'All outcomes') },
                        { value: 'normal', label: t('分出胜负', 'Decided') },
                        { value: 'draw', label: t('平局', 'Draw') },
                        { value: 'system_cancelled', label: t('系统取消', 'System cancelled') },
                      ]}
                    />
                  )}
                </Field>
                <Field
                  size="short"
                  label={t('规则版本（留空为全部）', 'Rules version (blank for all)')}
                  error={
                    validRulesVersion(draft.version)
                      ? undefined
                      : t(
                          '请填 1 到 2147483647 的整数，开头不加零。',
                          'Enter a whole number from 1 to 2147483647 without leading zeros.',
                        )
                  }
                >
                  {(props) => (
                    <input
                      {...props}
                      type="text"
                      inputMode="numeric"
                      value={draft.version}
                      onChange={(e) => edit({ version: e.target.value })}
                    />
                  )}
                </Field>
                <Field label={t('结束时间从', 'Ended from')}>
                  {(props) => (
                    <DateTimeControl
                      {...props}
                      type="datetime-local"
                      disabled={siteOffset === null}
                      value={draft.from}
                      aria-invalid={draft.fromIncomplete || undefined}
                      partialEdit={{
                        incomplete: draft.fromIncomplete,
                        onChange: (incomplete) => edit({ fromIncomplete: incomplete }),
                      }}
                      onChange={(e) =>
                        edit({ from: e.target.value, fromIncomplete: e.target.validity.badInput })
                      }
                    />
                  )}
                </Field>
                <Field label={t('结束时间至', 'Ended through')}>
                  {(props) => (
                    <DateTimeControl
                      {...props}
                      type="datetime-local"
                      disabled={siteOffset === null}
                      value={draft.to}
                      aria-invalid={draft.toIncomplete || undefined}
                      partialEdit={{
                        incomplete: draft.toIncomplete,
                        onChange: (incomplete) => edit({ toIncomplete: incomplete }),
                      }}
                      onChange={(e) =>
                        edit({ to: e.target.value, toIncomplete: e.target.validity.badInput })
                      }
                    />
                  )}
                </Field>
              </>
            }
          />
          <TimeContextNotice station="admin" />
          {error ? (
            <p className="field-error" role="alert">
              {t(
                '请检查版本号和时间范围。下方仍是上次的查询结果。',
                'Check the rules version and time range. The previous search results are still shown.',
              )}
            </p>
          ) : pending ? (
            <p className="nb-muted" role="status">
              {t(
                '点「搜索」应用新的版本号和时间范围后再下载。下方仍是上次的查询结果。',
                'Choose Search to apply the new version and dates before downloading. The previous results are still shown.',
              )}
            </p>
          ) : null}
          {applied.dataset === 'anonymous' &&
          (applied.selection.from !== undefined || applied.selection.to !== undefined) ? null : (
            <HistoryResults key={JSON.stringify(applied)} {...applied} />
          )}
        </PanelBody>
      </Panel>
      {!pending && <ExportPanel {...applied} />}
    </div>
  );
}
