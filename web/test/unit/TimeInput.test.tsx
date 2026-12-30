import { useState } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimeContextProvider } from '../../src/shared/components/TimeContext';
import { DisplayTimeContext } from '../../src/shared/components/timeContextValue';
import { useDateTimeFormatter } from '../../src/shared/utils/datetime';
import { TimeInput } from '../../src/shared/components/TimeInput';
import {
  createTimeDraft,
  editTimeDraft,
  rezoneSiteTimeDraft,
  resolveFixedLocalTime,
  timeDraftKey,
  timeDraftValue,
  type ResolvedTime,
  type TimePrecision,
  type TimeStation,
} from '../../src/shared/time';
import { renderWithProviders } from './support';

let browserZone = 'America/New_York';
const nativeOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
const registry = { version: 'go1.26.6-zoneinfo', zones: ['America/New_York', 'Asia/Tokyo', 'UTC'] };
const gap: ResolvedTime = {
  instant: 1772955000,
  local: '2026-03-08T03:30:00',
  time_zone: 'America/New_York',
  offset_seconds: -14400,
  adjustment: 'gap_shifted',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function Harness({
  epoch = null,
  station = 'user',
  precision = 'minute',
  replacementEpoch,
}: {
  epoch?: number | null;
  station?: TimeStation;
  precision?: TimePrecision;
  replacementEpoch?: number | null;
}) {
  const [draft, setDraft] = useState(() => createTimeDraft(epoch, precision));
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState<number | null | undefined>(undefined);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const value = timeDraftValue(draft);
        if (value !== undefined) setSaved(value);
      }}
    >
      <TimeInput label="End time" station={station} draft={draft} onChange={setDraft} />
      <label>
        Note
        <input value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <button disabled={timeDraftValue(draft) === undefined}>Save</button>
      {replacementEpoch !== undefined ? (
        <button
          type="button"
          onClick={() => setDraft(createTimeDraft(replacementEpoch, precision))}
        >
          Replace draft
        </button>
      ) : null}
      <output aria-label="Saved">{saved === undefined ? 'unsaved' : String(saved)}</output>
    </form>
  );
}

