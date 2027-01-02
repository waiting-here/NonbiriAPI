import { useRef, useState } from 'react';
import { focusAfterClear } from '@shared/components/ui/focusAfterClear';
import { useTranslation } from 'react-i18next';
import { Button, StatusBadge, Toggle } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import type { GamesConfig, ActiveCounts } from '../operations/economy';
import { ButtonLink } from '../operations/ButtonLink';
import { useGameAdminText } from './copy';
import { SettingsSearch, Money } from './Review';
import { configurationName } from './gameLabels';
import { searchTerms } from './directoryIndex';
import { amountMilli } from './config';
import { childSettings, enabledModes, moduleNames, type ConfigGame } from './gameDraft';
import { matches } from './changes';
import { havenTerms } from './whaleSearch';

function Summary({ game, draft }: { game: ConfigGame; draft: GamesConfig }) {
  const text = useGameAdminText();
  const credits = text('积分', 'credits');
  const amount = (v: string, unit = credits) =>
    amountMilli(v) === null ? text('请检查', 'Check value') : <Money value={v} unit={unit} />;
  if (game === 'lakenotes') {
    const opened = Object.values(draft.lakenotes.exchanges).filter(
      (v) => v.enabled && v.daily_source_limit !== '0',
    ).length;
    return text(`免费游玩 · ${opened}/4 种兑换开放`, `Free play · ${opened}/4 exchanges open`);
  }
  if (game === 'bluewhale')
    return (
      <>
        {text('每局 ', 'Entry ')}
        {amount(draft.bluewhale.price)} · {text('首通奖励 A0–A20', 'First clears A0–A20')}
      </>
    );
  if (game === 'steadycatch')
    return (
      <>
        {text('门票 ', 'Entry ')}
        {amount(draft.steadycatch.price)} · {text('首通 ', 'First clear ')}
        {amount(draft.steadycatch.first_clear_reward, text('游戏积分', 'game credits'))}
      </>
    );
  if (game === 'fishing') {
    const cut = Object.values(draft.fishing.rake_bp).reduce((sum, x) => sum + x, 0);
    return (
      <>
        {text('蚯蚓鱼饵 ', 'Worm bait ')}
        {amount(draft.fishing.bait_prices.worm)} ·{' '}
        {Number.isFinite(cut)
          ? text(`抽成 ${cut / 100}%`, `Fees ${cut / 100}%`)
          : text('请检查抽成', 'Check fees')}
      </>
    );
  }
  if (game === 'blackjack')
    return (
      <>
        {text('基础投入 ', 'Base stake ')}
        {amount(draft.blackjack.min_stake)} – {amount(draft.blackjack.max_stake)}
      </>
    );
  const total = Object.keys(childSettings(draft, game)).length,
    enabled = enabledModes(draft, game).length;
  return (
    <>
      {game === 'linklink'
        ? text(`棋盘 ${enabled}/${total}`, `Boards ${enabled}/${total}`)
        : text(`场次 ${enabled}/${total}`, `Modes ${enabled}/${total}`)}{' '}
      ·{' '}
      {game === 'rps'
        ? text('底注、抽成与时限', 'Stakes, fees and timers')
        : game === 'linklink'
          ? text('按尺寸定价', 'Entry by size')
          : text('票价与抽成', 'Entry and fees')}
    </>
  );
}

function relatedPages(text: ReturnType<typeof useGameAdminText>) {
  return [
    ['/games/whale-haven', text('鲸鱼湾小筑', 'Whale Haven'), havenTerms],
    [
      '/games/companions',
      text('AI 陪玩', 'AI companions'),
      '陪玩 程序 游戏 竞标 昆特牌 ai companion gwent likes bidding',
    ],
    [
      '/games/history',
      text('对战历史与导出', 'Match history and exports'),
      '历史 导出 对战 竞标 昆特牌 比赛 history export duel gwent likes bidding',
    ],
    [
      '/games/blackjack/history',
      text('二十一点历史', 'Blackjack history'),
      '二十一点 历史 21 点 blackjack history',
    ],
    [
      '/games/lake-notes/periods',
      text('垂钓历史期次', 'Lake Notes periods'),
      '垂钓手记 历史 活动 期次 lake notes past periods',
    ],
    [
      '/limited-activities/fat-fish',
      text('饲养大肥鱼', 'Fat Fish levels and periods'),
      '大肥鱼 限时 活动 关卡 期次 胖鱼 fat fish levels periods',
    ],
  ] as const;
}

