import { watchGameMedia } from '../common/media';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useGameNavigation } from '../common/rankingNavigation';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { conchRewardCopy, feedDisplayName, unlockPriceText, useWhaleText } from './copy';
import { Link } from 'react-router';
import { Amount } from '@shared/components/Amount';
import { ApiError } from '@shared/query/http';
import { useHavenRecovery } from './components/useHavenRecovery';
import {
  ActionConfirmation,
  ChoiceDetails,
  type PendingChoice,
} from './components/ActionConfirmation';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { GameBackLink } from '../common/GameBackLink';
import { UserPageGate } from '../../components/UserPageGate';
import { useUserSession } from '../../data';
import { creditHistoryKeys } from '../../features/credits/queries';
import { coreKeys } from '../../features/core/queries';
import {
  act,
  exchange,
  fetchProfile,
  fetchNeighborHouse,
  type Action,
  type Profile,
  type Recover,
} from './api';
import { soundEngine } from './audio/soundEngine';
import { WhaleNamingModal } from './components/WhaleNamingModal';
import {
  ControlDeck,
  FloatingDock,
  type DeckTabId,
  type MenuPresentationMode,
} from './components/ControlDeck';
import { OceanStage } from './components/OceanStage';
import { Backpack } from './components/Backpack';
import { ActivityPane, DecorPane, WardrobePane } from './components/Panels';
import { SocialPane, DepartureDialog } from './components/SocialPane';
import { ExchangePane } from './components/ExchangePane';
import { DECOR_CATALOG, OUTFIT_CATALOG, feedPriceMilli } from './game/catalog';
import type { NeighborStation } from './game/types';
import type { RigImpulseEvent } from './rig/WhaleRigActor';
import { DEFAULT_FACE_CALIBRATION } from './rig/calibrator';
import '../games.css';
import './styles/theme.css';
import './styles/deck.css';
import './styles/host.css';

const profileKey = ['user', 'games', 'whale-haven', 'profile'] as const;
const menuPreference = 'nonbiri:user:whale-haven:menu-position';

function itemToUnlock(profile: Profile, command: Action) {
  const { home } = profile.snapshot;
  const { values } = profile.settings;
  if (command.type === 'toggle_decor' && !home.ownedDecor.includes(command.decorId))
    return {
      name: DECOR_CATALOG[command.decorId].name,
      basePrice: values['decor_' + command.decorId + '_price_pearls'],
    };
  if (
    command.type === 'select_outfit' &&
    command.outfitId !== 'maid_classic' &&
    !home.ownedOutfits?.includes(command.outfitId)
  )
    return {
      name: OUTFIT_CATALOG[command.outfitId].name,
      basePrice: values['outfit_' + command.outfitId + '_price_pearls'],
    };
}