beforeEach(() => {
  browserZone = 'America/New_York';
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...nativeOptions.call(this), timeZone: browserZone };
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function RecordTime({ label, epoch }: { label: string; epoch: number }) {
  const formatTime = useDateTimeFormatter('second');
  return <output aria-label={label}>{formatTime(epoch, 'zh')}</output>;
}

describe('wall-clock input', () => {
  it('updates existing rows with the input zone on page restore but keeps site times fixed', async () => {
    const epoch = Date.parse('2026-11-01T05:30:47Z') / 1000;
    const fetchMock = vi.fn(() => Promise.resolve(json(registry)));
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(
      <TimeContextProvider station="user">
        <RecordTime label="Local record" epoch={epoch} />
        <DisplayTimeContext.Provider value={{ mode: 'site', offset_minutes: 330 }}>
          <RecordTime label="Site record" epoch={epoch} />
        </DisplayTimeContext.Provider>
        <Harness epoch={epoch} />
      </TimeContextProvider>,
      { station: 'user' },
    );
    await screen.findByText('Local time (America/New_York)');
    expect(screen.getByLabelText('Local record')).toHaveTextContent('01:30:47');
    expect(screen.getByLabelText('Site record')).toHaveTextContent('11:00:47');
    const note = screen.getByLabelText('Note');
    await view.user.type(note, 'unsent');
    browserZone = 'Asia/Tokyo';
    fireEvent(window, new Event('pageshow'));
    await waitFor(() => expect(screen.getByLabelText('End time')).toHaveValue('2026-11-01T14:30'));
    expect(screen.getByLabelText('Local record')).toHaveTextContent('14:30:47');
    expect(screen.getByLabelText('Site record')).toHaveTextContent('11:00:47');
    expect(note).toHaveValue('unsent');
    browserZone = 'UTC';
    fireEvent.focus(window);
    await waitFor(() => expect(screen.getByLabelText('End time')).toHaveValue('2026-11-01T05:30'));
    expect(screen.getByLabelText('Local record')).toHaveTextContent('05:30:47');
    expect(screen.getByLabelText('Site record')).toHaveTextContent('11:00:47');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(String(epoch));
  });

  it.each(['user'] as const)(
    'shows the adjustment before a %s save and keeps unrelated edits',
    async (station) => {
      let complete: ((response: Response) => void) | undefined;
      const fetchMock = vi.fn((path: string) =>
        path.endsWith('/time-zones')
          ? Promise.resolve(json(registry))
          : new Promise<Response>((resolve) => {
              complete = resolve;
            }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const view = await renderWithProviders(<Harness station={station} />, { station });
      fireEvent.change(screen.getByLabelText('End time'), {
        target: { value: '2026-03-08T02:30' },
      });
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      await waitFor(() => expect(complete).toBeTypeOf('function'));
      await view.user.type(screen.getByLabelText('Note'), 'keep this');
      await act(async () => {
        complete!(json(gap));
      });
      expect(screen.getByText(/will be saved as 2026-03-08 03:30:00/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByLabelText('Saved')).toHaveTextContent(String(gap.instant));
      expect(screen.getByLabelText('Note')).toHaveValue('keep this');
      const base = '/api';
      expect(fetchMock.mock.calls.map(([path]) => path)).toContain(
        `${base}/time/resolve?local=2026-03-08T02%3A30%3A00&time_zone=America%2FNew_York`,
      );
    },
  );

  it('tracks a native partial date even when editing never changes the empty value', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ mode: 'site', offset_minutes: 0 })),
    );
    const view = await renderWithProviders(<Harness station="admin" />, { station: 'admin' });
    const input = screen.getByLabelText('End time') as HTMLInputElement;
    const save = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(input).toBeEnabled());
    let partial = false;
    vi.spyOn(input.validity, 'badInput', 'get').mockImplementation(() => partial);
    for (const signal of [fireEvent.keyUp, fireEvent.input, fireEvent.blur]) {
      partial = true;
      signal(input);
      expect(input).toHaveValue('');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(save).toBeDisabled();
      partial = false;
      signal(input);
      expect(input).not.toHaveAttribute('aria-invalid', 'true');
      expect(save).toBeEnabled();
    }
    await view.user.click(save);
    expect(screen.getByLabelText('Saved')).toHaveTextContent('null');
  });

  it('uses the fixed site offset for administrator edits without browser-zone resolution', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        path.endsWith('/time-context')
          ? Promise.resolve(json({ mode: 'site', offset_minutes: 0 }))
          : Promise.reject(new Error(`unexpected request: ${path}`)),
      ),
    );
    const epoch = Date.parse('2030-01-01T00:00:00Z') / 1000;
    const view = await renderWithProviders(<Harness epoch={epoch} station="admin" />, {
      station: 'admin',
    });
    await waitFor(() => expect(screen.getByLabelText('End time')).toHaveValue('2030-01-01T00:00'));
    fireEvent.change(screen.getByLabelText('End time'), {
      target: { value: '2030-01-01T01:00' },
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(String(epoch + 3_600));
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/admin/api/time-context',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('retains a resolved instant when a zero-second input event repeats its normalized value', () => {
    const local = '2030-01-01T01:00';
    const edited = editTimeDraft(
      rezoneSiteTimeDraft(createTimeDraft(null, 'second', 'UTC'), 0),
      local,
    );
    const value = resolveFixedLocalTime(local + ':00', 0);
    const resolved = { ...edited, resolved: { key: timeDraftKey(edited), value } };
    const repeated = editTimeDraft(resolved, local);
    expect(timeDraftValue(repeated, 'UTC')).toBe(value.instant);
    expect(timeDraftValue(editTimeDraft(repeated, local, true), 'UTC')).toBeUndefined();
  });

  it('settles second-precision administrator input after consecutive native input and change events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        path.endsWith('/time-context')
          ? Promise.resolve(json({ mode: 'site', offset_minutes: 0 }))
          : Promise.reject(new Error(`unexpected request: ${path}`)),
      ),
    );
    const view = await renderWithProviders(<Harness station="admin" precision="second" />, {
      station: 'admin',
    });
    const input = screen.getByLabelText('End time');
    await waitFor(() => expect(input).toBeEnabled());
    act(() => {
      fireEvent.input(input, { target: { value: '2030-01-01T01:00' } });
      fireEvent.change(input);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.queryByText('Checking this time…')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(
      String(Date.parse('2030-01-01T01:00:00Z') / 1000),
    );
  });

  it.each([
    ['admin', 0],
    ['steward', 330],
  ] as const)(
    'applies the loaded site context to a replacement %s draft and resolves its next edit',
    async (station, offset) => {
      const fetchMock = vi.fn((path: string) =>
        path.endsWith('/time-context')
          ? Promise.resolve(json({ mode: 'site', offset_minutes: offset }))
          : Promise.reject(new Error(`unexpected request: ${path}`)),
      );
      vi.stubGlobal('fetch', fetchMock);
      const original = Date.parse('2030-01-01T00:00:47Z') / 1000;
      const replacement = original + 3600;
      const siteText = (epoch: number) =>
        new Date((epoch + offset * 60) * 1000).toISOString().slice(0, 16);
      const view = await renderWithProviders(
        <Harness epoch={original} replacementEpoch={replacement} station={station} />,
        { station: station === 'admin' ? 'admin' : 'user' },
      );
      const input = screen.getByLabelText('End time');
      await waitFor(() => expect(input).toHaveValue(siteText(original)));
      await view.user.type(screen.getByLabelText('Note'), 'keep this');
      await view.user.click(screen.getByRole('button', { name: 'Replace draft' }));
      await waitFor(() => expect(input).toHaveValue(siteText(replacement)));
      expect(screen.queryByText('Time zone: America/New_York')).not.toBeInTheDocument();
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByLabelText('Saved')).toHaveTextContent(String(replacement));
      expect(screen.getByLabelText('Note')).toHaveValue('keep this');

      const edited = Date.parse('2030-01-01T02:00:00Z') / 1000;
      fireEvent.change(input, { target: { value: siteText(edited) } });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByLabelText('Saved')).toHaveTextContent(String(edited));
      expect(fetchMock.mock.calls.every(([path]) => path.endsWith('/time-context'))).toBe(true);
    },
  );

  it('distinguishes a hidden expiry from an empty field after a site time error and retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json({ error: { code: 'service_unavailable', message: 'Later' } }, 503),
      )
      .mockResolvedValueOnce(json({ mode: 'site', offset_minutes: 330 }));
    vi.stubGlobal('fetch', fetchMock);
    const epoch = Date.parse('2030-01-01T00:00:37Z') / 1000;
    const view = await renderWithProviders(<Harness epoch={epoch} station="steward" />, {
      station: 'user',
    });
    const input = screen.getByLabelText('End time');
    await screen.findByText(/fixed time zone could not be loaded/);
    expect(input).toBeDisabled();
    expect(input).toHaveAccessibleDescription(/saved time is hidden/);
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(input).toHaveValue('2030-01-01T05:30'));
    expect(input).toBeEnabled();
    expect(screen.queryByText(/saved time is hidden/)).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(String(epoch));
  });

  it('blocks unknown site time, then preserves a half-hour offset and an unsaved edit across context refresh', async () => {
    let complete!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      ),
    );
    const epoch = Date.parse('2030-01-01T00:00:00Z') / 1000;
    const view = await renderWithProviders(<Harness epoch={epoch} station="steward" />, {
      station: 'user',
    });
    const input = screen.getByLabelText('End time');
    expect(input).toBeDisabled();
    await waitFor(() => expect(complete).toBeTypeOf('function'));
    expect(input).toHaveAccessibleDescription(/Loading.*saved time is hidden/);
    await act(async () => complete(json({ mode: 'site', offset_minutes: null })));
    expect(input).toBeDisabled();
    expect(await screen.findByText(/saved time is hidden/)).toBeVisible();
    expect(input).toHaveAccessibleDescription(/saved time is hidden/);
    expect(screen.queryByText(/not configured/)).not.toBeInTheDocument();

    act(() =>
      view.queryClient.setQueryData(['user', 'steward', 'time-context'], {
        mode: 'site',
        offset_minutes: 330,
      }),
    );
    await waitFor(() => expect(input).toHaveValue('2030-01-01T05:30'));
    expect(screen.queryByText(/saved time is hidden/)).not.toBeInTheDocument();
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: '2030-01-01T06:00' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());

    act(() =>
      view.queryClient.setQueryData(['user', 'steward', 'time-context'], {
        mode: 'site',
        offset_minutes: null,
      }),
    );
    await waitFor(() => expect(input).toBeDisabled());
    expect(input).toHaveValue('2030-01-01T06:00');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    act(() =>
      view.queryClient.setQueryData(['user', 'steward', 'time-context'], {
        mode: 'site',
        offset_minutes: 330,
      }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(String(epoch + 1800));

    act(() =>
      view.queryClient.setQueryData(['user', 'steward', 'time-context'], {
        mode: 'site',
        offset_minutes: 0,
      }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    expect(screen.getByText(/site time zone changed/)).toBeVisible();
    fireEvent.change(input, { target: { value: '2030-01-01T06:01' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  });

  it('discards a late result after text is restored and preserves the original earlier fold and seconds', async () => {
    let complete: ((response: Response) => void) | undefined;
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, options: RequestInit) =>
        path.endsWith('/time-zones')
          ? Promise.resolve(json(registry))
          : new Promise<Response>((resolve) => {
              complete = resolve;
              signal = options.signal as AbortSignal;
            }),
      ),
    );
    const epoch = Date.parse('2026-11-01T05:30:47Z') / 1000;
    const view = await renderWithProviders(<Harness epoch={epoch} />, { station: 'user' });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '2026-03-08T02:30' } });
    await waitFor(() => expect(complete).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '2026-11-01T01:30' } });
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      complete!(json(gap));
    });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(String(epoch));
    expect(screen.queryByText(/will be saved as/)).not.toBeInTheDocument();
  });

  it('keeps a failed input, prevents submit, then retries explicitly', async () => {
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        Promise.resolve(
          path.endsWith('/time-zones')
            ? json(registry)
            : fail
              ? json({ error: { code: 'invalid_request', message: 'invalid request' } }, 400)
              : json(gap),
        ),
      ),
    );
    const view = await renderWithProviders(<Harness />, { station: 'user' });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '2026-03-08T02:30' } });
    expect(await screen.findByText(/Your input has been kept/)).toBeVisible();
    expect(screen.getByLabelText('End time')).toHaveValue('2026-03-08T02:30');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.submit(view.container.querySelector('form')!);
    expect(screen.getByLabelText('Saved')).toHaveTextContent('unsaved');
    fail = false;
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  });

  it('re-displays unchanged instants on a browser zone change and invalidates edited results', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        Promise.resolve(path.endsWith('/time-zones') ? json(registry) : json(gap)),
      ),
    );
    const epoch = Date.parse('2026-11-01T05:30:47Z') / 1000;
    const view = await renderWithProviders(<Harness epoch={epoch} />, { station: 'user' });
    await waitFor(() => expect(screen.getByText('Local time (America/New_York)')).toBeVisible());
    browserZone = 'Asia/Tokyo';
    fireEvent.focus(window);
    await waitFor(() => expect(screen.getByLabelText('End time')).toHaveValue('2026-11-01T14:30'));
    expect(screen.getByText(/browser time zone changed/)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Saved')).toHaveTextContent(String(epoch));
  });

  it.each(['', 'Unsupported/Zone'])(
    'requires visible UTC confirmation for unavailable zone %s',
    async (zone) => {
      browserZone = zone;
      const utc: ResolvedTime = {
        instant: 0,
        local: '1970-01-01T00:00:00',
        time_zone: 'UTC',
        offset_seconds: 0,
        adjustment: 'none',
      };
      const fetchMock = vi.fn((path: string) =>
        Promise.resolve(path.endsWith('/time-zones') ? json(registry) : json(utc)),
      );
      vi.stubGlobal('fetch', fetchMock);
      const view = await renderWithProviders(<Harness />, { station: 'user' });
      fireEvent.change(screen.getByLabelText('End time'), {
        target: { value: '1970-01-01T00:00' },
      });
      expect(await screen.findByRole('button', { name: 'Use UTC' })).toBeVisible();
      expect(screen.queryByText('Local time (UTC)')).not.toBeInTheDocument();
      expect(screen.queryByText(/browser time zone changed/i)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(fetchMock.mock.calls.every(([path]) => path.endsWith('/time-zones'))).toBe(true);
      await view.user.click(screen.getByRole('button', { name: 'Use UTC' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByLabelText('Saved')).toHaveTextContent('0');
    },
  );
});
