import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../../test/unit/support';
import { gamesSnapshotWire } from '../common/testFixtures';
import { RPSGame } from './RPSGame';
import { rpsStateWire, rpsTestSessionID } from './testFixtures';

const audio = vi.hoisted(() => ({
  play: vi.fn(),
  unlock: vi.fn(async () => undefined),
  silence: vi.fn(),
  close: vi.fn(),
}));
vi.mock('../common/sound', () => ({ createGameSound: () => audio }));

function install(home: unknown) {
  const snapshot = gamesSnapshotWire();
  snapshot.tutorial_rps_seen = true;
  return installJsonFetchFixtures([
    { method: 'GET', path: '/api/games', body: snapshot },
    { method: 'GET', path: '/api/games/rps/state', body: home },
    {
      method: 'POST',
      path: `/api/games/rps/sessions/${rpsTestSessionID}/lease`,
      body: { expires_at: 1_800_000_025 },
    },
    ...['quick', 'standard'].flatMap((mode) =>
      ['net_profit', 'profit_rate'].map((board) => ({
        method: 'GET',
        path: `/api/games/rps/leaderboard?mode=${mode}&board=${board}`,
        body: {
          mode,
          board,
          window_days: 30,
          window_start: 1_700_000_000,
          min_sessions: 10,
          rows: [],
          me: null,
        },
      })),
    ),
  ]);
}

