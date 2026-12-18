import { useAdminSession } from '../data';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { LakeFields } from '../features/lakenotes/LakeFields';
import './games.css';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { useOptionalToast } from '@shared/components/Toast';
import { formatCount } from '@shared/utils/formatNumber';
import {
  adminEconomyKeys,
  gamesConfigPatch,
  getActiveCounts,
  getGamesConfig,
  patchGamesConfig,
  type GamesConfig,
  type ActiveCounts,
} from '../features/operations/economy';
import { ButtonLink } from '../features/operations/ButtonLink';
import { useRetainedOperation } from '../features/operations/useRetainedOperation';
import { NumberDraftContext, type NumberDrafts } from '../features/games/numberDrafts';
import { DuelConfiguration } from '../features/games/Configuration';
import {
  CatchFields,
  BluewhaleFields,
  FishingFields,
  LinklinkFields,
  RPSFields,
} from '../features/games/GameFields';
import { ExpandablePanel } from '@shared/components/ui/ExpandablePanel';
import {
  Button,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  SaveBar,
  StatusBadge,
  Toggle,
} from '@shared/components/ui';
import '../features/games/configuration.css';
import { BlackjackConfiguration } from '../features/games/BlackjackConfiguration';
import { gameLabel, modeLabel, useGameAdminText } from '../features/games/copy';
import { applyEdits, editsFor } from '../features/games/changes';
import { Review } from '../features/games/Review';
import { Directory, OtherSettings } from '../features/games/Directory';
import { configurationName, describeEdit } from '../features/games/gameLabels';
import {
  moduleNames,
  previousModulesKey,
  readPause,
  snapshotSwitches,
  enabledModes,
  toggleModule,
  pauseModules,
  applySwitches,
  canonicalGamesDraft,
  validateDraft,
  enumLabel,
  RPS_MODE_LABEL_KEYS,
  RPS_PHASE_LABEL_KEYS,
  LINKLINK_SPEC_LABEL_KEYS,
  type ConfigGame,
  type Modes,
} from '../features/games/gameDraft';

type Write = { pause: boolean; config: GamesConfig };
function focusProblem(name?: string) {
  const panel = document.querySelector<HTMLElement>(
    '.admin-games-page .nb-expandable-panel:not([hidden])',
  );
  if (!panel) return;
  const inputs = Array.from(
    panel.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'),
  );
  const field =
    inputs.find((field) => field.name === name) ??
    inputs.find(
      (field) =>
        field.getAttribute('aria-invalid') === 'true' ||
        !field.validity.valid ||
        field.value === '',
    ) ??
    inputs[0];
  let fold = field?.closest('details');
  while (fold) {
    fold.open = true;
    fold = fold.parentElement?.closest('details') ?? null;
  }
  field?.scrollIntoView?.({ block: 'center' });
  field?.focus({ preventScroll: true });
}

