import { act, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { GwentGame } from './GwentGame';
import type { DuelLobbyContext } from '../common/duel/types';

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  refresh: vi.fn(),
  historyRead: vi.fn(),
  retry: vi.fn(),
  retryRead: vi.fn(),
  pending: false,
  reading: false,
  uncertain: false,
  current: null as null | { id: string; phaseSeq: string; decisionID?: string; deadline: number },
}));
vi.mock('../../data', () => ({
  useUserSession: () => ({ data: { user: { id: 'user-example' } } }),
}));
vi.mock('../common/duel/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/duel/api')>()),
  readHistory: mocks.historyRead,
  useDuel: () => ({
    query: {
      data: { serverNow: 0, current: mocks.current, queue: null, latestResult: null },
    },
    run: mocks.run,
    refresh: mocks.refresh,
    retry: mocks.retry,
    retryRead: mocks.retryRead,
    retryingRead: mocks.reading,
    blocked: false,
    pending: mocks.pending,
    uncertain: mocks.uncertain,
  }),
}));
const deck = {
  faction: 'openai',
  leader: 'openai_leader',
  cards: [{ id: 'openai_gpt4', count: 1 }],
};
const context: DuelLobbyContext = {
  config: {
    enabled: true,
    available: true,
    modes: {
      standard: {
        enabled: true,
        available: true,
        ticket: '0',
        rates: { platform: 0, welfare: 0, thursday: 0 },
        termsHash: 'b'.repeat(64),
        contentHash: 'c'.repeat(64),
      },
    },
  },
  wallets: { balance: '0', gameBalance: '0' },
  accepting: true,
};
const dispatch = (
  frame: HTMLIFrameElement,
  data: Record<string, unknown>,
  origin = location.origin,
  source: MessageEventSource | null = frame.contentWindow,
) =>
  act(() =>
    window.dispatchEvent(
      new MessageEvent('message', { origin, source, data: { channel: 'nonbiri.gwent', ...data } }),
    ),
  );
