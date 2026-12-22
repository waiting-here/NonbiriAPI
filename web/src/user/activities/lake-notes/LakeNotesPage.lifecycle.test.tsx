import { StrictMode } from 'react';
import { ApiError } from '@shared/query/http';
import {
  beginManagementSessionRequest,
  noteManagementSessionSuccess,
} from '@shared/charityManagement';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import { initialProfile, RULES_ID, start, step } from './rules';
import { LakeNotesPage } from './LakeNotesPage';
import {
  LakeRulesChanged,
  lakeKeys,
  type CastResult,
  type CheckpointInput,
  type ProfileView,
} from './api';

const account = '9';
let server: CastResult;
function advanceCheckpoint(input: CheckpointInput) {
  const result = structuredClone(server);
  let held = input.initial_held;
  for (let tick = input.from_tick; tick <= input.to_tick; tick++) {
    held = input.edges.find((edge) => edge.tick === tick)?.held ?? held;
    step(result.profile.profile, result.cast.state, held);
  }
  result.cast.ack_tick = result.cast.state.tick;
  result.cast.revision = '2';
  result.profile.revision = '3';
  result.cast.profile_revision = '3';
  result.profile.cast = result.cast;
  server = result;
  return result;
}
const checkpointCall = vi.fn(async (_id: string, input: CheckpointInput) =>
  advanceCheckpoint(input),
);
const profileCall = vi.fn(
  async () => ({ ...server.profile, revision: '1', cast: null }) as ProfileView,
);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'zh' } }),
}));
vi.mock('../../data', () => ({ useUserSession: () => ({ data: { user: { id: account } } }) }));
vi.mock('../../components/UserPageGate', () => ({
  UserPageGate: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../features/economy/queries', () => ({
  economySessionRequest: (_client: unknown, request: () => unknown) => request(),
}));
vi.mock('./copy', () => ({ useLakeCopy: () => ({ language: 'zh', t: (key: string) => key }) }));
const startCall = vi.fn<(input: unknown, key: string) => Promise<CastResult>>(async () => server);
const controlCall = vi.fn<(id: string, action: string) => Promise<CastResult>>(async () => {
  const paused = structuredClone(server);
  paused.cast.paused = paused.cast.readonly = paused.cast.state.paused = true;
  return paused;
});
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  getProfile: () => profileCall(),
  startCast: (input: unknown, key: string) => startCall(input, key),
  checkpoint: (id: string, input: CheckpointInput) => checkpointCall(id, input),
  controlCast: (id: string, action: string) => controlCall(id, action),
}));
vi.mock('./NativeLake', () => ({
  NativeLake: ({
    bridge,
  }: {
    bridge: {
      tick: () => void;
      start: () => void;
      resume: () => void;
      pause: () => void;
      snapshot: () => { status: string; result: CastResult | null };
    };
  }) => (
    <>
      <div className="lake-original">
        <button className="track">reel fixture</button>
      </div>
      <button onClick={bridge.pause}>pause fixture</button>
      <button onClick={bridge.start}>cast fixture</button>
      <button onClick={bridge.resume}>resume fixture</button>
      <button
        onClick={() => {
          for (let i = 0; i < 120; i++) bridge.tick();
        }}
      >
        advance fixture
      </button>
      <output data-testid="controller-status">{bridge.snapshot().status}</output>
      <output data-testid="controller-revision">{bridge.snapshot().result?.cast.revision}</output>
    </>
  ),
}));
function refreshSession(client: QueryClient, id = account) {
  const value = { user: { id, username: 'fishing-fixture-' + id, effective_level: 6 } };
  const generation = beginManagementSessionRequest(client, 'steward');
  expect(noteManagementSessionSuccess(client, 'steward', value, generation)).toBe(true);
  client.setQueryData(['user', 'session'], value);
}
function sessionClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  refreshSession(client);
  return client;
}
function fixture(): CastResult {
  const prediction = start(initialProfile(), () => 0, 1);
  const cast: CastResult['cast'] = {
    id: 'lnc_AAAAAAAAAAAAAAAAAAAAAA',
    rules_id: RULES_ID,
    generation: '1',
    revision: '1',
    ack_tick: 0,
    phase: 'waiting',
    paused: false,
    readonly: false,
    state: prediction.cast,
    profile_revision: '2',
  };
  const profile: ProfileView = {
    readonly: false,
    revision: '2',
    rules_id: RULES_ID,
    profile: prediction.profile,
    wallet: { general_milli: '699741392', game_milli: '5000000' },
    settings: {
      enabled: true,
      revision: '1',
      exchanges: {
        coins_to_general: { enabled: false, source_amount: '', target_amount: '' },
        general_to_coins: { enabled: false, source_amount: '', target_amount: '' },
        coins_to_game: { enabled: false, source_amount: '', target_amount: '' },
        game_to_coins: { enabled: false, source_amount: '', target_amount: '' },
      },
    },
    cast,
  };
  return { cast, profile };
}
afterEach(() => {
  cleanup();
  checkpointCall.mockClear();
  profileCall.mockClear();
  startCall.mockClear();
  controlCall.mockClear();
});