function useSmallViewport() {
  const [small, setSmall] = useState(() =>
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width:860px)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width:860px)');
    const change = () => setSmall(media.matches);
    return watchGameMedia(media, change);
  }, []);
  return small;
}
function WhaleGame({ navigation }: { navigation: ReturnType<typeof useGameNavigation> }) {
  const t = useWhaleText();
  const client = useQueryClient();
  const sessionAccountId = useUserSession().data?.user.id;
  const recovery = useHavenRecovery();
  const [busy, setBusy] = useState(false);
  const [editingAdoption, setEditingAdoption] = useState(false);
  const [adoptionFailure, setAdoptionFailure] = useState('');
  const lock = useRef(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<DeckTabId | null>(null);
  const [socialFocus, setSocialFocus] = useState<string>();
  const roomTrigger = useRef<Element | null>(null);
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState<MenuPresentationMode>(() => {
    try {
      return localStorage.getItem(menuPreference) === 'sheet' ? 'sheet' : 'drawer';
    } catch {
      return 'drawer';
    }
  });
  const lastTab = useRef<DeckTabId>('feed');
  const searchTrigger = useRef<HTMLButtonElement | null>(null);
  const [spokenReply, setSpokenReply] = useState('');
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const [pure, setPure] = useState(false);
  const [bg, setBg] = useState<string | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [departure, setDeparture] = useState<NeighborStation | null>(null);
  const [confirmation, setConfirmation] = useState<PendingChoice | null>(null);
  const [impulse, setImpulse] = useState<RigImpulseEvent | null>(null);
  const nextImpulse = useRef(0);
  const [lastBankCount, setLastBankCount] = useState(0);
  const small = useSmallViewport();
  const data = useQuery({
    queryKey: profileKey,
    queryFn: ({ signal }) => fetchProfile(signal),
    refetchInterval: busy ? false : 15000,
    refetchOnWindowFocus: !busy,
    refetchOnReconnect: !busy,
    retry: false,
  });
  const profile = data.data;
  const effectiveMenu = small ? 'sheet' : menu;
  const door = profile?.social.open ? view : null;
  const visit = useQuery({
    queryKey: ['user', 'games', 'whale-haven', 'house', door],
    queryFn: door ? ({ signal }) => fetchNeighborHouse(door, signal) : skipToken,
    refetchInterval: busy ? false : 15000,
    gcTime: 0,
    retry: false,
  });
  const viewing = visit.data?.house;
  // Move focus only for an explicit visit or return. A background profile read
  // must not move the player away from a field or an open menu.
  useLayoutEffect(() => {
    const trigger = roomTrigger.current;
    if (!trigger || (door && !viewing && !visit.isError)) return;
    roomTrigger.current = null;
    if (document.activeElement !== trigger && document.activeElement !== document.body) return;
    const target = document.getElementById(
      door ? (visit.isError ? 'whale-return' : 'whale-visit-title') : 'whale-status',
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: door ? 'start' : 'nearest', inline: 'nearest' });
  }, [door, viewing, visit.isError, tab]);

  const deck = useCallback((id: DeckTabId, target?: string) => {
    setPure(false);
    lastTab.current = id;
    searchTrigger.current = null;
    setSocialFocus(target);
    setTab(id);
    setSettings(false);
  }, []);
  function closeDeck() {
    setTab(null);
    const trigger = searchTrigger.current?.isConnected
      ? searchTrigger.current
      : document.getElementById('whale-dock-' + lastTab.current);
    searchTrigger.current = null;
    trigger?.focus({ preventScroll: true });
    trigger?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  useEffect(() => soundEngine.mount(), []);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        document.querySelector('[role="alertdialog"]')
      )
        return;
      if (pure) setPure(false);
      else if (settings) setSettings(false);
      else if (tab) closeDeck();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [tab, settings, pure]);
  useEffect(() => {
    const notice = feedbackRef.current;
    if (!notice || !feedback || feedback.error) return;
    // A receipt can start below the fold. Keep it until the reader has seen
    // the entire message, without moving their next target or stealing focus.
    const header = document.querySelector('.nb-user-header');
    const viewport = window.visualViewport;
    let timer = 0;
    const readable = () => {
      if (document.hidden || notice.contains(document.activeElement)) return false;
      const rect = notice.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      return (
        rect.height > 0 &&
        rect.top >= Math.max(top, header?.getBoundingClientRect().bottom ?? 0) &&
        rect.bottom <= top + (viewport?.height ?? window.innerHeight) &&
        rect.left >= left &&
        rect.right <= left + (viewport?.width ?? window.innerWidth)
      );
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (readable())
        timer = window.setTimeout(() => {
          if (readable()) setFeedback(null);
        }, 4500);
    };
    const events: [EventTarget, string][] = [
      [window, 'scroll'],
      [window, 'resize'],
      [document, 'visibilitychange'],
      [notice, 'focusin'],
      [notice, 'focusout'],
    ];
    if (viewport) events.push([viewport, 'scroll'], [viewport, 'resize']);
    for (const [target, type] of events) target.addEventListener(type, schedule, { passive: true });
    schedule();
    return () => {
      for (const [target, type] of events) target.removeEventListener(type, schedule);
      window.clearTimeout(timer);
    };
  }, [feedback]);
  async function commit(
    perform: (recover: Recover) => Promise<Profile | null>,
    message?: string,
    onError?: (reason: string, code?: string) => void,
    summary?: ReactNode,
  ) {
    if (lock.current) return null;
    lock.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await client.cancelQueries({ queryKey: profileKey });
      const updated = await perform(recovery.ask(summary));
      if (updated) {
        client.setQueryData(profileKey, updated);
      } else {
        // Closing the result check is not a rejection. Do not reopen the
        // original checkout as if it were a new, unpaid order.
        const warning = t(
          '上次操作可能已完成。请先核对小筑进度和积分明细，再决定是否继续。',
          'Your last action may have gone through. Check your progress and credit history first.',
        );
        if (confirmation) setConfirmation(null);
        if (departure) setDeparture(null);
        if (tab === 'social') deck('logs');
        if (onError && !confirmation && !departure && tab !== 'social') onError(warning);
        else setFeedback({ message: warning, error: true });
        void data.refetch();
      }
      void client.invalidateQueries({ queryKey: ['user', 'games', 'whale-haven', 'neighbors'] });
      if (door) void visit.refetch();
      void client.invalidateQueries({ queryKey: ['user', 'games', 'snapshot'] });
      void client.invalidateQueries({ queryKey: ['user', 'games', 'whale-haven', 'availability'] });
      void client.invalidateQueries({ queryKey: coreKeys.session });
      const accountId =
        sessionAccountId ||
        (updated?.snapshot.playerUid !== undefined ? String(updated.snapshot.playerUid) : '');
      if (accountId) {
        void client.invalidateQueries({ queryKey: coreKeys.me(accountId) });
        void client.invalidateQueries({ queryKey: creditHistoryKeys.account(accountId) });
      } else {
        void client.invalidateQueries({ queryKey: coreKeys.all });
        void client.invalidateQueries({ queryKey: ['user', 'credit-history'] });
      }
      if (updated && message) setFeedback({ message, error: false });
      return updated;
    } catch (err) {
      const reason =
        err instanceof ApiError && err.code === 'insufficient_balance'
          ? t(
              '可用的游戏积分和通用积分合计不足，请减少购买份数或补充积分。',
              'Your available game and general credits do not cover this purchase. Reduce the quantity or add credits.',
            )
          : err instanceof Error
            ? err.message
            : t(
                '操作未完成，请刷新重试。',
                'The action could not be completed. Refresh and retry.',
              );
      if (onError) onError(reason, err instanceof ApiError ? err.code : undefined);
      else setFeedback({ message: reason, error: true });
      void data.refetch();
      return null;
    } finally {
      recovery.close();
      lock.current = false;
      setBusy(false);
    }
  }
  function receipt(command: Action, previous: Profile, updated: Profile) {
    const item = itemToUnlock(previous, command);
    if (item) {
      const unlocked =
        command.type === 'toggle_decor'
          ? t(`已解锁并布置${item.name}。`, `Unlocked and placed ${item.name}.`)
          : t(`已解锁并换上${item.name}。`, `Unlocked and equipped ${item.name}.`);
      return `${unlocked} ${unlockPriceText(previous, item.basePrice, t)}`;
    }
    switch (command.type) {
      case 'buy_feed': {
        const count = command.quantity ?? 1;
        const name = feedDisplayName(command.feedId, t);
        return t('已购入 ' + name + ' ×' + count + '。', 'Purchased ' + name + ' ×' + count + '.');
      }
      case 'harvest_pearls':
        return t('本次收益已入账。', 'Earnings collected.');
      case 'set_open':
        if (!command.open)
          return t('小筑已关闭，本次来往已结算。', 'Haven closed and visits settled.');
        break;
      case 'send_visit':
        return t('尾巴一摆，小鲸串门去啦。', 'A flick of the tail and she’s off for a visit!');
      case 'recall_home':
        return t('小鲸听到铃声，回家了。', 'Your whale heard the bell and came home.');
      case 'catch_guest':
        if (command.action === 'hire') return t('客鲸开始帮工了。', 'Your guest has started work.');
        if (command.action === 'treat')
          return t('已招待客鲸用餐。', 'You shared a meal with your guest.');
        return t(
          '客鲸已回家，本次来往已结算。',
          'Your guest is home and the visit has been settled.',
        );
      case 'spin_conch_gacha': {
        const prize = conchRewardCopy(updated.conch_reward, t);
        if (prize)
          return t(
            `抽到${prize.name}。${prize.destination}`,
            `You drew ${prize.name}. ${prize.destination}`,
          );
        return t(
          '海螺扭蛋已开启，本次奖励已领取。',
          'Conch draw complete. Your reward has been granted.',
        );
      }
    }
  }
  async function dispatch(command: Action, onError?: (reason: string, code?: string) => void) {
    if (!profile || lock.current) return false;
    if (command.type === 'interact') {
      const kind = command.zone === 'head' ? 'headpat' : 'poke';
      setImpulse({ seq: ++nextImpulse.current, kind });
      soundEngine.play(kind);
    }
    const prev = profile;
    const updated = await commit(
      (recover) => act(prev, command, recover),
      undefined,
      onError,
      confirmation && (
        <>
          <strong>{confirmation.title}</strong>
          <div>
            <ChoiceDetails choice={confirmation} profile={prev} />
          </div>
        </>
      ),
    );
    if (updated) {
      if (command.type === 'harvest_pearls' && prev.snapshot.home.unclaimedPearls > 0) {
        setLastBankCount(prev.snapshot.home.unclaimedPearls);
      }
      let message = receipt(command, prev, updated);
      if (
        prev.snapshot.interactionAffectionRemaining > 0 &&
        updated.snapshot.interactionAffectionRemaining === 0
      ) {
        const limit = t(
          '今天的 3 次羁绊奖励都领啦。想再摸摸头？当然可以。',
          'You’ve earned all three Bond XP rewards for today. More head pats? Of course!',
        );
        message = message ? `${message} ${limit}` : limit;
      }
      if (message) setFeedback({ message, error: false });
      if (command.type === 'chat' || command.type === 'interact')
        setSpokenReply(updated.snapshot.whale.tempEmotion?.line ?? '');
      const anim =
        command.type === 'use_feed'
          ? command.feedId === 'berry_teacake'
            ? 'teacake'
            : 'feed'
          : command.type === 'harvest_pearls'
            ? 'celebrate'
            : null;
      if (anim) setImpulse({ seq: ++nextImpulse.current, kind: anim });
      if (command.type !== 'interact')
        soundEngine.play(
          command.type === 'use_feed'
            ? 'feed_rice'
            : command.type === 'harvest_pearls'
              ? 'coin_harvest'
              : command.type === 'catch_guest'
                ? (('catch_' + command.action) as 'catch_gentle')
                : 'ui_click',
        );
      if (command.type === 'set_open' && !command.open) setView(null);
    }
    return !!updated;
  }
  function choose(command: Action) {
    if (!profile) return;
    const {
      settings: { values },
      snapshot,
    } = profile;
    const ask = (action: Action, title: string, description: ReactNode, confirmLabel: string) =>
      setConfirmation({
        command: action,
        title,
        description,
        confirmLabel,
        revision: profile.settings_revision,
        unitPrice: action.type === 'buy_feed' ? feedPriceMilli(values, action.feedId) : undefined,
        profileRevision: snapshot.revision,
      });
    if (command.type === 'use_feed' && command.feedId !== 'berry_teacake') {
      const { troughGrams, troughFeedType } = snapshot.home;
      const room = values.trough_grams - troughGrams;
      const serving = values['feed_' + command.feedId + '_grams'] ?? 180;
      const spill = Math.ceil(serving - room);
      // An occupied bowl rejects mixed staples and leaves its last 10 g of space alone.
      const canFill = troughGrams === 0 || (troughFeedType === command.feedId && room > 10);
      if (canFill && spill > 0 && (snapshot.inventory[command.feedId] ?? 0) > 0) {
        ask(
          { ...command, maxSpillGrams: spill },
          t('饭碗装不下整份口粮', 'The whole serving won’t fit'),
          t(
            `这份口粮有 ${serving} 克，预计最多会浪费 ${spill} 克。继续添饭会用掉整份。`,
            `This serving weighs ${serving} g. Up to ${spill} g may spill, and the whole serving will be used.`,
          ),
          t('仍然添饭', 'Fill anyway'),
        );
      } else {
        void dispatch({ ...command, maxSpillGrams: 0 });
      }
      return;
    }
    const item = itemToUnlock(profile, command);
    if (item) {
      ask(
        command,
        t('解锁', 'Unlock ') + item.name,
        unlockPriceText(profile, item.basePrice, t),
        t('确认', 'Confirm'),
      );
      return;
    }
    if (command.type === 'buy_feed') {
      ask(
        command,
        t('购入', 'Buy ') + feedDisplayName(command.feedId, t) + ' ×' + (command.quantity ?? 1),
        null,
        t('确认', 'Confirm'),
      );
    } else if (command.type === 'spin_conch_gacha') {
      ask(command, t('转动海螺扭蛋', 'Draw a conch reward'), null, t('确认', 'Confirm'));
    } else {
      void dispatch(command);
    }
  }
  const stageHost = useRef<HTMLDivElement>(null);
  const adopted = profile?.snapshot.whale.hasCompletedNaming;
  const showingAdoption = !adopted || editingAdoption;
  const { refetch: refreshProfile } = data;
  useLayoutEffect(() => {
    if (navigation.finished() || navigation.returning() !== '/games#game-privacy') return;
    if (!data.isFetchedAfterMount) {
      // A fresh cached profile would otherwise defer the return until the next poll.
      if (data.fetchStatus === 'idle') void refreshProfile({ cancelRefetch: false });
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (navigation.finished()) return;
      navigation.finish();
      if (!data.isError && profile?.settings.enabled && !showingAdoption)
        deck('social', 'whale-game-privacy');
    });
    return () => cancelAnimationFrame(frame);
  }, [
    navigation,
    data.isFetchedAfterMount,
    data.fetchStatus,
    refreshProfile,
    data.isError,
    profile?.settings.enabled,
    showingAdoption,
    deck,
  ]);
  function reviewAdoption(open: boolean) {
    setEditingAdoption(false);
    setAdoptionFailure('');
    if (profile?.social.open !== open) deck('social');
  }
  function editAdoption() {
    setEditingAdoption(true);
    setAdoptionFailure('');
  }
  useLayoutEffect(() => {
    const host = stageHost.current;
    if (!host || showingAdoption) return;
    const viewport = window.visualViewport;
    const resize = () => {
      const zoom =
        host.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const height = Math.min(window.innerHeight, viewport?.height || Infinity);
      host.style.setProperty('--whale-viewport', Math.floor(height / zoom) + 'px');
      const top = host.getBoundingClientRect().top + window.scrollY;
      host.style.setProperty(
        '--whale-stage-height',
        Math.min(860, Math.max(440, (window.innerHeight - top) / zoom - 12)) + 'px',
      );
    };
    resize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (observer && host.previousElementSibling) observer.observe(host.previousElementSibling);
    window.addEventListener('resize', resize);
    viewport?.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      viewport?.removeEventListener('resize', resize);
    };
  }, [showingAdoption]);
  const snap = profile?.snapshot;

  const header = (
    <PageHeader
      back={<GameBackLink />}
      title={t('鲸鱼湾小筑', 'Whale Haven')}
      description={
        t('', 'The original character dialogue and artwork are in Chinese.') || undefined
      }
      actions={
        snap ? (
          <dl className="game-wallets">
            <div>
              <dt>{t('游戏积分', 'Game credits')}</dt>
              <dd>
                <Amount value={String(snap.wallet.gameMilli)} unit="" wrapThousands />
              </dd>
            </div>
            <div>
              <dt>{t('通用积分', 'General credits')}</dt>
              <dd>
                <Amount value={String(snap.wallet.generalMilli)} unit="" wrapThousands />
              </dd>
            </div>
          </dl>
        ) : undefined
      }
    />
  );
  if (!profile || !snap)
    return (
      <div className="game-page">
        {header}
        {data.error ? (
          <ErrorState error={data.error} onRetry={() => void data.refetch()} />
        ) : (
          <LoadingState />
        )}
      </div>
    );
  if (!profile.settings.enabled)
    return (
      <div className="game-page">
        {header}
        <p>{t('鲸鱼湾暂未开放。', 'Whale Haven is closed.')}</p>
      </div>
    );
  const values = profile.settings.values;
  function toggleMenu() {
    const next = menu === 'drawer' ? 'sheet' : 'drawer';
    setMenu(next);
    try {
      localStorage.setItem(menuPreference, next);
    } catch {
      // The selected position still applies for this visit.
    }
    deck(tab ?? lastTab.current);
  }
  function returnHome() {
    if (door) roomTrigger.current = document.activeElement;
    setView(null);
    setTab(null);
    setSettings(false);
  }
  function preview(peer: NeighborStation) {
    roomTrigger.current = document.activeElement;
    setView(peer.id);
    setTab(null);
  }
  return (
    <div
      className="game-page whale-page"
      onKeyDownCapture={(event) => {
        // An action can move focus into a confirmation or back to its trigger before keyup.
        if (event.key !== 'Enter' || !event.repeat || event.nativeEvent.isComposing) return;
        const target = event.target;
        if (
          target instanceof HTMLButtonElement ||
          (target instanceof HTMLInputElement && target.form)
        )
          event.preventDefault();
      }}
    >
      {header}
      <div ref={stageHost} className="whale-haven" data-whale-theme={dark ? 'dark' : 'light'}>
        {showingAdoption ? (
          <WhaleNamingModal
            initialName={snap.whale.name}
            busy={busy}
            onEdit={editAdoption}
            saved={
              adopted
                ? { name: snap.whale.name, open: profile.social.open, keep: reviewAdoption }
                : undefined
            }
            failure={adopted ? undefined : adoptionFailure}
            onConfirmName={async (name, open) => {
              editAdoption();
              if (adopted) {
                if (await dispatch({ type: 'rename', name })) reviewAdoption(open);
              } else if (await dispatch({ type: 'adopt', name, open }, setAdoptionFailure)) {
                setEditingAdoption(false);
              }
            }}
          />
        ) : door && (visit.isError || !visit.data) ? (
          <section className="card">
            {visit.isError ? (
              <ErrorState
                error={visit.error}
                onRetry={() => {
                  roomTrigger.current = document.activeElement;
                  void visit.refetch();
                }}
              />
            ) : (
              <LoadingState />
            )}
            <button id="whale-return" type="button" className="nb-btn" onClick={returnHome}>
              {t('回到我的小筑', 'Return to my haven')}
            </button>
          </section>
        ) : (
          <OceanStage
            snapshot={snap}
            social={profile.social}
            values={values}
            neighborHouse={door ? visit.data : undefined}
            rigImpulse={impulse}
            faceCalibration={DEFAULT_FACE_CALIBRATION}
            showBonesDebug={false}
            rigReloadToken={0}
            theme={dark ? 'dark' : 'light'}
            pureView={pure}
            isMobileViewport={small}
            customBgUrl={bg}
            menuMode={effectiveMenu}
            isDeckOpen={!!tab && !settings}
            settingsOpen={settings}
            onToggleTheme={() => setDark(!dark)}
            onTogglePureView={() => setPure(!pure)}
            onChangeCustomBg={setBg}
            onToggleMenuMode={toggleMenu}
            onCloseDeck={closeDeck}
            onCloseSettings={() => setSettings(false)}
            onOpenWardrobe={() => deck('wardrobe')}
            onOpenFeed={() => deck('feed')}
            onReturnHome={returnHome}
            onViewNeighbor={(id) => {
              const p = snap.neighbors.find((n) => n.id === id);
              if (p) preview(p);
              else deck('social');
            }}
            onTogglePinNeighbor={(neighborId) =>
              void dispatch({ type: 'toggle_pin_neighbor', neighborId })
            }
            onOpenNeighborSearch={(trigger) => {
              deck('social', 'whale-neighbors');
              searchTrigger.current = trigger;
            }}
            onInteractWhale={(zone, streak) => {
              void dispatch({ type: 'interact', zone, streak });
              return zone === 'head' ? 'cheerful' : 'pout';
            }}
            onChatWithWhale={() => void dispatch({ type: 'chat' })}
            onHarvestPearls={() => void dispatch({ type: 'harvest_pearls' })}
            lastBankCount={lastBankCount}
            onQuickRefill={() => {
              const id =
                snap.home.troughGrams > 0
                  ? snap.home.troughFeedType
                  : ((['silver_fish', 'chazuke', 'sweet_shrimp'] as const).find(
                      (k) => (snap.inventory[k] ?? 0) > 0,
                    ) ?? 'silver_fish');
              if ((snap.inventory[id] ?? 0) > 0) choose({ type: 'use_feed', feedId: id });
              else deck('feed');
            }}
            onToggleSleep={(forceSleep) => void dispatch({ type: 'toggle_sleep', forceSleep })}
            onOpenGuestCatch={(id) => deck('social', id ? 'whale-guest-' + id : undefined)}
            onSendWhaleHere={(id) => {
              if (viewing?.id === id) setDeparture(viewing);
            }}
            onRecallWhale={() => void dispatch({ type: 'recall_home' })}
            busy={busy}
            onRenameWhale={(name, onError) => dispatch({ type: 'rename', name }, onError)}
            dockSlot={
              <FloatingDock
                profile={profile}
                activeTab={settings ? null : tab}
                isHome={!viewing}
                settingsOpen={settings}
                onHome={returnHome}
                onToggleSettings={() => setSettings(!settings)}
                onSelectTab={(id) => {
                  if (id === tab && !settings) closeDeck();
                  else deck(id);
                }}
              />
            }
            drawerSlot={
              tab && (
                <ControlDeck
                  activeTab={tab}
                  focusTarget={tab === 'social' ? socialFocus : undefined}
                  menuMode={effectiveMenu}
                  hidden={settings || pure}
                  onClose={closeDeck}
                  onToggleMenuMode={toggleMenu}
                >
                  {tab === 'feed' && (
                    <Backpack
                      snapshot={snap}
                      values={values}
                      onBuyFeed={(feedId, quantity) =>
                        choose({ type: 'buy_feed', feedId, quantity })
                      }
                      onUseFeed={(feedId) => choose({ type: 'use_feed', feedId })}
                      onToggleDecor={(decorId) => choose({ type: 'toggle_decor', decorId })}
                      onToggleAutoRefill={() => choose({ type: 'toggle_auto_refill' })}
                      onActivateAroma={() => choose({ type: 'activate_aroma' })}
                      onSpinConchGacha={() => choose({ type: 'spin_conch_gacha' })}
                    />
                  )}
                  {tab === 'wardrobe' && <WardrobePane profile={profile} dispatch={choose} />}
                  {tab === 'social' && (
                    <SocialPane
                      recovering={!!recovery.dialog}
                      profile={profile}
                      busy={busy}
                      dispatch={dispatch}
                      onActivity={() => deck('logs')}
                      onWallet={() => deck('exchange')}
                      onRefresh={() => {
                        void data.refetch();
                        if (door) void visit.refetch();
                      }}
                      refreshing={data.isFetching || visit.isFetching}
                      onPreview={preview}
                      onDepart={setDeparture}
                    />
                  )}
                  {tab === 'exchange' && (
                    <>
                      <ExchangePane
                        recovering={!!recovery.dialog}
                        profile={profile}
                        busy={busy}
                        onRefresh={() => void data.refetch()}
                        onCollect={() => void dispatch({ type: 'harvest_pearls' })}
                        onExchange={async (q, onError) =>
                          !!(await commit(
                            (recover) => exchange(q, recover),
                            t(
                              '兑换成功，通用积分已到账。',
                              'Exchange complete. General credits added.',
                            ),
                            onError,
                            <>
                              {t(
                                `用 ${q.source_pearls} 枚小鲸币兑换 ${q.quantity} 手，预计到账 `,
                                `Spend ${q.source_pearls} whale coins for ${q.quantity} ${q.quantity === '1' ? 'lot' : 'lots'}. You would receive `,
                              )}
                              <Amount
                                className="wh-confirm-amount"
                                value={q.net_general_milli}
                                unit={t('通用积分', 'general credits')}
                              />
                            </>,
                          ))
                        }
                      />
                      <DecorPane profile={profile} dispatch={choose} />
                    </>
                  )}
                  {tab === 'logs' && (
                    <>
                      <ActivityPane snapshot={snap} />
                      <Link to="/credits?category=whale_haven">
                        {t('查看小筑积分明细', 'View Whale Haven credit history')}
                      </Link>
                    </>
                  )}
                </ControlDeck>
              )
            }
          />
        )}
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {spokenReply}
        </span>
        {feedback && (
          <div
            ref={feedbackRef}
            className={'wh-feedback' + (feedback.error ? ' is-error' : '')}
            role={feedback.error ? 'alert' : 'status'}
          >
            <span>{feedback.message}</span>
            <button onClick={() => setFeedback(null)} aria-label={t('关闭提示', 'Dismiss message')}>
              ×
            </button>
          </div>
        )}
      </div>
      {departure && (
        <DepartureDialog
          recovering={!!recovery.dialog}
          neighbor={departure}
          dailyWageLimitReached={
            values.guest_wage_bp > 0 &&
            snap.wallet.dailySocialPearlsGained >= values.daily_social_pearls
          }
          busy={busy}
          dispatch={dispatch}
          onClose={() => setDeparture(null)}
        />
      )}
      {confirmation && !recovery.dialog && (
        <ActionConfirmation
          choice={confirmation}
          profile={profile}
          busy={busy}
          refreshing={data.isFetching}
          refreshFailed={data.isError}
          onRefresh={() => void data.refetch()}
          onReview={choose}
          onCancel={() => setConfirmation(null)}
          onConfirm={async () => {
            if (
              await dispatch(confirmation.command, (error, code) =>
                setConfirmation({ ...confirmation, error, conflict: code === 'conflict' }),
              )
            )
              setConfirmation(null);
          }}
        />
      )}
      {recovery.dialog}
    </div>
  );
}
export function WhaleHavenPage() {
  const navigation = useGameNavigation();
  return (
    <UserPageGate>
      <WhaleGame navigation={navigation} />
    </UserPageGate>
  );
}