async function mount() {
  const result = await renderWithProviders(<GwentGame {...context} />, { station: 'user' });
  const frame = result.container.querySelector('iframe')!;
  const send = vi.spyOn(frame.contentWindow!, 'postMessage');
  await waitFor(() => {
    dispatch(frame, { type: 'ready' });
    expect(send.mock.calls.some(([message]) => message.snapshot?.config?.modes?.standard)).toBe(
      true,
    );
  });
  return { result, frame, send };
}
describe('original arena platform bridge', () => {
  it('keeps a refresh separate from confirming the original move', async () => {
    mocks.current = null;
    const { frame, result, send } = await mount();
    const redraw = () => result.rerender(<GwentGame {...context} />);
    try {
      dispatch(frame, { type: 'retry', uncertain: false });
      expect(mocks.retryRead).toHaveBeenCalledTimes(1);
      mocks.reading = true;
      redraw();
      expect(send.mock.calls.at(-1)?.[0].snapshot.retryPending).toBe(true);
      dispatch(frame, { type: 'retry', uncertain: false });
      expect(mocks.retryRead).toHaveBeenCalledTimes(1);
      mocks.uncertain = true;
      redraw();
      expect(send.mock.calls.at(-1)?.[0].snapshot.retryPending).toBe(false);
      dispatch(frame, { type: 'retry', uncertain: false });
      dispatch(frame, { type: 'retry' });
      expect(mocks.retry).not.toHaveBeenCalled();
      dispatch(frame, { type: 'retry', uncertain: true });
      expect(mocks.retry).toHaveBeenCalledTimes(1);
      mocks.pending = true;
      redraw();
      dispatch(frame, { type: 'retry', uncertain: true });
      expect(mocks.retry).toHaveBeenCalledTimes(1);
      mocks.uncertain = mocks.pending = mocks.reading = false;
      redraw();
      dispatch(frame, { type: 'retry', uncertain: true });
      expect(mocks.retryRead).toHaveBeenCalledTimes(1);
    } finally {
      mocks.uncertain = mocks.pending = mocks.reading = false;
    }
  });
  it('only forwards a companion refresh to the companion when available', async () => {
    const onRefresh = vi.fn();
    const { frame, result } = await mount();
    for (const busy of [false, true]) {
      result.rerender(
        <GwentGame {...context} companion={{ busy, onRefresh, opponent: 'Guest' }} />,
      );
      dispatch(frame, { type: 'retry', uncertain: false });
      expect(onRefresh).toHaveBeenCalledTimes(1);
    }
  });
  it('uses the displayed player match terms and retains the queued deck on rematch', async () => {
    mocks.current = null;
    const { frame } = await mount();
    dispatch(frame, {
      type: 'queue',
      mode: 'standard',
      termsHash: context.config.modes.standard.termsHash,
      deck,
    });
    expect(mocks.run).toHaveBeenLastCalledWith({
      kind: 'queue',
      mode: 'standard',
      termsHash: context.config.modes.standard.termsHash,
      loadout: deck,
    });
    dispatch(frame, { type: 'rematch' });
    expect(mocks.run.mock.calls.at(-1)).toEqual(mocks.run.mock.calls.at(-2));
  });
  it('drops old or cancelled history responses after a newer choice', async () => {
    mocks.current = null;
    const { frame, send } = await mount();
    type Page = { items: never[]; nextCursor: string | null };
    let older!: (page: Page) => void, newer!: (page: Page) => void, closed!: (page: Page) => void;
    mocks.historyRead
      .mockImplementationOnce(
        () =>
          new Promise<Page>((resolve) => {
            older = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Page>((resolve) => {
            newer = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Page>((resolve) => {
            closed = resolve;
          }),
      );
    dispatch(frame, { type: 'history', cursor: 'old', requestID: 1 });
    const oldSignal = mocks.historyRead.mock.calls.at(-1)![2] as AbortSignal;
    dispatch(frame, { type: 'history', cursor: 'new', requestID: 2 });
    expect(oldSignal.aborted).toBe(true);
    await act(async () => newer({ items: [], nextCursor: 'new-page' }));
    await act(async () => older({ items: [], nextCursor: 'old-page' }));
    let histories = send.mock.calls.filter(([message]) => message.type === 'history');
    expect(histories).toHaveLength(1);
    expect(histories[0]![0].page.nextCursor).toBe('new-page');
    expect(histories[0]![0].requestID).toBe(2);
    dispatch(frame, { type: 'history', requestID: 3 });
    const closeSignal = mocks.historyRead.mock.calls.at(-1)![2] as AbortSignal;
    dispatch(frame, { type: 'cancel-read' });
    expect(closeSignal.aborted).toBe(true);
    await act(async () => closed({ items: [], nextCursor: 'closed-page' }));
    histories = send.mock.calls.filter(([message]) => message.type === 'history');
    expect(histories).toHaveLength(1);
  });
  it('positions the card dialog below the site header in the scaled frame', async () => {
    mocks.current = null;
    const { frame, send } = await mount();
    const header = document.createElement('header');
    header.className = 'nb-user-header';
    document.body.prepend(header);
    try {
      vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 60));
      vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, -200, 360, 4000));
      Object.defineProperties(frame, {
        offsetHeight: { value: 2000 },
        clientWidth: { value: 180 },
      });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
        type: 'viewport',
        viewport: {
          top: 130,
          width: 180,
          height: (innerHeight - 60) / 2,
          screenHeight: innerHeight / 2,
        },
      });
    } finally {
      header.remove();
    }
  });
  it('keeps a loading return and reload control until the original frame mounts', async () => {
    mocks.current = null;
    const { result, frame } = await mount();
    expect(result.container.querySelector('.gwent-frame-fallback a')!.getAttribute('href')).toBe(
      '/games',
    );
    expect(frame.hasAttribute('inert')).toBe(true);
    dispatch(frame, { type: 'failed' });
    expect(frame.hasAttribute('inert')).toBe(true);
    const retry = result.container.querySelector<HTMLButtonElement>(
      '.gwent-frame-fallback button',
    )!;
    retry.focus();
    dispatch(frame, { type: 'mounted' });
    expect(document.activeElement).toBe(frame);
    expect(frame.hasAttribute('inert')).toBe(false);
    expect(result.container.querySelector('.gwent-frame-fallback')).toBeNull();
  });
  it('does not redirect focus if the user left the loading controls', async () => {
    mocks.current = null;
    const { result, frame } = await mount();
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      result.container.querySelector<HTMLButtonElement>('.gwent-frame-fallback button')!.focus();
      outside.focus();
      dispatch(frame, { type: 'mounted' });
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });
  it('requires the terms displayed in the iframe instead of rebinding a stale ticket', async () => {
    mocks.current = null;
    const { frame } = await mount();
    mocks.run.mockClear();
    dispatch(frame, {
      type: 'queue',
      mode: 'standard',
      termsHash: 'old-price',
      deck,
    });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalled();
  });
  it('uses the independent decision for actions while surrender still requires the current global phase', async () => {
    mocks.current = {
      id: 'gwt_AAAAAAAAAAAAAAAAAAAAAA',
      phaseSeq: '4',
      decisionID: '9',
      deadline: 0,
    };
    const { frame, result } = await mount();
    mocks.current = { ...mocks.current, phaseSeq: '5' };
    result.rerender(<GwentGame {...context} />);
    mocks.run.mockClear();
    const message = {
      type: 'action',
      id: mocks.current.id,
      phaseSeq: '4',
      decisionID: '9',
      action: { kind: 'redraw', card: 2 },
    };
    dispatch(frame, message);
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith({
      kind: 'action',
      id: message.id,
      phaseSeq: '5',
      decisionID: '9',
      action: message.action,
    });
    dispatch(frame, { ...message, phaseSeq: '5', decisionID: '8' });
    dispatch(frame, { type: 'surrender', id: message.id, phaseSeq: '4' });
    expect(mocks.run).toHaveBeenCalledTimes(1);
    dispatch(frame, { type: 'surrender', id: message.id, phaseSeq: '5' });
    expect(mocks.run).toHaveBeenLastCalledWith({
      kind: 'surrender',
      id: message.id,
      phaseSeq: '5',
    });
  });
  it('falls back to the global phase only when no decision identity exists', async () => {
    mocks.current = { id: 'gwt_AAAAAAAAAAAAAAAAAAAAAA', phaseSeq: '7', deadline: 0 };
    const { frame } = await mount();
    mocks.run.mockClear();
    const message = {
      type: 'action',
      id: mocks.current.id,
      phaseSeq: '6',
      action: { kind: 'pass' },
    };
    dispatch(frame, message);
    dispatch(frame, { ...message, phaseSeq: '7', decisionID: 'retired' });
    expect(mocks.run).not.toHaveBeenCalled();
    dispatch(frame, { ...message, phaseSeq: '7' });
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith({
      kind: 'action',
      id: message.id,
      phaseSeq: '7',
      decisionID: undefined,
      action: message.action,
    });
  });
  it('rejects foreign senders and stale windows; binds the action to its decision', async () => {
    mocks.current = {
      id: 'gwt_AAAAAAAAAAAAAAAAAAAAAA',
      phaseSeq: '4',
      decisionID: '9',
      deadline: 0,
    };
    const { frame } = await mount();
    mocks.run.mockClear();
    const message = {
      type: 'action',
      id: mocks.current.id,
      phaseSeq: '4',
      decisionID: '9',
      action: { kind: 'pass' },
    };
    dispatch(frame, message, 'https://other.example');
    dispatch(frame, message, location.origin, window);
    dispatch(frame, { ...message, decisionID: '8' });
    expect(mocks.run).not.toHaveBeenCalled();
    dispatch(frame, message);
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith({
      kind: 'action',
      id: message.id,
      phaseSeq: '4',
      decisionID: '9',
      action: { kind: 'pass' },
    });
  });
});