function renderGame() {
  render(
    <QueryClientProvider client={sessionClient()}>
      <MemoryRouter>
        <LakeNotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const stale = () =>
  new ApiError('conflict', 'The saved state changed. Reload it to continue.', 409);

test.each(['start', 'resume'])(
  'leaving during %s pauses before the first tick and never steals focus',
  async (kind) => {
    server = fixture();
    let accept!: (value: CastResult) => void;
    const outstanding = new Promise<CastResult>((resolve) => {
      accept = resolve;
    });
    if (kind === 'resume') {
      profileCall.mockResolvedValueOnce(server.profile);
      controlCall.mockReturnValueOnce(outstanding);
    } else {
      startCall.mockReturnValueOnce(outstanding);
    }
    renderGame();
    if (kind === 'resume') await screen.findByText('takeOverHint');
    fireEvent.click(await screen.findByText(kind === 'resume' ? 'resume fixture' : 'cast fixture'));
    await screen.findByText(kind === 'resume' ? 'awaitingResume' : 'awaitingCast');
    const outside = screen.getByText('pause fixture');
    outside.focus();
    fireEvent.click(outside);
    fireEvent.click(outside);
    expect(controlCall).toHaveBeenCalledTimes(kind === 'resume' ? 1 : 0);
    await act(async () => accept(server));
    await screen.findByText('pausedSaved');
    expect(outside).toHaveFocus();
    fireEvent.click(screen.getByText('advance fixture'));
    expect(checkpointCall).not.toHaveBeenCalled();
    expect(controlCall.mock.calls.map(([, action]) => action)).toEqual(
      kind === 'resume' ? ['resume', 'pause'] : ['pause'],
    );
    controlCall.mockResolvedValueOnce(server);
    fireEvent.click(screen.getByText('resume fixture'));
    await waitFor(() =>
      expect(screen.getByTestId('controller-status')).toHaveTextContent('running'),
    );
    expect(screen.getByText('reel fixture')).toHaveFocus();
  },
);

test.each([true, false])(
  'a start retry after leaving keeps the original pause intent (observer %s)',
  async (observer) => {
    server = fixture();
    server.cast.readonly = observer;
    startCall.mockRejectedValueOnce(new ApiError('network_error', 'Offline', 0));
    renderGame();
    fireEvent.click(await screen.findByText('cast fixture'));
    const retry = await screen.findByRole('button', { name: 'retry' });
    fireEvent.click(screen.getByText('pause fixture'));
    fireEvent.click(retry);
    await screen.findByText(observer ? 'takeOverHint' : 'pausedSaved');
    expect(startCall.mock.calls[1]).toEqual(startCall.mock.calls[0]);
    expect(controlCall).toHaveBeenCalledTimes(observer ? 0 : 1);
    expect(screen.getByText('reel fixture')).not.toHaveFocus();
    fireEvent.click(screen.getByText('advance fixture'));
    expect(checkpointCall).not.toHaveBeenCalled();
  },
);

test('a repeated start observes the live cast until the player explicitly resumes', async () => {
  server = fixture();
  const observed = structuredClone(server);
  observed.cast.readonly = true;
  startCall.mockResolvedValueOnce(observed);
  renderGame();
  fireEvent.click(await screen.findByText('cast fixture'));
  expect(await screen.findByText('takeOverHint')).toBeVisible();
  fireEvent.click(screen.getByText('advance fixture'));
  expect(checkpointCall).not.toHaveBeenCalled();
  expect(controlCall).not.toHaveBeenCalled();
  controlCall.mockResolvedValueOnce(server);
  fireEvent.click(screen.getByText('resume fixture'));
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  expect(controlCall).toHaveBeenCalledWith(server.cast.id, 'resume');
});

test.each([false, true])('a refused start follows the refreshed cast (active %s)', async (live) => {
  server = fixture();
  profileCall
    .mockResolvedValueOnce({ ...server.profile, revision: '1', cast: null })
    .mockResolvedValueOnce({ ...server.profile, cast: live ? server.cast : null });
  startCall.mockRejectedValueOnce(stale());
  renderGame();
  fireEvent.click(await screen.findByText('cast fixture'));
  expect(await screen.findByText(live ? 'takeOverHint' : 'startChanged')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(profileCall).toHaveBeenCalledTimes(2);
  expect(startCall).toHaveBeenCalledTimes(1);
  expect(controlCall).not.toHaveBeenCalled();
  if (!live) {
    fireEvent.click(screen.getByText('cast fixture'));
    await waitFor(() =>
      expect(screen.getByTestId('controller-status')).toHaveTextContent('running'),
    );
    expect(screen.queryByText('startChanged')).not.toBeInTheDocument();
    expect(startCall.mock.calls[1][0]).toEqual({ expected_profile_revision: '2' });
  }
});

test('a refused resume drops the stale controller if the active cast has ended', async () => {
  server = fixture();
  profileCall
    .mockResolvedValueOnce(server.profile)
    .mockResolvedValueOnce({ ...server.profile, revision: '3', cast: null });
  controlCall.mockRejectedValueOnce(stale());
  renderGame();
  await screen.findByText('takeOverHint');
  fireEvent.click(screen.getByText('resume fixture'));
  expect(await screen.findByText('castEnded')).toBeVisible();
  expect(screen.getByTestId('controller-revision')).toBeEmptyDOMElement();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('resume fixture'));
  expect(controlCall).toHaveBeenCalledTimes(1);
  expect(startCall).not.toHaveBeenCalled();
});

test('a lost start reply stays on its original request until resolved', async () => {
  server = fixture();
  startCall.mockRejectedValueOnce(new ApiError('network_error', 'Offline', 0));
  renderGame();
  fireEvent.click(await screen.findByText('cast fixture'));
  const retry = await screen.findByRole('button', { name: 'retry' });
  expect(screen.getByText('saveUnknown')).toBeVisible();
  fireEvent.click(screen.getByText('cast fixture'));
  expect(startCall).toHaveBeenCalledTimes(1);
  expect(profileCall).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  expect(startCall).toHaveBeenCalledTimes(2);
  expect(startCall.mock.calls[1]).toEqual(startCall.mock.calls[0]);
});

test('returning to a cached cast adopts the latest saved revision before resuming', async () => {
  server = fixture();
  server.cast.paused = server.cast.state.paused = true;
  server.cast.readonly = true;
  const client = sessionClient();
  client.setDefaultOptions({ queries: { retry: false, staleTime: 30_000 } });
  client.setQueryData(lakeKeys(account), structuredClone(server.profile));
  server.cast.revision = '2';
  profileCall.mockResolvedValueOnce(structuredClone(server.profile));
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LakeNotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('controller-revision')).toHaveTextContent('2'));
  expect(screen.getByTestId('controller-status')).toHaveTextContent('paused');
  expect(document.querySelector('.game-wallets')).toHaveTextContent('699,741.392');
  expect(document.querySelector('.game-wallets')).toHaveTextContent('5,000');
});
test('a profile from a different rules release asks for a document reload after one read', async () => {
  server = fixture();
  const client = sessionClient();
  client.setDefaultOptions({ queries: { retryDelay: 0 } });
  profileCall.mockRejectedValueOnce(new LakeRulesChanged());
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LakeNotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('button', { name: 'reloadPage' })).toBeVisible();
  expect(profileCall).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('cast fixture')).toBeNull();
});