function GamesEditor({
  authority,
  refresh,
  counts,
}: {
  authority: GamesConfig;
  refresh: () => Promise<unknown>;
  counts?: ActiveCounts;
}) {
  const { t } = useTranslation();
  const text = useGameAdminText();
  const client = useQueryClient();
  const toast = useOptionalToast();
  const session = useAdminSession(false);
  const storageKey = previousModulesKey + ':' + (session.data?.admin.username ?? 'current');
  const [previous, setPrevious] = useState(() => readPause(authority, storageKey));
  const [draft, setDraft] = useState(authority);
  const numberState = useState<NumberDrafts>({});
  const [numbers, setNumbers] = numberState;
  const [base, setBase] = useState(authority);
  const [confirmPause, setConfirmPause] = useState(false);
  const [review, setReview] = useState(false);
  const [params, setParams] = useSearchParams();
  const active = moduleNames.find((name) => name === params.get('game')) ?? null;
  // A direct link, Back and the directory should all undo to the draft on entry.
  const [opening, setOpening] = useState({ game: active, draft, numbers });
  if (opening.game !== active) setOpening({ game: active, draft, numbers });
  const setActive = (game: ConfigGame | null) => {
    if (active === game) return;
    const next = new URLSearchParams(params);
    if (game) next.set('game', game);
    else next.delete('game');
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const [remembered, setRemembered] = useState<Modes>({});
  const label = (name: ConfigGame) => configurationName(name, t, text);
  const save = useRetainedOperation<Write, GamesConfig>(
    ({ config }, key) => patchGamesConfig(gamesConfigPatch(config), key),
    (_input, error) => (error ? refresh() : undefined),
    adminEconomyKeys.games,
  );
  const uncertain = save.outcome === 'unknown';
  const locked = save.isPending || uncertain;
  const canonical = canonicalGamesDraft(draft);
  const changes = editsFor(base, canonical, authority);
  const changed = changes.length > 0;
  const stale = base.revision !== authority.revision && changed;
  const problem = validateDraft(canonical, t, text);
  const dirty = new Set(changes.map((row) => row.path.split('.')[0]));
  if (base.revision !== authority.revision && !changed && !locked) {
    setBase(authority);
    setDraft(authority);
    setNumbers({});
    setPrevious(readPause(authority, storageKey));
    setRemembered({});
  }
  const edit = (updater: (current: GamesConfig) => GamesConfig) => {
    if (locked) return;
    save.reset();
    setDraft(updater);
  };
  const toggle = (name: ConfigGame, enabled: boolean) => {
    if (!enabled) setRemembered((modes) => ({ ...modes, [name]: enabledModes(draft, name) }));
    edit((current) => toggleModule(current, name, enabled, remembered[name]));
  };
  const restore = () => {
    save.reset();
    setBase(authority);
    setDraft(authority);
    setNumbers({});
    setRemembered({});
    setReview(false);
    setActive(null);
  };
  const merge = (mine: boolean) => {
    const retained = changes.filter((change) => mine || !change.conflict);
    setDraft(applyEdits(authority, retained));
    setBase(authority);
    setActive(null);
    setConfirmPause(false);
    setRemembered({});
    setReview(true);
    save.reset();
  };
  const write = async (input: Write) => {
    if (save.isPending) return;
    try {
      const result = await save.mutateAsync(input);
      // A retry can return a stored receipt older than the server state we just read.
      const current =
        client.setQueryData<GamesConfig>(adminEconomyKeys.games, (live) =>
          live && BigInt(live.revision) > BigInt(result.revision) ? live : result,
        ) ?? result;
      if (input.pause) {
        const paused = snapshotSwitches(base);
        setPrevious(paused);
        try {
          localStorage.setItem(
            storageKey,
            JSON.stringify({ ...paused, revision: result.revision }),
          );
        } catch {
          /* The receipt still works on this page. */
        }
        setBase(result);
        setDraft((before) => ({ ...pauseModules(before), revision: result.revision }));
        setConfirmPause(false);
      } else {
        setDraft(current);
        setNumbers({});
        setBase(current);
      }
      setReview(false);
      setActive(null);
      setRemembered({});
      toast?.push({ message: t('admin.games.saved'), tone: 'success' });
      void client.invalidateQueries({ queryKey: adminEconomyKeys.counts });
    } catch {
      /* Keep the editable draft and show the error beside the next action. */
    }
  };
  const submit = () => {
    if (problem || !changed || stale || locked) return;
    void write({ pause: false, config: canonical });
  };
  // Opening a panel may be a deferred route change. Focus after the new
  // panel has actually mounted and placed focus on its heading.
  const pendingFocus = useRef<ConfigGame | null>(null);
  useEffect(() => {
    if (!active || pendingFocus.current !== active) return;
    pendingFocus.current = null;
    if (problem?.game === active) focusProblem(problem.field);
  }, [active, problem?.game, problem?.field]);
  const open = (game: ConfigGame) => {
    if (active !== game) {
      pendingFocus.current = game;
      setActive(game);
    } else if (problem?.game === game) {
      focusProblem(problem.field);
    } else {
      document
        .querySelector('.admin-games-page .nb-expandable-panel')
        ?.scrollIntoView?.({ block: 'start' });
    }
  };
  const close = () => {
    if (!save.isPending) setActive(null);
  };
  const discardGame = () => {
    if (locked) return;
    if (active) {
      // An untouched panel can receive a refreshed revision while it stays open.
      const sameVersion = opening.draft.revision === base.revision;
      const snapshot = sameVersion ? opening.draft : base;
      setNumbers(sameVersion ? opening.numbers : {});
      const original = snapshot[active];
      edit((current) => ({ ...current, [active]: original }));
    }
    setActive(null);
  };
  const issue = problem && (
    <Note tone="bad">
      {problem.game && <strong>{label(problem.game)} · </strong>}
      {problem.message}
      {problem.game && (
        <Button size="sm" variant="link" onClick={() => open(problem.game!)}>
          {text('定位设置', 'Find setting')}
        </Button>
      )}
    </Note>
  );
  const failure = save.error && (
    <div className="nb-stack">
      <ErrorState error={save.error} />
      {uncertain && (
        <Note tone="warn">
          {text(
            '还没确认上次保存的结果。请用原请求重试，确认后再改。',
            'The last save is unconfirmed. Retry the original request before making further changes.',
          )}
          <Button
            disabled={save.isPending}
            onClick={() => {
              if (save.variables) void write(save.variables);
            }}
          >
            {text('重试原请求', 'Retry original request')}
          </Button>
        </Note>
      )}
    </div>
  );
  const reviewBlock = changed ? (
    <div id="game-review">
      <Review
        lines={changes.map((change) => describeEdit(change, t, text))}
        stale={stale}
        disabled={locked}
        onMerge={merge}
        open={review}
        onOpenChange={setReview}
      />
    </div>
  ) : null;
  const activeNames = moduleNames.filter((name) => draft[name].enabled || authority[name].enabled);

  return (
    <div className="nb-stack admin-game-editor">
      <DraftLeaveGuard
        dirty={changed || save.isPending || uncertain}
        allowNavigation={({ currentLocation, nextLocation }) =>
          currentLocation.pathname === nextLocation.pathname
        }
      />
      <Panel>
        <PanelBody>
          <div className="admin-game-main">
            <Toggle
              label={t('admin.games.masterEnabled')}
              checked={draft.master_enabled}
              disabled={locked}
              onChange={(master_enabled) => {
                if (!master_enabled && authority.master_enabled && activeNames.length)
                  setConfirmPause(true);
                else
                  edit((current) =>
                    master_enabled ? { ...current, master_enabled } : pauseModules(current),
                  );
              }}
            />
            <span className="nb-muted nb-small">
              {text('已开启 ', 'Enabled ')}
              {moduleNames.filter((name) => draft[name].enabled).length} / {moduleNames.length}
              {changed ? text(' · 草稿', ' · Draft') : null}
            </span>
          </div>
          {!authority.master_enabled && previous && (
            <Note>
              {t('admin.audit.previousModules', { names: previous.names.map(label).join(', ') })}{' '}
              <Button
                size="sm"
                variant="link"
                disabled={locked}
                onClick={() => {
                  edit((current) => applySwitches(current, previous));
                  setReview(true);
                }}
              >
                {text('将上次的开关填入草稿', 'Restore switches to draft')}
              </Button>
            </Note>
          )}
          <Directory
            draft={canonical}
            active={active}
            counts={counts}
            dirty={dirty}
            problem={problem?.game}
            disabled={locked}
            onToggle={toggle}
            onSelect={open}
          />
        </PanelBody>
      </Panel>
      {!active && (
        <>
          {issue}
          {!confirmPause && failure}
          {reviewBlock}
        </>
      )}
      <SaveBar
        dirtyCount={changes.length}
        scope={
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              setReview(true);
              requestAnimationFrame(() =>
                document.getElementById('game-review')?.scrollIntoView?.({ block: 'center' }),
              );
            }}
          >
            {text('查看改动', 'View changes')}
          </Button>
        }
        busy={locked}
        saveDisabled={!!problem || stale}
        onSave={submit}
        onDiscard={restore}
        saveLabel={t('admin.games.save')}
        discardLabel={t('admin.games.restoreAuthorityValues')}
        dirtyLabel={(count) =>
          text(`${count} 项未保存`, count === 1 ? '1 unsaved change' : `${count} unsaved changes`)
        }
      />
      {confirmPause && (
        <ConfirmDialog
          open
          danger
          busy={save.isPending}
          title={t('admin.audit.pauseGames')}
          description={t('admin.audit.pauseModules', { names: activeNames.map(label).join(', ') })}
          confirmLabel={t('admin.audit.pauseAndSave')}
          cancelLabel={t('common.cancel')}
          onCancel={() => setConfirmPause(false)}
          onConfirm={() => void write({ pause: true, config: pauseModules(authority) })}
          confirmDisabled={stale || uncertain}
        >
          <p>
            {text(
              '场次和棋盘开关也会关闭，票价与其他参数保留。小筑暂停开放，自己的开关不变。',
              'Modes and boards will also close. Prices and rules stay intact. Whale Haven pauses without changing its own switches.',
            )}
          </p>
          {stale && (
            <Note tone="warn">
              {text(
                '设置有更新，请先回到页面合并草稿。',
                'Settings changed. Return to the page to merge your draft first.',
              )}
            </Note>
          )}
          {failure}
        </ConfirmDialog>
      )}
      <NumberDraftContext.Provider value={numberState}>
        <ExpandablePanel
          key={active ?? 'closed'}
          open={active !== null}
          title={active ? label(active) : ''}
          closeLabel={t('common.close')}
          onClose={close}
          busy={save.isPending}
          footer={
            <>
              <Button variant="secondary" disabled={locked} onClick={discardGame}>
                {t('admin.games.discardGameEdits', { game: active ? label(active) : '' })}
              </Button>
              <Button variant="secondary" disabled={save.isPending} onClick={close}>
                {t('admin.audit.keepGameDraft')}
              </Button>
              <Button
                variant="primary"
                disabled={locked || !changed || !!problem || stale}
                onClick={submit}
              >
                {t('admin.games.saveAllChanges')}
              </Button>
            </>
          }
        >
          {active && (
            <div className="admin-game-panel-switch">
              <Toggle
                label={text('开放此游戏', 'Open this game')}
                checked={draft[active].enabled}
                disabled={locked}
                onChange={(enabled) => toggle(active, enabled)}
              />
              {!draft.master_enabled && (
                <Button
                  disabled={locked}
                  onClick={() => edit((current) => ({ ...current, master_enabled: true }))}
                >
                  {text('开启总开关', 'Enable master switch')}
                </Button>
              )}
              {(active === 'bidding' || active === 'likes' || active === 'gwent') && (
                <>
                  <ButtonLink size="sm" to={'/games/companions?game=' + active}>
                    {text('AI 陪玩', 'AI companions')}
                  </ButtonLink>
                  <ButtonLink size="sm" to={'/games/history?game=' + active}>
                    {text('对战记录', 'Match history')}
                  </ButtonLink>
                </>
              )}
              {active === 'blackjack' && (
                <ButtonLink size="sm" to="/games/blackjack/history">
                  {text('二十一点历史', 'Blackjack history')}
                </ButtonLink>
              )}
            </div>
          )}
          {issue}
          {!confirmPause && failure}
          {active === 'lakenotes' && <LakeFields draft={draft} edit={edit} disabled={locked} />}
          {active === 'bluewhale' && (
            <BluewhaleFields draft={draft} edit={edit} disabled={locked} />
          )}
          {active === 'steadycatch' && <CatchFields draft={draft} edit={edit} disabled={locked} />}
          {active === 'fishing' ? (
            <FishingFields draft={draft} edit={edit} disabled={locked} />
          ) : null}
          {active === 'linklink' ? (
            <LinklinkFields draft={draft} edit={edit} disabled={locked} />
          ) : null}
          {active === 'rps' ? <RPSFields draft={draft} edit={edit} disabled={locked} /> : null}
          {(active === 'bidding' || active === 'likes' || active === 'gwent') && draft[active] ? (
            <DuelConfiguration
              game={active}
              value={draft[active]}
              disabled={locked}
              onChange={(value) => edit((current) => ({ ...current, [active]: value }))}
            />
          ) : null}
          {active === 'blackjack' ? (
            <BlackjackConfiguration
              value={draft.blackjack}
              disabled={locked}
              onChange={(value) => edit((current) => ({ ...current, blackjack: value }))}
            />
          ) : null}
          {reviewBlock}
        </ExpandablePanel>
      </NumberDraftContext.Provider>
    </div>
  );
}
export function GamesPage() {
  const { t } = useTranslation();
  const duelText = useGameAdminText();
  const config = useQuery({
    queryKey: adminEconomyKeys.games,
    queryFn: getGamesConfig,
    retry: false,
  });
  const counts = useQuery({
    queryKey: adminEconomyKeys.counts,
    queryFn: getActiveCounts,
    retry: false,
    refetchInterval: 15_000,
  });
  const initialConfigFailure = !config.data && config.error;

  return (
    <div className="page admin-games-page">
      <PageHeader
        title={t('admin.games.title')}
        description={duelText(
          '在这里一起调整多款游戏。保存后新局用新规则，已开局的按原规则结算。',
          'Edit several games together. New matches use the saved settings. Active matches keep their original rules.',
        )}
      />
      {!config.data && <OtherSettings />}
      {config.isPending ? (
        <LoadingState />
      ) : initialConfigFailure ? (
        <ErrorState error={initialConfigFailure} onRetry={() => void config.refetch()} />
      ) : config.data ? (
        <>
          {config.error ? (
            <ErrorState error={config.error} onRetry={() => void config.refetch()} />
          ) : null}
          <GamesEditor
            counts={counts.error ? undefined : counts.data}
            authority={config.data}
            refresh={() => config.refetch()}
          />
        </>
      ) : null}

      {counts.data &&
      !counts.error &&
      counts.data.games.length === 0 &&
      counts.data.queues.length === 0 ? (
        <span className="nb-muted nb-small" role="status">
          {t('admin.games.counts.empty')}
        </span>
      ) : (
        <Panel>
          <PanelHead title={t('admin.games.counts.title')} />
          <PanelBody>
            {counts.isPending ? (
              <LoadingState />
            ) : counts.error ? (
              <ErrorState error={counts.error} onRetry={() => void counts.refetch()} />
            ) : (
              <div className="nb-grid nb-grid--2 admin-games-counts">
                <section>
                  <h3>{t('admin.games.counts.games')}</h3>
                  {counts.data.games.map((row, index) => {
                    const dimensions =
                      [
                        row.mode
                          ? t('admin.games.counts.mode', {
                              value:
                                row.game === 'bidding' ||
                                row.game === 'likes' ||
                                row.game === 'blackjack' ||
                                row.game === 'gwent' ||
                                row.game === 'bluewhale' ||
                                row.game === 'steadycatch' ||
                                row.game === 'lakenotes'
                                  ? modeLabel(row.mode, duelText)
                                  : enumLabel(t, RPS_MODE_LABEL_KEYS, row.mode),
                            })
                          : null,
                        row.spec
                          ? t('admin.games.counts.spec', {
                              value: enumLabel(t, LINKLINK_SPEC_LABEL_KEYS, row.spec),
                            })
                          : null,
                        row.phase
                          ? t('admin.games.counts.phase', {
                              value:
                                row.game === 'bidding' ||
                                row.game === 'likes' ||
                                row.game === 'blackjack' ||
                                row.game === 'gwent' ||
                                row.game === 'bluewhale' ||
                                row.game === 'steadycatch' ||
                                row.game === 'lakenotes'
                                  ? ({
                                      plan: duelText('选招', 'Choosing skills'),
                                      settlement: duelText('结算展示', 'Settlement presentation'),
                                      joker: duelText('王的决定', 'Joker choice'),
                                      bid: duelText('竞标', 'Bidding'),
                                      seating: duelText('落座', 'Seating'),
                                      decision: duelText('决策', 'Decisions'),
                                      mulligan: duelText('换牌', 'Mulligan'),
                                      turn: duelText('出牌', 'Playing cards'),
                                      choice: duelText('选择目标', 'Choosing a target'),
                                      playing: duelText('游玩中', 'Playing'),
                                      paused: duelText('已暂停', 'Paused'),
                                    }[row.phase] ?? row.phase)
                                  : enumLabel(t, RPS_PHASE_LABEL_KEYS, row.phase),
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || t('admin.games.counts.active');
                    return (
                      <p key={`${row.game}:${row.mode}:${row.spec}:${row.phase}:${index}`}>
                        <StatusBadge tone="ok">
                          {configurationName(row.game, t, duelText)}
                        </StatusBadge>{' '}
                        {dimensions} · {formatCount(row.count).display}
                      </p>
                    );
                  })}
                </section>
                <section>
                  <h3>{duelText('匹配队列', 'Matchmaking queues')}</h3>
                  {counts.data.queues.map((row) => (
                    <p key={`${row.game}:${row.mode}`}>
                      {row.game === 'rps'
                        ? `${t('admin.games.sections.rps')} · ${enumLabel(t, RPS_MODE_LABEL_KEYS, row.mode)}`
                        : `${gameLabel(row.game, duelText)} · ${modeLabel(row.mode, duelText)}`}
                      : {formatCount(row.count).display}
                    </p>
                  ))}
                </section>
              </div>
            )}
          </PanelBody>
        </Panel>
      )}
    </div>
  );
}
