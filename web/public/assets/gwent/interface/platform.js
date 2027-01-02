import { deckStorage } from './storage.js';
/* global window, document, ResizeObserver */
import { boot } from './src/main.js';
import { suspendSound, closeSound } from './src/ui/animation.js';
import { PlatformBattle } from './battle.js';

const channel = 'nonbiri.gwent',
  origin = window.location.origin;
let runtime = null,
  latest = null,
  started = false,
  platformActive = false,
  lastCurrent = null,
  lastResult = null,
  dialogTrigger = null;
// Keep the sending frame on the stack. In WebKit a tail call from a
// button handler can give the parent as the source of this message.
const send = (message) => {
  if ((message.type === 'proof' || message.type === 'rankings') && !latest?.hostDialog)
    dialogTrigger = document.activeElement?.closest('button') ?? null;
  window.parent.postMessage({ channel, ...message }, origin);
};
const host = {
  send,
  returnLobby() {
    platformActive = false;
    runtime.setup.update(latest);
    if (latest?.home?.current) apply(latest);
  },
};
function resize() {
  const height = Math.ceil(document.body.getBoundingClientRect().height);
  send({ type: 'height', height });
}
function viewport(value) {
  const root = document.documentElement;
  root.toggleAttribute(
    'data-compact-viewport',
    value.height < 360 || (value.width ?? window.innerWidth) < 220,
  );
  root.style.setProperty('--frame-viewport-width', `${value.width ?? window.innerWidth}px`);
  root.style.setProperty('--frame-viewport-height', `${value.screenHeight ?? value.height}px`);
  root.style.setProperty('--visible-top', `${value.top}px`);
  root.style.setProperty('--visible-height', `${value.height}px`);
}
async function initialize(snapshot) {
  // A new snapshot can arrive every second, including after a failure.
  // Only the host's Reload action creates a fresh frame for another attempt.
  if (started) return;
  started = true;
  try {
    const result = await boot(deckStorage(snapshot.accountID), host);
    const battle = new PlatformBattle(result.arena, result.catalog, host);
    runtime = { ...result, battle };
    const arena = result.arena;
    arena.view.render = () => {
      if (platformActive && latest?.home?.current) battle.render(latest);
    };
    arena.label = (player) => (player.platformSide === 'self' ? '己方' : '对手');
    document.getElementById('platform-history').onclick = () => battle.openHistory();
    document.getElementById('platform-rankings').onclick = () => send({ type: 'rankings' });
    document.getElementById('platform-back').onclick = (event) => {
      if (window.parent !== window) {
        event.preventDefault();
        send({ type: 'back' });
      }
    };
    document.getElementById('view-cards').onclick = () => {
      const faction = battle.view?.self?.faction ?? document.getElementById('player-faction').value;
      battle.inspect(
        result.catalog.filter((card) => [faction, 'neutral'].includes(card.faction)),
        '卡牌图鉴',
      );
    };
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'ghost-button';
    refresh.textContent = '刷新／重试';
    refresh.onkeydown = (event) => {
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    };
    refresh.onclick = () => {
      if (!latest?.retryPending) send({ type: 'retry', uncertain: !!latest?.uncertain });
    };
    runtime.refresh = refresh;
    result.setup.panel.append(refresh);
    const observer = new ResizeObserver(resize);
    observer.observe(document.body);
    runtime.observer = observer;
    apply(latest ?? snapshot);
    for (const id of ['platform-history', 'platform-rankings', 'view-cards', 'view-all-cards'])
      document.getElementById(id).disabled = false;
    send({ type: 'mounted' });
    resize();
  } catch {
    runtime?.observer?.disconnect();
    runtime = null;
    document.getElementById('loading-label').hidden = false;
    document.getElementById('loading-label').textContent = '卡牌界面未能加载，请刷新重试。';
    send({ type: 'failed' });
    resize();
  }
}
function apply(snapshot) {
  if (latest?.hostDialog && !snapshot.hostDialog) {
    // The parent restores focus to the frame. Restore the keyboard target
    // inside it only if the same button is still available.
    const trigger = dialogTrigger;
    dialogTrigger = null;
    if (trigger && latest.accountID === snapshot.accountID)
      window.requestAnimationFrame(() => {
        if (latest?.hostDialog || !document.hasFocus() || document.activeElement !== document.body)
          return;
        if (
          trigger.isConnected &&
          trigger.getClientRects().length &&
          !trigger.closest('[inert], [hidden], :disabled')
        )
          trigger.focus({ preventScroll: true });
        else if (!document.getElementById('result-overlay').hidden)
          // The match ended while the player was checking its proof.
          document.getElementById('result-title').focus();
      });
  }
  latest = snapshot;
  if (snapshot.viewport) viewport(snapshot.viewport);
  if (!runtime) {
    void initialize(snapshot);
    return;
  }
  runtime.setup.update(snapshot);
  runtime.battle.history.setCurrent(snapshot.home?.current?.id);
  runtime.refresh.setAttribute('aria-busy', String(!!snapshot.retryPending));
  runtime.refresh.setAttribute('aria-disabled', String(!!snapshot.retryPending));
  const current = snapshot.home?.current,
    result = snapshot.home?.latestResult;
  if (current) {
    lastCurrent = current.id;
    if (runtime.battle.replaying) return;
    platformActive = true;
    runtime.battle.replaying = false;
    runtime.battle.stopReplay();
    runtime.battle.render(snapshot);
    lastCurrent = current.id;
  } else if (
    result &&
    !snapshot.home?.queue &&
    (lastCurrent === result.id || lastResult === null) &&
    lastResult !== result.id
  ) {
    runtime.battle.snapshot = snapshot;
    runtime.battle.showResult(result);
    lastResult = result.id;
    lastCurrent = null;
  }
}
window.addEventListener('message', (event) => {
  if (event.origin !== origin || event.source !== window.parent || event.data?.channel !== channel)
    return;
  const message = event.data;
  if (message.type === 'snapshot') apply(message.snapshot);
  else if (message.type === 'viewport') viewport(message.viewport);
  else if (message.type === 'visibility') {
    if (!message.visible) {
      runtime?.battle.stopReplayTimer();
      suspendSound();
    }
  } else if (
    message.type === 'history' ||
    message.type === 'replay' ||
    message.type === 'read-error'
  )
    runtime?.battle.history.receive(message);
});
window.addEventListener('pagehide', () => {
  closeSound();
  runtime?.observer.disconnect();
  runtime?.battle.stopReplay();
  document.getAnimations().forEach((animation) => animation.cancel());
});
window.addEventListener('resize', resize);
send({ type: 'ready' });
if (window.parent === window) {
  void initialize({
    accountID: null,
    config: { enabled: false, modes: {} },
    home: null,
    ai: null,
    blocked: true,
    accepting: false,
    availableCredits: '0',
    viewport: { top: 0, height: window.innerHeight },
  });
}