test.each(['first read', 'automatic retry', 'manual retry'])(
  'returning after a restart clears the cached paused cast on %s',
  async (read) => {
    server = fixture();
    server.cast.paused = server.cast.state.paused = true;
    server.cast.readonly = true;
    const client = sessionClient();
    client.setQueryData(lakeKeys(account), structuredClone(server.profile));
    client.setDefaultOptions({ queries: { retryDelay: 0 } });
    const afterRestart = { ...server.profile, revision: '3', cast: null };
    const temporary = new ApiError('network_error', 'temporarily unavailable', 0);
    if (read !== 'first read') profileCall.mockRejectedValueOnce(temporary);
    if (read === 'manual retry') profileCall.mockRejectedValueOnce(temporary);
    profileCall.mockResolvedValueOnce(afterRestart);
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LakeNotesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    if (read === 'manual retry') {
      expect(await screen.findByText('refreshFailed')).toBeVisible();
      fireEvent.click(screen.getByText('cast fixture'));
      expect(startCall).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'refreshProgress' }));
    }
    await waitFor(() => expect(client.getQueryData(lakeKeys(account))).toEqual(afterRestart));
    expect(screen.getByTestId('controller-revision')).toBeEmptyDOMElement();
    server = fixture();
    fireEvent.click(screen.getByText('cast fixture'));
    await waitFor(() =>
      expect(screen.getByTestId('controller-status')).toHaveTextContent('running'),
    );
  },
);
test('the actual page controller saves and publishes after StrictMode cleanup and setup', async () => {
  server = fixture();
  const client = sessionClient();
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LakeNotesPage />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  fireEvent.click(await screen.findByText('cast fixture'));
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  await act(async () => {
    fireEvent.click(screen.getByText('advance fixture'));
  });
  expect(checkpointCall).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(client.getQueryData<ProfileView>(lakeKeys(account))?.revision).toBe('3'),
  );
  expect(screen.getByTestId('controller-status')).toHaveTextContent('running');
});

