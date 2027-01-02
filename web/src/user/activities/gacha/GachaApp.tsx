import { hasOwn } from '@shared/utils/hasOwn';
import { imageUrl } from '../../imageUrl';
import { CreditNumber } from '@shared/components/CreditNumber';
import { BreakableDateText } from '@shared/components/BreakableDateText';
import { artSourceSet } from './art-resolution';
import { ArtworkImage, ArtworkBadge, ArtworkUnavailable } from '@shared/artwork/ArtworkImage';
import { useArtworkPolicy } from '@shared/artwork/context';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { spansViewportBottom } from '@shared/components/ui/observeStickyActions';
import { Button } from '@shared/components/ui/Button';
import { Tabs } from '@shared/components/ui/Tabs';
import { Field } from '@shared/components/ui/Field';
import { Fold } from '@shared/components/ui/Fold';
import { Toggle } from '@shared/components/ui/Toggle';
import { Note } from '@shared/components/ui/Note';
import { ApiError } from '@shared/query/http';
import { responseOutcomeUnknown, tryOperationKey } from '@shared/operations/api';
import { createPortal } from 'react-dom';
import { Icon } from '@shared/components/Icon';
import { PageHeader } from '@shared/components/States';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCredits, creditsToMilli } from '../../games/common/strict';
import { spendableGameMilli } from '../../games/common/spendable';
import { cards, cardById, themes, themeById, rarities, isRare } from './catalog';
import { Artwork } from './Artwork';
import { CardTile } from './CardTile';
import { Collection, RestrictedProgressNote } from './Collection';
import { collectionProgress } from './collection-progress';
import { useActionFeedback } from '../../components/useActionFeedback';
import { useGachaReading } from '../../components/activityNavigation';
import { placeReceipt } from './placeReceipt';
import { withWordBreaks } from '@shared/components/messageText';
import { Shop, TicketIcon } from './Shop';
import { pendingLabel } from './pendingLabel';
import { DrawReveal } from './DrawReveal';
import { voiceLines } from './voice';
import { GachaDialog } from './GachaDialog';
import { CardName } from './CardName';
import { isGachaAccountChange } from './session';
import { GachaAudio } from './audio';
import { freshPity, poolOpen, poolStatus } from './rules';
import type {
  Action,
  Card,
  DrawReceipt,
  GachaPort,
  Outcome,
  Preferences,
  Snapshot,
  Theme,
  Ticket,
} from './types';
import './gacha.css';
import { useOptionalAppearance } from '../../appearance/context';
import { MomentFromCollection } from '../../appearance/MomentFromCollection';

type Page = 'pools' | 'collection' | 'shop';
type PendingAction = { input: Action; key: string; message: string };

// Prefer a break between the date and clock, keeping the original locale separator.
function GachaDateTime({ value }: { value: string }) {
  const [date, space, clock] = value.split(/(\s+)(?=\d{1,2}:\d{2})/u);
  return (
    <>
      <span className="gacha-date-part">
        <BreakableDateText value={date} />
      </span>
      {space}
      {clock && <span className="gacha-date-part">{clock}</span>}
    </>
  );
}

function resultLocation(input?: Action) {
  switch (input?.action) {
    case 'buy':
    case 'redeem':
    case 'claim':
      return input;
    case 'check-in':
    case 'limited-check-in':
      return 'checkins' as const;
    default:
      return null;
  }
}
const noSecureKey = [
  '浏览器无法生成安全编号。本次未提交，请更新浏览器再试。',
  'This browser could not create a secure ID. Request not sent. Update your browser and retry.',
] as const;

function entryIdentity(scope: string) {
  const storageKey = 'nb.gacha.enter:' + scope;
  try {
    const stored = sessionStorage.getItem(storageKey);
    if (stored) return stored;
  } catch {
    // A blocked storage area still allows retries during this visit.
  }
  const key = tryOperationKey();
  if (key) {
    try {
      sessionStorage.setItem(storageKey, key);
    } catch {
      // Keep the same key in memory even when storage is full.
    }
  }
  return key;
}

function storedAction(scope: string): PendingAction | null {
  try {
    return JSON.parse(sessionStorage.getItem('nb.gacha.pending:' + scope) ?? 'null');
  } catch {
    return null;
  }
}
type Dialog = 'rules' | 'settings' | 'buy' | 'history' | 'previous-draw' | null;
type Rejection =
  { scope: 'draw'; poolId: string; message: string } | { scope: 'buy' | 'page'; message: string };
const errorCopy: Record<string, [string, string]> = {
  maintenance: [
    '站点正在维护，请稍后再来。',
    'The site is under maintenance. Please return later.',
  ],
  feature_disabled: [
    '活动暂未就绪，请稍后再来。',
    'The activity is not ready yet. Please return later.',
  ],
  'theme-incomplete': ['集齐这个主题后即可领取奖励。', 'Complete this theme to claim its reward.'],
  'tickets-insufficient': [
    '抽奖券不足，请先兑换所需票券。',
    'You need more tickets. Exchange credits first.',
  ],
  'credits-insufficient': [
    '可用积分不足，请调整兑换数量。',
    'Not enough credits for this quantity.',
  ],
  'fragments-insufficient': ['卡牌碎片不足。', 'Not enough card shards.'],
  'monthly-limit': ['本月剩余额度不足。', 'This exceeds your remaining monthly limit.'],
  'daily-limit': ['这件商品今天已经买过了。', 'You have already bought this offer today.'],
  'already-owned': ['这张卡已经在你的收藏中了。', 'This card is already in your collection.'],
  'already-claimed': ['这份奖励已经领取。', 'This reward has already been claimed.'],
  'pool-closed': [
    '奖池当前未开放，请选择其他奖池。',
    'This pool is currently closed. Please choose another.',
  ],
  'price-changed': [
    '兑换价格已更新，请确认当前价格后重试。',
    'Prices changed. Review the current price and try again.',
  ],
};

// Never trim a quantity to a prefix, clamp it or round a fraction to a
// whole ticket. Accept leading zeroes and exact whole-number decimals.
function ticketPayment(input: string, unitPrice: string, spendableGame: bigint) {
  const value = input.trim();
  if (!/^[0-9]+(?:\.0+)?$/.test(value)) return null;
  const quantity = Number(value);
  if (quantity < 1 || quantity > 100) return null;
  const total = creditsToMilli(unitPrice) * BigInt(quantity);
  const game = spendableGame < total ? spendableGame : total;
  return { quantity, total, game, general: total - game };
}

function poolArtwork(pool: Snapshot['pools'][number]) {
  return ['cover:' + pool.cover, ...pool.featured.map((id) => 'card:' + id)];
}

function canDisplayDraw(receipt: DrawReceipt) {
  return (
    Array.isArray(receipt?.items) &&
    receipt.items.length > 0 &&
    receipt.items.every(
      (item) =>
        typeof item?.card_id === 'string' &&
        hasOwn(cardById, item.card_id) &&
        typeof item.duplicate === 'boolean',
    )
  );
}

function matchesAction(input: Action, { draw, message }: Outcome) {
  const expired = message === 'receipt-expired';
  if (input.action !== 'draw') return !draw && !expired;
  if (!draw) return expired;
  // The current pool, name and ticket balance may all change before a replay.
  return (
    !expired &&
    draw.pool_id === input.pool_id &&
    canDisplayDraw(draw) &&
    draw.items.length === input.quantity
  );
}

function reviewPending(details: HTMLDivElement | null) {
  if (!details?.isConnected) return;
  details.focus({ preventScroll: true });
  if (document.activeElement !== details) return;
  const group = details.closest('.gacha-action-feedback');
  const dialog = details.closest('dialog');
  const height = window.visualViewport?.height ?? window.innerHeight;
  const available = Math.min(height, dialog?.getBoundingClientRect().height ?? height);
  if (group && group.getBoundingClientRect().height <= available) {
    group.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
  } else {
    details.scrollIntoView?.({ block: 'start', inline: 'nearest', behavior: 'instant' });
  }
}

function showDrawFeedback(target: Element, bar: HTMLElement | null) {
  if (bar?.contains(target)) {
    if (getComputedStyle(bar).position === 'fixed') return;
    const header = bar.ownerDocument.querySelector('.site-header');
    const start = Math.max(0, header?.getBoundingClientRect().bottom ?? 0);
    const end = bar.ownerDocument.documentElement.clientHeight;
    const rect = bar.getBoundingClientRect();
    // Keep the reason and the two actions together if they fit.
    if (rect.height <= end - start) {
      if (rect.top < start || rect.bottom > end) bar.scrollIntoView?.({ block: 'end' });
      return;
    }
  }
  target.scrollIntoView?.({ block: 'nearest' });
}