export function OtherSettings({ search = '' }: { search?: string }) {
  const text = useGameAdminText();
  const targets = relatedPages(text).filter(([, label, tags]) => matches(search, [label, tags]));
  if (!targets.length) return null;
  return (
    <nav
      className="admin-game-links"
      aria-label={text('独立设置与记录', 'Separate settings and records')}
    >
      {targets.map(([path, label]) => (
        <ButtonLink
          key={path}
          size="sm"
          variant="secondary"
          to={path}
          state={path === '/games/whale-haven' && search ? { settingSearch: search } : undefined}
        >
          {label}
        </ButtonLink>
      ))}
    </nav>
  );
}

export function Directory({
  draft,
  active,
  counts,
  dirty,
  problem,
  disabled,
  onToggle,
  onSelect,
}: {
  draft: GamesConfig;
  active: ConfigGame | null;
  counts?: ActiveCounts;
  dirty: Set<string>;
  problem?: ConfigGame | null;
  disabled: boolean;
  onToggle: (game: ConfigGame, enabled: boolean) => void;
  onSelect: (game: ConfigGame) => void;
}) {
  const text = useGameAdminText(),
    { t } = useTranslation();
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('all');
  const label = (name: ConfigGame) => configurationName(name, t, text);
  const totals = (key: ConfigGame, rows: { game: string; count: string }[]) =>
    rows.reduce((sum, row) => (row.game === key ? sum + BigInt(row.count) : sum), 0n);
  const games = moduleNames.filter(
    (game) =>
      matches(search, [game, label(game), searchTerms[game]]) &&
      (scope === 'all' ||
        (scope === 'dirty' ? dirty.has(game) : draft[game].enabled === (scope === 'open'))),
  );
  const other =
    scope === 'all' && relatedPages(text).some(([, label, tags]) => matches(search, [label, tags]));
  return (
    <div className="game-directory">
      <div className="game-filters">
        <SettingsSearch
          inputRef={searchInput}
          label={text('查找游戏和设置', 'Find a game or setting')}
          examples={[text('首通', 'rewards'), text('抽成', 'fees'), text('串门', 'visits')]}
          value={search}
          onChange={setSearch}
        />
        <select
          className="nb-input"
          aria-label={text('筛选游戏', 'Filter games')}
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="all">{text('全部游戏', 'All games')}</option>
          <option value="open">{text('已开启', 'Enabled')}</option>
          <option value="closed">{text('已关闭', 'Disabled')}</option>
          <option value="dirty">{text('有改动', 'Edited')}</option>
        </select>
        {(search || scope !== 'all') && (
          <Button
            variant="ghost"
            onClick={(event) => {
              focusAfterClear(event, searchInput.current);
              setSearch('');
              setScope('all');
            }}
          >
            {text('清除筛选', 'Clear filters')}
          </Button>
        )}
      </div>
      {other && <OtherSettings search={search} />}
      <div className="admin-game-list">
        {games.map((game) => {
          const inPlay = totals(game, counts?.games ?? []);
          const queued = totals(game, counts?.queues ?? []);
          return (
            <div className="admin-game-row" data-active={game === active || undefined} key={game}>
              <div className="admin-game-info">
                <div className="admin-game-title">
                  <h2>{label(game)}</h2>
                  {problem === game ? (
                    <StatusBadge tone="bad">{text('请检查设置', 'Check settings')}</StatusBadge>
                  ) : dirty.has(game) ? (
                    <StatusBadge tone="warn">{t('admin.audit.unsavedModule')}</StatusBadge>
                  ) : null}
                </div>
                <p>
                  <Summary game={game} draft={draft} />
                </p>
                {(inPlay > 0n || queued > 0n) && (
                  <p className="admin-game-live">
                    {text('进行中 ', 'In play ')}
                    {formatCount(String(inPlay)).display} · {text('排队 ', 'Queued ')}
                    {formatCount(String(queued)).display}
                  </p>
                )}
              </div>
              <Toggle
                label={
                  <span className="nb-sr">
                    {text('启用', 'Enable ')}
                    {label(game)}
                  </span>
                }
                checked={draft[game].enabled}
                disabled={disabled}
                onChange={(enabled) => onToggle(game, enabled)}
              />
              <Button
                variant="secondary"
                disabled={disabled}
                aria-expanded={game === active}
                aria-label={label(game) + ' ' + t('admin.games.controls.settings')}
                onClick={() => onSelect(game)}
              >
                {text('设置', 'Edit')}
              </Button>
            </div>
          );
        })}
        {!games.length && !other && (
          <p role="status" className="nb-muted">
            {text('没找到游戏。', 'No games match. ')}
            <wbr />
            {text('换个词或', 'Try another term or ')}
            <wbr />
            {text('清除筛选。', 'clear your filters.')}
          </p>
        )}
      </div>
    </div>
  );
}