test('the actual StrictMode page receives a controller error without a query update', async () => {
  server = fixture();
  checkpointCall.mockRejectedValueOnce(new ApiError('network_error', 'Response lost', 0));
  const client = sessionClient();
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LakeNotesPage />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  fireEvent.click(await screen.findByText('cast fixture'));
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  await act(async () => {
    fireEvent.click(screen.getByText('advance fixture'));
  });
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('unknown'));
  expect(client.getQueryData<ProfileView>(lakeKeys(account))?.revision).toBe('2');
});

for (const moment of ['before starting', 'while playing'] as const) {
  test(`same-account session refresh ${moment} keeps the next checkpoint usable`, async () => {
    server = fixture();
    const client = sessionClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LakeNotesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('cast fixture');
    if (moment === 'before starting') refreshSession(client);
    fireEvent.click(screen.getByText('cast fixture'));
    await waitFor(() =>
      expect(screen.getByTestId('controller-status')).toHaveTextContent('running'),
    );
    if (moment === 'while playing') refreshSession(client);
    await act(async () => {
      fireEvent.click(screen.getByText('advance fixture'));
    });
    expect(checkpointCall).toHaveBeenCalledOnce();
    expect(client.getQueryData<ProfileView>(lakeKeys(account))?.cast?.ack_tick).toBe(120);
    expect(screen.getByTestId('controller-status')).toHaveTextContent('running');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
}

test('an old controller cannot send a checkpoint for a different account', async () => {
  server = fixture();
  const client = sessionClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LakeNotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('cast fixture'));
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  refreshSession(client, '10');
  await act(async () => {
    fireEvent.click(screen.getByText('advance fixture'));
  });
  expect(checkpointCall).not.toHaveBeenCalled();
  expect(client.getQueryData<ProfileView>(lakeKeys(account))?.revision).not.toBe('3');
});

test('a checkpoint response is discarded after an account switch', async () => {
  server = fixture();
  const client = sessionClient();
  const cacheWrite = vi.spyOn(client, 'setQueryData');
  let resolveCheckpoint!: () => void;
  checkpointCall.mockImplementationOnce(
    (_id, input) =>
      new Promise((resolve) => {
        resolveCheckpoint = () => resolve(advanceCheckpoint(input));
      }),
  );
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LakeNotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('cast fixture'));
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  fireEvent.click(screen.getByText('advance fixture'));
  expect(checkpointCall).toHaveBeenCalledOnce();
  refreshSession(client, '10');
  await act(async () => {
    resolveCheckpoint();
  });
  expect(cacheWrite).not.toHaveBeenCalledWith(
    lakeKeys(account),
    expect.objectContaining({ revision: '3' }),
  );
  expect(client.getQueryData<ProfileView>(lakeKeys(account))?.revision).not.toBe('3');
});

test('a rules change on a saved checkpoint directs the player to reload without resubmitting it', async () => {
  server = fixture();
  const client = sessionClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LakeNotesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('cast fixture'));
  await waitFor(() => expect(screen.getByTestId('controller-status')).toHaveTextContent('running'));
  checkpointCall.mockRejectedValueOnce(new LakeRulesChanged());
  fireEvent.click(screen.getByText('advance fixture'));
  expect(await screen.findByRole('button', { name: 'reloadPage' })).toBeVisible();
  expect(screen.queryByText('cast fixture')).toBeNull();
  expect(checkpointCall).toHaveBeenCalledTimes(1);
});