export function GachaApp({
  port,
  english = false,
  back,
  initialPoolId = 'permanent',
  poolSelection,
}: {
  port: GachaPort;
  english?: boolean;
  back?: ReactNode;
  initialPoolId?: string;
  poolSelection?: readonly [id: string, change: (id: string) => void];
}) {
  const formatDateTime = useDateTimeFormatter();
  const appearance = useOptionalAppearance();
  const artwork = useArtworkPolicy();
  const drawActions = useRef<HTMLDivElement | null>(null);
  const drawFeedback = useRef<HTMLParagraphElement | null>(null);
  const wallet = useRef<HTMLDivElement | null>(null);
  const cardTrigger = useRef<HTMLButtonElement | null>(null);
  const returnAfterReveal = useRef<HTMLElement | null>(null);
  const exchangedBalance = useRef<HTMLButtonElement | null>(null);
  const showReceipt = useCallback(
    (toast: HTMLDivElement | null) => placeReceipt(toast, exchangedBalance.current),
    [],
  );
  const measureDrawActions = useCallback((bar: HTMLDivElement | null) => {
    drawActions.current = bar;
    if (!bar) return;
    const root = bar.ownerDocument.documentElement;
    const measure = () => {
      // Retest the fixed layout when the message, text size or viewport changes.
      const wasShort = bar.dataset.inline === 'short';
      if (wasShort) delete bar.dataset.inline;
      let height = 0;
      if (getComputedStyle(bar).position === 'fixed') {
        const rect = bar.getBoundingClientRect();
        const top = Math.max(
          0,
          bar.ownerDocument.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0,
        );
        // Leave room for the tilted preview and its focus ring between the two bars.
        const preview = bar.closest('.gacha-app')?.querySelector('.gacha-hero-card');
        const needed = (preview?.getBoundingClientRect().height ?? 0) + 16;
        if (!spansViewportBottom(bar, rect)) {
          bar.dataset.inline = '';
        } else if (rect.top - top < Math.max(root.clientHeight / 4, needed)) {
          bar.dataset.inline = 'short';
        } else {
          height = bar.offsetHeight;
        }
      }
      root.style.setProperty('--gacha-drawbar-h', `${height}px`);
      const active = bar.ownerDocument.activeElement;
      if (!wasShort && bar.dataset.inline === 'short' && active && bar.contains(active)) {
        showDrawFeedback(active, bar);
      }
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(bar, { box: 'border-box' });
    window.addEventListener('resize', schedule);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
      root.style.removeProperty('--gacha-drawbar-h');
    };
  }, []);
  const t = (zh: string, en: string) => (english ? en : zh);
  const [state, setState] = useState<Snapshot | null>(null),
    [page, setPage] = useState<Page>('pools');
  const panel = useRef<HTMLDivElement>(null);
  const openFromFooter = useRef(false);
  useLayoutEffect(() => {
    if (!openFromFooter.current) return;
    openFromFooter.current = false;
    const target = panel.current;
    if (page !== 'collection' || !target) return;
    // The footer button disappears. Keep keyboard navigation in the new panel
    // without moving focus away from tabs selected in the top bar.
    target.focus({ preventScroll: true });
    if (document.activeElement === target)
      target.scrollIntoView?.({ block: 'start', inline: 'nearest', behavior: 'instant' });
  }, [page]);
  const localPool = useState(initialPoolId);
  const [poolId, setPoolId] = poolSelection ?? localPool;
  const [heroIndex, setHeroIndex] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null),
    [card, setCard] = useState<Card | null>(null),
    [group, setGroup] = useState<Theme | null>(null);
  const recoveryDetails = useRef<HTMLDivElement | null>(null);
  const dialogTrigger = useRef<{ button: HTMLButtonElement; purchase: boolean } | null>(null);
  function openDialog(next: Exclude<Dialog, 'previous-draw' | null>, trigger: HTMLButtonElement) {
    // A tap can open a dialog without ever focusing its button in WebKit.
    dialogTrigger.current = { button: trigger, purchase: next === 'buy' };
    if (next === 'history') void showHistory();
    else setDialog(next);
  }
  const [draw, setDraw] = useState<DrawReceipt | null>(null),
    [history, setHistory] = useState<DrawReceipt[]>([]);
  const [replay, setReplay] = useState<DrawReceipt | null>(null);
  useEffect(() => {
    const closed = dialog ? null : dialogTrigger.current;
    if (closed) dialogTrigger.current = null;
    // An unresolved purchase disables the wallet and replaces the summon buttons.
    const details = closed?.purchase ? recoveryDetails.current : null;
    const trigger =
      closed?.purchase && !closed.button.isConnected ? wallet.current : closed?.button;
    const target = returnAfterReveal.current ?? details ?? trigger;
    if (!target) return;
    returnAfterReveal.current = null;
    // The submit or retry button may be gone when the response arrives.
    // Finish after native dialog restoration, without leaving another open dialog.
    queueMicrotask(() => {
      if (!target.isConnected) return;
      const activeDialog = document.activeElement?.closest('dialog[open]');
      if (activeDialog && !activeDialog.contains(target)) return;
      if (target === details) return reviewPending(details);
      target.focus({ preventScroll: true });
      if (target !== document.activeElement) return;
      if (target === wallet.current && exchangedBalance.current) {
        exchangedBalance.current.scrollIntoView?.({
          block: 'center',
          inline: 'nearest',
          behavior: 'instant',
        });
      } else if (target === closed?.button) showDrawFeedback(target, drawActions.current);
      else if (getComputedStyle(target).position !== 'fixed') {
        target.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }, [draw, replay, dialog, card]);
  function closePreviousDraw() {
    returnAfterReveal.current = wallet.current;
    setDialog(null);
  }
  const [shopStale, setShopStale] = useState(false);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [openError, setOpenError] = useState<readonly [string, string]>();
  const [working, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [pendingState, setPendingState] = useState<PendingAction | null>(() =>
    storedAction(port.scope),
  );
  // Keep the message with its control only while the player remains there.
  const [feedbackLocation, setFeedbackLocation] = useState<
    ReturnType<typeof resultLocation> | 'page'
  >(() => (resultLocation(pendingState?.input) ? 'page' : null));
  const actionFeedback = useRef<HTMLDivElement>(null);
  const anchor = typeof feedbackLocation === 'object' ? feedbackLocation : null;
  const exchangedTicket = anchor?.action === 'buy' ? anchor.ticket : null;
  const beginFeedback = useActionFeedback(working, () => {
    if (exchangedTicket && !actionFeedback.current) {
      // Keep focus off the purchase buttons, but show the balance that changed.
      return { message: wallet.current, group: exchangedBalance.current, center: true };
    }
    return {
      message: exchangedTicket
        ? (recoveryDetails.current ?? actionFeedback.current)
        : actionFeedback.current,
      group: actionFeedback.current,
    };
  });
  function changePage(next: Page) {
    if (next !== page && feedbackLocation) setFeedbackLocation('page');
    setPage(next);
  }
  const [rejection, setRejection] = useState<Rejection | null>(null);
  const failedDraw = rejection?.scope === 'draw' ? rejection : null;
  const purchaseError = rejection?.scope === 'buy' ? rejection.message : '';
  const pageError = rejection?.scope === 'page' ? rejection.message : '';
  const exchangeIssue = dialog === 'buy' && !pendingState ? purchaseError || error : '';
  useEffect(() => {
    if (dialog !== 'buy' || working || pendingState?.input.action !== 'buy') return;
    reviewPending(recoveryDetails.current);
  }, [dialog, pendingState, working]);
  const exchangeFeedback = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const target = exchangeFeedback.current;
    if (!target || !exchangeIssue) return;
    // The submit or retry control was replaced by the progress message.
    // Keep the returning ticket tabs from scrolling past the result.
    target.focus({ preventScroll: true });
    if (document.activeElement === target) target.scrollIntoView?.({ block: 'nearest' });
  }, [exchangeIssue]);
  function clearPurchaseError() {
    if (purchaseError) setRejection(null);
  }
  useEffect(() => {
    const target = drawFeedback.current;
    // A disabled summon or a removed retry can leave keyboard focus on the page.
    // Do not interrupt someone who has already moved to another control.
    if (!failedDraw || working || !target) return;
    const bar = drawActions.current;
    // A tap in WebKit can leave focus on the surrounding group.
    if (
      document.activeElement !== document.body &&
      !(document.activeElement === bar && bar?.contains(target))
    )
      return;
    target.focus({ preventScroll: true });
    if (target === document.activeElement) showDrawFeedback(target, bar);
  }, [failedDraw, working]);
  const [ticket, setTicket] = useState<Ticket>('permanent'),
    [quantity, setQuantity] = useState('10');
  const [preferences, setPreferences] = useState<Preferences>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('nb.gacha.preferences') ?? 'null');
      if (saved) return { cardBackTell: true, ...saved };
    } catch {
      /* Use accessible defaults. */
    }
    return {
      music: false,
      sound: true,
      vibration: true,
      cardBackTell: true,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
  });
  const [motion, setMotion] = useState(true);
  const [audio] = useState(() => new GachaAudio());
  const enterKey = useRef<string | null>(null);
  const inFlight = useRef(false);
  const pending = useRef(pendingState);
  const focusChosenPool = useRef(false);
  const mounted = useRef(true);
  const busy = working || pendingState !== null;
  const [historyPage, setHistoryPage] = useState<{
    phase: 'ready' | 'loading' | 'failed';
    cursor?: string;
  }>({ phase: 'ready' });
  const historyRequest = useRef<AbortController | null>(null);
  const historyFocus = useRef<string | null>(null);
  const historyAction = useRef<HTMLButtonElement | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [receivedAt, setReceivedAt] = useState(() => Date.now());
  function accept(snapshot: Snapshot) {
    setReceivedAt(Date.now());
    setState(snapshot);
    setShopStale(false);
  }
  function remember(value: PendingAction | null) {
    pending.current = value;
    setPendingState(value);
    try {
      if (value) sessionStorage.setItem('nb.gacha.pending:' + port.scope, JSON.stringify(value));
      else sessionStorage.removeItem('nb.gacha.pending:' + port.scope);
    } catch {
      /* The same request remains recoverable in this visit. */
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelHistory();
    };
  }, []);
  useEffect(() => {
    if (!state) return;
    const now = state.server_time + Math.max(0, Math.floor((Date.now() - receivedAt) / 1000));
    const boundaries = state.pools
      .flatMap((pool) => [pool.starts_at, pool.ends_at])
      .filter((at): at is number => typeof at === 'number' && at > now);
    const next = Math.min(...boundaries);
    const update = () => setClock(Date.now());
    const timer = Number.isFinite(next)
      ? window.setTimeout(update, Math.min((next - now) * 1000 + 20, 2_147_483_647))
      : undefined;
    window.addEventListener('focus', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', update);
    };
  }, [state, receivedAt, clock]);
  useEffect(() => {
    let cancelled = false;
    async function open() {
      if (pending.current) return port.load();
      const key = (enterKey.current ??= entryIdentity(port.scope));
      if (!key) {
        throw new ApiError('crypto_unavailable', 'Secure request identity is unavailable.', 0);
      }
      const value = await port.act({ action: 'enter' }, key);
      try {
        sessionStorage.removeItem('nb.gacha.enter:' + port.scope);
      } catch {
        /* Optional storage. */
      }
      return value.snapshot;
    }
    void open()
      .then((value) => {
        if (!cancelled) {
          setReceivedAt(Date.now());
          setState(value);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled)
          setOpenError(
            cause instanceof ApiError && cause.code === 'crypto_unavailable' && cause.status === 0
              ? noSecureKey
              : ['暂时无法打开活动，请重试。', 'Could not open the activity. Please retry.'],
          );
      });
    return () => {
      cancelled = true;
    };
  }, [port, openAttempt]);
  useEffect(() => {
    try {
      localStorage.setItem('nb.gacha.preferences', JSON.stringify(preferences));
    } catch {
      /* Preferences still apply for this visit. */
    }
    if (!preferences.music) void audio.playMusic(false);
    const visibility = () => {
      if (document.hidden) audio.pause();
      else if (preferences.music) void audio.playMusic(true);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [audio, preferences]);
  useEffect(() => () => audio.dispose(), [audio]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  async function refreshAfterRejection(priceChanged: boolean) {
    if (priceChanged) {
      setShopStale(true);
      setError('');
    }
    try {
      const fresh = await port.load();
      if (!mounted.current) return;
      accept(fresh);
      if (priceChanged) setError(t(...errorCopy['price-changed']));
    } catch {
      // A rejected price must stay unavailable until we get a new snapshot.
    }
  }
  async function reloadPrices() {
    if (inFlight.current || pending.current) return;
    if (feedbackLocation) beginFeedback();
    inFlight.current = true;
    setBusy(true);
    try {
      await refreshAfterRejection(true);
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function act(input: Action, message = '') {
    if (inFlight.current) return;
    if (shopStale && (input.action === 'buy' || input.action === 'redeem')) return;
    if (pending.current && JSON.stringify(pending.current.input) !== JSON.stringify(input)) return;
    const previousOperation = pending.current;
    const key = previousOperation ? previousOperation.key : tryOperationKey();
    const target = resultLocation(input);
    if (!previousOperation || input.action === 'buy') setFeedbackLocation(target);
    if (target && dialog !== 'buy') beginFeedback();
    if (!key) {
      const reason = t(...noSecureKey);
      setError('');
      setNotice('');
      setRejection(
        input.action === 'draw'
          ? { scope: 'draw', poolId: input.pool_id, message: reason }
          : { scope: input.action === 'buy' && dialog === 'buy' ? 'buy' : 'page', message: reason },
      );
      return;
    }
    const operation = previousOperation ?? { input, key, message };
    remember(operation);
    inFlight.current = true;
    setBusy(true);
    setError('');
    setRejection(null);
    setNotice('');
    try {
      void audio.playMusic(preferences.music);
      const result = await port.act(operation.input, operation.key);
      if (!mounted.current) return;
      if (!matchesAction(operation.input, result)) {
        setError(
          input.action === 'redeem' || input.action === 'buy'
            ? t('兑换未核实。请先刷新页面。', 'Unverified. Reload first.')
            : target
              ? t('奖励未核实。请先刷新页面。', 'Unverified. Reload first.')
              : t(
                  '无法核对这次操作的明细。请刷新页面，再重试原操作。',
                  'Could not verify the details of this action. Reload the page and retry the original action.',
                ),
        );
        return;
      }
      remember(null);
      if (input.action === 'enter') {
        try {
          sessionStorage.removeItem('nb.gacha.enter:' + port.scope);
        } catch {
          /* Optional storage. */
        }
      }
      accept(result.snapshot);
      if (input.action === 'draw' || input.action === 'redeem' || input.action === 'claim')
        appearance?.refresh();
      if (result.draw) setDraw(result.draw);
      else if (result.message === 'receipt-expired') {
        setNotice('');
        setDialog('previous-draw');
      } else {
        setNotice(
          input.action === 'buy'
            ? t('抽奖券已到账', 'Tickets added')
            : operation.message || t('已完成', 'Done'),
        );
        if (input.action === 'claim') audio.cue('theme', preferences.sound);
        if (input.action === 'buy') setDialog(null);
      }
    } catch (cause) {
      if (!mounted.current) return;
      if (isGachaAccountChange(cause)) {
        // The server refused this attempt. A previous attempt may already have committed.
        if (!previousOperation) remember(null);
        setError(
          target
            ? t('登录账号已切换，请刷新核对。', 'Account changed. Reload to verify.')
            : t(
                '登录账号已切换，请刷新页面并核对账号。',
                'Your account changed. Reload and check which account you are using.',
              ),
        );
        return;
      }
      const code =
        cause instanceof ApiError ? cause.code : cause instanceof Error ? cause.message : '';
      const pair = errorCopy[code];
      const known = !!pair || (cause instanceof ApiError && !responseOutcomeUnknown(cause));
      if (known) {
        remember(null);
        const reason = pair
          ? t(...pair)
          : t(
              '本次操作未成功，请刷新后重试。',
              'This action was not completed. Refresh and try again.',
            );
        if (input.action === 'draw') {
          setRejection({ scope: 'draw', poolId: input.pool_id, message: reason });
        } else if (code !== 'price-changed') {
          // An unresolved purchase can also be retried from the activity page.
          const scope = input.action === 'buy' && dialog === 'buy' ? 'buy' : 'page';
          setRejection({ scope, message: reason });
        }
        await refreshAfterRejection(code === 'price-changed');
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function cancelHistory() {
    historyRequest.current?.abort();
    historyRequest.current = null;
    historyFocus.current = null;
  }
  async function showHistory(cursor?: string) {
    if (historyRequest.current) return;
    const request = new AbortController();
    historyRequest.current = request;
    setDialog('history');
    setHistoryPage({ cursor, phase: 'loading' });
    try {
      const result = await port.history(cursor, request.signal);
      if (historyRequest.current !== request) return;
      if (!Array.isArray(result.items) || !result.items.every(canDisplayDraw)) {
        setHistoryPage({ cursor, phase: 'failed' });
        return;
      }
      if (historyAction.current === document.activeElement) {
        historyFocus.current = result.items[0]?.id ?? null;
      }
      setHistory((previous) => (cursor ? [...previous, ...result.items] : result.items));
      setHistoryPage({ cursor: result.next_cursor, phase: 'ready' });
    } catch {
      if (historyRequest.current === request) setHistoryPage({ cursor, phase: 'failed' });
    } finally {
      if (historyRequest.current === request) historyRequest.current = null;
    }
  }
  const inspect = (value: Card, trigger: HTMLButtonElement) => {
    cardTrigger.current = trigger;
    setCard(value);
    setMotion(!preferences.reduced);
  };
  const selectedPool = state?.pools.find((p) => p.id === poolId);
  useGachaReading(
    !!state || !!openError,
    page === 'pools' &&
      !dialog &&
      !card &&
      !group &&
      !draw &&
      !replay &&
      !busy &&
      !error &&
      !notice &&
      !rejection &&
      selectedPool
      ? poolId
      : null,
    english,
  );
  if (!state) {
    const message = openError
      ? t(...openError)
      : t('正在打开星光收藏册…', 'Opening your book of starlight…');
    return (
      <div className="gacha-loading" role="status">
        <Icon name="spark" />
        <p>
          {withWordBreaks(message, [
            '打开',
            '星光',
            '收藏册',
            '浏览器',
            '生成',
            '安全',
            '编号',
            '更新',
            '再试',
          ])}
        </p>
        {openError && (
          <Button
            onClick={() => {
              setOpenError(undefined);
              setOpenAttempt((n) => n + 1);
            }}
          >
            {pendingState ? t('重新读取', 'Reload activity') : t('重试', 'Retry')}
          </Button>
        )}
      </div>
    );
  }
  // Keep the standard pool's rules available, but never switch a draw to it.
  const pool = selectedPool ?? state.pools[0];
  const summon = (trigger: HTMLButtonElement, quantity: 1 | 10) => {
    const available = state.tickets[pool.kind];
    if (available < quantity) {
      setTicket(pool.kind);
      setQuantity(String(quantity - available));
      openDialog('buy', trigger);
      return;
    }
    void act({ action: 'draw', pool_id: pool.id, quantity });
  };
  function selectPool(id: string) {
    setPoolId(id);
    setHeroIndex(0);
  }
  const collection = collectionProgress(state, artwork.allowed);
  const pity = state.pity[pool.group] ?? freshPity(pool.rules);
  const highlighted =
    pool.kind === 'limited'
      ? pool.featured
          .map((id) => cardById[id])
          .sort((a, b) => Number(isRare(b.rarity)) - Number(isRare(a.rarity)))
      : cards.filter((c) => c.theme === 'g');
  const hero =
    highlighted[heroIndex % highlighted.length] ?? cards.find((c) => c.id === 'g-chatgpt')!;
  const completeCount = themes.filter(
    (theme) =>
      !state.claimed.includes(theme.id) &&
      cards.filter((c) => c.theme === theme.id).every((c) => !!state.owned[c.id]),
  ).length;
  const unitPrice = state.shop[ticket === 'permanent' ? 'permanent_price' : 'limited_price'];
  const pointText = (milli: bigint) => {
    const integer = milli / 1000n,
      fraction = (milli % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
    return formatCredits(integer + (fraction ? '.' + fraction : ''));
  };
  const { game: availableGame, general: availableGeneral } = spendableGameMilli({
    balance: state.credits.general,
    gameBalance: state.credits.game,
  });
  const currentTime = state.server_time + Math.max(0, Math.floor((clock - receivedAt) / 1000));
  const status = poolStatus(pool, currentTime);
  const poolLabel = {
    upcoming: t('限定召唤 · 尚未开始', 'LIMITED · NOT STARTED'),
    ended: t('限定召唤 · 已结束', 'LIMITED · ENDED'),
    paused:
      pool.kind === 'permanent'
        ? t('常驻召唤 · 已暂停', 'STANDARD · PAUSED')
        : t('限定召唤 · 已暂停', 'LIMITED · PAUSED'),
    closed: t('限定召唤 · 未开放', 'LIMITED · CLOSED'),
    open:
      pool.kind === 'permanent'
        ? t('常驻召唤 · 永久开放', 'STANDARD · ALWAYS OPEN')
        : t('限定召唤 · 限时开放', 'LIMITED · OPEN NOW'),
  }[status];
  const poolNotice = {
    upcoming: t('奖池尚未开始，暂不可召唤。', 'Pool not started yet. Summoning unavailable.'),
    ended: t('奖池已结束，不可召唤。', 'This pool has ended.'),
    paused: t('奖池已暂停，暂不可召唤。', 'This pool is paused.'),
    closed: t('奖池未开放，暂不可召唤。', 'This pool is closed.'),
    open: null,
  }[status];
  const failedPool = failedDraw && state.pools.find((value) => value.id === failedDraw.poolId);
  const besideDraw = page === 'pools' && failedPool?.id === poolId;
  const failure = failedDraw && (
    <p
      className="gacha-draw-failure"
      ref={drawFeedback}
      tabIndex={-1}
      id="gacha-draw-failure"
      role="alert"
    >
      {!besideDraw && (
        <>
          <bdi>
            {failedPool
              ? english && failedPool.name_en
                ? failedPool.name_en
                : failedPool.name
              : t('原奖池已不在列表中', 'Original pool no longer listed')}
          </bdi>
          {' · '}
        </>
      )}
      {failedDraw.message}
    </p>
  );
  const drawDescription =
    [besideDraw && 'gacha-draw-failure', poolNotice && 'gacha-pool-notice']
      .filter(Boolean)
      .join(' ') || undefined;
  const currentState = { ...state, server_time: currentTime };
  const repeatPool = draw && state.pools.find((value) => value.id === draw.pool_id);
  function ticketCost(kind: Ticket, count: 1 | 10) {
    return t(
      `${count} 张${kind === 'limited' ? '限定' : '常驻'}券`,
      `${count} ${kind === 'limited' ? 'limited' : 'standard'} ${count === 1 ? 'ticket' : 'tickets'}`,
    );
  }
  const repeatQuantity = draw?.items.length;
  const canRepeat =
    !busy &&
    repeatPool &&
    (repeatQuantity === 1 || repeatQuantity === 10) &&
    poolOpen(repeatPool, currentTime) &&
    state.tickets[repeatPool.kind] >= repeatQuantity;
  const previous = pendingState?.input;
  const active = working ? previous : undefined;
  const drawing = active?.action === 'draw' && active.pool_id === pool.id ? active.quantity : null;
  const checkingStandard = active?.action === 'check-in';
  const checkingLimited = active?.action === 'limited-check-in';
  const originalPurchase = previous?.action === 'buy' ? previous : null;
  const originalLabel = previous && pendingLabel(previous, english);
  const reward = originalLabel && previous?.action !== 'redeem';
  const pendingSummary = reward
    ? error || t('结果待确认。不会重复领取。', 'Pending. No duplicate reward.')
    : error
      ? error + t('不会重复扣费。', ' No double charge.')
      : t('结果待确认。重试不会重复扣费。', 'Pending. Retry won’t charge twice.');
  const originalPool =
    previous?.action === 'draw' ? state.pools.find((p) => p.id === previous.pool_id) : undefined;
  const recovery =
    pendingState && !working ? (
      <Note
        tone="warn"
        action={
          <Button
            onClick={() => void act(pendingState.input, pendingState.message)}
            aria-label={t('重试原操作', 'Retry original action')}
          >
            {english && (originalLabel || originalPurchase) ? (
              <span>
                Retry<span className="gacha-retry-detail"> original action</span>
              </span>
            ) : (
              t('重试原操作', 'Retry original action')
            )}
          </Button>
        }
      >
        <div
          className="gacha-recovery"
          ref={recoveryDetails}
          tabIndex={-1}
          role="group"
          aria-label={t('未确认的操作', 'Pending action')}
        >
          {originalPurchase ? (
            <p className="gacha-recovery__item">
              <strong>
                {t(
                  `兑换 ${originalPurchase.quantity} 张${originalPurchase.ticket === 'limited' ? '限定' : '常驻'}抽奖券`,
                  `Exchange for ${originalPurchase.quantity} ${originalPurchase.ticket === 'limited' ? 'limited' : 'standard'} ${originalPurchase.quantity === 1 ? 'ticket' : 'tickets'}`,
                )}
              </strong>
            </p>
          ) : previous?.action === 'draw' ? (
            <p>
              <strong>
                {originalPool ? (
                  <>
                    {t('召唤', 'Summon')}
                    {' · '}
                    <bdi>
                      {english && originalPool.name_en ? originalPool.name_en : originalPool.name}
                    </bdi>
                    {' · '}
                    {ticketCost(originalPool.kind, previous.quantity)}
                  </>
                ) : (
                  t(
                    `原奖池已不在列表中 · 召唤 ${previous.quantity} 次`,
                    `Original pool no longer listed · Draw ×${previous.quantity}`,
                  )
                )}
              </strong>
            </p>
          ) : originalLabel ? (
            <p className="gacha-recovery__item">
              <strong>
                {withWordBreaks(originalLabel, [
                  '积分',
                  '碎片',
                  '购买',
                  '兑换',
                  '常驻券',
                  '限定券',
                  '月限量',
                  '不限量',
                  '集齐',
                  '奖励',
                  '签到',
                ])}
              </strong>
            </p>
          ) : null}
          {originalLabel || originalPurchase ? (
            <p>
              {withWordBreaks(pendingSummary, [
                '登录',
                '账号',
                '核对',
                '结果',
                '确认',
                '兑换',
                '重复',
                '扣费',
                '核实',
                '刷新',
                '页面',
                '切换',
                '奖励',
                '领取',
              ])}
            </p>
          ) : (
            <p>
              {error || t('还没收到结果。', 'No result yet.')}
              {t(
                '重试时，已完成的操作不会再扣费，未完成的会按原请求继续。',
                ' Retrying completes the original request if needed. You won’t be charged twice.',
              )}
            </p>
          )}
        </div>
      </Note>
    ) : null;
  const checkins = (
    <div className="gacha-checkins" role="group" aria-label={t('每日签到', 'Daily check-in')}>
      <Button
        size="sm"
        onClick={() =>
          void act(
            { action: 'check-in' },
            t('签到成功，常驻抽奖券 +1', 'Checked in · +1 standard ticket'),
          )
        }
        aria-busy={checkingStandard || undefined}
        data-claimed={state.checked_in || undefined}
        disabled={busy || state.checked_in}
      >
        <Icon name={state.checked_in ? 'check' : 'credits'} />
        {state.checked_in
          ? t('常驻券已领取', 'Standard claimed')
          : checkingStandard
            ? t('常驻券 · 领取中…', 'Claiming standard')
            : t('签到 · 常驻券 +1', 'Check in · +1 standard')}
      </Button>
      <Button
        size="sm"
        onClick={() =>
          void act(
            { action: 'limited-check-in' },
            t('签到成功，限定抽奖券 +1', 'Checked in · +1 limited ticket'),
          )
        }
        aria-busy={checkingLimited || undefined}
        data-claimed={state.limited_checked_in || undefined}
        disabled={busy || state.limited_checked_in}
      >
        <Icon name={state.limited_checked_in ? 'check' : 'credits'} />
        {state.limited_checked_in
          ? t('限定券已领取', 'Limited claimed')
          : checkingLimited
            ? t('限定券 · 领取中…', 'Claiming limited')
            : t('签到 · 限定券 +1', 'Check in · +1 limited')}
      </Button>
    </div>
  );
  const priceNotice = shopStale ? (
    <Note
      tone="warn"
      action={
        !working && (
          <Button onClick={() => void reloadPrices()}>{t('刷新价格', 'Reload prices')}</Button>
        )
      }
    >
      {working ? (
        <p role="status">{t('正在刷新价格…', 'Reloading prices…')}</p>
      ) : (
        <p>
          {withWordBreaks(
            t('价格变了，未兑换。请刷新后再确认。', 'Price changed. No exchange. Reload to check.'),
            ['价格', '兑换', '刷新', '确认'],
          )}
        </p>
      )}
    </Note>
  ) : null;
  const pageProblem = pageError || (dialog !== 'buy' && !pendingState && error);
  const pageNotice = pageProblem ? (
    <Note tone="bad">
      {withWordBreaks(pageProblem, [
        '卡牌',
        '碎片',
        '不足',
        '额度',
        '兑换',
        '价格',
        '刷新',
        '集齐',
        '主题',
        '奖励',
        '领取',
        '已经',
      ])}
    </Note>
  ) : dialog !== 'buy' ? (
    (recovery ?? priceNotice)
  ) : null;
  const feedback =
    feedbackLocation && pageNotice ? (
      <div className="gacha-action-feedback" ref={actionFeedback} tabIndex={-1}>
        {pageNotice}
      </div>
    ) : null;
  const offerFeedback =
    page === 'shop' && !shopStale && feedback && anchor?.action === 'redeem'
      ? { product: anchor.product, content: feedback }
      : undefined;
  const claimFeedback =
    page === 'collection' && feedback && anchor?.action === 'claim'
      ? { theme: anchor.theme, content: feedback }
      : undefined;
  const checkinFeedback = page === 'pools' && feedbackLocation === 'checkins' && feedback;
  const payment = ticketPayment(quantity, unitPrice, ticket === 'permanent' ? availableGame : 0n);
  return (
    <div
      className={'gacha-app' + (preferences.reduced ? ' gacha-static' : '')}
      onKeyDownCapture={(event) => {
        // A ticket purchase can return focus to Summon while Enter is still held.
        if (event.key === 'Enter' && event.repeat && event.target instanceof HTMLButtonElement)
          event.preventDefault();
      }}
    >
      <PageHeader
        title={t('真·抽卡模拟器', 'The Gacha Simulator')}
        eyebrow={t('悠哉珍藏', 'NONBIRI · COLLECTION')}
        back={back}
        className="gacha-page-header"
        actions={
          <div className="gacha-header-actions">
            <Button
              variant="ghost"
              aria-label={t('规则', 'Rules')}
              onClick={(event) => openDialog('rules', event.currentTarget)}
            >
              <Icon name="help" />
              <span>{t('规则', 'Rules')}</span>
            </Button>
            <Button
              variant="ghost"
              aria-label={t('声音与动效', 'Sound & motion')}
              onClick={(event) => openDialog('settings', event.currentTarget)}
            >
              <Icon name="sound" />
              <span>{t('声音与动效', 'Sound & motion')}</span>
            </Button>
            <Button
              variant="ghost"
              aria-label={t('抽卡记录', 'History')}
              onClick={(event) => openDialog('history', event.currentTarget)}
            >
              <Icon name="history" />
              <span>{t('抽卡记录', 'History')}</span>
            </Button>
          </div>
        }
      />
      <div className="gacha-shell">
        <div className="gacha-topbar">
          <Tabs
            label={t('活动导航', 'Activity navigation')}
            value={page}
            onChange={changePage}
            tabs={[
              {
                value: 'pools',
                id: 'gacha-tab-pools',
                label: (
                  <>
                    <Icon name="spark" />
                    {t('星光召唤', 'Summon')}
                  </>
                ),
              },
              {
                value: 'collection',
                id: 'gacha-tab-collection',
                label: (
                  <>
                    <Icon name="book" />
                    {t('我的图鉴', 'Collection')}
                    {completeCount > 0 && <span className="gacha-reward-dot">{completeCount}</span>}
                  </>
                ),
              },
              {
                value: 'shop',
                id: 'gacha-tab-shop',
                label: (
                  <>
                    <Icon name="resources" />
                    {t('神秘商店', 'Mystery shop')}
                  </>
                ),
              },
            ]}
            panelId="gacha-panel-0"
          />
          <div
            className="gacha-wallet"
            ref={wallet}
            tabIndex={-1}
            role="group"
            aria-label={t('抽奖券余额', 'Ticket balances')}
          >
            <Button
              variant="ghost"
              ref={exchangedTicket === 'permanent' ? exchangedBalance : undefined}
              disabled={busy}
              onClick={(event) => {
                setTicket('permanent');
                openDialog('buy', event.currentTarget);
              }}
              title={t('兑换常驻抽奖券', 'Buy standard tickets')}
            >
              <TicketIcon />
              <span>
                <small>{t('常驻券', 'Standard')}</small>
                <strong>{state.tickets.permanent.toLocaleString()}</strong>
              </span>
              <b>{t('兑换', 'Get')}</b>
            </Button>
            <Button
              variant="ghost"
              ref={exchangedTicket === 'limited' ? exchangedBalance : undefined}
              disabled={busy}
              onClick={(event) => {
                setTicket('limited');
                openDialog('buy', event.currentTarget);
              }}
              title={t('兑换限定抽奖券', 'Buy limited tickets')}
            >
              <TicketIcon limited />
              <span>
                <small>{t('限定券', 'Limited')}</small>
                <strong>{state.tickets.limited.toLocaleString()}</strong>
              </span>
              <b>{t('兑换', 'Get')}</b>
            </Button>
          </div>
        </div>
        <div
          className="nb-tab-content"
          role="tabpanel"
          id="gacha-panel-0"
          ref={panel}
          aria-labelledby={'gacha-tab-' + page}
          tabIndex={0}
        >
          {!offerFeedback && !claimFeedback && !checkinFeedback && (feedback ?? pageNotice)}
          {!besideDraw && failure}
          {page === 'pools' && !selectedPool && (
            <div className="gacha-pool-nav">
              <div className="gacha-pool-choice" role="group" aria-labelledby="gacha-pool-missing">
                <p id="gacha-pool-missing" role="status">
                  {t(
                    '原奖池已不在列表中。请选择要查看的奖池。',
                    'The original pool is no longer listed. Choose a pool to view.',
                  )}
                </p>
                {state.pools.map((p) => (
                  <Button
                    key={p.id}
                    onClick={() => {
                      focusChosenPool.current = true;
                      selectPool(p.id);
                    }}
                  >
                    <span>
                      {p.kind === 'permanent' ? t('常驻', 'Standard') : t('限定', 'Limited')}
                      {' · '}
                      <bdi>{english && p.name_en ? p.name_en : p.name}</bdi>
                    </span>
                    <ArtworkBadge artworkKey={poolArtwork(p)} />
                  </Button>
                ))}
              </div>
              {checkins}
              {checkinFeedback}
            </div>
          )}
          {page === 'pools' && selectedPool && (
            <>
              <div className="gacha-pool-nav">
                {state.pools.length === 1 ? (
                  <div className="gacha-pool-single" id={'gacha-pool-tab-' + pool.id}>
                    <span>{english && pool.name_en ? pool.name_en : pool.name}</span>
                    <ArtworkBadge artworkKey={poolArtwork(pool)} />
                  </div>
                ) : (
                  <Tabs
                    label={t('选择奖池', 'Choose a pool')}
                    value={pool.id}
                    onChange={selectPool}
                    tabs={state.pools.map((p) => ({
                      value: p.id,
                      id: 'gacha-pool-tab-' + p.id,
                      label: (
                        <>
                          <span>{english && p.name_en ? p.name_en : p.name}</span>
                          <ArtworkBadge artworkKey={poolArtwork(p)} />
                        </>
                      ),
                    }))}
                    panelId="gacha-panel-1"
                  />
                )}
                {checkins}
                {checkinFeedback}
              </div>
              <div
                className="nb-tab-content"
                role={state.pools.length === 1 ? undefined : 'tabpanel'}
                id="gacha-panel-1"
                aria-labelledby={state.pools.length === 1 ? undefined : 'gacha-pool-tab-' + pool.id}
                tabIndex={state.pools.length === 1 ? undefined : 0}
              >
                <section
                  className={'gacha-banner gacha-banner--' + pool.cover}
                  aria-labelledby="gacha-pool-title"
                >
                  <ArtworkImage
                    artworkKey={'cover:' + pool.cover}
                    fallbackSrc={imageUrl('/assets/gacha/covers/permanent.webp')}
                    className="gacha-banner__back"
                    src={imageUrl('/assets/gacha/covers/' + pool.cover + '.webp')}
                    srcSet={artSourceSet(
                      '/assets/gacha/covers/' + pool.cover + '.webp',
                      ['l', 'm'].includes(pool.cover) ? 1600 : 1672,
                    )}
                    sizes="(width < 80rem) 100vw, 80rem"
                    alt=""
                  />
                  <div className="gacha-banner__haze" />
                  <div className="gacha-banner__copy">
                    <span className="gacha-kicker">{poolLabel}</span>
                    <ArtworkBadge artworkKey={'cover:' + pool.cover} />
                    <ArtworkUnavailable artworkKey={'cover:' + pool.cover} />
                    <h2
                      id="gacha-pool-title"
                      tabIndex={-1}
                      ref={(heading) => {
                        if (heading && focusChosenPool.current) {
                          focusChosenPool.current = false;
                          heading.focus({ preventScroll: true });
                          heading.scrollIntoView?.({ block: 'center' });
                        }
                      }}
                    >
                      {english && pool.name_en ? pool.name_en : pool.name}
                    </h2>
                    <p className="gacha-banner__tagline">
                      {pool.kind === 'permanent'
                        ? t('让每一次相遇，都闪闪发光。', 'Let every encounter shine.')
                        : t(themeById[hero.theme].tagline, themeById[hero.theme].tagline_en)}
                    </p>
                    <div className="gacha-banner__divider">
                      <Icon name="spark" />
                    </div>
                    <p className="gacha-banner__description">
                      {pool.kind === 'permanent'
                        ? t(
                            '翻开这一页，看看今天会遇见谁。',
                            'Turn the page. Who will you meet today?',
                          )
                        : t(
                            '这一期，奖池里既有限定卡，也有常驻卡。',
                            'This pool includes the featured cards and the standard collection.',
                          )}
                    </p>
                    <span className="gacha-banner__tag">
                      {pool.kind === 'permanent'
                        ? t('全部常驻卡牌', 'All permanent cards')
                        : t('规则相同的限定池共享保底', 'Shared pity for matching limited pools')}
                    </span>
                    {status === 'upcoming' && (
                      <p className="gacha-banner__time">
                        {t('开始时间 ', 'Starts ')}
                        <GachaDateTime value={formatDateTime(pool.starts_at)} />
                      </p>
                    )}
                    {pool.ends_at !== null && (
                      <p className="gacha-banner__time">
                        {status === 'ended' ? t('结束时间 ', 'Ended ') : t('开放至 ', 'Until ')}
                        <GachaDateTime value={formatDateTime(pool.ends_at)} />
                      </p>
                    )}
                    {state.newcomer && pool.kind === 'permanent' && (
                      <p className="gacha-newcomer">
                        <Icon name="spark" />
                        {t(
                          '见面礼 10 券已到账 · 首次十连必得 SSR',
                          '10 welcome tickets · your first ten-pull guarantees SSR',
                        )}
                      </p>
                    )}
                  </div>
                  <div className="gacha-banner__art">
                    <div className="gacha-halo" />
                    <button
                      className={'gacha-hero-card gacha-card--' + hero.rarity}
                      onClick={(event) => inspect(hero, event.currentTarget)}
                      aria-label={t('查看 ', 'Inspect ') + (english ? hero.name_en : hero.name)}
                    >
                      <Artwork key={hero.id} card={hero} full />
                      <ArtworkBadge artworkKey={'card:' + hero.id} />
                      <span className="gacha-hero-card__rank">{hero.rarity}</span>
                      <span className="gacha-hero-card__name">
                        <small>
                          {t(themeById[hero.theme].name, themeById[hero.theme].name_en)}
                        </small>
                        <strong>{hero.character}</strong>
                      </span>
                    </button>
                    <div
                      className="gacha-character-picker"
                      aria-label={t('展示角色', 'Featured characters')}
                    >
                      {highlighted.map((c, index) => (
                        <button
                          key={c.id}
                          onClick={() => setHeroIndex(index)}
                          aria-pressed={hero.id === c.id}
                          aria-label={c.character}
                          title={c.character}
                        >
                          <ArtworkImage
                            artworkKey={'card:' + c.id}
                            src={imageUrl(c.thumb)}
                            alt={c.character}
                          />
                          <ArtworkBadge artworkKey={'card:' + c.id} />
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
                <div className="gacha-drawbar">
                  <div className="gacha-pity">
                    <div>
                      <span>{t('距离必得 SR 或以上', 'SR or better within')}</span>
                      <strong>
                        {Math.max(1, Math.min(pity.sr_limit, pool.rules.sr_pity) - pity.sr)}{' '}
                        <small>{t('抽', 'pulls')}</small>
                      </strong>
                    </div>
                    <div>
                      <span>{t('距离必得 SSR', 'SSR within')}</span>
                      <strong>
                        {Math.max(1, Math.min(pity.ssr_limit, pool.rules.ssr_pity) - pity.ssr)}{' '}
                        <small>{t('抽', 'pulls')}</small>
                      </strong>
                    </div>
                    {pool.kind === 'limited' && (pool.rules.ssr_guarantee_misses ?? 1) > 1 && (
                      <p className="gacha-special-progress">
                        {t('SP 大保底：连续未中 ', 'SP guarantee: consecutive misses ')}
                        <strong>
                          {pity.ssr_misses ?? 0} / {pool.rules.ssr_guarantee_misses}
                        </strong>
                        {t(' · 与普通限定池独立', ' · independent of regular limited pools')}
                      </p>
                    )}
                    {pool.kind === 'limited' && (pity.sr_featured || pity.ssr_featured) && (
                      <p>
                        {[pity.sr_featured && 'SR', pity.ssr_featured && 'SSR']
                          .filter(Boolean)
                          .join(' / ')}{' '}
                        {t('下次同档必为限定', 'next hit guaranteed featured')}
                      </p>
                    )}
                  </div>
                  <div
                    ref={measureDrawActions}
                    tabIndex={-1}
                    role="group"
                    aria-labelledby="gacha-pool-title"
                    className={
                      'gacha-draw-actions' +
                      (drawDescription ? ' gacha-draw-actions--unavailable' : '')
                    }
                  >
                    {recovery ? (
                      <Button
                        className="gacha-draw-actions__review"
                        onClick={() => reviewPending(recoveryDetails.current)}
                      >
                        {t('查看未确认的操作', 'Review pending action')}
                      </Button>
                    ) : (
                      <>
                        {besideDraw && failure}
                        {poolNotice && (
                          <p className="gacha-draw-actions__notice" id="gacha-pool-notice">
                            {poolNotice}
                          </p>
                        )}
                        <Button
                          aria-busy={drawing === 1 || undefined}
                          aria-describedby={drawDescription}
                          disabled={busy || status !== 'open'}
                          onClick={(event) => summon(event.currentTarget, 1)}
                        >
                          <Icon name="spark" />
                          <span>
                            {drawing === 1
                              ? t('单抽中…', 'Drawing one…')
                              : t('召唤一次', 'Summon once')}
                            <small>
                              1{' '}
                              {pool.kind === 'permanent'
                                ? t('常驻券', 'standard ticket')
                                : t('限定券', 'limited ticket')}
                            </small>
                          </span>
                        </Button>
                        <Button
                          variant="primary"
                          aria-busy={drawing === 10 || undefined}
                          aria-describedby={drawDescription}
                          disabled={busy || status !== 'open'}
                          onClick={(event) => summon(event.currentTarget, 10)}
                        >
                          <Icon name="spark" />
                          <span>
                            {drawing === 10
                              ? t('十连中…', 'Drawing ten…')
                              : t('十次召唤', 'Summon ten')}
                            <small>
                              10{' '}
                              {pool.kind === 'permanent'
                                ? t('常驻券', 'standard tickets')
                                : t('限定券', 'limited tickets')}
                            </small>
                          </span>
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                <div className="gacha-underbar">
                  <p>
                    {t(
                      '每抽 1 张卡 · 重复卡变成 1 枚碎片，SP 与 SSR 共用',
                      'One card per pull · each duplicate gives one shard. SP shares SSR shards.',
                    )}
                  </p>
                  <Button
                    variant="link"
                    size="sm"
                    onClick={(event) => openDialog('rules', event.currentTarget)}
                  >
                    {t('查看概率与保底规则', 'Rates & guarantees')}
                  </Button>
                </div>
                <div className="gacha-home-bottom">
                  <div>
                    <span className="gacha-eyebrow">
                      {withWordBreaks(t('下一段旅程', 'YOUR NEXT CHAPTER'), ['下一段', '旅程'])}
                    </span>
                    <h3>
                      {withWordBreaks(t('有些美好，要一起才完整', 'Some memories need everyone'), [
                        '有些',
                        '美好',
                        '要一起',
                        '才完整',
                      ])}
                    </h3>
                    <p>
                      {withWordBreaks(
                        t(
                          '集齐主题就能看完整插画，记得在收藏册里领奖。',
                          'Complete a theme for the full illustration. Claim your reward in the collection.',
                        ),
                        ['集齐', '主题', '就能', '完整', '插画', '记得在', '收藏册', '领奖'],
                      )}
                    </p>
                  </div>
                  <div className="gacha-collection-summary">
                    <Button
                      onClick={() => {
                        openFromFooter.current = true;
                        changePage('collection');
                      }}
                    >
                      <Icon name="book" />
                      <span className="gacha-open-label">
                        {english ? (
                          'Open your collection'
                        ) : (
                          <>
                            翻开
                            <wbr />
                            收藏册
                          </>
                        )}
                      </span>
                      <span className="gacha-open-count">
                        {collection.collected} / {collection.total}
                      </span>
                    </Button>
                    {collection.restricted && <RestrictedProgressNote english={english} />}
                  </div>
                </div>
              </div>
            </>
          )}
          {page === 'collection' && (
            <Collection
              state={state}
              feedback={claimFeedback}
              english={english}
              busy={busy}
              act={(a, m) => void act(a, m)}
              inspect={inspect}
              viewGroup={setGroup}
            />
          )}
          {page === 'shop' && !shopStale && (
            <Shop
              state={currentState}
              feedback={offerFeedback}
              english={english}
              busy={busy}
              act={(a, m) => void act(a, m)}
              inspect={inspect}
            />
          )}
          <footer className="gacha-footer">
            <p>
              {withWordBreaks(
                t(
                  '抽卡没有常规积分收益，卡牌不能交易或换回积分。每集齐一个主题，可到收藏册领一次奖励。',
                  'Draws have no regular credit payout. You can’t trade cards or turn them into credits. Claim one reward per complete theme in your collection.',
                ),
                [
                  '抽卡',
                  '常规',
                  '积分',
                  '收益',
                  '卡牌',
                  '不能',
                  '交易',
                  '换回',
                  '集齐',
                  '主题',
                  '收藏册',
                  '奖励',
                ],
              )}
            </p>
            <span>{t('悠哉 · 收集一点点开心', 'NONBIRI · COLLECT A LITTLE JOY')}</span>
          </footer>
        </div>
      </div>
      {notice &&
        createPortal(
          <div
            className="gacha-toast"
            data-exchange={exchangedTicket || undefined}
            role="status"
            ref={showReceipt}
          >
            <Icon name="check" />
            <span>
              {withWordBreaks(notice, [
                '常驻',
                '限定',
                '签到',
                '抽奖券',
                '主题',
                '奖励',
                '领取',
                '兑换',
                '到账',
                '收藏',
                '成功',
                '购买',
              ])}
            </span>
          </div>,
          document.body,
        )}
      {draw && (
        <DrawReveal
          key={draw.id}
          receipt={draw}
          preferences={preferences}
          audio={audio}
          english={english}
          onClose={() => {
            returnAfterReveal.current =
              draw.pool_id === poolId && drawActions.current ? drawActions.current : wallet.current;
            setDraw(null);
          }}
          repeat={
            canRepeat
              ? {
                  poolName: english && repeatPool.name_en ? repeatPool.name_en : repeatPool.name,
                  cost: ticketCost(repeatPool.kind, repeatQuantity),
                  run: () => {
                    setDraw(null);
                    void act({ action: 'draw', pool_id: draw.pool_id, quantity: repeatQuantity });
                  },
                }
              : undefined
          }
        />
      )}
      {replay && (
        <DrawReveal
          key={replay.id}
          receipt={replay}
          preferences={preferences}
          audio={audio}
          english={english}
          onClose={() => {
            returnAfterReveal.current = cardTrigger.current;
            cardTrigger.current = null;
            setReplay(null);
          }}
          replay
        />
      )}
      {card && (
        <GachaDialog
          title={t(card.name, card.name_en)}
          closeLabel={t('关闭', 'Close')}
          onClose={() => {
            // Removing the dialog can change the column count before focus returns.
            returnAfterReveal.current = cardTrigger.current;
            cardTrigger.current = null;
            setCard(null);
          }}
          className={state.owned[card.id] ? 'gacha-spotlight' : 'gacha-card-info'}
        >
          {state.owned[card.id] ? (
            <div className="gacha-spotlight__stage">
              <Artwork key={card.id} card={card} full animated={motion && !preferences.reduced} />
              <div className="gacha-spotlight__caption">
                <span>{card.rarity}</span>
                <h3>
                  <CardName name={t(card.name, card.name_en)} />
                </h3>
              </div>
            </div>
          ) : (
            <>
              <CardTile card={card} english={english} showRating={false} />
              <h3>{t('等待与你相遇', 'Waiting to meet you')}</h3>
              <p>
                {withWordBreaks(
                  t('获得后可欣赏完整卡面。', 'Collect this card to view the full illustration.'),
                  ['完整卡面'],
                )}
              </p>
            </>
          )}
          <p>
            {withWordBreaks(
              card.source === 'permanent'
                ? t('常驻卡牌 · 可从全部奖池获得', 'Permanent · available in every pool')
                : card.source === 'shop'
                  ? t('神秘商店专属 · 不参与抽取', 'Mystery shop exclusive · not in any pool')
                  : state.pools.some(
                        (p) => poolOpen(p, currentTime) && p.featured.includes(card.id),
                      )
                    ? t(
                        '限定奖池与期间神秘商店可得',
                        'Available in an open limited pool and its shop',
                      )
                    : t('限定卡牌 · 当前暂无获取途径', 'Limited card · not currently available'),
              ['常驻', '卡牌', '奖池', '神秘商店', '专属', '抽取', '可得'],
            )}
          </p>
          {state.owned[card.id] && (
            <p className="gacha-owned-voice">
              {voiceLines(card.id, english).map((line, i) => (
                <span key={i}>{line}</span>
              ))}
            </p>
          )}
          {state.owned[card.id] && (
            <p>
              {t('初次相遇：', 'First collected: ')}
              <GachaDateTime value={formatDateTime(state.owned[card.id].at)} />
            </p>
          )}
          {state.owned[card.id] && isRare(card.rarity) && !preferences.reduced && (
            <Button onClick={() => setMotion(!motion)}>
              <Icon name={motion ? 'pause' : 'play'} />
              {motion ? t('暂停动态', 'Pause animation') : t('播放动态', 'Play animation')}
            </Button>
          )}
          {state.owned[card.id] && isRare(card.rarity) && (
            <div className="gacha-replay-actions">
              {[false, true].map((duplicate) => (
                <Button
                  key={String(duplicate)}
                  onClick={() => {
                    setReplay({
                      id: 'replay-' + card.id + (duplicate ? '-again' : '-first'),
                      pool_id: card.theme,
                      pool_name: themeById[card.theme].name,
                      created_at: state.owned[card.id].at,
                      items: [{ card_id: card.id, duplicate, guarantee: 'none' }],
                    });
                    setCard(null);
                  }}
                >
                  {duplicate
                    ? t('回看重逢', 'Replay reunion')
                    : t('回看初遇', 'Replay first encounter')}
                </Button>
              ))}
            </div>
          )}
          {state.owned[card.id] && (
            <MomentFromCollection key={card.id} artworkKey={'card:' + card.id} />
          )}
        </GachaDialog>
      )}
      {group && (
        <GachaDialog
          title={t(group.name, group.name_en)}
          closeLabel={t('关闭', 'Close')}
          onClose={() => setGroup(null)}
          className="gacha-group-view"
        >
          <ArtworkImage
            artworkKey={'illustration:' + group.id}
            src={group.art}
            srcSet={artSourceSet(group.art, ['l', 'm'].includes(group.id) ? 1600 : 1672)}
            sizes="90vw"
            alt={t(group.name + '主题插画', group.name_en + ' group memory')}
          />
          <p>{t(group.tagline, group.tagline_en)}</p>
          <MomentFromCollection key={group.id} artworkKey={'illustration:' + group.id} />
        </GachaDialog>
      )}
      {dialog === 'buy' && (
        <GachaDialog
          title={t('兑换抽奖券', 'Exchange credits for tickets')}
          onClose={() => {
            clearPurchaseError();
            setDialog(null);
          }}
          closeDisabled={working}
          closeLabel={t('关闭', 'Close')}
        >
          {exchangeIssue && (
            <div className="gacha-buy-feedback" ref={exchangeFeedback} tabIndex={-1}>
              <Note tone="bad">{exchangeIssue}</Note>
            </div>
          )}
          {originalPurchase ? (
            working ? (
              <p role="status">{t('正在兑换抽奖券…', 'Exchanging tickets…')}</p>
            ) : (
              <div className="gacha-action-feedback">{recovery}</div>
            )
          ) : priceNotice ? (
            priceNotice
          ) : (
            <Tabs
              label={t('票券类型', 'Ticket type')}
              value={ticket}
              onChange={(value) => {
                clearPurchaseError();
                setTicket(value);
              }}
              tabs={[
                { value: 'permanent', label: t('常驻抽奖券', 'Standard tickets') },
                { value: 'limited', label: t('限定抽奖券', 'Limited tickets') },
              ]}
            >
              <div className="gacha-buy-icon">
                <TicketIcon limited={ticket === 'limited'} />
              </div>
              <p>
                <CreditNumber value={formatCredits(unitPrice)} />{' '}
                {t('积分 / 张', 'credits / ticket')}
              </p>
              <Field
                label={t('兑换数量', 'Quantity')}
                help={payment ? t('每次 1–100 张', '1–100 tickets per exchange') : undefined}
                error={
                  payment
                    ? undefined
                    : t(
                        '请填写 1 到 100 的整数，例如 10。',
                        'Enter a whole number from 1 to 100, such as 10.',
                      )
                }
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    required
                    value={quantity}
                    onChange={(e) => {
                      clearPurchaseError();
                      setQuantity(e.target.value);
                    }}
                    onPaste={(event) => {
                      // Browsers strip line breaks, turning two rows into one larger count.
                      const text = event.clipboardData.getData('text');
                      if (!/[\r\n]/.test(text)) return;
                      event.preventDefault();
                      const field = event.currentTarget;
                      field.setRangeText(
                        text.trim().replace(/[\r\n]+/g, ' '),
                        field.selectionStart ?? 0,
                        field.selectionEnd ?? 0,
                        'end',
                      );
                      clearPurchaseError();
                      setQuantity(field.value);
                    }}
                  />
                )}
              </Field>
              <dl className="gacha-buy-summary">
                <dt>{t('游戏积分余额', 'Game credits')}</dt>
                <dd>
                  <CreditNumber value={formatCredits(state.credits.game)} /> {t('积分', 'credits')}
                </dd>
                <dt>{t('通用积分余额', 'General credits')}</dt>
                <dd>
                  <CreditNumber value={formatCredits(state.credits.general)} />{' '}
                  {t('积分', 'credits')}
                </dd>
                {payment ? (
                  <>
                    <dt>{t('本次花费', 'Total cost')}</dt>
                    <dd>
                      <CreditNumber value={pointText(payment.total)} /> {t('积分', 'credits')}
                    </dd>
                  </>
                ) : null}
              </dl>
              {payment ? (
                <p>
                  {ticket === 'permanent' ? (
                    <>
                      {t('优先消耗游戏积分：', 'Game credits first: ')}
                      <CreditNumber value={pointText(payment.game)} />
                      {t(' 游戏积分 + ', ' game + ')}
                      <CreditNumber value={pointText(payment.general)} />
                      {t(' 通用积分', ' general')}
                    </>
                  ) : (
                    t('仅消耗通用积分。', 'Uses general credits only.')
                  )}
                </p>
              ) : null}
              <p>
                {t(
                  '票券永久有效，兑换后不能换回积分。',
                  'Tickets never expire and cannot be exchanged back for credits.',
                )}
              </p>
              <Button
                variant="primary"
                block
                disabled={busy || !payment || payment.general > availableGeneral}
                onClick={() => {
                  if (!payment || payment.general > availableGeneral) return;
                  void act({
                    action: 'buy',
                    ticket,
                    quantity: payment.quantity,
                    revision: state.shop.revision,
                  });
                }}
              >
                {!payment
                  ? t('请检查张数', 'Check quantity')
                  : payment.general > availableGeneral
                    ? t('积分不足', 'Not enough credits')
                    : t('兑换 ', 'Exchange for ') +
                      payment.quantity +
                      t(' 张', payment.quantity === 1 ? ' ticket' : ' tickets')}
              </Button>
            </Tabs>
          )}
        </GachaDialog>
      )}
      {dialog === 'settings' && (
        <GachaDialog
          title={t('声音与动效', 'Sound & motion')}
          onClose={() => setDialog(null)}
          closeLabel={t('关闭', 'Close')}
        >
          <Toggle
            label={t('背景音乐', 'Background music')}
            description={t('Elevate · 大厅', 'Elevate · Lobby')}
            checked={preferences.music}
            onChange={(music) => {
              setPreferences((p) => ({ ...p, music }));
              void audio.playMusic(music);
            }}
          />
          <Toggle
            label={t('演出音效', 'Reveal sounds')}
            checked={preferences.sound}
            onChange={(sound) => {
              setPreferences((p) => ({ ...p, sound }));
              audio.cue('SR', sound);
            }}
          />
          <Toggle
            label={t('卡背预示', 'Card-back hints')}
            description={t(
              'SR 及以上卡背泛起稀有度光芒。关闭后，揭晓前所有卡背相同。',
              'SR and higher card backs glow with their rarity. Turn off to keep every back the same until revealed.',
            )}
            checked={preferences.cardBackTell !== false}
            onChange={(cardBackTell) => setPreferences((p) => ({ ...p, cardBackTell }))}
          />
          <Toggle
            label={t('减弱动效', 'Reduce motion')}
            description={t(
              '直接展示抽卡结果，SSR／SP 使用静态卡面。',
              'Show results immediately with static SSR/SP artwork.',
            )}
            checked={preferences.reduced}
            onChange={(reduced) => setPreferences((p) => ({ ...p, reduced }))}
          />
          <Toggle
            label={t('设备振动', 'Device vibration')}
            checked={preferences.vibration !== false}
            onChange={(vibration) => setPreferences((p) => ({ ...p, vibration }))}
          />
          <p>
            {t(
              '在支持振动的设备和浏览器上播放短提示。',
              'Short feedback on supported devices and browsers.',
            )}
          </p>
          <Fold title={t('试听专用音效', 'Listen to reveal sounds')}>
            <div className="gacha-sound-grid">
              {(
                ['gather', 'spread', 'N', 'R', 'SR', 'SSR', 'spotlight', 'theme', 'SP'] as const
              ).map((cue, i) => (
                <Button key={cue} onClick={() => audio.cue(cue, true)}>
                  {
                    [
                      t('星光汇聚', 'Gather'),
                      t('卡阵展开', 'Spread'),
                      'N',
                      'R',
                      'SR',
                      'SSR',
                      t('SSR 特写', 'Spotlight'),
                      t('主题解锁', 'Theme unlock'),
                      'SP',
                    ][i]
                  }
                </Button>
              ))}
            </div>
          </Fold>
        </GachaDialog>
      )}
      {dialog === 'rules' && (
        <GachaDialog
          title={t('概率与规则', 'Rates and activity rules')}
          onClose={() => setDialog(null)}
          className="gacha-rules"
          closeLabel={t('关闭', 'Close')}
        >
          <h3>
            {!selectedPool && t('常驻池 · ', 'Standard pool · ')}
            {english && pool.name_en ? pool.name_en : pool.name}
          </h3>
          <div className="gacha-rates">
            {rarities.map((r, i) => (
              <div key={r}>
                <span>{r}</span>
                <strong>{(pool.rules.weights[i] / 100).toFixed(2)}%</strong>
                <small>{t('基础概率', 'Base rate')}</small>
              </div>
            ))}
          </div>
          <p>
            {t(
              '每 ' +
                pool.rules.sr_pity +
                ' 抽内至少有一张 SR 或更高稀有度的卡。每 ' +
                pool.rules.ssr_pity +
                ' 抽内至少有一张 SSR 档的卡。抽中 SSR 档同时重置两档计数。普通十连与单抽规则相同。',
              'At least SR within ' +
                pool.rules.sr_pity +
                ' pulls and an SSR-tier card within ' +
                pool.rules.ssr_pity +
                '. An SSR-tier card resets both counters. Regular ten-pulls follow the same rules as single pulls.',
            )}
          </p>
          <p>
            {t('含保底的长期综合概率：', 'Long-run rates including pity: ') +
              rarities
                .map(
                  (rarity, index) =>
                    rarity + ' ' + Number((pool.rates[index] * 100).toFixed(2)) + '%',
                )
                .join(' · ')}
          </p>
          {pool.kind === 'limited' && (
            <>
              <p>
                {t(
                  '两期限定池的规则完全相同，保底进度就能接着算。SR、SSR 各算各的限定保证。',
                  'Progress carries between limited pools with identical rules, even across events. SR and SSR each have their own featured guarantee.',
                )}
              </p>
              {(['SR', 'SSR'] as const).map((rarity) => {
                const probability =
                  rarity === 'SR' ? pool.rules.sr_featured : pool.rules.ssr_featured;
                const guarantee =
                  rarity === 'SR' ? pool.rules.sr_guarantee : pool.rules.ssr_guarantee;
                return (
                  <p key={rarity}>
                    {rarity} · {t('抽中该档后，', 'After a hit of this rarity, ')}
                    {probability / 100}% {t('为本池限定。', 'is featured. ')}
                    {guarantee
                      ? rarity === 'SSR' && (pool.rules.ssr_guarantee_misses ?? 1) > 1
                        ? t(
                            '连续两次未中限定后，下次同档必为限定。',
                            'After two consecutive misses, the next hit is featured.',
                          )
                        : t(
                            '未中限定后，下次同档必为限定。',
                            'After a miss, the next hit is featured.',
                          )
                      : t('未开启下次限定保证。', 'No next-hit featured guarantee.')}
                  </p>
                );
              })}
              <p>
                {t(
                  '本期奖池缺少某档限定卡时，保留该档限定保证进度。SP 和 SSR 共用初始出率、小保底和 SSR 碎片。限定占比、连续几次未中触发保证、兑换要多少碎片，都看本期规则。',
                  'If a tier has no featured cards in this pool, its featured guarantee stays where it is. SP uses the SSR base odds, pity counter and shards. Check this pool for the featured share, miss limit and exchange price.',
                )}
              </p>
            </>
          )}
          <Fold title={t('新手、签到与碎片', 'Welcome gifts, check-in and shards')}>
            <p>
              {t(
                '第一次来送 10 张常驻券。首次常驻十连至少有 1 张 SSR，先单抽也不会用掉这个机会。每天可手动领 1 张常驻券和 1 张限定券，两个签到按钮都记得点。按站点时区零点刷新。每张重复卡自动换成 1 枚对应碎片，重复 SP 给的是 SSR 碎片。',
                'Your first visit comes with 10 standard tickets. Your first standard ten-pull guarantees at least one SSR, even if you’ve made single pulls. Use both check-in buttons for one standard and one limited ticket each day. They reset at midnight in the site time zone. Each duplicate becomes one shard of its tier. SP duplicates give SSR shards.',
              )}
            </p>
          </Fold>
          <Fold title={t('收集与记录', 'Collection and records')}>
            <p>
              {t(
                '卡牌只供收藏，不能交易或换回积分。集齐一个主题，插画自动解锁。去收藏册手动领一次抽奖券、10 捐赠回馈和 10,000 悠哉积分。常驻主题给游戏积分，其他主题给通用积分。抽卡明细保留 180 天。只要账号还在，收藏、保底和领奖进度都会保留。',
                'You can’t trade or redeem cards. Completing a theme unlocks its illustration. In your collection, claim a ticket, 10 donation credits and 10,000 credits once per theme. Permanent themes pay game credits. Others pay general credits. Draw details last 180 days. Your collection, guarantees and claim status stay with your account.',
              )}
            </p>
          </Fold>
          <Fold title={t('本期卡牌', 'Cards in this pool')}>
            <div className="gacha-pool-list">
              {cards
                .filter((c) => c.source === 'permanent' || pool.featured.includes(c.id))
                .map((c) => (
                  <p key={c.id}>
                    <b>{c.rarity}</b> <CardName name={t(c.name, c.name_en)} />
                  </p>
                ))}
            </div>
          </Fold>
        </GachaDialog>
      )}
      {dialog === 'previous-draw' && (
        <GachaDialog
          title={t('上次抽卡', 'Previous draw')}
          onClose={closePreviousDraw}
          closeLabel={t('关闭', 'Close')}
        >
          <p>
            {t(
              '上次已经抽过了，这次没有再扣券。',
              'Your draw went through. No more tickets were spent.',
            )}
          </p>
          <p>{t('抽卡明细只保留 180 天，现已过期。', 'Draw details expire after 180 days.')}</p>
          <Button onClick={closePreviousDraw}>{t('知道了', 'Got it')}</Button>
        </GachaDialog>
      )}
      {dialog === 'history' && (
        <GachaDialog
          title={t('抽卡记录', 'Draw history')}
          onClose={() => {
            cancelHistory();
            setDialog(null);
          }}
          className="gacha-history"
          closeLabel={t('关闭', 'Close')}
        >
          <p>
            {withWordBreaks(
              t(
                '展示最近 180 天记录，关闭或跳过演出不影响结果。',
                'Your last 180 days of draws. Skipping the animation never changes a result.',
              ),
              ['展示', '最近', '记录', '关闭', '跳过', '演出', '影响', '结果'],
            )}
          </p>
          {!history.length && historyPage.phase === 'ready' ? (
            <div className="gacha-empty">
              <Icon name="history" />
              <h3>{t('故事还没有开始', 'Your story is just beginning')}</h3>
              <p>
                {t(
                  '完成第一次召唤，这里就会留下相遇的记录。',
                  'Your first summon will appear here.',
                )}
              </p>
            </div>
          ) : (
            history.map((receipt) => (
              <article key={receipt.id}>
                <header>
                  <h3>{receipt.pool_name}</h3>
                  <time>
                    <GachaDateTime value={formatDateTime(receipt.created_at)} />
                  </time>
                </header>
                <div>
                  {receipt.items.map((item, i) => (
                    <button
                      key={i}
                      ref={
                        i === 0
                          ? (node) => {
                              if (node && receipt.id === historyFocus.current) {
                                historyFocus.current = null;
                                node.focus();
                              }
                            }
                          : undefined
                      }
                      onClick={(event) => inspect(cardById[item.card_id], event.currentTarget)}
                    >
                      <span
                        className={'gacha-rarity gacha-rarity--' + cardById[item.card_id].rarity}
                      >
                        {cardById[item.card_id].rarity}
                      </span>
                      <span>
                        <CardName
                          name={t(cardById[item.card_id].name, cardById[item.card_id].name_en)}
                        />
                      </span>
                      <small>
                        {item.duplicate ? t('碎片 +1', '+1 shard') : t('初次相遇', 'NEW')}
                      </small>
                    </button>
                  ))}
                </div>
              </article>
            ))
          )}
          {historyPage.phase === 'failed' && (
            <Note tone="bad">
              {withWordBreaks(t('暂时无法读取记录。', 'Could not load history.'), [
                '暂时',
                '无法',
                '读取',
                '记录',
              ])}
            </Note>
          )}
          {(historyPage.cursor || historyPage.phase !== 'ready') && (
            <Button
              ref={historyAction}
              aria-disabled={historyPage.phase === 'loading'}
              onClick={() => void showHistory(historyPage.cursor)}
            >
              {historyPage.phase === 'loading' ? (
                <span role="status">{t('正在读取…', 'Loading…')}</span>
              ) : historyPage.phase === 'failed' ? (
                t('重试', 'Retry')
              ) : (
                t('加载更多', 'Load more')
              )}
            </Button>
          )}
        </GachaDialog>
      )}
    </div>
  );
}