function pending(known: boolean) {
  return {
    kind: 'pending_result',
    result: {
      rules_version: known ? 2 : 1,
      own_buy_in_general: known ? '3' : null,
      own_buy_in_game: known ? '2' : null,
      own_returned_general: known ? '6' : null,
      session_id: rpsTestSessionID,
      mode: 'quick',
      terminal_reason: 'quick_resolved',
      own_seat_no: 0,
      own_input: '20',
      own_returned: '21',
      own_wallet_net: '1',
      own_buy_in: known ? '5' : null,
      own_cash_out: known ? '6' : null,
      seats: [
        { seat_no: 0, result: 'win', gesture: known ? 'paper' : null },
        { seat_no: 1, result: 'loss', gesture: known ? 'rock' : null },
        { seat_no: 2, result: 'deidentified', gesture: known ? 'rock' : null },
      ],
      created_at: 1_800_000_000,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RPS presentation in the real game page', () => {
  it.each([true, false])(
    'keeps own transfers distinct from cumulative amounts and renders only saved hands (%s)',
    async (known) => {
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          observe() {}
          disconnect() {}
        },
      );
      const fetch = install(pending(known));
      const view = await renderWithProviders(<RPSGame />, { station: 'user', route: '/games/rps' });
      await screen.findByRole('heading', { name: 'Quick' });
      const seats = within(screen.getByRole('list', { name: 'Player results' })).getAllByRole(
        'listitem',
      );
      expect(seats).toHaveLength(3);
      expect(seats[0]).toHaveTextContent('You');
      expect(seats[2]).toHaveTextContent('Identity-hidden seat');
      if (known) {
        expect(seats[0]).toHaveTextContent('Paper');
        expect(seats[1]).toHaveTextContent('Rock');
        expect(seats[2]).toHaveTextContent('Rock');
        expect(view.container.querySelectorAll('.rps-result__seats svg')).toHaveLength(3);
        expect(screen.getByText('Starting buy-in (actual input)').parentElement).toHaveTextContent(
          /General creditss*3 creditss*Game creditss*2 credits/,
        );
        expect(
          screen.getByText('Ending cash-out in general credits').parentElement,
        ).toHaveTextContent('6 credits');
      } else {
        expect(view.container.querySelectorAll('.rps-result__seats svg')).toHaveLength(0);
        expect(screen.getAllByText('Not recorded for this historical result')).toHaveLength(5);
      }
      expect(screen.getByText('Your total input').parentElement).toHaveTextContent('20 credits');
      expect(screen.getByText('Your total returned').parentElement).toHaveTextContent('21 credits');
      expect(view.container.querySelector('.rps-result-orbit')).toBeNull();
      expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/pending-result/ack'))).toBe(
        false,
      );
    },
  );

  it.each(['heartbeat', 'older replay', 'older idle', 'gap', 'failed read', 'slow read'] as const)(
    'ends fallback reads only after a fresh state confirms a resumed queue with %s',
    async (source) => {
      const queue = {
        id: 'rpsq_AAAAAAAAAAAAAAAAAAAAAA',
        mode: 'standard',
        state: 'waiting',
        revision: '2',
        deadline: 1_800_000_120,
        server_now: 1_800_000_010,
      };
      const home = { kind: 'queue', queue };
      const older = { kind: 'queue', queue: { ...queue, server_now: queue.server_now - 5 } };
      const mock = install(home);
      const fixtures = mock.getMockImplementation()!;
      let writer: ReadableStreamDefaultController<Uint8Array> | undefined;
      let fresh = true;
      let hold = false;
      let release: (() => void) | undefined;
      const idle = { kind: 'idle', tutorial_seen: true, modes: gamesSnapshotWire().rps.modes };
      let reads = 0;
      mock.mockImplementation(async (input, init) => {
        if (String(input) === '/api/games/rps/state') {
          reads++;
          if (hold)
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          if (!fresh && source === 'failed read') return Response.json({}, { status: 503 });
          return Response.json(fresh ? home : older);
        }
        if (String(input) !== '/api/events') return fixtures(input, init);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            writer = controller;
          },
        });
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
      });
      const view = await renderWithProviders(<RPSGame />, { station: 'user', route: '/games/rps' });
      await screen.findByText('Waiting for the other seats to fill…');
      vi.useFakeTimers();
      const advance = async (ms: number) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };
      act(() => {
        view.queryClient.setQueryData(['user', 'session'], { user: { id: '71' } });
      });
      await advance(10);
      expect(writer).toBeDefined();
      const emit = async (line: string) => {
        await act(async () => {
          writer!.enqueue(new TextEncoder().encode(line + '\n\n'));
        });
      };
      const event = (
        type: string,
        data: unknown,
        revision: string | null,
        when = queue.server_now,
      ) =>
        emit(
          'id: sse_AAAAAAAAAAAAAAAAAAAAAA\nevent: ' +
            type +
            '\ndata: ' +
            JSON.stringify({
              version: 1,
              channel: 'rps',
              type,
              revision,
              identity_epoch: null,
              occurred_at: when,
              data,
            }),
        );
      await event('snapshot', home, queue.revision);
      expect(screen.getByText('Connected')).toBeInTheDocument();
      const initial = reads;
      const initialWriter = writer;
      await act(async () => {
        writer!.close();
      });
      await advance(1_100);
      expect(writer).not.toBe(initialWriter);
      await advance(1_300);
      expect(reads).toBeGreaterThan(initial);
      fresh = false;
      if (source === 'gap') {
        await event('gap', { reason: 'ring_evicted', last_event_id: null }, null);
        await advance(10);
        await event('delta', home, queue.revision);
      } else if (source === 'older idle') {
        await event('snapshot', idle, null, queue.server_now - 6);
        await event('delta', older, queue.revision, queue.server_now - 5);
        await advance(10);
        expect(view.container.querySelector('.rps-queue-time strong')).not.toHaveTextContent(
          '115s',
        );
      } else if (source === 'older replay') {
        await event('snapshot', older, queue.revision);
      } else {
        await advance(15_000);
        await emit(': heartbeat');
      }
      const before = reads;
      await advance(2_700);
      expect(reads).toBeGreaterThan(before);
      expect(screen.queryByText('Connected')).toBeNull();
      fresh = true;
      hold = source === 'slow read';
      await advance(1_300);
      if (hold) {
        expect(release).toBeDefined();
        const held = reads;
        await advance(15_000);
        await emit(': heartbeat');
        expect(reads).toBe(held);
        hold = false;
        await act(async () => {
          release!();
        });
        await advance(10);
      }
      expect(screen.getByText('Connected')).toBeInTheDocument();
      const done = reads;
      await advance(4_000);
      expect(reads).toBe(done);
      if (source === 'older idle') {
        await event('delta', idle, null, queue.server_now);
        await advance(10);
        expect(screen.queryByText('Waiting for the other seats to fill…')).toBeNull();
        view.unmount();
        return;
      }
      await act(async () => {
        writer!.close();
      });
      await advance(2_500);
      expect(reads).toBeGreaterThan(done);
      expect(screen.queryByText('Connected')).toBeNull();
      view.unmount();
      const closed = reads;
      await advance(4_000);
      expect(reads).toBe(closed);
    },
  );

  it('emphasizes new live phases immediately, keeps controls usable and never replays snapshot, gap or hidden transitions', async () => {
    const initial = rpsStateWire('gesture');
    install({ kind: 'session', session: initial });
    const ordinaryFetch = globalThis.fetch;
    const headers: Headers[] = [];
    let writer: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/api/events') return ordinaryFetch(input, init);
      headers.push(new Headers(init?.headers));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          writer = controller;
          init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const view = await renderWithProviders(<RPSGame />, { station: 'user', route: '/games/rps' });
    act(() => {
      view.queryClient.setQueryData(['user', 'session'], { user: { id: '71' } });
    });
    await waitFor(() => expect(writer).toBeDefined());
    expect(headers.at(-1)?.get('X-Expected-User-ID')).toBe('71');
    const emit = async (type: string, data: unknown) => {
      const raw = `id: sse_AAAAAAAAAAAAAAAAAAAAAA\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
      await act(async () => {
        writer!.enqueue(new TextEncoder().encode(raw));
      });
    };
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rock' })).toBeEnabled());
    expect(view.container.querySelector('.rps-phase-flash')).toBeNull();
    expect(screen.getByText('This ongoing pool has no recorded tie count.')).toBeInTheDocument();
    const frame = (type: 'snapshot' | 'delta', state: ReturnType<typeof rpsStateWire>) =>
      emit(type, {
        version: 1,
        channel: 'rps',
        type,
        revision: state.revision,
        identity_epoch: state.identity_epoch,
        occurred_at: state.server_now,
        data: { kind: 'session', session: state },
      });
    await frame('snapshot', initial);
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound off' }));
    expect(audio.play).not.toHaveBeenCalled();
    const next = rpsStateWire('dealer_raise', '2');
    next.phase_seq = '2';
    await frame('delta', next);
    await waitFor(() => expect(view.container.querySelector('.rps-phase-flash')).not.toBeNull());
    expect(screen.getByRole('button', { name: 'Do not raise' })).toBeEnabled();
    expect(
      screen.getByText('You’re the dealer. Raise? No action means no raise.'),
    ).toBeInTheDocument();
    const flash = view.container.querySelector('.rps-phase-flash');
    await frame('delta', next);
    expect(view.container.querySelector('.rps-phase-flash')).toBe(flash);
    expect(audio.play.mock.calls).toEqual([['phase']]);
    const restored = rpsStateWire('free_pool_gesture', '3');
    restored.phase_seq = '3';
    Object.assign(restored.round_summary, { pool_tie_count: '5' });
    await frame('snapshot', restored);
    expect(audio.play.mock.calls).toEqual([['phase']]);
    expect(view.container.querySelector('.rps-phase-flash')).toBeNull();
    expect(view.container.querySelector('.rps-atmosphere')).toHaveAttribute('data-level', '3');
    expect(view.container.querySelectorAll('.rps-atmosphere i').length).toBeLessThanOrEqual(32);
    await emit('gap', {
      version: 1,
      channel: 'rps',
      type: 'gap',
      revision: null,
      identity_epoch: null,
      occurred_at: restored.server_now,
      data: { reason: 'process_restart', last_event_id: null },
    });
    const afterGap = rpsStateWire('followers', '4');
    afterGap.phase_seq = '4';
    await frame('delta', afterGap);
    expect(audio.play.mock.calls).toEqual([['phase']]);
    expect(view.container.querySelector('.rps-phase-flash')).toBeNull();
    await frame('snapshot', afterGap);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    const hidden = rpsStateWire('gesture', '5');
    hidden.phase_seq = '5';
    await frame('delta', hidden);
    expect(view.container.querySelector('.rps-phase-flash')).toBeNull();
    expect(view.container.querySelector('.rps-match')).toHaveClass('is-background');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(view.container.querySelector('.rps-phase-flash')).toBeNull();
    await waitFor(() =>
      expect(
        within(view.container.querySelector('.rps-action-panel') as HTMLElement).getByRole(
          'button',
          {
            name: 'Rock',
          },
        ),
      ).toBeEnabled(),
    );
    expect(audio.play.mock.calls).toEqual([['phase']]);
    const follower = rpsStateWire('followers', '6');
    follower.phase_seq = '6';
    await frame('delta', follower);
    expect(audio.play.mock.calls).toEqual([['phase'], ['follow']]);
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const processing = rpsStateWire('terminal_processing', '7');
    processing.phase_seq = '7';
    await frame('delta', processing);
    expect(audio.play.mock.calls).toEqual([['phase'], ['follow']]);
    const terminal = pending(false);
    terminal.result.mode = 'standard';
    terminal.result.terminal_reason = 'standard_round_limit';
    const finish = () =>
      emit('delta', {
        version: 1,
        channel: 'rps',
        type: 'delta',
        revision: null,
        identity_epoch: null,
        occurred_at: 1_800_000_000,
        data: terminal,
      });
    await finish();
    await finish();
    expect(audio.play.mock.calls).toEqual([['phase'], ['follow'], ['win']]);
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound on' }));
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound off' }));
    expect(audio.play.mock.calls).toEqual([['phase'], ['follow'], ['win']]);
  });
});
